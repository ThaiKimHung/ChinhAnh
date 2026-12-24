// Fine detail for the pixels that an edit moved.
//
// Liquify, clone stamp and cut & paste move pixels around on the working copy
// (about 1600 px). Exporting at full size used to put that upscaled copy in place of
// the sharp photo, so every moved area came out 2-4 times softer. Here the movement is
// found again by comparing the working copy before and after the edit, and what the
// full-size photo holds beyond the working copy where each pixel came from is added to the
// upscaled edit. Pixels that stayed in place are left alone: the edit may have removed
// something too small to see on the working copy, and it must not come back.

const PAD = 48; // working pixels around an area that the movement may reach
const CELL = 16; // size of the squares that join strokes into one area
const MAX_BOX_PIXELS = 1_500_000; // an area bigger than this is left as it is
const MAX_BOXES = 12;
const MAX_FULL_PIXELS = 24_000_000; // full-size pixels of all areas together
const LEVELS = 3; // the coarsest level is 1/8 of the working copy
const WINDOW = 5; // half the width of the window that is matched
const FAR = 8; // a movement of more than this many working pixels is searched for in the whole photo
const FAR_MIN_CELLS = 12; // a smaller area is too ambiguous to find in the photo
const FAR_MIN_MATCH = 0.75; // how well a copy must correlate with the change
const MIN_COVER = 0.8; // share of the replaced pixels that a movement must explain
const MAX_LEFT = 0.7; // what it leaves unexplained, against what no movement leaves
const MAX_GROW = 2; // a liquify stretches the picture by less than this (change of movement per pixel)
const MAX_REACH = 0.08; // ...and moves it by less than this share of the picture

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

export function smoothstep(a, b, v) {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Mean of each 2×2 square of a plane. */
function shrink(src, w, h) {
  const nw = (w + 1) >> 1;
  const nh = (h + 1) >> 1;
  const out = new Float32Array(nw * nh);
  for (let y = 0; y < nh; y++) {
    const y0 = y * 2;
    const y1 = Math.min(h - 1, y0 + 1);
    for (let x = 0; x < nw; x++) {
      const x0 = x * 2;
      const x1 = Math.min(w - 1, x0 + 1);
      out[y * nw + x] = (src[y0 * w + x0] + src[y0 * w + x1] + src[y1 * w + x0] + src[y1 * w + x1]) / 4;
    }
  }
  return out;
}

/** Mean over a (2r+1)² window (at the edges: the part inside). `src` and `dst` may be the same. */
export function boxBlur(src, dst, tmp, w, h, r) {
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let x = 0; x < Math.min(w, r); x++) sum += src[row + x];
    for (let x = 0; x < w; x++) {
      if (x + r < w) sum += src[row + x + r];
      if (x - r - 1 >= 0) sum -= src[row + x - r - 1];
      tmp[row + x] = sum / (Math.min(w - 1, x + r) - Math.max(0, x - r) + 1);
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = 0; y < Math.min(h, r); y++) sum += tmp[y * w + x];
    for (let y = 0; y < h; y++) {
      if (y + r < h) sum += tmp[(y + r) * w + x];
      if (y - r - 1 >= 0) sum -= tmp[(y - r - 1) * w + x];
      dst[y * w + x] = sum / (Math.min(h - 1, y + r) - Math.max(0, y - r) + 1);
    }
  }
}

const blurred = (src, w, h, r) => {
  const out = new Float32Array(src.length);
  boxBlur(src, out, new Float32Array(src.length), w, h, r);
  return out;
};

/** The brightness of the box (x0, y0, w, h) of a picture, read from where it is moved by (shiftX, shiftY). */
function lumaPlane({ data, width, height }, x0, y0, w, h, shiftX = 0, shiftY = 0) {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const sy = clamp(y0 + y + shiftY, 0, height - 1);
    for (let x = 0; x < w; x++) {
      const i = (sy * width + clamp(x0 + x + shiftX, 0, width - 1)) * 4;
      out[y * w + x] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    }
  }
  return out;
}

