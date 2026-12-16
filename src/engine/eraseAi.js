// Object removal with an AI model (LaMa): everything around the model itself.
// The model fills holes in a 512 × 512 picture; `fill` runs it.

export const MODEL_SIZE = 512;
const N = MODEL_SIZE * MODEL_SIZE;
const CELL = 16; // painted areas are told apart on a coarse grid
const JOIN = 2; // cells; areas closer than this are filled together
const MAX_AREAS = 8;
const CONTEXT = 1.8; // how much of the surroundings the model sees, relative to the hole
const SMOOTHING = 8; // rounds, at each size
const THIN = 3; // cells; nothing thicker than about twice this is a wire, a pole, a crack…
const SPAN = 600; // pixels of something thin that the model fills at a time, if MAX_PIECES allows
const MAX_PIECES = 4;
const THIN_CONTEXT = 1.15;
const SEAM = 8; // cells around a hole whose colour the fill has to match

/** Separate painted areas, as { x0, y0, x1, y1, owns(x, y) } (inclusive pixels), so each is filled at the best detail. */
export function maskAreas(mask, width, height) {
  const columns = Math.ceil(width / CELL), rows = Math.ceil(height / CELL);
  const painted = new Uint8Array(columns * rows);
  for (let p = 0; p < mask.length; p++) {
    if (mask[p]) painted[Math.floor(p / width / CELL) * columns + Math.floor((p % width) / CELL)] = 1;
  }
  const label = new Int32Array(columns * rows).fill(-1);
  let count = 0;
  for (let start = 0; start < painted.length; start++) {
    if (!painted[start] || label[start] >= 0) continue;
    const stack = [start];
    label[start] = count;
    while (stack.length) {
      const cell = stack.pop();
      const cx = cell % columns, cy = (cell - cx) / columns;
      for (let y = Math.max(0, cy - JOIN); y <= Math.min(rows - 1, cy + JOIN); y++) {
        for (let x = Math.max(0, cx - JOIN); x <= Math.min(columns - 1, cx + JOIN); x++) {
          const next = y * columns + x;
          if (!painted[next] || label[next] >= 0) continue;
          label[next] = count;
          stack.push(next);
        }
      }
    }
    count++;
  }
  if (count > MAX_AREAS) {
    label.forEach((v, cell) => { if (v > 0) label[cell] = 0; });
    count = 1;
  }
  const labelAt = (x, y) => label[Math.floor(y / CELL) * columns + Math.floor(x / CELL)];
  const areas = Array.from({ length: count }, (_, id) => ({
    x0: width, y0: height, x1: -1, y1: -1, owns: (x, y) => labelAt(x, y) === id,
  }));
  for (let p = 0; p < mask.length; p++) {
    if (!mask[p]) continue;
    const x = p % width, y = (p - x) / width;
    const area = areas[labelAt(x, y)];
    area.x0 = Math.min(area.x0, x);
    area.y0 = Math.min(area.y0, y);
    area.x1 = Math.max(area.x1, x);
    area.y1 = Math.max(area.y1, y);
  }
  return areas;
}

/** Whether everything painted in `area` is within `THIN` cells of something that is not. */
function isThin({ x0, y0, x1, y1, owns }, mask, width) {
  const columns = Math.floor((x1 - x0) / CELL) + 1, rows = Math.floor((y1 - y0) / CELL) + 1;
  let inside = new Uint8Array(columns * rows);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (mask[y * width + x] && owns(x, y)) inside[Math.floor((y - y0) / CELL) * columns + Math.floor((x - x0) / CELL)] = 1;
    }
  }
  for (let k = 0; k < THIN; k++) {
    inside = inside.map((v, cell) => {
      const x = cell % columns;
      return v && x > 0 && x < columns - 1 && inside[cell - 1] && inside[cell + 1] && inside[cell - columns] && inside[cell + columns] ? 1 : 0;
    });
  }
  return !inside.includes(1);
}

/**
 * Cuts up long thin areas. Shrunk to fit the model's picture as a whole, a wire across
 * the photo would be filled from a blurry thumbnail; its sides are all it has to see.
 */
