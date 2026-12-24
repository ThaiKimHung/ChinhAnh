// Where moved pixels came from.
//
// Brushes work on an 8-bit copy of a 16-bit photo. Clone stamp, cut & paste and liquify only move
// pixels, so the PSD export can read them again from the 16-bit photo, if it knows the place.
//
// Three Int16 per working pixel: x and y of the offset to that place in the original, in eighths
// of a pixel, and two bytes: the share of the pixel that came from there, and the share that is
// no longer the original at this very place. The second is larger where the soft rims of several
// edits meet, as only the largest part is described. Content that was made up has the offset
// GENERATED. All zero is an untouched pixel.
// shortcut: offsets beyond 4095 px do not fit and count as generated, until working copies get that wide.
import { getTransformedSize, cropBounds } from './exportImage.js';
import { perspectiveMaps } from './perspective.js';

const UNIT = 8;
/** Neighbours whose offsets differ by at most this many units belong together (a mirrored copy: 2 px). */
const NEAR = 2 * UNIT;
const REACH = 32767;
const GENERATED = -32768;

export const createOriginMap = (pixels) => new Int16Array(pixels * 3);

/** Whether `map` is one for a picture of this size. */
export const isOriginMap = (map, { width, height }) => map instanceof Int16Array && map.length === width * height * 3;

const partOf = (map, p) => (map[p * 3 + 2] & 255) / 255;
/** The share of pixel `p` that was moved here. Smaller parts from elsewhere are taken to come along with the largest. */
export const movedShare = (map, p) => (map[p * 3] === GENERATED || !(map[p * 3 + 2] & 255) ? 0 : (map[p * 3 + 2] >> 8 & 255) / 255);
/** The share that is still the original at this place. */
export const keptShare = (map, p) => 1 - (map[p * 3 + 2] >> 8 & 255) / 255;

/** Whether pixels `p` and `q` were both left alone, both made up, or moved here together. */
export function sameOrigin(map, p, q) {
  return p === q || (!map[p * 3 + 2] === !map[q * 3 + 2] && Math.abs(map[p * 3] - map[q * 3]) <= NEAR && Math.abs(map[p * 3 + 1] - map[q * 3 + 1]) <= NEAR);
}

/** Whether nothing in a mask or map is set. */
export function isBlank(array) {
  const words = new Uint32Array(array.buffer, array.byteOffset, array.byteLength >> 2);
  for (let i = 0; i < words.length; i++) if (words[i]) return false;
  for (let i = words.length * 4 / array.BYTES_PER_ELEMENT; i < array.length; i++) if (array[i]) return false;
  return true;
}

// The parts that one pixel is mixed from: offsets with their shares, and what stayed in place.
// Kept outside the functions, which run for every pixel under a brush.
const partX = new Float64Array(8), partY = new Float64Array(8), partShare = new Float64Array(8);
let parts = 0;
let still = 0;

function begin() {
  parts = 0;
  still = 0;
}

function add(x, y, share, near) {
  if (share <= 0) return;
  for (let i = 0; i < parts; i++) {
    if (Math.abs(partX[i] - x) > near || Math.abs(partY[i] - y) > near) continue;
    const total = partShare[i] + share;
    partX[i] += (x - partX[i]) * share / total;
    partY[i] += (y - partY[i]) * share / total;
    partShare[i] = total;
    return;
  }
  partX[parts] = x;
  partY[parts] = y;
  partShare[parts++] = share;
}

/** Writes the mix: one origin has room, so of several the largest is kept. */
function store(map, p) {
  let best = -1;
  for (let i = 0; i < parts; i++) {
    if (Math.abs(partX[i]) < 0.5 && Math.abs(partY[i]) < 0.5) still += partShare[i];
    else if (best < 0 || partShare[i] > partShare[best]) best = i;
  }
  const share = best < 0 ? 0 : Math.round(Math.min(1, partShare[best]) * 255);
  const x = share ? Math.round(partX[best]) : 0, y = share ? Math.round(partY[best]) : 0;
  const fits = Math.max(Math.abs(x), Math.abs(y)) <= REACH;
  map[p * 3] = fits ? x : GENERATED;
  map[p * 3 + 1] = fits ? y : 0;
  map[p * 3 + 2] = share | (255 - Math.round(Math.min(1, still) * 255)) << 8;
}

