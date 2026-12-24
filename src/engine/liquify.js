// Liquify with a displacement field.
import { warpOrigin } from './originMap.js';
import { invalidateSkinMask, SKIN_MASK_SCALE, touchSkinOverride } from './skinMask.js';
//
// Each dab updates a per-pixel "sample from" offset (fx, fy) and the affected
// area is re-rendered from the untouched base image with a single bilinear
// sample. Unlike warping the already-warped pixels again, many strokes do not
// accumulate blur, and a local Jacobian check stops bloat/pinch/push before
// the warp collapses (flat disc) or folds over itself.

// Limits on the local area change (Jacobian determinant). Bloat/pinch stop at
// ≈1.8× magnification / 2× shrink so they cannot collapse into a flat disc or a
// fan; push only needs to be kept from folding the image over itself.
const LIMITS = {
  bloat: [0.3, 4],
  pinch: [0.3, 4],
  push: [0.08, 12],
};

// Pixels processed between two yields of the stepwise functions: a few
// milliseconds of work at most.
const SLICE_PIXELS = 1 << 16;

// A pixel is marked as moved (for the full-size export) once it is taken from more than
// this many pixels away; before that, adding the change to the sharp photo is as good.
const MOVED = 0.5;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** `originMap`, if given, is kept up to date by every dab of the session (see originMap.js). */
export function createLiquifySession(imageData, matte = null, replaceMask = null, skinOverride = null, originMap = null) {
  const { width, height, data } = imageData;
  return {
    width,
    height,
    base: new Uint8ClampedArray(data),
    baseMatte: matte?.length === width * height ? new Uint8ClampedArray(matte) : null,
    baseReplaceMask: replaceMask ? new Uint8ClampedArray(replaceMask) : null,
    originMap,
    baseOrigins: originMap?.slice(),
    baseSkinOverride: skinOverride?.width === Math.ceil(width / SKIN_MASK_SCALE) &&
      skinOverride?.height === Math.ceil(height / SKIN_MASK_SCALE) &&
      skinOverride.data?.length === skinOverride.width * skinOverride.height
      ? { width: skinOverride.width, height: skinOverride.height, data: new Uint8ClampedArray(skinOverride.data) } : null,
    fx: new Float32Array(width * height),
    fy: new Float32Array(width * height),
  };
}

function sampleField(field, width, height, x, y) {
  const bx = clamp(x, 0, width - 1);
  const by = clamp(y, 0, height - 1);
  const x0 = Math.floor(bx), y0 = Math.floor(by);
  const x1 = Math.min(width - 1, x0 + 1), y1 = Math.min(height - 1, y0 + 1);
  const tx = bx - x0, ty = by - y0;
  const a = field[y0 * width + x0], b = field[y0 * width + x1];
  const c = field[y1 * width + x0], d = field[y1 * width + x1];
  return (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty;
}

/** Premultiplied bilinear sample so invisible pixels never tint a warped edge. */
function sampleImage(data, width, height, x, y, out, o, matte = null) {
  const bx = clamp(x, 0, width - 1);
  const by = clamp(y, 0, height - 1);
  const x0 = Math.floor(bx), y0 = Math.floor(by);
  const x1 = Math.min(width - 1, x0 + 1), y1 = Math.min(height - 1, y0 + 1);
  const fx = bx - x0, fy = by - y0;
  const i00 = (y0 * width + x0) * 4, i10 = (y0 * width + x1) * 4;
  const i01 = (y1 * width + x0) * 4, i11 = (y1 * width + x1) * 4;
  const w00 = (1 - fx) * (1 - fy) * data[i00 + 3];
  const w10 = fx * (1 - fy) * data[i10 + 3];
  const w01 = (1 - fx) * fy * data[i01 + 3];
  const w11 = fx * fy * data[i11 + 3];
  const alpha = w00 + w10 + w01 + w11;
  out[o + 3] = alpha;
  // Preserve raw image colours for original mode and later decontamination.
  // The matte is weighted by image alpha to preserve combined coverage.
  const c00 = w00 * (matte ? matte[i00 / 4] : 1);
  const c10 = w10 * (matte ? matte[i10 / 4] : 1);
  const c01 = w01 * (matte ? matte[i01 / 4] : 1);
  const c11 = w11 * (matte ? matte[i11 / 4] : 1);
  const colourAlpha = c00 + c10 + c01 + c11;
  for (let c = 0; c < 3; c++) {
    out[o + c] = alpha > 0 ? (data[i00 + c] * w00 + data[i10 + c] * w10 + data[i01 + c] * w01 + data[i11 + c] * w11) / alpha : 0;
  }
  return matte && alpha > 0 ? colourAlpha / alpha : null;
}

/** A dab with its pixel bounding box, or null when it misses the image. */
function prepareDab(width, height, x0, y0, x1, y1, radius, strength, mode) {
  const r = Math.max(8, radius);
  const minX = Math.max(0, Math.floor(x1 - r)), maxX = Math.min(width - 1, Math.ceil(x1 + r));
  const minY = Math.max(0, Math.floor(y1 - r)), maxY = Math.min(height - 1, Math.ceil(y1 + r));
  if (!(minX <= maxX && minY <= maxY)) return null;
  return { x1, y1, r2: r * r, strength, mode, mvx: x1 - x0, mvy: y1 - y0, minX, minY, maxX, maxY };
}

function unionBox(boxes) {
  return boxes.reduce((a, b) => ({
    minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY),
  }));
}

