// Skin mask for portrait retouching (smoothing, brightening, rosy tone).
//
// A fixed YCbCr box also accepts warm backgrounds, cream clothes and sunlit
// hair, and flips on/off pixel by pixel (blotches). Instead:
//   1. find this photo's own skin tone: the peak of a chroma histogram of
//      skin-like pixels, biased toward typical skin redness;
//   2. weight every pixel by a narrow Gaussian around that tone;
//   3. average into a quarter-resolution map and blur it, so the mask is
//      smooth and has no hard edges.
// The map is stored as 8-bit values and sampled bilinearly, identically on the
// CPU and as a LINEAR texture on the GPU.

import { faceLayout, facePixelFrame, faceReach } from './faceGeometry.js';

export const SKIN_MASK_SCALE = 4;
const SIGMA_CB = 8;
const SIGMA_CR = 7;
const DEFAULT_PEAK = { cb: 108, cr: 153 };

/**
 * YCbCr with the chroma of dark pixels scaled up to what it would be at a
 * normal brightness: Cb/Cr shrink toward 128 as a colour gets darker, so dark
 * or deeper skin tones would otherwise fall outside the skin range.
 */
function chroma(r, g, b) {
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  const k = Math.min(3, Math.max(1, 140 / Math.max(1, y)));
  return {
    y,
    cb: 128 + (-0.168736 * r - 0.331264 * g + 0.5 * b) * k,
    cr: 128 + (0.5 * r - 0.418688 * g - 0.081312 * b) * k,
  };
}

/** Luminance below which a pixel is too dark to judge: adapts to dark photos. */
function darkLimit(data, width, height) {
  const unit = data instanceof Uint16Array ? 257 : 1;
  const hist = new Uint32Array(256);
  let n = 0;
  const step = Math.max(1, Math.floor(Math.sqrt((width * height) / 40000)));
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const i = (y * width + x) * 4;
      hist[Math.round(chroma(data[i] / unit, data[i + 1] / unit, data[i + 2] / unit).y)]++;
      n++;
    }
  }
  let acc = 0, p05 = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= n * 0.05) {
      p05 = v;
      break;
    }
  }
  return Math.min(45, Math.max(10, p05 + 6));
}

/**
 * Chroma peak of skin-like pixels (falls back to a typical skin tone). Pixels
 * near the upper middle of the frame count more: that is where faces are,
 * while tops, tables and backdrops fill the bottom and the edges.
 */
export function findSkinTone(data, width, height, lumLow = 50) {
  const unit = data instanceof Uint16Array ? 257 : 1;
  const CB0 = 70, CR0 = 130, BINS_CB = 60, BINS_CR = 62;
  const hist = new Float32Array(BINS_CB * BINS_CR);
  const step = Math.max(1, Math.floor(Math.sqrt((width * height) / 160000)));
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const i = (y * width + x) * 4;
      if (data[i + 3] < 128 * unit) continue;
      const { y: lum, cb, cr } = chroma(data[i] / unit, data[i + 1] / unit, data[i + 2] / unit);
      if (lum < lumLow || lum > 245) continue;
      const bcb = Math.round(cb - CB0), bcr = Math.round(cr - CR0);
      if (bcb < 0 || bcb >= BINS_CB || bcr < 0 || bcr >= BINS_CR) continue;
      // Typical skin redness prior: keeps a warm backdrop from winning.
      const u = x / width - 0.5, v = y / height - 0.38;
      const central = Math.exp(-(u * u) / (2 * 0.2 * 0.2) - (v * v) / (2 * 0.18 * 0.18));
      // Broad redness prior covering light to deep skin tones; pixels near the
      // dark limit have noisy (amplified) chroma and count less.
      const reliable = Math.min(1, (lum - lumLow) / 30);
      hist[bcr * BINS_CB + bcb] += Math.exp(-((cr - 160) ** 2) / (2 * 18 * 18)) * (0.03 + central) * reliable;
    }
  }
  // Only skin-plausible chroma can be the peak (Cr 140–188, Cb 75–125).
  let best = -1, peak = null;
  for (let r = Math.max(1, 140 - CR0); r < Math.min(BINS_CR - 1, 189 - CR0); r++) {
    for (let c = Math.max(1, 75 - CB0); c < Math.min(BINS_CB - 1, 126 - CB0); c++) {
      let s = 0;
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) s += hist[(r + dr) * BINS_CB + c + dc];
      if (s > best) {
        best = s;
        peak = { cb: c + CB0, cr: r + CR0 };
      }
    }
  }
  if (!peak || best < 5) return { ...DEFAULT_PEAK };
  return peak;
}