/** Pixel `q` of `source` (a map as it was), `dx`, `dy` pixels away, covers pixel `p` with weight `share`. */
export function coverOrigin(map, p, source, q, dx, dy, share) {
  begin();
  const made = source[q * 3] === GENERATED;
  add(source[q * 3] + (made ? 0 : dx * UNIT), source[q * 3 + 1] + (made ? 0 : dy * UNIT), share * partOf(source, q), UNIT);
  add(dx * UNIT, dy * UNIT, share * keptShare(source, q), UNIT);
  add(map[p * 3], map[p * 3 + 1], (1 - share) * partOf(map, p), UNIT);
  still += (1 - share) * keptShare(map, p);
  store(map, p);
}

/** The pixels under `mask` were made up, or copied from the pixels outside of it that `sources` names. */
export function forgetOrigins(map, mask, width, sources = null) {
  for (let p = 0; p < mask.length; p++) {
    if (!mask[p]) continue;
    const q = sources?.[p] ?? -1;
    if (q >= 0) {
      coverOrigin(map, p, map, q, q % width - p % width, Math.floor(q / width) - Math.floor(p / width), 1);
      continue;
    }
    map[p * 3] = GENERATED;
    map[p * 3 + 1] = 0;
    map[p * 3 + 2] = 0xffff;
  }
}

/** The 'heal' and 'restore' dabs of `applySkinBrushStroke`, with its falloff. */
export function brushOrigins(map, width, height, cx, cy, radius, strength, mode) {
  const r = Math.max(4, Math.round(radius));
  for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(height - 1, Math.ceil(cy + r)); y++) {
    for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(width - 1, Math.ceil(cx + r)); x++) {
      const inside = 1 - ((x - cx) ** 2 + (y - cy) ** 2) / (r * r);
      if (inside <= 0) continue;
      const p = y * width + x;
      const share = mode === 'heal' ? inside ** 1.4 * Math.min(0.92, strength * 0.65) : inside * Math.min(1, strength);
      begin();
      add(map[p * 3], map[p * 3 + 1], (1 - share) * partOf(map, p), UNIT);
      still = (1 - share) * keptShare(map, p);
      if (mode === 'heal') add(GENERATED, 0, share, UNIT);
      else still += share;
      store(map, p);
    }
  }
}

/** Collects the parts of a bilinear sample at (x, y). */
function gather(map, width, height, x, y) {
  begin();
  const bx = Math.min(width - 1, Math.max(0, x)), by = Math.min(height - 1, Math.max(0, y));
  const x0 = Math.floor(bx), y0 = Math.floor(by);
  const tx = bx - x0, ty = by - y0;
  for (let k = 0; k < 4; k++) {
    const weight = (k & 1 ? tx : 1 - tx) * (k & 2 ? ty : 1 - ty);
    if (!weight) continue;
    const q = (y0 + (k >> 1)) * width + x0 + (k & 1);
    still += weight * keptShare(map, q);
    add(map[q * 3], map[q * 3 + 1], weight * partOf(map, q), NEAR);
  }
}

/** Pixel `q` of `out` is now a bilinear sample at (x + dx, y + dy) of the picture that `base` describes, or at its edge. */
export function warpOrigin(out, q, base, width, height, x, y, dx, dy) {
  dx = Math.min(width - 1, Math.max(0, x + dx)) - x;
  dy = Math.min(height - 1, Math.max(0, y + dy)) - y;
  gather(base, width, height, x + dx, y + dy);
  for (let i = 0; i < parts; i++) {
    if (partX[i] === GENERATED) continue;
    partX[i] += dx * UNIT;
    partY[i] += dy * UNIT;
  }
  const unmoved = still;
  still = 0;
  add(dx * UNIT, dy * UNIT, unmoved, UNIT);
  store(out, q);
}

