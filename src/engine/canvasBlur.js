// Gaussian blur of a canvas. Safari has no `filter` on canvas contexts (setting
// it silently does nothing), and Chrome
// does nothing below NATIVE_FROM pixels to a canvas that is not on the GPU, so there the blur is worked out here instead.

const NATIVE_FROM = 0.8;
const SMALL_SIGMA = 2; // from here on, box blurs in a row are close enough to a Gaussian
const PASSES = 6;
const LARGE = 4_000_000; // pixels from which on half the size is accurate enough for the time it saves
const COLUMNS = 16; // blurred together, which is kinder to the memory cache

/**
 * How far a mask feathered by this many pixels goes on.
 * shortcut: what is farther outside the page than 512 pixels does not count, so that wide feathers fit in memory; blur a smaller copy to be exact.
 */
export const featherReach = feather => feather > 0 ? Math.min(512, Math.ceil(feather * 3.5)) : 0;

/** What to do to a line for a Gaussian of `sigma`: `weights` for a narrow one, or a repeated box with `edge` at both ends. */
function blurPlan(sigma) {
  if (sigma < SMALL_SIGMA) {
    const reach = Math.ceil(sigma * 4), weights = Array.from({ length: reach + 1 }, (_, k) => Math.exp(-k * k / (2 * sigma * sigma)));
    const total = weights.reduce((sum, w) => sum + 2 * w, -weights[0]);
    return { reach, weights: weights.map(w => w / total) };
  }
  // Extended box blur (Gwosdek et al. 2011): the ends make up for the whole number of pixels in a box.
  const variance = sigma * sigma / PASSES, radius = Math.floor((Math.sqrt(12 * variance + 1) - 1) / 2);
  const edge = (2 * radius + 1) * (radius * (radius + 1) - 3 * variance) / (6 * (variance - (radius + 1) ** 2));
  return { reach: PASSES * (radius + 1), radius, edge, size: 2 * (radius + edge) + 1 };
}

/** Blurs `count` pixels of `lanes` interleaved values that start at `reach` in `line`. Returns the buffer with the result. */
function blurLine(line, spare, count, lanes, { reach, weights, radius, edge, size }) {
  const total = count + 2 * reach;
  if (weights) {
    for (let i = reach * lanes, end = i + count * lanes; i < end; i++) {
      let sum = line[i] * weights[0];
      for (let k = 1; k <= reach; k++) sum += (line[i - k * lanes] + line[i + k * lanes]) * weights[k];
      spare[i] = sum;
    }
    return spare;
  }
  let from = line, to = spare;
  // Each pass also needs what the one before spread beyond the ends of the line.
  for (let pass = 1; pass <= PASSES; pass++) {
    const first = pass * (radius + 1), last = total - first;
    for (let lane = 0; lane < lanes; lane++) {
      let sum = 0;
      for (let k = first - radius; k <= first + radius; k++) sum += from[k * lanes + lane];
      for (let k = first; k < last; k++) {
        const i = k * lanes + lane, after = from[i + (radius + 1) * lanes];
        to[i] = (sum + edge * (from[i - (radius + 1) * lanes] + after)) / size;
        sum += after - from[i - radius * lanes];
      }
    }
    [from, to] = [to, from];
  }
  return from;
}

/** Blurs `values`, `channels` for each pixel, in place. Outside the picture they are 0. */
export function blurValues(values, width, height, channels, sigma) {
  const plan = blurPlan(sigma), { reach } = plan;
  const round = values instanceof Float32Array ? 0 : 0.5;
  const buffers = (count, lanes) => [0, 1].map(() => new Float32Array((count + 2 * reach) * lanes));
  let [line, spare] = buffers(width, channels);
  for (let y = 0; y < height; y++) {
    const start = y * width * channels, first = reach * channels, used = width * channels;
    let any = false; // most of a mask or a shadow is often empty
    line.fill(0);
    for (let k = 0; k < used; k++) {
      const value = values[start + k];
      line[first + k] = value;
      if (value) any = true;
    }
    if (!any) continue;
    const out = blurLine(line, spare, width, channels, plan);
    for (let k = 0; k < used; k++) values[start + k] = out[first + k] + round;
  }
  const lanes = COLUMNS * channels;
  [line, spare] = buffers(height, lanes);
  for (let x = 0; x < width; x += COLUMNS) {
    const used = Math.min(COLUMNS, width - x) * channels;
    let any = false;
    line.fill(0);
    for (let y = 0; y < height; y++) {
      const i = (y * width + x) * channels, j = (y + reach) * lanes;
      for (let k = 0; k < used; k++) {
        const value = values[i + k];
        line[j + k] = value;
        if (value) any = true;
      }
    }
    if (!any) continue;
    const out = blurLine(line, spare, height, lanes, plan);
    for (let y = 0; y < height; y++) {
      const i = (y * width + x) * channels, j = (y + reach) * lanes;
      for (let k = 0; k < used; k++) values[i + k] = out[j + k] + round;
    }
  }
}