/** `boxBlurMap` with a radius of 1, the one used on whole photos. */
function boxBlur3(map, w, h) {
  const tmp = new Float32Array(map.length);
  const out = new Float32Array(map.length);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) tmp[row + x] = (map[row + x - 1] + map[row + x] + map[row + x + 1]) / 3;
    tmp[row] = (map[row] + map[row + 1]) / 2;
    tmp[row + w - 1] = (map[row + w - 2] + map[row + w - 1]) / 2;
  }
  for (let x = 0; x < w; x++) {
    out[x] = (tmp[x] + tmp[w + x]) / 2;
    out[(h - 1) * w + x] = (tmp[(h - 2) * w + x] + tmp[(h - 1) * w + x]) / 2;
  }
  for (let p = w; p < (h - 1) * w; p++) out[p] = (tmp[p - w] + tmp[p] + tmp[p + w]) / 3;
  return out;
}

function boxBlurMap(map, w, h, radius) {
  if (radius === 1 && w > 1 && h > 1) return boxBlur3(map, w, h);
  const tmp = new Float32Array(map.length);
  const out = new Float32Array(map.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0, n = 0;
      for (let k = Math.max(0, x - radius); k <= Math.min(w - 1, x + radius); k++) {
        s += map[y * w + k];
        n++;
      }
      tmp[y * w + x] = s / n;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0, n = 0;
      for (let k = Math.max(0, y - radius); k <= Math.min(h - 1, y + radius); k++) {
        s += tmp[k * w + x];
        n++;
      }
      out[y * w + x] = s / n;
    }
  }
  return out;
}

/**
 * Skin tone measured on detected faces (normalised boxes): the median chroma of
 * the cheek/nose/mouth area, plus how widely it spreads (wider on
 * overexposed or unevenly lit skin). Null when no usable pixels.
 */
export function toneFromFaces(imageData, faces, lumLow = 30) {
  const { width, height, data } = imageData;
  const unit = data instanceof Uint16Array ? 257 : 1;
  const cbs = [], crs = [];
  const sample = (x, y) => {
    const i = (y * width + x) * 4;
    if (data[i + 3] < 128 * unit) return;
    const c = chroma(data[i] / unit, data[i + 1] / unit, data[i + 2] / unit);
    if (c.y < lumLow || c.y > 252) return;
    cbs.push(c.cb);
    crs.push(c.cr);
  };
  for (const f of faces ?? []) {
    const frame = facePixelFrame(f, width, height);
    if (frame) {
      const { x, y, ax, ay, bx, by } = frame;
      const faceWidth = Math.hypot(ax, ay), faceHeight = Math.hypot(bx, by);
      const columns = Math.max(1, Math.round(0.6 * faceWidth));
      const rows = Math.max(1, Math.round(0.45 * faceHeight));
      const step = Math.max(1, Math.round(Math.sqrt(columns * rows / 4000)));
      for (let row = 0; row <= rows; row += step) {
        const v = 0.4 + 0.45 * row / rows;
        for (let column = 0; column <= columns; column += step) {
          const u = 0.2 + 0.6 * column / columns;
          const px = Math.floor(x + u * ax + v * bx);
          const py = Math.floor(y + u * ay + v * by);
          if (px >= 0 && px < width && py >= 0 && py < height) sample(px, py);
        }
      }
      continue;
    }

    const x0 = Math.max(0, Math.round((f.x + f.w * 0.2) * width));
    const x1 = Math.min(width - 1, Math.round((f.x + f.w * 0.8) * width));
    const y0 = Math.max(0, Math.round((f.y + f.h * 0.4) * height));
    const y1 = Math.min(height - 1, Math.round((f.y + f.h * 0.85) * height));
    const step = Math.max(1, Math.round(Math.sqrt(((x1 - x0) * (y1 - y0)) / 4000)));
    for (let y = y0; y <= y1; y += step) {
      for (let x = x0; x <= x1; x += step) {
        sample(x, y);
      }
    }
  }
  if (cbs.length < 30) return null;
  const median = (a) => a.slice().sort((p, q) => p - q)[a.length >> 1];
  const spread = (a, m) => median(a.map((v) => Math.abs(v - m))) * 1.4826;
  const cb = median(cbs), cr = median(crs);
  return {
    cb,
    cr,
    sigmaCb: Math.min(13, Math.max(SIGMA_CB, spread(cbs, cb) * 1.6)),
    sigmaCr: Math.min(13, Math.max(SIGMA_CR, spread(crs, cr) * 1.6)),
  };
}