/** A Float32Array of `length` kept in `scratch` and only reallocated to grow. */
function reuse(scratch, name, length) {
  if (!(scratch[name]?.length >= length)) scratch[name] = new Float32Array(length);
  return scratch[name].subarray(0, length);
}

/** True when enough work has piled up in `pace` that it is time to yield. */
function due(pace, pixels) {
  pace.pixels += pixels;
  if (pace.pixels < SLICE_PIXELS) return false;
  pace.pixels = 0;
  return true;
}

/** Writes influence(x, y) for rows y0..y1 of `box` into `out`. */
function fillWeights(influence, box, y0, y1, out, lockMask = null, width = 0) {
  const bw = box.maxX - box.minX + 1;
  for (let y = y0; y <= y1; y++) {
    for (let x = box.minX; x <= box.maxX; x++) {
      const unlocked = lockMask ? 1 - lockMask[y * width + x] / 255 : 1;
      out[(y - box.minY) * bw + (x - box.minX)] = unlocked === 0 ? 0 : (influence ? influence(x, y) : 1) * unlocked;
    }
  }
}

/**
 * Rows y0..y1 of the candidate field for a dab at `scale` × its normal
 * strength, composed with the existing field (new sample position = old sample
 * position of p + offset).
 */
function buildRows(session, dab, weights, scale, nfx, nfy, y0, y1) {
  const { width, height, fx, fy } = session;
  const { x1, y1: centreY, r2, strength, mode, mvx, mvy, minX, minY, maxX } = dab;
  const str = strength * 0.55;
  const bw = maxX - minX + 1;
  const lastX = width - 1, lastY = height - 1;
  for (let y = y0; y <= y1; y++) {
    for (let x = minX; x <= maxX; x++) {
      const k = (y - minY) * bw + (x - minX);
      const p = y * width + x;
      const dx = x - x1, dy = y - centreY;
      const d2 = dx * dx + dy * dy;
      if (d2 >= r2) {
        nfx[k] = fx[p];
        nfy[k] = fy[p];
        continue;
      }
      const t = 1 - d2 / r2;
      const falloff = weights ? t * t * weights[k] : t * t;
      if (mode === 'restore') {
        const keep = 1 - falloff * Math.min(1, strength * 0.6);
        nfx[k] = fx[p] * keep;
        nfy[k] = fy[p] * keep;
        continue;
      }
      let ox = 0, oy = 0;
      if (mode === 'push') {
        ox = -mvx * falloff * str;
        oy = -mvy * falloff * str;
      } else if (mode === 'bloat') {
        const sc = -falloff * str * 0.35;
        ox = dx * sc;
        oy = dy * sc;
      } else if (mode === 'pinch') {
        const sc = falloff * str * 0.38;
        ox = dx * sc;
        oy = dy * sc;
      }
      ox *= scale;
      oy *= scale;
      // No offset: sampling would return the pixel's own value (a stored -0 may
      // come out as +0, so that rare case still samples).
      if (ox === 0 && oy === 0 && !Object.is(fx[p], -0) && !Object.is(fy[p], -0)) {
        nfx[k] = ox + fx[p];
        nfy[k] = oy + fy[p];
        continue;
      }
      // Bilinear sample of both fields; same arithmetic as sampleField.
      const bx = clamp(x + ox, 0, lastX), by = clamp(y + oy, 0, lastY);
      const left = Math.floor(bx), top = Math.floor(by);
      const tx = bx - left, ty = by - top;
      const i00 = top * width + left;
      const i10 = left < lastX ? i00 + 1 : i00;
      const down = top < lastY ? width : 0;
      const i01 = i00 + down, i11 = i10 + down;
      let a = fx[i00], c = fx[i01];
      nfx[k] = ox + ((a + (fx[i10] - a) * tx) * (1 - ty) + (c + (fx[i11] - c) * tx) * ty);
      a = fy[i00];
      c = fy[i01];
      nfy[k] = oy + ((a + (fy[i10] - a) * tx) * (1 - ty) + (c + (fy[i11] - c) * tx) * ty);
    }
  }
}

