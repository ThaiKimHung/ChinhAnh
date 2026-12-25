import { createBlankCanvas, imageSizeOf, readImage, scaledPixels, workingSizeOf } from './canvasUtils.js';
import { toEditableImageFile } from './imageFiles.js';

const shrunk = new WeakMap(); // the last smaller copy of each picture

const LONGEST = 1024; // a pattern repeats, and is kept in the draft and the PSD as plain pixels

/** A pattern whose tile is the picture in `file`, for the `pattern` of an effect. */
export async function patternFromFile(file) {
  const url = URL.createObjectURL(await toEditableImageFile(file));
  try {
    const image = await readImage(url), { width: w, height: h } = workingSizeOf(imageSizeOf(image), LONGEST);
    const { data } = scaledPixels(image, w, h);
    const id = crypto.randomUUID(), name = file.name.replace(/\.[^.]+$/, '') || 'Họa tiết';
    return { id, name, source: { id, name, x: 0, y: 0, bounds: { x: 0, y: 0, w, h }, data: new Uint8Array(data.buffer) } };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** The settings of an effect that paints a pattern, with its picture as `source`, or null. */
export const patternOf = effect => effect?.pattern?.source && (effect.fillType ?? 'pattern') === 'pattern' ? { ...effect, ...effect.pattern } : null;

/** Gives the pattern effects of an opened PSD the pictures that the file keeps apart from them. Returns the names of those it lacks. */
export function attachPatterns(effects, patterns = []) {
  const missing = [];
  for (const { pattern } of [effects?.patternOverlay, ...(effects?.stroke ?? [])].filter(effect => effect?.pattern)) {
    const source = patterns.find(({ id, bounds }) => id === pattern.id && bounds.w > 0 && bounds.h > 0);
    if (source) pattern.source = source;
    else missing.push(pattern.name || pattern.id);
  }
  return missing;
}

/** The pictures that these effects need in the PSD. */
export function patternsOf(effects) {
  const found = new Map();
  for (const fx of effects) for (const { pattern } of [fx?.patternOverlay, ...(fx?.stroke ?? [])].filter(effect => effect?.pattern?.source)) {
    if (!found.has(pattern.id)) found.set(pattern.id, pattern.source);
  }
  return [...found.values()];
}

// Averages whole areas, since browsers skip pixels of a picture drawn much smaller. The pixels are as in a canvas.
function smaller(source, width, height) {
  const kept = shrunk.get(source);
  if (kept?.width === width && kept.height === height) return kept;
  const { bounds: { w, h }, data } = source;
  const parts = (from, to) => Array.from({ length: to }, (_, i) => {
    const start = i * from / to, end = (i + 1) * from / to, list = [];
    for (let at = Math.floor(start); at < end - 1e-9; at++) list.push([at, Math.min(at + 1, end) - Math.max(at, start)]);
    return list;
  });
  const columns = parts(w, width), rows = parts(h, height), area = w * h / width / height;
  const result = { width, height, data: new Uint8ClampedArray(width * height * 4) };
  rows.forEach((row, y) => columns.forEach((column, x) => {
    const sum = [0, 0, 0, 0];
    for (const [v, tall] of row) for (const [u, wide] of column) {
      const i = (v * w + u) * 4, a = data[i + 3] * tall * wide;
      for (let c = 0; c < 3; c++) sum[c] += data[i + c] * a;
      sum[3] += a;
    }
    const at = (y * width + x) * 4;
    for (let c = 0; c < 3; c++) result.data[at + c] = sum[3] ? sum[c] / sum[3] : 0;
    result.data[at + 3] = sum[3] / area;
  }));
  shrunk.set(source, result);
  return result;
}

/**
 * One tile of a pattern and the matrix that puts it on the page. `anchor` is where a pattern that is linked with its layer
 * starts, others start at the corner of the page. Lengths of the effects are multiplied by `scale`.
 */
function tileOf({ source, scale: size = 1, phase, angle = 0, linked, align }, anchor, scale) {
  const { w, h } = source.bounds, k = Math.max(.01, size * scale);
  const width = Math.max(1, Math.round(w * Math.min(1, k))), height = Math.max(1, Math.round(h * Math.min(1, k)));
  const image = width === w && height === h ? { width, height, data: source.data } : smaller(source, width, height);
  const start = linked ?? align ?? true ? anchor : { x: 0, y: 0 };
  const a = -angle * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), x = w * k / width, y = h * k / height;
  return { image, matrix: [c * x, s * x, -s * y, c * y, start.x + (phase?.x ?? 0) * scale, start.y + (phase?.y ?? 0) * scale] };
}

// Whole pixels keep a pattern sharp.
const settle = matrix => Math.abs(matrix[1]) > 1e-9 || Math.abs(matrix[2]) > 1e-9 ? matrix
  : [...matrix.slice(0, 4), Math.round(matrix[4] + 1e-6), Math.round(matrix[5] + 1e-6)];

/** A canvas fill with a pattern. `page` is the matrix from the page to the canvas. */
export function patternFill(ctx, pattern, page, anchor, scale) {
  const { image, matrix: [a, b, c, d, e, f] } = tileOf(pattern, anchor, scale), [A, B, C, D, E, F] = page;
  const canvas = createBlankCanvas(image.width, image.height);
  try {
    canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0);
    const fill = ctx.createPattern(canvas, 'repeat');
    const [ma, mb, mc, md, me, mf] = settle([A * a + C * b, B * a + D * b, A * c + C * d, B * c + D * d, A * e + C * f + E, B * e + D * f + F]);
    fill.setTransform({ a: ma, b: mb, c: mc, d: md, e: me, f: mf });
    return fill;
  } finally {
    canvas.width = 0; // the pattern has its own copy
  }
}

/** The same for the 16-bit merge: a function that gives the words of red, green and blue and the opacity of a pixel. */
export function patternSampler(pattern, page, anchor, scale) {
  const { image: { width, height, data }, matrix } = tileOf(pattern, anchor, scale);
  const [a, b, c, d, e, f] = settle([...matrix.slice(0, 4), matrix[4] + page.x, matrix[5] + page.y]), k = a * d - b * c;
  const ink = [0, 0, 0, 0], wrap = (v, size) => ((v % size) + size) % size;
  return (x, y) => {
    x += .5 - e;
    y += .5 - f;
    const u = Math.round(((d * x - c * y) / k - .5) * 1e6) / 1e6, v = Math.round(((a * y - b * x) / k - .5) * 1e6) / 1e6;
    const left = Math.floor(u), top = Math.floor(v), s = u - left, t = v - top;
    ink.fill(0);
    for (let n = 0; n < 4; n++) {
      const weight = (n & 1 ? s : 1 - s) * (n & 2 ? t : 1 - t);
      if (!weight) continue;
      const i = (wrap(top + (n >> 1), height) * width + wrap(left + (n & 1), width)) * 4, alpha = data[i + 3] * weight;
      for (let j = 0; j < 3; j++) ink[j] += data[i + j] * alpha;
      ink[3] += alpha;
    }
    if (ink[3]) for (let j = 0; j < 3; j++) ink[j] *= 257 / ink[3];
    ink[3] /= 255;
    return ink;
  };
}