/** Bilinear value of `plane` at (x, y). */
function sample(plane, w, h, x, y) {
  const bx = clamp(x, 0, w - 1);
  const by = clamp(y, 0, h - 1);
  const x0 = Math.floor(bx);
  const y0 = Math.floor(by);
  const x1 = Math.min(w - 1, x0 + 1);
  const y1 = Math.min(h - 1, y0 + 1);
  const tx = bx - x0;
  const ty = by - y0;
  const top = plane[y0 * w + x0] + (plane[y0 * w + x1] - plane[y0 * w + x0]) * tx;
  const bottom = plane[y1 * w + x0] + (plane[y1 * w + x1] - plane[y1 * w + x0]) * tx;
  return top + (bottom - top) * ty;
}

/** Bilinear value of channel `c` of a picture at (x, y). */
function sampleChannel({ data, width, height }, x, y, c) {
  const bx = clamp(x, 0, width - 1);
  const by = clamp(y, 0, height - 1);
  const x0 = Math.floor(bx);
  const y0 = Math.floor(by);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const tx = bx - x0;
  const top = data[(y0 * width + x0) * 4 + c] * (1 - tx) + data[(y0 * width + x1) * 4 + c] * tx;
  const bottom = data[(y1 * width + x0) * 4 + c] * (1 - tx) + data[(y1 * width + x1) * 4 + c] * tx;
  return top + (bottom - top) * (by - y0);
}

/** The bounding boxes of the places `mask` touches; touches that are close to each other make one. */
function areas(mask, width, height) {
  const cw = Math.ceil(width / CELL);
  const ch = Math.ceil(height / CELL);
  const touched = new Uint8Array(cw * ch);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const cellRow = Math.floor(y / CELL) * cw;
    for (let x = 0; x < width; x++) if (mask[row + x] > 0) touched[cellRow + Math.floor(x / CELL)] = 1;
  }
  const near = new Uint8Array(cw * ch); // touched squares and the ones beside them
  for (let c = 0; c < touched.length; c++) {
    if (!touched[c]) continue;
    const cx = c % cw;
    const cy = (c - cx) / cw;
    for (let y = Math.max(0, cy - 1); y <= Math.min(ch - 1, cy + 1); y++) {
      for (let x = Math.max(0, cx - 1); x <= Math.min(cw - 1, cx + 1); x++) near[y * cw + x] = 1;
    }
  }
  const seen = new Uint8Array(cw * ch);
  const boxes = [];
  for (let start = 0; start < near.length; start++) {
    if (!near[start] || seen[start]) continue;
    const box = { x0: width, y0: height, x1: 0, y1: 0, cells: 0 };
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const c = stack.pop();
      const cx = c % cw;
      const cy = (c - cx) / cw;
      if (touched[c]) {
        box.x0 = Math.min(box.x0, cx * CELL);
        box.y0 = Math.min(box.y0, cy * CELL);
        box.x1 = Math.max(box.x1, Math.min(width, (cx + 1) * CELL));
        box.y1 = Math.max(box.y1, Math.min(height, (cy + 1) * CELL));
        box.cells++;
      }
      for (let y = Math.max(0, cy - 1); y <= Math.min(ch - 1, cy + 1); y++) {
        for (let x = Math.max(0, cx - 1); x <= Math.min(cw - 1, cx + 1); x++) {
          const n = y * cw + x;
          if (near[n] && !seen[n]) {
            seen[n] = 1;
            stack.push(n);
          }
        }
      }
    }
    boxes.push(box);
  }
  return boxes;
}

/**
 * Lucas-Kanade: refines the movement (dx, dy) that takes the pixels of `before` to those
 * of `after` (both high-pass, so that a change of tone does not count). Only pixels with a
 * `weight` have a say; null stands for all.
 */