/**
 * Widens `range` ([smallest, largest]) by the local area change (Jacobian
 * determinant) of the field (u, v) over `rows` × `cols` pixels from `start`.
 */
function detRows(u, v, start, stride, cols, rows, range) {
  let [lo, hi] = range;
  for (let row = 0; row < rows; row++) {
    const end = start + row * stride + cols;
    for (let k = end - cols; k < end; k++) {
      const det = (1 + u[k + 1] - u[k]) * (1 + v[k + stride] - v[k]) - (u[k + stride] - u[k]) * (v[k + 1] - v[k]);
      if (det < lo) lo = det;
      if (det > hi) hi = det;
    }
  }
  range[0] = lo;
  range[1] = hi;
}

/** Updates the session's displacement field for one dab, yielding between row bands. */
function* fieldSteps(session, dab, weights, scratch, pace) {
  const { width, fx, fy } = session;
  const { mode, minX, minY, maxX, maxY } = dab;
  const bw = maxX - minX + 1, bh = maxY - minY + 1;
  const nfx = reuse(scratch, 'nfx', bw * bh);
  const nfy = reuse(scratch, 'nfy', bw * bh);
  const band = Math.max(1, Math.floor(SLICE_PIXELS / bw));

  function* build(scale) {
    for (let y = minY; y <= maxY; y += band) {
      const last = Math.min(maxY, y + band - 1);
      buildRows(session, dab, weights, scale, nfx, nfy, y, last);
      if (due(pace, (last - y + 1) * bw)) yield;
    }
  }

  function* detRange(u, v, start, stride) {
    const range = [Infinity, -Infinity];
    for (let row = 0; row < bh - 1; row += band) {
      const rows = Math.min(band, bh - 1 - row);
      detRows(u, v, start + row * stride, stride, bw - 1, rows, range);
      if (due(pace, rows * bw / 4)) yield; // much cheaper per pixel than build
    }
    return range;
  }

  // Take the whole dab at a uniform strength that keeps the warp within
  // limits, so it saturates smoothly instead of collapsing or folding.
  // Limits are relative to the current warp: a dab may not push the area past
  // MIN_DET/MAX_DET, but one that relaxes an already-strong warp is allowed.
  let curLo = 1, curHi = 1;
  if (mode !== 'restore') [curLo, curHi] = yield* detRange(fx, fy, minY * width + minX, width);
  const [MIN_DET, MAX_DET] = LIMITS[mode] ?? LIMITS.push;
  const allowed = ([lo, hi]) => lo >= Math.min(MIN_DET, curLo) - 1e-4 && hi <= Math.max(MAX_DET, curHi) + 1e-4;
  yield* build(1);
  if (mode !== 'restore' && !allowed(yield* detRange(nfx, nfy, 0, bw))) {
    let ok = 0;
    let bad = 1;
    for (let i = 0; i < 7; i++) {
      const mid = (ok + bad) / 2;
      yield* build(mid);
      if (allowed(yield* detRange(nfx, nfy, 0, bw))) ok = mid;
      else bad = mid;
    }
    yield* build(ok);
  }
  for (let row = 0; row < bh; row++) {
    const p = (minY + row) * width + minX;
    fx.set(nfx.subarray(row * bw, (row + 1) * bw), p);
    fy.set(nfy.subarray(row * bw, (row + 1) * bw), p);
  }
}

