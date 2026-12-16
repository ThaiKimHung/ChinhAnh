// Gaussian blur of a canvas. Safari has no `filter` on canvas contexts (setting
// it silently does nothing), so there the blur is worked out here instead.

const TARGET_SIGMA = 3; // blurring a smaller copy by this much looks the same and is far faster
const MAX_PIXELS = 4_000_000;

/** Widths of three box blurs that together come close to a Gaussian of `sigma`. */
function boxRadii(sigma) {
  const ideal = Math.sqrt((12 * sigma * sigma) / 3 + 1);
  let lower = Math.floor(ideal);
  if (lower % 2 === 0) lower--;
  lower = Math.max(1, lower);
  const narrow = Math.round((12 * sigma * sigma - 3 * lower * lower - 12 * lower - 9) / (-4 * lower - 4));
  return [0, 1, 2].map((i) => ((i < narrow ? lower : lower + 2) - 1) / 2);
}

/** One box blur along lines of `count` pixels `step` apart; everything outside is transparent. */
function boxPass(from, to, lines, lineStep, count, step, radius) {
  const size = radius * 2 + 1;
  for (let line = 0; line < lines; line++) {
    const start = line * lineStep;
    for (let c = 0; c < 4; c++) {
      const first = start + c;
      let sum = 0;
      for (let k = 0; k <= Math.min(radius, count - 1); k++) sum += from[first + k * step];
      for (let k = 0; k < count; k++) {
        to[first + k * step] = sum / size;
        if (k + radius + 1 < count) sum += from[first + (k + radius + 1) * step];
        if (k - radius >= 0) sum -= from[first + (k - radius) * step];
      }
    }
  }
}

/** Gaussian blur of straight-alpha RGBA pixels, in place. Transparent pixels add no colour. */
export function gaussianBlur(data, width, height, sigma) {
  let from = new Float32Array(data.length);
  let to = new Float32Array(data.length);
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    from[i] = data[i] * a;
    from[i + 1] = data[i + 1] * a;
    from[i + 2] = data[i + 2] * a;
    from[i + 3] = a;
  }
  for (const radius of boxRadii(sigma)) {
    if (radius < 1) continue;
    boxPass(from, to, height, width * 4, width, 4, radius);
    boxPass(to, from, width, 4, height, width * 4, radius);
  }
  for (let i = 0; i < data.length; i += 4) {
    const a = from[i + 3];
    for (let c = 0; c < 3; c++) data[i + c] = a > 0 ? from[i + c] / a : 0;
    data[i + 3] = a;
  }
  return data;
}

/** Pixels (RGBA) of `source` blurred like the canvas filter `blur(<radius>px)`. `blank` makes canvases. */
export function blurredPixels(source, radius, blank) {
  const { width, height } = source;
  const canvas = blank(width, height);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (typeof context.filter === 'string') {
    context.filter = `blur(${radius}px)`;
    context.drawImage(source, 0, 0);
    return context.getImageData(0, 0, width, height).data;
  }
  const scale = Math.min(1, TARGET_SIGMA / radius, Math.sqrt(MAX_PIXELS / (width * height)));
  const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
  const small = blank(w, h);
  const smallContext = small.getContext('2d', { willReadFrequently: true });
  smallContext.imageSmoothingQuality = 'high';
  smallContext.drawImage(source, 0, 0, w, h);
  const pixels = smallContext.getImageData(0, 0, w, h);
  gaussianBlur(pixels.data, w, h, radius * scale);
  smallContext.putImageData(pixels, 0, 0);
  context.imageSmoothingQuality = 'high';
  context.drawImage(small, 0, 0, width, height);
  return context.getImageData(0, 0, width, height).data;
}