function refine(before, after, w, h, dx, dy, weight, iterations) {
  const gx = new Float32Array(w * h);
  const gy = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      gx[y * w + x] = (before[y * w + Math.min(w - 1, x + 1)] - before[y * w + Math.max(0, x - 1)]) / 2;
      gy[y * w + x] = (before[Math.min(h - 1, y + 1) * w + x] - before[Math.max(0, y - 1) * w + x]) / 2;
    }
  }
  const sums = Array.from({ length: 5 }, () => new Float32Array(w * h));
  const means = Array.from({ length: 5 }, () => new Float32Array(w * h));
  const tmp = new Float32Array(w * h);
  const flat = 10; // keeps a window without detail from guessing
  for (let iteration = 0; iteration < iterations; iteration++) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = y * w + x;
        const v = weight ? weight[p] : 1;
        const sx = x + dx[p];
        const sy = y + dy[p];
        const ix = sample(gx, w, h, sx, sy);
        const iy = sample(gy, w, h, sx, sy);
        const t = after[p] - sample(before, w, h, sx, sy);
        sums[0][p] = ix * ix * v;
        sums[1][p] = ix * iy * v;
        sums[2][p] = iy * iy * v;
        sums[3][p] = ix * t * v;
        sums[4][p] = iy * t * v;
      }
    }
    for (let k = 0; k < 5; k++) boxBlur(sums[k], means[k], tmp, w, h, WINDOW);
    for (let p = 0; p < w * h; p++) {
      const a = means[0][p] + flat;
      const b = means[1][p];
      const c = means[2][p] + flat;
      const det = a * c - b * b;
      dx[p] += clamp((c * means[3][p] - b * means[4][p]) / det, -2, 2);
      dy[p] += clamp((a * means[4][p] - b * means[3][p]) / det, -2, 2);
    }
    boxBlur(dx, dx, tmp, w, h, 1);
    boxBlur(dy, dy, tmp, w, h, 1);
  }
}

/**
 * How the pixels of the box (x0, y0, w, h) were moved by the edit: pixel p of `edited` looks
 * like `original` at p + (dx, dy). `shift` is a movement known already (a far one), which is
 * only refined. `weight` limits which pixels count.
 */
function movement(original, edited, { x0, y0, w, h }, shift, weight) {
  const levels = [];
  let after = lumaPlane(edited, x0, y0, w, h);
  let before = lumaPlane(original, x0, y0, w, h, shift.x, shift.y);
  let weights = weight;
  let lw = w;
  let lh = h;
  for (let level = 0; level <= LEVELS; level++) {
    const highPass = (plane) => {
      const mean = blurred(plane, lw, lh, 4);
      return plane.map((value, p) => value - mean[p]);
    };
    levels.push({ w: lw, h: lh, before: highPass(before), after: highPass(after), weight: weights });
    if (level === LEVELS) break;
    after = shrink(after, lw, lh);
    before = shrink(before, lw, lh);
    if (weights) weights = shrink(weights, lw, lh);
    lw = (lw + 1) >> 1;
    lh = (lh + 1) >> 1;
  }
  let dx = new Float32Array(levels[LEVELS].w * levels[LEVELS].h);
  let dy = new Float32Array(dx.length);
  for (let level = LEVELS; level >= 0; level--) {
    const l = levels[level];
    if (level < LEVELS) {
      const up = levels[level + 1];
      const nx = new Float32Array(l.w * l.h);
      const ny = new Float32Array(nx.length);
      for (let y = 0; y < l.h; y++) {
        for (let x = 0; x < l.w; x++) {
          nx[y * l.w + x] = sample(dx, up.w, up.h, (x + 0.5) / 2 - 0.5, (y + 0.5) / 2 - 0.5) * 2;
          ny[y * l.w + x] = sample(dy, up.w, up.h, (x + 0.5) / 2 - 0.5, (y + 0.5) / 2 - 0.5) * 2;
        }
      }
      dx = nx;
      dy = ny;
    }
    refine(l.before, l.after, l.w, l.h, dx, dy, l.weight, level === 0 ? 6 : 8);
  }
  for (let p = 0; p < dx.length; p++) {
    dx[p] += shift.x;
    dy[p] += shift.y;
  }
  return { dx, dy };
}

/** The mean brightness of each size×size square of a picture. */
function coarse({ data, width, height }, size) {
  const w = Math.ceil(width / size);
  const h = Math.ceil(height / size);
  const sum = new Float64Array(w * h);
  const count = new Uint16Array(w * h);
  for (let y = 0; y < height; y++) {
    const row = Math.floor(y / size) * w;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      sum[row + Math.floor(x / size)] += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      count[row + Math.floor(x / size)]++;
    }
  }
  return { w, h, plane: Float32Array.from(sum, (s, i) => s / count[i]) };
}

/**
 * Where else in the photo the replaced pixels of `box` were copied from, if they were:
 * [x, y] in working pixels. A copy changes the photo by (copy - what was there) times a
 * soft factor, so what is looked for is the place where that difference correlates best
 * with the change.
 */