/**
 * Resamples pixels from..to of row y from the session base through the field,
 * into index `shift + x` of the outputs. Pixels whose weight (at
 * `weightShift + x`) is 0 are left alone.
 */
function renderSpan(session, y, from, to, shift, data, matte, replaceMask, origins, weights = null, weightShift = 0) {
  const { width, height, fx, fy, base, baseMatte, baseReplaceMask, baseOrigins } = session;
  for (let x = from; x <= to; x++) {
    if (weights && weights[weightShift + x] === 0) continue;
    const p = y * width + x;
    const q = shift + x;
    const sourceX = x + fx[p];
    const sourceY = y + fy[p];
    const sampledMatte = sampleImage(base, width, height, sourceX, sourceY, data, q * 4, matte ? baseMatte : null);
    if (matte) matte[q] = sampledMatte ?? sampleField(baseMatte, width, height, sourceX, sourceY);
    if (replaceMask) {
      replaceMask[q] = Math.abs(fx[p]) + Math.abs(fy[p]) > MOVED
        ? 255 : baseReplaceMask?.[p] ?? 0;
    }
    if (origins) warpOrigin(origins, q, baseOrigins, width, height, x, y, fx[p], fy[p]);
  }
}

function matchingMatte(session, targetMatte) {
  return session.baseMatte && targetMatte?.length === session.baseMatte.length ? targetMatte : null;
}

function matchesSkinOverride({ baseSkinOverride }, skinOverride) {
  return Boolean(baseSkinOverride) && skinOverride?.width === baseSkinOverride.width &&
    skinOverride?.height === baseSkinOverride.height && skinOverride.data?.length === baseSkinOverride.data.length;
}

/** Skin override cells around a pixel box (the grid uses pixel-centred cells). */
function cellRange(session, { minX, minY, maxX, maxY }) {
  const { width: sw, height: sh } = session.baseSkinOverride;
  return {
    minX: Math.max(0, Math.floor((minX + 0.5) / SKIN_MASK_SCALE - 0.5) - 1),
    maxX: Math.min(sw - 1, Math.ceil((maxX + 0.5) / SKIN_MASK_SCALE - 0.5) + 1),
    minY: Math.max(0, Math.floor((minY + 0.5) / SKIN_MASK_SCALE - 0.5) - 1),
    maxY: Math.min(sh - 1, Math.ceil((maxY + 0.5) / SKIN_MASK_SCALE - 0.5) + 1),
  };
}

function dabReachesCell({ width, height }, { minX, minY, maxX, maxY }, weights, gx, gy) {
  const px = clamp((gx + 0.5) * SKIN_MASK_SCALE - 0.5, 0, width - 1);
  const py = clamp((gy + 0.5) * SKIN_MASK_SCALE - 0.5, 0, height - 1);
  if (px < minX - 1 || px > maxX + 1 || py < minY - 1 || py > maxY + 1) return false;
  return !weights || sampleField(weights, maxX - minX + 1, maxY - minY + 1, px - minX, py - minY) !== 0;
}

/** Override value of one cell: the same displacement and immutable base as the image. */
function warpedCell(session, gx, gy) {
  const { width, height, fx, fy, baseSkinOverride: { width: sw, height: sh, data } } = session;
  const px = clamp((gx + 0.5) * SKIN_MASK_SCALE - 0.5, 0, width - 1);
  const py = clamp((gy + 0.5) * SKIN_MASK_SCALE - 0.5, 0, height - 1);
  const dx = sampleField(fx, width, height, px, py);
  const dy = sampleField(fy, width, height, px, py);
  return dx === 0 && dy === 0 ? data[gy * sw + gx]
    : sampleField(data, sw, sh, gx + dx / SKIN_MASK_SCALE, gy + dy / SKIN_MASK_SCALE);
}