export function splitThinAreas(areas, mask, width) {
  return areas.flatMap((area) => {
    const w = area.x1 - area.x0 + 1, h = area.y1 - area.y0 + 1;
    const pieces = Math.min(MAX_PIECES, Math.ceil(Math.max(w, h) / SPAN));
    if (pieces < 2 || !isThin(area, mask, width)) return [area];
    const across = w >= h;
    const from = across ? area.x0 : area.y0, length = Math.max(w, h);
    return Array.from({ length: pieces }, (_, k) => {
      const start = from + Math.round((length * k) / pieces), end = from + Math.round((length * (k + 1)) / pieces) - 1;
      const owns = (x, y) => area.owns(x, y) && (across ? x >= start && x <= end : y >= start && y <= end);
      const piece = { x0: width, y0: Infinity, x1: -1, y1: -1, owns };
      for (let y = across ? area.y0 : start; y <= (across ? area.y1 : end); y++) {
        for (let x = across ? start : area.x0; x <= (across ? end : area.x1); x++) {
          if (!mask[y * width + x] || !area.owns(x, y)) continue;
          piece.x0 = Math.min(piece.x0, x);
          piece.y0 = Math.min(piece.y0, y);
          piece.x1 = Math.max(piece.x1, x);
          piece.y1 = Math.max(piece.y1, y);
        }
      }
      return piece;
    }).filter((piece) => piece.x1 >= 0);
  });
}

/**
 * The square around `area` that the model sees, as { x, y, side }. It may stick out of
 * the photo, where it is filled with the mirrored photo: the model does badly at edges.
 */
export function squareAround({ x0, y0, x1, y1 }, width, height, context = CONTEXT) {
  const wanted = Math.max(MODEL_SIZE, Math.round(Math.max(x1 - x0 + 1, y1 - y0 + 1) * context));
  const side = Math.min(wanted, Math.ceil(Math.max(width, height) * 1.25));
  const out = side >> 3;
  const place = (middle, limit) => {
    const from = -out, to = limit - side + out;
    return to < from ? Math.round((limit - side) / 2) : Math.max(from, Math.min(to, Math.round(middle - side / 2)));
  };
  return { x: place((x0 + x1 + 1) / 2, width), y: place((y0 + y1 + 1) / 2, height), side };
}

/** Where position `p` is found in a mirrored strip that really spans `from` … `from + size - 1`. */
export function mirrored(p, from, size) {
  const k = (((p - from) % (2 * size)) + 2 * size) % (2 * size);
  return from + (k < size ? k : 2 * size - 1 - k);
}

/** Fills the cells of `size` × `size` × 3 `values` whose weight is 0 smoothly from the others, in place. */
export function spread(values, weights, size) {
  if (size < 2) return;
  const half = size >> 1;
  const smallValues = new Float32Array(half * half * 3);
  const smallWeights = new Float32Array(half * half);
  for (let y = 0; y < half * 2; y++) {
    for (let x = 0; x < half * 2; x++) {
      const p = y * size + x, s = (y >> 1) * half + (x >> 1);
      if (!weights[p]) continue;
      smallWeights[s] += weights[p];
      for (let c = 0; c < 3; c++) smallValues[s * 3 + c] += values[p * 3 + c] * weights[p];
    }
  }
  for (let s = 0; s < smallWeights.length; s++) {
    if (!smallWeights[s]) continue;
    for (let c = 0; c < 3; c++) smallValues[s * 3 + c] /= smallWeights[s];
    smallWeights[s] = Math.min(1, smallWeights[s]);
  }
  spread(smallValues, smallWeights, half);
  const limit = (v) => Math.max(0, Math.min(half - 1, v));
  for (let y = 0; y < size; y++) {
    const v = limit((y + 0.5) / 2 - 0.5), y0 = Math.floor(v), y1 = limit(y0 + 1), ty = v - y0;
    for (let x = 0; x < size; x++) {
      const p = y * size + x, keep = weights[p];
      if (keep >= 1) continue;
      const u = limit((x + 0.5) / 2 - 0.5), x0 = Math.floor(u), x1 = limit(x0 + 1), tx = u - x0;
      for (let c = 0; c < 3; c++) {
        const top = smallValues[(y0 * half + x0) * 3 + c] * (1 - tx) + smallValues[(y0 * half + x1) * 3 + c] * tx;
        const bottom = smallValues[(y1 * half + x0) * 3 + c] * (1 - tx) + smallValues[(y1 * half + x1) * 3 + c] * tx;
        values[p * 3 + c] = values[p * 3 + c] * keep + (top * (1 - ty) + bottom * ty) * (1 - keep);
      }
    }
  }
  for (let k = 0; k < SMOOTHING; k++) {
    for (let y = 0; y < size; y++) {
      const up = y ? -size : 0, down = y < size - 1 ? size : 0;
      for (let x = 0; x < size; x++) {
        const p = y * size + x;
        if (weights[p]) continue;
        const left = x ? -1 : 0, right = x < size - 1 ? 1 : 0;
        for (let c = 0; c < 3; c++) {
          values[p * 3 + c] = (values[(p + up) * 3 + c] + values[(p + down) * 3 + c]
            + values[(p + left) * 3 + c] + values[(p + right) * 3 + c]) / 4;
        }
      }
    }
  }
}