/** What the mask needs to know about the whole photo: skin tone(s), dark limit, face reach per cell. */
function analyseSkin(imageData, faces) {
  const { width, height, data } = imageData;
  const lumLow = darkLimit(data, width, height);
  const faceTones = faces?.map((face) => toneFromFaces(imageData, [face], lumLow)) ?? [];
  const faceTone = faceTones.find(Boolean);
  const tone = faceTone ?? findSkinTone(data, width, height, lumLow);
  const lw = Math.ceil(width / SKIN_MASK_SCALE);
  const lh = Math.ceil(height / SKIN_MASK_SCALE);
  // Associate each grid cell with its closest portrait-oriented reach. This
  // keeps face comparisons at mask resolution rather than for every pixel.
  const local = faceTone ? new Array(lw * lh) : null;
  if (local) {
    const fallback = faceTones.some((value) => !value)
      ? findSkinTone(data, width, height, lumLow) : tone;
    const reaches = faces.map((face) => faceReach(face, width, height));
    const descriptors = reaches.map((reach, index) => ({ tone: faceTones[index] ?? fallback, reach }));
    for (let y = 0; y < lh; y++) {
      for (let x = 0; x < lw; x++) {
        const px = (x + 0.5) * SKIN_MASK_SCALE - 0.5;
        const py = (y + 0.5) * SKIN_MASK_SCALE - 0.5;
        let closest = Infinity, index = 0;
        for (let f = 0; f < reaches.length; f++) {
          const distance = reaches[f](px, py);
          if (distance < closest) { closest = distance; index = f; }
        }
        local[y * lw + x] = descriptors[index];
      }
    }
  }
  return { lumLow, tone, local, lw, lh, hasFaceTone: !!faceTone };
}

/** A pixel this far from the skin tone (e^-10) cannot change an 8-bit mask cell. */
const NEGLIGIBLE_EXPONENT = 10;

/** Averages the skin likelihood of each grid cell in x0..x1 × y0..y1 (inclusive) into `sum`. */
function averageCells({ data, width, height }, { lumLow, tone, local, lw }, sum, x0, y0, x1, y1) {
  const unit = data instanceof Uint16Array ? 257 : 1;
  for (let cy = y0; cy <= y1; cy++) {
    const top = cy * SKIN_MASK_SCALE, bottom = Math.min(height, top + SKIN_MASK_SCALE);
    for (let cx = x0; cx <= x1; cx++) {
      const left = cx * SKIN_MASK_SCALE, right = Math.min(width, left + SKIN_MASK_SCALE);
      const l = cy * lw + cx;
      const cell = local?.[l];
      const cellTone = cell?.tone ?? tone;
      const sigmaCb = cellTone.sigmaCb ?? SIGMA_CB, sigmaCr = cellTone.sigmaCr ?? SIGMA_CR;
      const kb = 1 / (2 * sigmaCb * sigmaCb), kr = 1 / (2 * sigmaCr * sigmaCr);
      let total = 0;
      for (let y = top; y < bottom; y++) {
        for (let x = left; x < right; x++) {
          const i = (y * width + x) * 4;
          if (data[i + 3] < 8 * unit) continue;
          // Same conversion as chroma(), inlined: this runs for every pixel of the photo.
          const r = data[i] / unit, g = data[i + 1] / unit, b = data[i + 2] / unit;
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          if (lum <= lumLow) continue;
          const k = Math.min(3, Math.max(1, 140 / Math.max(1, lum)));
          const dcb = 128 + (-0.168736 * r - 0.331264 * g + 0.5 * b) * k - cellTone.cb;
          const dcr = 128 + (0.5 * r - 0.418688 * g - 0.081312 * b) * k - cellTone.cr;
          const exponent = dcb * dcb * kb + dcr * dcr * kr;
          if (exponent > NEGLIGIBLE_EXPONENT) continue;
          const proximity = cell ? Math.min(1, Math.max(0.15, 1.5 - Math.sqrt(cell.reach(x, y)))) : 1;
          total += Math.exp(-exponent) * Math.min(1, (lum - lumLow) / 30) * proximity;
        }
      }
      sum[l] = total / ((bottom - top) * (right - left));
    }
  }
}