function farMovement(mask, { x0, y0, w, h }, width, height, scene) {
  const size = scene.size;
  const { w: sw, h: sh, plane: before } = scene.before;
  const after = scene.after.plane;
  const cells = [];
  for (let cy = Math.floor(y0 / size); cy < Math.min(sh, Math.ceil((y0 + h) / size)); cy++) {
    for (let cx = Math.floor(x0 / size); cx < Math.min(sw, Math.ceil((x0 + w) / size)); cx++) {
      let n = 0;
      for (let y = cy * size; y < Math.min(height, (cy + 1) * size); y++) {
        for (let x = cx * size; x < Math.min(width, (cx + 1) * size); x++) if (mask[y * width + x] > 0) n++;
      }
      if (n >= size * size / 2) cells.push(cy * sw + cx);
    }
  }
  if (cells.length < FAR_MIN_CELLS) return null;
  const step = Math.ceil(cells.length / 300); // a few hundred squares tell as much as all
  const used = cells.filter((_, k) => k % step === 0);
  const change = used.map((c) => after[c] - before[c]);
  const meanChange = change.reduce((s, v) => s + v, 0) / used.length;
  const centred = change.map((v) => v - meanChange);
  const energy = centred.reduce((s, v) => s + v * v, 0);
  if (energy < used.length * 4) return null; // nothing changed that could be matched
  const columns = used.map((c) => c % sw);
  const rows = used.map((c) => Math.floor(c / sw));
  let best = { match: 0, x: 0, y: 0 };
  for (let ty = -Math.min(...rows); ty <= sh - 1 - Math.max(...rows); ty++) {
    for (let tx = -Math.min(...columns); tx <= sw - 1 - Math.max(...columns); tx++) {
      if (Math.hypot(tx, ty) * size <= FAR) continue;
      let sum = 0;
      let sumSquares = 0;
      let cross = 0;
      for (let k = 0; k < used.length; k++) {
        const c = used[k];
        const d = before[c + ty * sw + tx] - before[c];
        sum += d;
        sumSquares += d * d;
        cross += centred[k] * d;
      }
      const variance = sumSquares - sum * sum / used.length;
      const match = variance > used.length * 4 ? cross / Math.sqrt(variance * energy) : 0;
      if (match > best.match) best = { match, x: tx, y: ty };
    }
  }
  return best.match >= FAR_MIN_MATCH ? { x: best.x * size, y: best.y * size, match: best.match } : null;
}

// Catmull-Rom weights of the four pixels around a position, `t` being the part past the second.
export function cubic(t, out) {
  out[0] = ((-0.5 * t + 1) * t - 0.5) * t;
  out[1] = (1.5 * t - 2.5) * t * t + 1;
  out[2] = ((-1.5 * t + 2) * t + 0.5) * t;
  out[3] = (0.5 * t - 0.5) * t * t;
}

/**
 * A copy made by the brush or the paste moves whole working pixels: the one movement, within
 * `reach` pixels of `near`, that explains the replaced pixels best (a change of tone does not count).
 */
function wholePixels(original, edited, { x0, y0, w, h }, inside, near, reach) {
  const spots = [];
  for (let p = 0; p < inside.length; p++) if (inside[p]) spots.push(p);
  const now = spots.map((p) => {
    const i = ((y0 + Math.floor(p / w)) * edited.width + x0 + (p % w)) * 4;
    return 0.299 * edited.data[i] + 0.587 * edited.data[i + 1] + 0.114 * edited.data[i + 2];
  });
  const { data, width, height } = original;
  const left = new Float32Array(spots.length);
  let best = { cost: Infinity, x: 0, y: 0 };
  for (let j = -reach; j <= reach; j++) {
    for (let i = -reach; i <= reach; i++) {
      const tx = Math.round(near.x) + i;
      const ty = Math.round(near.y) + j;
      let mean = 0;
      for (let k = 0; k < spots.length; k++) {
        const x = clamp(x0 + (spots[k] % w) + tx, 0, width - 1);
        const y = clamp(y0 + Math.floor(spots[k] / w) + ty, 0, height - 1);
        const o = (y * width + x) * 4;
        left[k] = now[k] - (0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2]);
        mean += left[k];
      }
      mean /= spots.length;
      let cost = 0;
      for (let k = 0; k < spots.length; k++) cost += Math.abs(left[k] - mean);
      if (cost < best.cost) best = { cost, x: tx, y: ty };
    }
  }
  return { dx: new Float32Array(w * h).fill(best.x), dy: new Float32Array(w * h).fill(best.y) };
}