/** Cells that are not a hole but at most `reach` away from one. */
function besideHoles(hole, reach) {
  let near = hole;
  for (let k = 0; k < reach; k++) {
    const next = near.slice();
    for (let p = 0; p < N; p++) {
      if (!near[p]) continue;
      const x = p % MODEL_SIZE;
      if (x > 0) next[p - 1] = 1;
      if (x < MODEL_SIZE - 1) next[p + 1] = 1;
      if (p >= MODEL_SIZE) next[p - MODEL_SIZE] = 1;
      if (p < N - MODEL_SIZE) next[p + MODEL_SIZE] = 1;
    }
    near = next;
  }
  return near.map((v, p) => (v && !hole[p] ? 1 : 0));
}

/** The model's input for RGBA `pixels` (512 × 512) with holes. */
export function modelInput(pixels, hole) {
  const input = new Float32Array(4 * N);
  for (let p = 0; p < N; p++) {
    input[3 * N + p] = hole[p];
    if (hole[p]) continue;
    for (let c = 0; c < 3; c++) input[c * N + p] = pixels[p * 4 + c] / 255;
  }
  return input;
}

const STEP = 3; // cells
const PLAIN = 3; // levels that a plain surface may be uneven by
const EDGE = 7; // levels; any more is an edge
const MAX_EDGE_CELLS = 12;

/**
 * If the surroundings of the holes are plain (studio backdrop, sky), fills the holes
 * smoothly and returns true: the model would leave a faint smudge there.
 */
export function fillPlain(pixels, hole) {
  const beside = besideHoles(hole, SEAM);
  const uneven = new Uint32Array(256);
  let count = 0;
  for (let y = STEP; y < MODEL_SIZE - STEP; y++) {
    for (let x = STEP; x < MODEL_SIZE - STEP; x++) {
      const p = y * MODEL_SIZE + x;
      if (!beside[p]) continue;
      const around = [p - STEP, p + STEP, p - STEP * MODEL_SIZE, p + STEP * MODEL_SIZE];
      if (around.some((q) => hole[q])) continue;
      let most = 0;
      for (let c = 0; c < 3; c++) {
        const mean = around.reduce((sum, q) => sum + pixels[q * 4 + c], 0) / 4;
        most = Math.max(most, Math.abs(pixels[p * 4 + c] - mean));
      }
      uneven[Math.round(most)]++;
      count++;
    }
  }
  const above = (level) => uneven.subarray(level + 1).reduce((sum, n) => sum + n, 0);
  if (!count || above(PLAIN) > count * 0.05 || above(EDGE) > MAX_EDGE_CELLS) return false;
  const values = new Float32Array(N * 3);
  for (let p = 0; p < N; p++) if (beside[p]) for (let c = 0; c < 3; c++) values[p * 3 + c] = pixels[p * 4 + c];
  spread(values, Float32Array.from(beside), MODEL_SIZE);
  for (let p = 0; p < N; p++) if (hole[p]) for (let c = 0; c < 3; c++) pixels[p * 4 + c] = values[p * 3 + c];
  return true;
}

/** The model ran, but this fill cannot be used. */
export class WrongResult extends Error {}

/** Puts the model's `output` into the holes of `pixels` (RGBA, in place), matching the tone around them. */
export function applyOutput(pixels, hole, output) {
  const beside = besideHoles(hole, SEAM);
  const difference = new Float32Array(N * 3);
  let error = 0, known = 0;
  for (let p = 0; p < N; p++) {
    if (hole[p]) continue;
    for (let c = 0; c < 3; c++) {
      const d = pixels[p * 4 + c] - output[c * N + p] * 255;
      if (beside[p]) difference[p * 3 + c] = d;
      error += Math.abs(d);
    }
    known++;
  }
  // The model repeats what it can see. If not, the graphics driver got it wrong.
  if (known && !(error / known / 3 < 25)) throw new WrongResult('the model gave a wrong result');
  spread(difference, Float32Array.from(beside), MODEL_SIZE);
  for (let p = 0; p < N; p++) {
    if (!hole[p]) continue;
    for (let c = 0; c < 3; c++) pixels[p * 4 + c] = output[c * N + p] * 255 + difference[p * 3 + c];
  }
}

