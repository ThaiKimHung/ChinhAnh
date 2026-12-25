import { createBlankCanvas } from './canvasUtils.js';
import { alphaCanvas } from './filterMask.js';
import { createLayer, paintMask } from './layers.js';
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

/** Whether a layer has a mask that can be used for another one. */
export const hasMask = ({ mask }) => !!mask && !!(mask.source || mask.strokes.length || mask.shape !== 'none' || mask.invert);

// Where the mask of a layer lies, in pixels of the page. That of an adjustment always covers the page.
function frameOf({ type, x, y, width: w, height: h, rotation }, width, height) {
  if (type === 'adjustment') return { x: width / 2, y: height / 2, w: width, h: height, angle: 0 };
  return { x: x * width / 100, y: y * height / 100, w: w * width / 100, h: h * height / 100, angle: rotation * Math.PI / 180 };
}

const MASK_PIXELS = 24_000_000;
const pixelSize = ({ w, h }) => {
  const scale = Math.min(1, Math.sqrt(MASK_PIXELS / (w * h)));
  return [w, h].map(side => Math.max(1, Math.floor(side * scale + 1e-6)));
};

/**
 * The mask that hides the same part of a `width` by `height` page on the layer `to` as the mask of `from` does there, or
 * with `invert` everything else. What lies outside `from` counts as hidden.
 * A mask that is switched off is copied switched on: who copies it wants to use it.
 */
export async function maskFrom(from, to, width, height, invert) {
  const a = frameOf(from, width, height), b = frameOf(to, width, height);
  // Painted strokes and the soft edge can still be changed when they fit as they are.
  if (!invert && Object.keys(a).every(key => a[key] === b[key])) return { ...from.mask, disabled: false };
  const [w, h] = pixelSize(b), canvas = createBlankCanvas(w, h);
  let shape;
  try {
    shape = alphaCanvas(from.mask, ...pixelSize(a), paintMask);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.scale(w / b.w, h / b.h);
    ctx.translate(b.w / 2, b.h / 2);
    ctx.rotate(-b.angle);
    ctx.translate(a.x - b.x, a.y - b.y);
    ctx.rotate(a.angle);
    ctx.drawImage(shape, -a.w / 2, -a.h / 2, a.w, a.h);
    const { data } = ctx.getImageData(0, 0, w, h), alpha = new Uint8ClampedArray(w * h);
    for (let p = 0; p < alpha.length; p++) alpha[p] = data[p * 4 + 3];
    return { ...createLayer('rect').mask, source: await subjectMaskSource(alpha, w, h, invert) };
  } finally {
    canvas.width = 0;
    if (shape) shape.width = 0;
  }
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