const toMaskValue = (v, trust) => Math.round(Math.min(1, v * 1.25) * trust * 255);

function buildSkin(imageData, faces) {
  const model = analyseSkin(imageData, faces);
  const { lw, lh } = model;
  const sum = new Float32Array(lw * lh);
  averageCells(imageData, model, sum, 0, 0, lw - 1, lh - 1);
  return finishSkin(model, sum);
}

/** Turns the averaged cells of a whole photo into its mask; `smooth` is `sum` blurred twice, if that is done already. */
function finishSkin(model, sum, smooth = boxBlurMap(boxBlurMap(sum, model.lw, model.lh, 1), model.lw, model.lh, 1)) {
  const { lw, lh, tone } = model;
  // Skin almost never fills the whole frame; when "skin" does, it is wood,
  // sand or a wall of that colour, so fade the mask out.
  let total = 0;
  for (let l = 0; l < smooth.length; l++) total += Math.min(1, smooth[l] * 1.25);
  const coverage = total / smooth.length;
  // A detected face proves there is a person (a close-up may be mostly skin).
  const trust = model.hasFaceTone ? 1 : Math.min(1, Math.max(0, (0.85 - coverage) / 0.25));
  const mask = new Uint8Array(lw * lh);
  for (let l = 0; l < mask.length; l++) mask[l] = toMaskValue(smooth[l], trust);
  return { skin: { mask, width: lw, height: lh, tone }, model, sum, trust };
}

/**
 * Builds the quarter-resolution skin map: { mask (Uint8Array), width, height, tone }.
 * With detected `faces` the tone comes from the faces themselves.
 */
export function computeSkinMask(imageData, faces = null) {
  return buildSkin(imageData, faces).skin;
}

/** The skin map after the pixels in `rect` changed, keeping the photo's tone and coverage. */
function patchSkin(imageData, { skin, model, sum, trust }, rect) {
  const { lw, lh } = model;
  const cell = (v, max) => Math.min(max, Math.max(0, Math.floor(v / SKIN_MASK_SCALE)));
  const x0 = cell(rect.x0, lw - 1), x1 = cell(rect.x1, lw - 1);
  const y0 = cell(rect.y0, lh - 1), y1 = cell(rect.y1, lh - 1);
  averageCells(imageData, model, sum, x0, y0, x1, y1);
  // Two 3×3 blurs spread a cell by 2, and read 2 further out.
  const bx0 = Math.max(0, x0 - 4), bx1 = Math.min(lw - 1, x1 + 4);
  const by0 = Math.max(0, y0 - 4), by1 = Math.min(lh - 1, y1 + 4);
  const bw = bx1 - bx0 + 1, bh = by1 - by0 + 1;
  const part = new Float32Array(bw * bh);
  for (let y = 0; y < bh; y++) part.set(sum.subarray((by0 + y) * lw + bx0, (by0 + y) * lw + bx1 + 1), y * bw);
  const smooth = boxBlurMap(boxBlurMap(part, bw, bh, 1), bw, bh, 1);
  const mask = skin.mask.slice();
  for (let y = Math.max(0, y0 - 2); y <= Math.min(lh - 1, y1 + 2); y++) {
    for (let x = Math.max(0, x0 - 2); x <= Math.min(lw - 1, x1 + 2); x++) {
      mask[y * lw + x] = toMaskValue(smooth[(y - by0) * bw + x - bx0], trust);
    }
  }
  return { ...skin, mask };
}