/**
 * The share of each pixel of an edit that was copied from `field`'s source (the rest stayed
 * as it was): the edit changes the photo by share × (source - what was there).
 */
function copiedShare(original, edited, { x0, y0, w, h }, { dx, dy }) {
  const change = new Float32Array(w * h);
  const offered = new Float32Array(w * h);
  const here = lumaPlane(original, x0, y0, w, h);
  const now = lumaPlane(edited, x0, y0, w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const source = 0.299 * sampleChannel(original, x0 + x + dx[p], y0 + y + dy[p], 0)
        + 0.587 * sampleChannel(original, x0 + x + dx[p], y0 + y + dy[p], 1)
        + 0.114 * sampleChannel(original, x0 + x + dx[p], y0 + y + dy[p], 2);
      offered[p] = source - here[p];
      change[p] = now[p] - here[p];
    }
  }
  // Without the local mean, so that a change of tone does not count.
  const lowChange = blurred(change, w, h, 4);
  const lowOffered = blurred(offered, w, h, 4);
  const product = change.map((v, p) => (v - lowChange[p]) * (offered[p] - lowOffered[p]));
  const square = offered.map((v, p) => (v - lowOffered[p]) ** 2);
  const num = blurred(product, w, h, 2);
  const den = blurred(square, w, h, 2);
  return blurred(num.map((v, p) => clamp(v / (den[p] + 4), 0, 1)), w, h, 1);
}

/** How much the movement stretches the picture (p95 of the change of the field per pixel) and how far it reaches (p95), over the replaced pixels. */
function stretch(dx, dy, w, h, mask, { x0, y0 }, width) {
  const grow = [];
  const reach = [];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      if (!(mask[(y0 + y) * width + x0 + x] > 0)) continue;
      const p = y * w + x;
      const a = (dx[p + 1] - dx[p - 1]) / 2;
      const b = (dx[p + w] - dx[p - w]) / 2;
      const c = (dy[p + 1] - dy[p - 1]) / 2;
      const d = (dy[p + w] - dy[p - w]) / 2;
      grow.push(Math.hypot(a, b, c, d));
      reach.push(Math.hypot(dx[p], dy[p]));
    }
  }
  const at = (list, q) => (list.length ? list.sort((m, n) => m - n)[Math.floor((list.length - 1) * q)] : 0);
  return { grow: at(grow, 0.95), reach: at(reach, 0.95) };
}

/**
 * How far the movement `field` can be trusted, pixel by pixel of `box` (the fine part of what it
 * leaves unexplained is small). Null when it is not the movement that was made.
 */
function trustIn(original, edited, mask, box, { dx, dy }, share) {
  const { x0, y0, w, h } = box;
  const e = edited.data;

  // What the movement does not explain, per channel; its fine part tells how far to trust it.
  const rest = [0, 1, 2].map((c) => {
    const plane = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = y * w + x;
        const moved = sampleChannel(original, x0 + x + dx[p], y0 + y + dy[p], c);
        const kept = share ? share[p] * moved + (1 - share[p]) * original.data[((y0 + y) * original.width + x0 + x) * 4 + c] : moved;
        plane[p] = e[((y0 + y) * edited.width + x0 + x) * 4 + c] - kept;
      }
    }
    return plane;
  });
  const worst = new Float32Array(w * h);
  rest.forEach((plane) => {
    const low = blurred(plane, w, h, 3);
    for (let p = 0; p < worst.length; p++) worst[p] = Math.max(worst[p], Math.abs(plane[p] - low[p]));
  });
  const worstSmooth = blurred(worst, w, h, 2);
  const trust = worstSmooth.map((v) => 1 - smoothstep(5, 15, v));
  // Is it the movement that was made? It must explain nearly all that the edit replaced, and
  // clearly better than no movement at all (a photo of fine mesh or noise is matched by chance
  // by any field), and a liquify neither stretches the picture much nor moves it far.
  let covered = 0;
  let replaced = 0;
  const left = new Float32Array(w * h); // the fine part of the change that no movement explains
  [0, 1, 2].forEach((c) => {
    const plane = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = ((y0 + y) * edited.width + x0 + x) * 4 + c;
        plane[y * w + x] = e[i] - original.data[i];
      }
    }
    const low = blurred(plane, w, h, 3);
    for (let p = 0; p < left.length; p++) left[p] = Math.max(left[p], Math.abs(plane[p] - low[p]));
  });
  const leftSmooth = blurred(left, w, h, 2);
  let unexplained = 0;
  let unchanged = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!(mask[(y0 + y) * edited.width + x0 + x] > 0)) continue;
      covered += trust[y * w + x];
      unexplained += worstSmooth[y * w + x];
      unchanged += leftSmooth[y * w + x];
      replaced++;
    }
  }
  if (!replaced || covered / replaced < MIN_COVER || unexplained > unchanged * MAX_LEFT) return null;
  if (!share) {
    const { grow, reach } = stretch(dx, dy, w, h, mask, box, edited.width);
    if (grow > MAX_GROW || reach > MAX_REACH * Math.max(edited.width, edited.height)) return null;
  }
  return trust;
}