const TONE_REACH = 14; // cells
const MAX_TONE = 10; // levels

/** Sums over the square of `TONE_REACH` cells around each cell. */
function nearbySums(values) {
  const size = MODEL_SIZE, reach = TONE_REACH;
  const rows = new Float32Array(N);
  for (let start = 0; start < N; start += size) {
    let sum = 0;
    for (let x = 0; x < reach; x++) sum += values[start + x];
    for (let x = 0; x < size; x++) {
      if (x + reach < size) sum += values[start + x + reach];
      if (x - reach - 1 >= 0) sum -= values[start + x - reach - 1];
      rows[start + x] = sum;
    }
  }
  // All columns at once, row by row: much faster than one column after another.
  const result = new Float32Array(N);
  const sums = new Float64Array(size);
  for (let p = 0; p < reach * size; p++) sums[p % size] += rows[p];
  for (let y = 0; y < size; y++) {
    const start = y * size;
    const entering = y + reach < size ? start + reach * size : -1;
    const leaving = y - reach - 1 >= 0 ? start - (reach + 1) * size : -1;
    for (let x = 0; x < size; x++) {
      if (entering >= 0) sums[x] += rows[entering + x];
      if (leaving >= 0) sums[x] -= rows[leaving + x];
      result[start + x] = sums[x];
    }
  }
  return result;
}

/**
 * The model's colours are a little off (too vivid, mostly), which shows as a stripe where
 * a wire was. Brings the average of the fill near an edge to that of the photo beside it.
 */
export function matchTone(pixels, hole) {
  const plane = new Float32Array(N);
  for (let p = 0; p < N; p++) plane[p] = hole[p];
  const filled = nearbySums(plane);
  for (let p = 0; p < N; p++) plane[p] = 1 - hole[p];
  const known = nearbySums(plane);
  for (let p = 0; p < N; p++) plane[p] = filled[p] && known[p] ? 1 : 0;
  const cells = nearbySums(plane);
  for (let c = 0; c < 3; c++) {
    for (let p = 0; p < N; p++) plane[p] = hole[p] ? pixels[p * 4 + c] : 0;
    const fill = nearbySums(plane);
    for (let p = 0; p < N; p++) plane[p] = hole[p] ? 0 : pixels[p * 4 + c];
    const photo = nearbySums(plane);
    for (let p = 0; p < N; p++) {
      plane[p] = 0;
      if (!filled[p] || !known[p]) continue;
      const shift = photo[p] / known[p] - fill[p] / filled[p];
      // Less where there is little of the photo nearby to go by.
      plane[p] = Math.max(-MAX_TONE, Math.min(MAX_TONE, shift)) * Math.min(1, (2 * known[p]) / (known[p] + filled[p]));
    }
    const shifts = nearbySums(plane);
    for (let p = 0; p < N; p++) if (hole[p] && cells[p]) pixels[p * 4 + c] += Math.fround(shifts[p] / cells[p]);
  }
}

/** Typical strength of the grain at pixels whose `filled` is `kind`: median difference from the neighbours' mean. */
function grainOf(light, width, height, filled, kind) {
  const histogram = new Uint32Array(256);
  let count = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const p = y * width + x;
      if (filled[p] !== kind || filled[p - 1] !== kind || filled[p + 1] !== kind || filled[p - width] !== kind || filled[p + width] !== kind) continue;
      const d = Math.abs(light[p] - (light[p - 1] + light[p + 1] + light[p - width] + light[p + width]) / 4);
      histogram[Math.min(255, Math.round(d * 8))]++;
      count++;
    }
  }
  let seen = 0;
  for (let v = 0; v < 256; v++) {
    seen += histogram[v];
    if (seen * 2 >= count) return (v / 8) * 1.33; // median → standard deviation of the grain itself
  }
  return 0;
}

const MAX_GRAIN = 5;

/** Gives the filled pixels of a crop the grain of the photo: the model's fill is smooth. */
export function addGrain(crop, filled) {
  const { data, width, height } = crop;
  const light = new Float64Array(filled.length);
  for (let p = 0, i = 0; p < light.length; p++, i += 4) light[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  const grain = (kind) => grainOf(light, width, height, filled, kind);
  const missing = Math.sqrt(Math.max(0, grain(0) ** 2 - grain(1) ** 2));
  const strength = Math.min(MAX_GRAIN, missing);
  if (strength < 0.5) return;
  let seed = 0x2545f491;
  const random = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 0x100000000;
  };
  for (let p = 0; p < filled.length; p++) {
    if (!filled[p]) continue;
    const noise = (random() + random() + random() + random() - 2) * 1.73 * strength;
    for (let c = 0; c < 3; c++) crop.data[p * 4 + c] += noise;
  }
}