/** Gaussian blur of straight-alpha RGBA pixels, in place. Transparent pixels add no colour, and all is transparent outside. */
export function gaussianBlur(data, width, height, sigma) {
  if (!(sigma > 0)) return data;
  // Multiplied by alpha. The 16-bit export passes floats beyond 0..255.
  const values = new (data instanceof Float32Array ? Float32Array : Uint16Array)(data.length);
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3], share = a / 255 * 257;
    for (let c = 0; c < 3; c++) values[i + c] = data[i + c] * share;
    values[i + 3] = a * 257;
  }
  blurValues(values, width, height, 4, sigma);
  for (let i = 0; i < data.length; i += 4) {
    const a = values[i + 3];
    for (let c = 0; c < 3; c++) data[i + c] = a > 0 ? values[i + c] * 255 / a : 0;
    data[i + 3] = a / 257;
  }
  return data;
}

function blurAlpha(data, width, height, sigma) {
  const values = new Uint16Array(width * height);
  for (let p = 0; p < values.length; p++) values[p] = data[p * 4 + 3] * 257;
  blurValues(values, width, height, 1, sigma);
  for (let p = 0; p < values.length; p++) data[p * 4 + 3] = values[p] / 257;
  return data;
}

/**
 * Gaussian blur of 8-bit RGBA pixels, in place. A wide one is worked out on a smaller copy, which looks the
 * same and is far faster. `alphaOnly` leaves the colours alone, for masks.
 */
export function softPixels(data, width, height, sigma, alphaOnly = false) {
  const f = Math.max(Math.round(sigma / 4), sigma >= 3 && width * height > LARGE ? 2 : 1);
  if (f === 1) return (alphaOnly ? blurAlpha : gaussianBlur)(data, width, height, sigma);
  // Averages of f by f pixels, multiplied by alpha, with room for what spreads outside.
  const w = Math.ceil(width / f) + 2, h = Math.ceil(height / f) + 2;
  const channels = alphaOnly ? 1 : 4, small = new Float32Array(w * h * channels);
  for (let y = 0, i = 0; y < height; y++) {
    const row = (Math.floor(y / f) + 1) * w + 1;
    for (let x = 0; x < width; x++, i += 4) {
      const j = (row + Math.floor(x / f)) * channels, a = data[i + 3] / (f * f);
      if (!a) continue;
      small[j + channels - 1] += a;
      if (!alphaOnly) for (let c = 0; c < 3; c++) small[j + c] += data[i + c] * a;
    }
  }
  // Averaging and enlarging blur by themselves.
  blurValues(small, w, h, channels, Math.sqrt(sigma * sigma - (f * f - 1) / 12 - f * f / 6) / f);
  for (let y = 0, i = 0; y < height; y++) {
    const v = (y + 0.5) / f + 0.5, top = Math.floor(v), ty = v - top;
    for (let x = 0; x < width; x++, i += 4) {
      const u = (x + 0.5) / f + 0.5, left = Math.floor(u), tx = u - left;
      const p = (top * w + left) * channels, q = p + w * channels;
      const mix = c => (small[p + c] * (1 - tx) + small[p + channels + c] * tx) * (1 - ty) + (small[q + c] * (1 - tx) + small[q + channels + c] * tx) * ty;
      const a = mix(channels - 1);
      if (!alphaOnly) for (let c = 0; c < 3; c++) data[i + c] = a > 0 ? mix(c) / a : 0;
      data[i + 3] = a;
    }
  }
  return data;
}

/** A copy of RGBA pixels with a blur too narrow for Chrome: only the pixels next to each other mix. */
export function slightBlur(data, width, height, sigma) {
  const beside = Math.exp(-1 / (2 * sigma * sigma)), side = beside / (1 + 2 * beside), middle = 1 - 2 * side, row = width * 4;
  const out = new Uint8ClampedArray(data.length), mixed = new Float32Array(row + 8); // a row with its neighbours above and below, times alpha
  for (let y = 0; y < height; y++) {
    const start = y * row, up = y ? row : 0, down = y < height - 1 ? row : 0;
    for (let i = start, k = 4; k <= row; i += 4, k += 4) {
      const a = up && data[i - up + 3] * side, b = data[i + 3] * middle, c = down && data[i + down + 3] * side;
      for (let n = 0; n < 3; n++) mixed[k + n] = data[i - up + n] * a + data[i + n] * b + data[i + down + n] * c;
      mixed[k + 3] = a + b + c;
    }
    for (let i = start, k = 4; k <= row; i += 4, k += 4) {
      const alpha = (mixed[k - 1] + mixed[k + 7]) * side + mixed[k + 3] * middle;
      if (!alpha) continue;
      for (let n = 0; n < 3; n++) out[i + n] = ((mixed[k + n - 4] + mixed[k + n + 4]) * side + mixed[k + n] * middle) / alpha;
      out[i + 3] = alpha;
    }
  }
  return out;
}

function blurred(source, radius, blank, alphaOnly) {
  const { width, height } = source;
  const canvas = blank(width, height);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const slight = radius < NATIVE_FROM, native = !slight && typeof context.filter === 'string';
  if (native) context.filter = `blur(${radius}px)`;
  context.drawImage(source, 0, 0);
  const { data } = context.getImageData(0, 0, width, height);
  return slight ? slightBlur(data, width, height, Math.max(0, radius)) : native ? data : softPixels(data, width, height, radius, alphaOnly);
}

/** Pixels (RGBA) of `source` blurred like the canvas filter `blur(<radius>px)`. `blank` makes canvases. */
export const blurredPixels = (source, radius, blank) => blurred(source, radius, blank, false);
/** The same for a mask, of which only the alpha is used. */
export const blurredMask = (source, radius, blank) => blurred(source, radius, blank, true);