/**
 * Where the pixel at (u, v) of a move's box (working pixels) came from: fills `out` with that
 * place on the working copy (x, y), the share of it that was copied and how far to trust it.
 * False when that is not known. A move `sameSize` as the photo hides nothing from the working copy.
 */
export function sourceOf({ x0, y0, w, h, dx, dy, share, trust, sameSize }, original, edited, u, v, out) {
  const mx = sample(dx, w, h, u, v);
  const my = sample(dy, w, h, u, v);
  out.share = share ? sample(share, w, h, u, v) : 1;
  out.trust = sample(trust, w, h, u, v);
  if (!sameSize) {
    // A pixel that stayed in place may have lost something too small to see on the working copy
    // (a wire, a blemish): only what moved gets its detail back.
    // A pixel that a copy left alone must really be as it was (a thin thing may have been removed).
    let kept = 1;
    if (share) {
      let changed = 0;
      for (let c = 0; c < 3; c++) {
        changed = Math.max(changed, Math.abs(sampleChannel(edited, u + x0, v + y0, c) - sampleChannel(original, u + x0, v + y0, c)));
      }
      kept = 1 - smoothstep(0.75, 0.95, 1 - out.share) * smoothstep(3, 8, changed);
    }
    out.trust = out.trust * smoothstep(0.3, 0.8, Math.hypot(mx, my)) * kept;
  }
  out.x = u + x0 + mx;
  out.y = v + y0 + my;
  return out.x >= 0 && out.y >= 0 && out.x <= edited.width - 1 && out.y <= edited.height - 1;
}

/**
 * What to add to the upscaled edit, pixel by pixel of the full-size box around `move`: what the
 * full-size photo has beyond the working copy where the pixels came from, times how far the
 * movement can be trusted. Int16, three channels per pixel. Null when nothing could be matched.
 */