// Only for liquifyDab, which never yields: stepwise runs bring their own.
const dabScratch = {};

/**
 * Applies one dab ending at (x1, y1) — for push the stroke moved from (x0, y0) —
 * and re-renders the affected pixels of `target` and its optional cutout matte.
 * Modes: 'push' | 'bloat' | 'pinch' | 'restore'. `lockMask` is a destination
 * mask (0 free, 255 frozen); full locks preserve the current field and outputs.
 */
export function liquifyDab(session, target, x0, y0, x1, y1, radius, strength, mode, targetMatte = null, influence = null, replaceMask = null, skinOverride = null, lockMask = null) {
  const { width, height } = session;
  const lock = lockMask?.length === width * height ? lockMask : null;
  const dab = prepareDab(width, height, x0, y0, x1, y1, radius, strength, mode);
  if (!dab) return;
  const { minX, minY, maxX, maxY } = dab;
  invalidateSkinMask(target, { x0: minX, y0: minY, x1: maxX, y1: maxY });
  const bw = maxX - minX + 1, bh = maxY - minY + 1;
  let weights = null;
  if (influence || lock) {
    weights = reuse(dabScratch, 'weights', bw * bh);
    fillWeights(influence, dab, minY, maxY, weights, lock, width);
  }

  const field = fieldSteps(session, dab, weights, dabScratch, { pixels: 0 });
  while (!field.next().done);

  const matte = matchingMatte(session, targetMatte);
  for (let y = minY; y <= maxY; y++) {
    renderSpan(session, y, minX, maxX, y * width, target.data, matte, replaceMask, session.originMap, weights, (y - minY) * bw - minX);
  }
  if (matchesSkinOverride(session, skinOverride)) {
    touchSkinOverride(skinOverride);
    const cells = cellRange(session, dab);
    for (let gy = cells.minY; gy <= cells.maxY; gy++) {
      for (let gx = cells.minX; gx <= cells.maxX; gx++) {
        if (dabReachesCell(session, dab, weights, gx, gy)) skinOverride.data[gy * skinOverride.width + gx] = warpedCell(session, gx, gy);
      }
    }
  }
}

/**
 * The same result as calling liquifyDab for every dab of every group
 * ({ dabs, influence }) in order, as a generator doing a little work per step.
 * All dabs update the field first and each pixel they touch is then rendered
 * once. `target`, `targetMatte`, `replaceMask` and `skinOverride` are only
 * written in the last step; the session's field changes along the way, so a
 * session whose run is abandoned must be discarded.
 */
