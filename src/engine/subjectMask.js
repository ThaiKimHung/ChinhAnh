import { createBlankCanvas } from './canvasUtils.js';
import { alphaCanvas } from './filterMask.js';
import { paintMask } from './layers.js';
import { toLab } from './lab.js';

/** The alpha of a cutout as the picture of a layer mask, for the subject or for everything else. */
export function subjectMaskPixels(alpha, background) {
  const data = new Uint8ClampedArray(alpha.length * 4);
  for (let p = 0; p < alpha.length; p++) data[p * 4 + 3] = background ? 255 - alpha[p] : alpha[p];
  return data;
}

/**
 * How much each pixel has the colour around the point (x, y): all of it within half of `range` (Lab units), then less
 * and less. Brightness counts half in a clear colour, so that the folds and shadows of a dress belong to it, and in
 * full in white, grey and black, which differ in nothing else. Null where the picture is transparent.
 */
export async function colorAlpha({ data, width, height }, x, y, range) {
  const mean = [0, 0, 0];
  if (data[(y * width + x) * 4 + 3] < 128) return null;
  let weight = 0;
  for (let py = Math.max(0, y - 2); py <= Math.min(height - 1, y + 2); py++) {
    for (let px = Math.max(0, x - 2); px <= Math.min(width - 1, x + 2); px++) {
      const i = (py * width + px) * 4;
      weight += data[i + 3];
      for (let c = 0; c < 3; c++) mean[c] += data[i + c] * data[i + 3];
    }
  }
  const [l, a, b] = toLab(mean.map(sum => Math.round(sum / weight)), 0);
  const brightness = 1 - Math.min(1, Math.hypot(a, b) / 30) / 2;
  const alpha = new Uint8ClampedArray(width * height);
  for (let p = 0; p < alpha.length; p++) {
    if (p % 1_000_000 === 999_999) await new Promise(resolve => setTimeout(resolve)); // lets the page react
    if (!data[p * 4 + 3]) continue;
    const lab = toLab(data, p * 4);
    alpha[p] = 510 * (1 - Math.hypot((lab[0] - l) * brightness, lab[1] - a, lab[2] - b) / range);
  }
  return alpha;
}

/** Adds to `alpha` what a layer mask shows now, also with what was painted on it. A mask that hides nothing or is off adds nothing. */
export function addMask(alpha, mask, width, height) {
  if (mask.disabled || !mask.source && !mask.strokes.length && mask.shape === 'none' && !mask.invert) return;
  const canvas = alphaCanvas(mask, width, height, paintMask);
  const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
  canvas.width = 0;
  let hides = false;
  for (let i = 3; i < data.length && !hides; i += 4) hides = data[i] < 255;
  if (hides) for (let p = 0; p < alpha.length; p++) alpha[p] = Math.max(alpha[p], data[p * 4 + 3]);
}

export async function subjectMaskSource(alpha, width, height, background) {
  const canvas = createBlankCanvas(width, height);
  try {
    canvas.getContext('2d').putImageData(new ImageData(subjectMaskPixels(alpha, background), width, height), 0, 0);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('Không đủ bộ nhớ để tạo mặt nạ.');
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  } finally {
    canvas.width = 0;
  }
}
