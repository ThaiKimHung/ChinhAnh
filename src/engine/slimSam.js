// SlimSAM's input and output as plain arithmetic: no DOM and no model here.
export const SAM_SIZE = 1024;
const MASK_SIDE = 256; // the masks cover the whole 1024 × 1024 square, padding included
const MASK_PIXELS = MASK_SIDE * MASK_SIDE;
const SCORE_MARGIN = 0.05;
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

/** The size the photo has inside the model's square: longest side 1024. */
export function samInputSize(width, height) {
  const scale = SAM_SIZE / Math.max(width, height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Normalised planar RGB (3 × 1024 × 1024) from the resized RGBA; zeros to the right and below. */
export function samTensor(rgba, width, height) {
  const tensor = new Float32Array(3 * SAM_SIZE * SAM_SIZE);
  for (let c = 0; c < 3; c++) {
    for (let y = 0; y < height; y++) {
      let from = y * width * 4 + c;
      let to = (c * SAM_SIZE + y) * SAM_SIZE;
      for (let x = 0; x < width; x++, from += 4) tensor[to++] = (rgba[from] / 255 - MEAN[c]) / STD[c];
    }
  }
  return tensor;
}

/**
 * Which of the three masks to use: the largest of those the model rates within
 * 0.05 of its best. Erasing wants the whole object, and the best score alone
 * often picks just a part of it.
 */
export function chooseMask(logits, scores, input) {
  if (scores.length !== 3 || logits.length !== 3 * MASK_PIXELS || !scores.every(Number.isFinite)) {
    throw new Error('SlimSAM returned an unexpected result');
  }
  const columns = Math.ceil(input.width / 4), rows = Math.ceil(input.height / 4); // the rest is padding
  const best = Math.max(...scores);
  let pick = 0, pickArea = -1;
  for (let i = 0; i < 3; i++) {
    if (scores[i] < best - SCORE_MARGIN) continue;
    let area = 0;
    for (let y = 0; y < rows; y++) {
      for (let p = i * MASK_PIXELS + y * MASK_SIDE, end = p + columns; p < end; p++) {
        if (logits[p] > 0) area++;
        else if (Number.isNaN(logits[p])) throw new Error('SlimSAM returned an unexpected result');
      }
    }
    if (area > pickArea || (area === pickArea && scores[i] > scores[pick])) {
      pick = i;
      pickArea = area;
    }
  }
  return pick;
}

/** For each pixel along one side: the two mask cells around it and how far it is between them. */
function samples(size, resized) {
  const last = Math.ceil(resized / 4) - 1;
  const low = new Uint16Array(size), high = new Uint16Array(size), weight = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    const at = Math.min(last, Math.max(0, (i + 0.5) * resized / size / 4 - 0.5));
    low[i] = at;
    high[i] = Math.min(last, low[i] + 1);
    weight[i] = at - low[i];
  }
  return { low, high, weight, cells: last + 1 };
}

/** Mask `index` of the model's logits at the photo's size: 255 on the object, 0 elsewhere. */
export function samMask(logits, index, width, height, input) {
  const xs = samples(width, input.width), ys = samples(height, input.height);
  const row = new Float32Array(xs.cells);
  const mask = new Uint8Array(width * height);
  for (let y = 0, p = 0; y < height; y++) {
    const top = index * MASK_PIXELS + ys.low[y] * MASK_SIDE;
    const bottom = index * MASK_PIXELS + ys.high[y] * MASK_SIDE;
    for (let c = 0; c < xs.cells; c++) row[c] = logits[top + c] + (logits[bottom + c] - logits[top + c]) * ys.weight[y];
    for (let x = 0; x < width; x++, p++) {
      const left = row[xs.low[x]];
      mask[p] = left + (row[xs.high[x]] - left) * xs.weight[x] > 0 ? 255 : 0;
    }
  }
  return mask;
}