/**
 * Removes what `mask` marks from a photo ({ data, width, height }), in place.
 * `fill(input)` runs the model; `onStep(number, count)` is called before each part.
 * Only for where OffscreenCanvas exists.
 */
export async function eraseWithModel({ data, width, height }, painted, fill, onStep = () => {}) {
  const mask = painted.slice(); // what is still to be filled
  const canvasOf = (image) => {
    const canvas = new OffscreenCanvas(image.width, image.height);
    canvas.getContext('2d').putImageData(image, 0, 0);
    return canvas;
  };
  const scaled = (source, w, h) => {
    const context = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
    context.imageSmoothingQuality = 'high';
    context.drawImage(source, 0, 0, w, h);
    return context.getImageData(0, 0, w, h);
  };

  const areas = maskAreas(mask, width, height);
  const parts = splitThinAreas(areas, mask, width);
  for (const [index, area] of parts.entries()) {
    onStep(index + 1, parts.length);
    const square = squareAround(area, width, height, areas.includes(area) ? CONTEXT : THIN_CONTEXT);
    // The part inside the photo…
    const x = Math.max(0, square.x), y = Math.max(0, square.y);
    const w = Math.min(width, square.x + square.side) - x, h = Math.min(height, square.y + square.side) - y;
    const crop = new ImageData(w, h);
    const holes = new ImageData(w, h);
    const mine = new Uint8Array(w * h); // pixels to fill now
    for (let cy = 0; cy < h; cy++) {
      for (let cx = 0; cx < w; cx++) {
        const from = (y + cy) * width + x + cx, to = cy * w + cx;
        const visible = data[from * 4 + 3] > 0;
        for (let c = 0; c < 3; c++) crop.data[to * 4 + c] = data[from * 4 + c];
        crop.data[to * 4 + 3] = 255;
        if (mask[from] || !visible) holes.data[to * 4 + 3] = 255;
        if (mask[from] && visible && area.owns(x + cx, y + cy)) mine[to] = 1;
      }
    }
    // … and where it is in the model's picture.
    const scale = MODEL_SIZE / square.side;
    const mw = Math.max(1, Math.round(w * scale)), mh = Math.max(1, Math.round(h * scale));
    const mx = Math.min(MODEL_SIZE - mw, Math.round((x - square.x) * scale));
    const my = Math.min(MODEL_SIZE - mh, Math.round((y - square.y) * scale));
    const small = scaled(canvasOf(crop), mw, mh).data;
    const smallHoles = scaled(canvasOf(holes), mw, mh).data;
    const picture = new ImageData(MODEL_SIZE, MODEL_SIZE);
    const hole = new Uint8Array(N);
    for (let p = 0; p < N; p++) {
      const px = p % MODEL_SIZE, py = (p - px) / MODEL_SIZE;
      const from = ((mirrored(py, my, mh) - my) * mw + mirrored(px, mx, mw) - mx) * 4;
      hole[p] = smallHoles[from + 3] > 8 ? 1 : 0;
      for (let c = 0; c < 4; c++) picture.data[p * 4 + c] = small[from + c];
    }
    if (!fillPlain(picture.data, hole)) {
      applyOutput(picture.data, hole, await fill(modelInput(picture.data, hole)));
      matchTone(picture.data, hole);
    }

    const part = new OffscreenCanvas(mw, mh);
    part.getContext('2d').drawImage(canvasOf(picture), -mx, -my);
    const filled = scaled(part, w, h);
    for (let p = 0; p < mine.length; p++) {
      if (!mine[p]) continue;
      for (let c = 0; c < 3; c++) crop.data[p * 4 + c] = filled.data[p * 4 + c];
    }
    addGrain(crop, mine);
    for (let p = 0; p < mine.length; p++) {
      if (!mine[p]) continue;
      const to = ((y + Math.floor(p / w)) * width + x + (p % w)) * 4;
      for (let c = 0; c < 3; c++) data[to + c] = crop.data[p * 4 + c];
      mask[to / 4] = 0; // part of the photo for what is filled next
    }
  }
}