/** Bilinear lookup (0..1) at full-resolution pixel (x, y), matching GPU LINEAR filtering. */
export function sampleSkinMask(skin, x, y) {
  const { mask, width, height } = skin;
  const u = Math.min(width - 1, Math.max(0, (x + 0.5) / SKIN_MASK_SCALE - 0.5));
  const v = Math.min(height - 1, Math.max(0, (y + 0.5) / SKIN_MASK_SCALE - 0.5));
  const x0 = Math.floor(u), y0 = Math.floor(v);
  const x1 = Math.min(width - 1, x0 + 1), y1 = Math.min(height - 1, y0 + 1);
  const tx = u - x0, ty = v - y0;
  const a = mask[y0 * width + x0], b = mask[y0 * width + x1];
  const c = mask[y1 * width + x0], d = mask[y1 * width + x1];
  return ((a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty) / 255;
}

const cache = new WeakMap();

// --- Pixel revisions ---------------------------------------------------------
// Images are edited in place, so caches of anything derived from them (this
// mask, GPU textures) compare a revision. Edits that know which rectangle they
// touched ({ x0, y0, x1, y1 } in pixels, inclusive) let caches refresh only that.

const imageEdits = new WeakMap(); // image → { revision, rects: rects of the latest revisions }
const MAX_TRACKED_RECTS = 400;

export function unionRect(a, b) {
  if (!a || !b) return a ?? b;
  return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
}

/** Revision of pixels changed in place through an editor operation. */
export function getImageRevision(imageData) {
  return imageEdits.get(imageData)?.revision ?? 0;
}

/** Rectangle changed after `revision`, or null when unknown (treat everything as changed). */
export function getChangedRect(imageData, revision) {
  const edits = imageEdits.get(imageData);
  const count = (edits?.revision ?? 0) - revision;
  if (!edits || count <= 0 || count > edits.rects.length) return null;
  return edits.rects.slice(-count).reduce(unionRect, null);
}

// Images with a brush stroke in progress. Re-analysing a whole photo for every
// dab is far too slow, so a stroke only refreshes the mask where it painted.
// Its tone is then slightly out of date until `rebuildSkinMask` (in the
// background) or `settleSkinMask` (at once) analyses the whole photo again.
const liveStrokes = new WeakSet();

export function beginLiveStroke(imageData) {
  liveStrokes.add(imageData);
}

export function endLiveStroke(imageData) {
  liveStrokes.delete(imageData);
}

const isApproximate = (hit) => !!hit && (hit.patched || !!hit.dirty);

/** Makes the next mask exact, at the cost of a pause on big photos. True when the current one was not. */
export function settleSkinMask(imageData) {
  const approximate = isApproximate(cache.get(imageData));
  if (approximate) cache.delete(imageData);
  return approximate;
}

const SLICE_MS = 6;

/** Builds a mask in short slices so the page stays responsive; null if `current()` turns false meanwhile. */
async function buildSkinSlowly(imageData, faces, current) {
  const pause = () => new Promise((resolve) => setTimeout(resolve, 0));
  await pause();
  if (!current()) return null;
  const model = analyseSkin(imageData, faces);
  const { lw, lh } = model;
  const sum = new Float32Array(lw * lh);
  let sliceStart = performance.now();
  for (let y = 0; y < lh; y++) {
    averageCells(imageData, model, sum, 0, y, lw - 1, y);
    if (performance.now() - sliceStart < SLICE_MS) continue;
    await pause();
    if (!current()) return null;
    sliceStart = performance.now();
  }
  // The two blurs of a big photo take 50 ms or more each: not in one go.
  let smooth = boxBlurMap(sum, lw, lh, 1);
  await pause();
  if (!current()) return null;
  smooth = boxBlurMap(smooth, lw, lh, 1);
  await pause();
  if (!current()) return null;
  return finishSkin(model, sum, smooth);
}

/**
 * Makes the mask exact in the background. Resolves to true when there is a new
 * mask to show; gives up if the photo is edited meanwhile.
 */
export async function rebuildSkinMask(imageData) {
  const hit = cache.get(imageData);
  if (!isApproximate(hit)) return false;
  const revision = getImageRevision(imageData);
  const built = await buildSkinSlowly(imageData, hit.faces, () => cache.get(imageData) === hit && getImageRevision(imageData) === revision);
  if (!built) return false;
  cache.set(imageData, { ...hit, built, dirty: null, patched: false });
  return true;
}

const preparing = new WeakMap(); // image → { layout, revision, done }: the latest mask asked for

/** Gets the mask ready in the background, so that its first use does not have to wait for it. */
export function prepareSkinMask(imageData, faces = null) {
  const layout = JSON.stringify(faceLayout(faces));
  const revision = getImageRevision(imageData);
  if (cache.get(imageData)?.layout === layout || liveStrokes.has(imageData)) return Promise.resolve();
  const running = preparing.get(imageData);
  if (running?.layout === layout && running.revision === revision) return running.done;
  // A newer request (the faces have been found) replaces this one, never the other
  // way round: a mask finished for the old faces must not throw away the new one.
  const job = { layout, revision };
  const current = () => preparing.get(imageData) === job && getImageRevision(imageData) === revision
    && cache.get(imageData)?.layout !== layout;
  preparing.set(imageData, job);
  job.done = buildSkinSlowly(imageData, faces, current).then((built) => {
    if (built && current()) cache.set(imageData, { layout, faces, built, dirty: null, patched: false });
    if (preparing.get(imageData) === job) preparing.delete(imageData);
  });
  return job.done;
}

/** Whether the mask can be had without analysing the whole photo. */
export function isSkinMaskReady(imageData, faces = null) {
  return cache.get(imageData)?.layout === JSON.stringify(faceLayout(faces)) || liveStrokes.has(imageData);
}

/** Reuses the mask of `from` for `to`, a copy of the same pixels. */
export function copySkinMask(from, to) {
  const hit = cache.get(from);
  // `sum` is updated in place by brush strokes; everything else is replaced.
  if (hit) cache.set(to, { ...hit, built: { ...hit.built, sum: hit.built.sum.slice() } });
}

/** Drop the cached mask after mutating an image's pixels in place (only inside `rect`, when known). */
export function invalidateSkinMask(imageData, rect = null) {
  const edits = imageEdits.get(imageData) ?? { revision: 0, rects: [] };
  edits.revision++;
  if (!rect) edits.rects.length = 0;
  else {
    edits.rects.push(rect);
    if (edits.rects.length > MAX_TRACKED_RECTS) edits.rects.splice(0, edits.rects.length - MAX_TRACKED_RECTS);
  }
  imageEdits.set(imageData, edits);

  const hit = cache.get(imageData);
  if (hit && rect && liveStrokes.has(imageData)) hit.dirty = unionRect(hit.dirty, rect);
  else cache.delete(imageData);
}

/** Cached per image buffer and face layout; pixel edits must invalidate it. */
export function getSkinMask(imageData, faces = null) {
  const layout = JSON.stringify(faceLayout(faces));
  const hit = cache.get(imageData);
  if (hit && hit.layout === layout) {
    if (hit.dirty) {
      hit.built.skin = patchSkin(imageData, hit.built, hit.dirty);
      hit.dirty = null;
      hit.patched = true;
    }
    return hit.built.skin;
  }
  const built = buildSkin(imageData, faces);
  cache.set(imageData, { layout, faces, built, dirty: null, patched: false });
  return built.skin;
}

// --- Manual skin region ------------------------------------------------------
// A per-photo override painted with the "Thêm vùng da" / "Bớt vùng da" brushes,
// stored on the skin mask grid (1/4 resolution). 128 = automatic, 255 = always
// skin, 0 = never skin; values in between blend toward those ends.

export const SKIN_OVERRIDE_NEUTRAL = 128;

const overrideRevisions = new WeakMap();

export function getOverrideRevision(override) {
  return (override && overrideRevisions.get(override)) ?? 0;
}

/** Must be called after changing an override's data in place. */
export function touchSkinOverride(override) {
  overrideRevisions.set(override, getOverrideRevision(override) + 1);
}

/** Empty override (all automatic) for an image of width × height pixels. */
export function createSkinOverride(width, height) {
  const w = Math.ceil(width / SKIN_MASK_SCALE);
  const h = Math.ceil(height / SKIN_MASK_SCALE);
  return { width: w, height: h, data: new Uint8ClampedArray(w * h).fill(SKIN_OVERRIDE_NEUTRAL) };
}

export function isSkinOverrideEmpty(override) {
  return !override || override.data.every((v) => v === SKIN_OVERRIDE_NEUTRAL);
}

/**
 * Paints the override with a soft round brush centred at image pixel (cx, cy).
 * mode: 'add' (mark as skin) or 'remove' (mark as not skin).
 */
export function paintSkinOverride(override, cx, cy, radius, strength, mode) {
  const { width, height, data } = override;
  const gx = cx / SKIN_MASK_SCALE - 0.5;
  const gy = cy / SKIN_MASK_SCALE - 0.5;
  const r = Math.max(1, radius / SKIN_MASK_SCALE);
  const target = mode === 'add' ? 255 : 0;
  touchSkinOverride(override);
  for (let y = Math.max(0, Math.floor(gy - r)); y <= Math.min(height - 1, Math.ceil(gy + r)); y++) {
    for (let x = Math.max(0, Math.floor(gx - r)); x <= Math.min(width - 1, Math.ceil(gx + r)); x++) {
      const d2 = ((x - gx) ** 2 + (y - gy) ** 2) / (r * r);
      if (d2 >= 1) continue;
      const falloff = (1 - d2) ** 1.5 * Math.min(1, strength);
      const i = y * width + x;
      data[i] = Math.round(data[i] + (target - data[i]) * falloff);
    }
  }
}

/** Override value (0..255) at a grid cell of a mask that has a different size. */
function overrideAt(override, x, y, w, h) {
  const ox = Math.min(override.width - 1, Math.floor(((x + 0.5) * override.width) / w));
  const oy = Math.min(override.height - 1, Math.floor(((y + 0.5) * override.height) / h));
  return override.data[oy * override.width + ox];
}

/**
 * Combines the automatic mask with the painted override. Also handles an
 * override painted on the working copy being applied at full export size.
 */
export function applySkinOverride(skin, override) {
  if (isSkinOverrideEmpty(override)) return skin;
  const { width, height } = skin;
  const sameGrid = override.width === width && override.height === height;
  const mask = new Uint8Array(skin.mask.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const auto = skin.mask[i];
      const painted = sameGrid ? override.data[i] : overrideAt(override, x, y, width, height);
      if (painted === SKIN_OVERRIDE_NEUTRAL) {
        mask[i] = auto;
        continue;
      }
      const o = (painted - SKIN_OVERRIDE_NEUTRAL) / 127;
      mask[i] = Math.round(o >= 0 ? auto + (255 - auto) * Math.min(1, o) : auto * (1 + Math.max(-1, o)));
    }
  }
  return { ...skin, mask };
}

const effectiveCache = new WeakMap(); // automatic mask → { override, revision, skin }

/**
 * Skin mask of the photo with the user's painted corrections applied. The same
 * object is returned until something changes, so callers can cache on it.
 */
export function getEffectiveSkinMask(imageData, override, faces = null) {
  const auto = getSkinMask(imageData, faces);
  if (!override) return auto;
  const revision = getOverrideRevision(override);
  const hit = effectiveCache.get(auto);
  if (hit && hit.override === override && hit.revision === revision) return hit.skin;
  const skin = applySkinOverride(auto, override);
  effectiveCache.set(auto, { override, revision, skin });
  return skin;
}

export function cloneSkinOverride(override) {
  return override ? { ...override, data: new Uint8ClampedArray(override.data) } : null;
}