function boxDetail(full, original, edited, mask, move) {
  const { x0, y0, w, h } = move;
  const sx = full.width / edited.width;
  const sy = full.height / edited.height;
  const fx0 = Math.max(0, Math.floor(x0 * sx));
  const fy0 = Math.max(0, Math.floor(y0 * sy));
  const fx1 = Math.min(full.width, Math.ceil((x0 + w) * sx));
  const fy1 = Math.min(full.height, Math.ceil((y0 + h) * sy));

  const out = new Int16Array((fx1 - fx0) * (fy1 - fy0) * 3);
  const f = full.data;
  const wx = new Float32Array(4);
  const wy = new Float32Array(4);
  const from = {};
  let any = false;
  for (let Y = fy0; Y < fy1; Y++) {
    const v = (Y + 0.5) / sy - 0.5 - y0; // in the box, working pixels
    for (let X = fx0; X < fx1; X++) {
      const u = (X + 0.5) / sx - 0.5 - x0;
      if (!(mask[clamp(Math.round(v + y0), 0, edited.height - 1) * edited.width + clamp(Math.round(u + x0), 0, edited.width - 1)] > 0)) continue;
      if (!sourceOf(move, original, edited, u, v, from) || from.trust <= 0.01) continue;
      // where the pixel came from, in working and in full-size pixels
      const { x: wxs, y: wys, share: a, trust: g } = from;
      const qx = (wxs + 0.5) * sx - 0.5;
      const qy = (wys + 0.5) * sy - 0.5;
      const ix = Math.floor(qx);
      const iy = Math.floor(qy);
      cubic(qx - ix, wx);
      cubic(qy - iy, wy);
      const base = ((Y - fy0) * (fx1 - fx0) + (X - fx0)) * 3;
      for (let c = 0; c < 3; c++) {
        let sharp = 0;
        for (let j = 0; j < 4; j++) {
          const row = clamp(iy - 1 + j, 0, full.height - 1) * full.width;
          for (let i = 0; i < 4; i++) sharp += f[(row + clamp(ix - 1 + i, 0, full.width - 1)) * 4 + c] * wx[i] * wy[j];
        }
        // what the full-size photo has beyond the working copy, where the pixel came from
        let beyond = sharp - sampleChannel(original, wxs, wys, c);
        if (a < 1) beyond = a * beyond + (1 - a) * (f[(Y * full.width + X) * 4 + c] - sampleChannel(original, u + x0, v + y0, c));
        out[base + c] = Math.round(g * beyond);
      }
      any = true;
    }
  }
  return any ? { x0: fx0, y0: fy0, x1: fx1, y1: fy1, data: out } : null;
}

/**
 * How the pixels under `mask` (working size, above 0 where an edit replaced the pixels) were
 * moved, for a photo of `full` size: `accept` gets the movement of each area (see `sourceOf`), and
 * what it returns is listed. When that is null, another movement is tried.
 */
export function matchMoves(full, original, edited, mask, accept) {
  const { width, height } = edited;
  const sameSize = full.width === width && full.height === height;
  const results = [];
  let fullPixels = 0;
  let scene = null;
  const size = Math.max(4, Math.round(Math.max(width, height) / 400)); // squares for the far search
  const found = areas(mask, width, height)
    .sort((a, b) => b.cells - a.cells)
    .slice(0, MAX_BOXES);
  for (const area of found) {
    const x0 = Math.max(0, area.x0 - PAD);
    const y0 = Math.max(0, area.y0 - PAD);
    const box = { x0, y0, w: Math.min(width, area.x1 + PAD) - x0, h: Math.min(height, area.y1 + PAD) - y0 };
    const fullSize = box.w * box.h * (full.width / width) * (full.height / height);
    if (box.w * box.h > MAX_BOX_PIXELS || fullPixels + fullSize > MAX_FULL_PIXELS) continue;
    fullPixels += fullSize;

    scene ??= { size, before: coarse(original, size), after: coarse(edited, size) };
    // The replaced pixels. Either they were all copied from far away (clone stamp, cut & paste),
    // or each was moved a little (liquify); the first model that explains the edit is used.
    const inside = new Float32Array(box.w * box.h);
    for (let y = 0; y < box.h; y++) {
      for (let x = 0; x < box.w; x++) inside[y * box.w + x] = mask[(y0 + y) * width + x0 + x] > 0 ? 1 : 0;
    }
    const tried = (field, share) => {
      const trust = trustIn(original, edited, mask, box, field, share);
      return trust && accept({ ...box, ...field, share, trust, sameSize });
    };
    let result = null;
    const far = farMovement(mask, box, width, height, scene);
    if (far) {
      const copy = wholePixels(original, edited, box, inside, far, Math.ceil(size / 2) + 1);
      result = tried(copy, copiedShare(original, edited, box, copy));
    }
    result ??= tried(movement(original, edited, box, { x: 0, y: 0 }, null), null);
    if (result) results.push(result);
  }
  return results;
}

/**
 * The sharp detail of the full-size photo `full` for the moved pixels under `mask`, as boxes
 * { x0, y0, x1, y1, data } of full-size pixels with three Int16 per pixel, to be added to the
 * upscaled edit. No box where nothing is known; those pixels stay the upscaled edit.
 */
export function movedDetail(full, original, edited, mask) {
  return matchMoves(full, original, edited, mask, (move) => boxDetail(full, original, edited, mask, move));
}