export function* liquifyDabsSteps(session, target, groups, targetMatte = null, replaceMask = null, skinOverride = null, lockMask = null) {
  const { width, height } = session;
  const lock = lockMask?.length === width * height ? lockMask : null;
  const prepared = groups.map(({ dabs, influence }) => ({
    influence,
    dabs: dabs
      .map(({ x0, y0, x1, y1, radius, strength, mode }) => prepareDab(width, height, x0, y0, x1, y1, radius, strength, mode))
      .filter(Boolean),
  })).filter((group) => group.dabs.length);
  if (!prepared.length) return;

  const all = unionBox(prepared.flatMap((group) => group.dabs));
  const aw = all.maxX - all.minX + 1, ah = all.maxY - all.minY + 1;
  const touched = new Uint8Array(aw * ah);
  let skin = null;
  if (matchesSkinOverride(session, skinOverride)) {
    const range = cellRange(session, all);
    const cols = Math.max(0, range.maxX - range.minX + 1);
    const count = cols * Math.max(0, range.maxY - range.minY + 1);
    skin = { ...range, cols, reached: new Uint8Array(count), values: new skinOverride.data.constructor(count) };
  }
  const scratch = {};
  const pace = { pixels: 0 };

  for (const { dabs, influence } of prepared) {
    // Influence depends only on the pixel, so evaluate it once for all the group's dabs.
    let map = null;
    let area = null;
    if (influence || lock) {
      area = unionBox(dabs);
      const w = area.maxX - area.minX + 1;
      map = new Float32Array(w * (area.maxY - area.minY + 1));
      const band = Math.max(1, Math.floor(SLICE_PIXELS / w / 2));
      for (let y = area.minY; y <= area.maxY; y += band) {
        fillWeights(influence, area, y, Math.min(area.maxY, y + band - 1), map, lock, width);
        yield;
      }
    }
    for (const dab of dabs) {
      const { minX, minY, maxX, maxY } = dab;
      const bw = maxX - minX + 1, bh = maxY - minY + 1;
      let weights = null;
      if (map) {
        const stride = area.maxX - area.minX + 1;
        weights = reuse(scratch, 'weights', bw * bh);
        for (let row = 0; row < bh; row++) {
          const from = (minY - area.minY + row) * stride + minX - area.minX;
          weights.set(map.subarray(from, from + bw), row * bw);
        }
      }
      yield* fieldSteps(session, dab, weights, scratch, pace);

      for (let row = 0; row < bh; row++) {
        const from = (minY - all.minY + row) * aw + minX - all.minX;
        if (!weights) touched.fill(1, from, from + bw);
        else for (let col = 0; col < bw; col++) if (weights[row * bw + col] !== 0) touched[from + col] = 1;
      }
      if (skin) {
        const cells = cellRange(session, dab);
        for (let gy = cells.minY; gy <= cells.maxY; gy++) {
          for (let gx = cells.minX; gx <= cells.maxX; gx++) {
            if (dabReachesCell(session, dab, weights, gx, gy)) skin.reached[(gy - skin.minY) * skin.cols + gx - skin.minX] = 1;
          }
        }
      }
      if (due(pace, bw * bh / 4)) yield;
    }
  }

  // Render into copies of the box, remembering the runs of touched pixels.
  const matte = matchingMatte(session, targetMatte);
  const data = new target.data.constructor(aw * ah * 4);
  const matteOut = matte && new matte.constructor(aw * ah);
  const replaceOut = replaceMask && new replaceMask.constructor(aw * ah);
  const originsOut = session.originMap && new Int16Array(aw * ah * 3);
  const runs = [];
  for (let row = 0; row < ah; row++) {
    const y = all.minY + row;
    const start = row * aw;
    for (let col = 0; col < aw; col++) {
      if (!touched[start + col]) continue;
      let end = col + 1;
      while (end < aw && touched[start + end]) end++;
      renderSpan(session, y, all.minX + col, all.minX + end - 1, start - all.minX, data, matteOut, replaceOut, originsOut);
      runs.push(start + col, y * width + all.minX + col, end - col);
      pace.pixels += end - col;
      col = end;
    }
    if (due(pace, 0)) yield;
  }
  if (skin) {
    for (let i = 0; i < skin.reached.length; i++) {
      if (!skin.reached[i]) continue;
      skin.values[i] = warpedCell(session, skin.minX + (i % skin.cols), skin.minY + Math.floor(i / skin.cols));
      if (due(pace, 4)) yield;
    }
  }
  yield;

  invalidateSkinMask(target, { x0: all.minX, y0: all.minY, x1: all.maxX, y1: all.maxY });
  for (let i = 0; i < runs.length; i += 3) {
    const from = runs[i], p = runs[i + 1], length = runs[i + 2];
    target.data.set(data.subarray(from * 4, (from + length) * 4), p * 4);
    if (matte) matte.set(matteOut.subarray(from, from + length), p);
    if (replaceMask) replaceMask.set(replaceOut.subarray(from, from + length), p);
    if (originsOut) session.originMap.set(originsOut.subarray(from * 3, (from + length) * 3), p * 3);
  }
  if (skin) {
    let written = false;
    for (let i = 0; i < skin.reached.length; i++) {
      if (!skin.reached[i]) continue;
      const gx = skin.minX + (i % skin.cols), gy = skin.minY + Math.floor(i / skin.cols);
      skinOverride.data[gy * skinOverride.width + gx] = skin.values[i];
      written = true;
    }
    if (written) touchSkinOverride(skinOverride);
  }
}