/** The map of a photo that is cropped, turned or flipped. The original is as well, so offsets turn along. */
export function transformOrigins(map, size, operation) {
  const { width: w, height: h } = size;
  const { width, height } = getTransformedSize(size, [operation]);
  const out = createOriginMap(width * height);
  if (isBlank(map)) return out;
  if (operation.type === 'perspective') {
    const { source, target } = perspectiveMaps(operation, w, h, .5);
    for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p++) {
      const [u, v] = source(x, y);
      gather(map, w, h, u, v);
      for (let i = 0; i < parts; i++) {
        if (partX[i] === GENERATED) continue;
        const [tx, ty] = target(u + partX[i] / UNIT, v + partY[i] / UNIT);
        partX[i] = (tx - x) * UNIT;
        partY[i] = (ty - y) * UNIT;
      }
      store(out, p);
    }
    return out;
  }
  // The pixel (x, y) is read from (c x + s y, -s x + c y) plus a constant; a flip changes a sign.
  let c = 1, s = 0, flipX = 1, flipY = 1, left, top;
  if (operation.type === 'crop') ({ x: left, y: top } = cropBounds(size, operation.rect));
  else if (operation.type === 'flip') {
    if (operation.direction === 'h') flipX = -1;
    else flipY = -1;
    left = flipX < 0 ? w - 1 : 0;
    top = flipY < 0 ? h - 1 : 0;
  } else {
    const angle = (operation.type === 'rotate' ? operation.degrees : operation.angle) * Math.PI / 180;
    c = Math.cos(angle);
    s = Math.sin(angle);
    left = (w - 1 - (width - 1) * c - (height - 1) * s) / 2;
    top = (h - 1 + (width - 1) * s - (height - 1) * c) / 2;
  }
  // Whole pixels stay whole despite the rounding of sin and cos.
  const whole = (v) => (Math.abs(v - Math.round(v)) < 1e-6 ? Math.round(v) : v);
  for (let y = 0, p = 0; y < height; y++) {
    for (let x = 0; x < width; x++, p++) {
      gather(map, w, h, whole(left + flipX * c * x + s * y), whole(top - s * x + flipY * c * y));
      for (let i = 0; i < parts; i++) {
        const dx = partX[i], dy = partY[i];
        if (dx === GENERATED) continue;
        partX[i] = flipX * c * dx - s * dy;
        partY[i] = s * dx + flipY * c * dy;
      }
      store(out, p);
    }
  }
  return out;
}

/**
 * The offset (working pixels) around position (u, v) of a picture, in the group of its pixel `p`:
 * interpolated between the neighbours that were moved together with it.
 */
export function offsetAt(map, width, height, u, v, p, out) {
  const x0 = Math.min(width - 1, Math.max(0, Math.floor(u))), y0 = Math.min(height - 1, Math.max(0, Math.floor(v)));
  const tx = Math.min(1, Math.max(0, u - x0)), ty = Math.min(1, Math.max(0, v - y0));
  const x = map[p * 3], y = map[p * 3 + 1];
  let sumX = 0, sumY = 0, sum = 0;
  for (let k = 0; k < 4; k++) {
    const weight = (k & 1 ? tx : 1 - tx) * (k & 2 ? ty : 1 - ty);
    if (!weight) continue;
    const q = (Math.min(height - 1, y0 + (k >> 1)) * width + Math.min(width - 1, x0 + (k & 1))) * 3;
    if (!(map[q + 2] & 255) || Math.abs(map[q] - x) > NEAR || Math.abs(map[q + 1] - y) > NEAR) continue;
    sumX += map[q] * weight;
    sumY += map[q + 1] * weight;
    sum += weight;
  }
  out.x = (sum ? sumX / sum : x) / UNIT;
  out.y = (sum ? sumY / sum : y) / UNIT;
}
