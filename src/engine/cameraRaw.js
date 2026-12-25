import { blurredPixels } from './canvasBlur.js';
import { createBlankCanvas } from './canvasUtils.js';
import { curveOutput } from './adjustment.js';

const colors = ['red', 'orange', 'yellow', 'green', 'aqua', 'blue', 'purple', 'magenta', 'red'];
const centers = [0, 30, 60, 120, 180, 240, 270, 315, 360];
const clamp = n => Math.max(0, Math.min(1, n));

// Interpolate the eight sliders around the hue wheel once per render.
function colorTable(values) {
  return Float32Array.from({ length: 361 }, (_, hue) => {
    const i = centers.findIndex(c => c > hue);
    if (i < 0) return (values?.red ?? 0) / 100;
    const t = (hue - centers[i - 1]) / (centers[i] - centers[i - 1]);
    return ((values?.[colors[i - 1]] ?? 0) * (1 - t) + (values?.[colors[i]] ?? 0) * t) / 100;
  });
}

function component(h, l, a) {
  const k = h % 12;
  return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
}

// Separate brightness detail from chromatic speckles. Share one high-pass
// sample across all controls so a large photo needs only one extra buffer.
export function adjustDetail(data, fine, sharpening = {}, noise = {}, texture = 0) {
  const sharpen = (sharpening.amount ?? 0) / 100;
  const mask = (sharpening.masking ?? 0) / 100;
  const detail = (sharpening.detail ?? 25) / 100;
  const smooth = (noise.luminance ?? 0) / 100;
  const color = (noise.color ?? 0) / 100;
  const preserve = (noise.luminanceDetail ?? 50) / 100;
  const contrast = (noise.luminanceContrast ?? 0) / 100;
  const colorEdges = (noise.colorDetail ?? 50) / 100;
  const colorSoft = (noise.colorSmoothness ?? 50) / 100;
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    const r = data[i] - fine[i], g = data[i + 1] - fine[i + 1], b = data[i + 2] - fine[i + 2];
    const y = .213 * r + .715 * g + .072 * b;
    const edge = Math.abs(y);
    const weight = mask ? clamp((edge - mask * 20) / (1 + mask * 20)) : 1;
    const boost = sharpen * weight * (.75 + detail + (.25 - detail) * clamp(edge / 40));
    const reduction = smooth * (1 - contrast * clamp(edge / 30)) / (1 + preserve * edge / 12);
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    const desaturate = clamp(color * (.5 + colorSoft) / (1 + colorEdges * chroma / 40));
    const delta = y * (boost + texture / 100 - reduction);
    data[i] += delta - (r - y) * desaturate;
    data[i + 1] += delta - (g - y) * desaturate;
    data[i + 2] += delta - (b - y) * desaturate;
  }
}

// Coordinate-based grain stays stationary when a mask or another setting changes.
function grainSample(x, y) {
  const n = Math.imul(x + 17, 374761393) ^ Math.imul(y + 23, 668265263);
  const hash = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((hash ^ (hash >>> 16)) >>> 0) / 4294967296 - .5;
}

/** The sample of a pixel, `shift` to the right. On a page `scale` times as large it is as wide and goes smoothly, and equally strong, into the next. */
export function pixelSample(x, y, scale, shift) {
  if (scale === 1) return grainSample(x + shift, y);
  const a = (x + .5) / scale - .5 + shift, b = (y + .5) / scale - .5;
  const u = Math.floor(a), v = Math.floor(b);
  const dx = a - u, dy = b - v;
  const top = grainSample(u, v) * (1 - dx) + grainSample(u + 1, v) * dx;
  const bottom = grainSample(u, v + 1) * (1 - dx) + grainSample(u + 1, v + 1) * dx;
  return ((1 - dy) * top + dy * bottom) / Math.sqrt((dx * dx + (1 - dx) ** 2) * (dy * dy + (1 - dy) ** 2));
}

function filmNoise(x, y, size, roughness, scale) {
  const rough = roughness * pixelSample(x, y, scale, 7);
  if (size === scale) return pixelSample(x, y, scale, 0) * (1.4 - roughness) + rough; // the finest: a grain is a pixel
  const a = x / size, b = y / size;
  const u = Math.floor(a), v = Math.floor(b);
  const dx = a - u, dy = b - v;
  const top = grainSample(u, v) * (1 - dx) + grainSample(u + 1, v) * dx;
  const bottom = grainSample(u, v + 1) * (1 - dx) + grainSample(u + 1, v + 1) * dx;
  return ((1 - dy) * top + dy * bottom) * (1.4 - roughness) + rough;
}

// Compute once per tonal level instead of once per pixel.
function toneTable({ colorGrading: grade, parametricCurve: curve }) {
  if (!grade && !curve) return null;
  const table = new Float32Array(768);
  const splits = [0, curve?.shadowSplit ?? 25, curve?.midtoneSplit ?? 50, curve?.highlightSplit ?? 75, 100];
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    const y = clamp(t + (grade?.balance ?? 0) * t * (1 - t) / 50);
    const power = 1 + (100 - (grade?.blending ?? 50)) / 50;
    const dark = (1 - y) ** power, light = y ** power;
    const weights = [dark, 1 - dark - light, light, 1];
    let shift = 0;
    if (curve) ['shadows', 'darks', 'lights', 'highlights'].forEach((key, j) => {
      const distance = (100 * t - (splits[j] + splits[j + 1]) / 2) / Math.max(1, splits[j + 1] - splits[j]);
      shift += (curve[key] ?? 0) * Math.exp(-2 * distance * distance) * t * (1 - t) * 2;
    });
    table.fill(shift, i * 3, i * 3 + 3);
    ['shadows', 'midtones', 'highlights', 'global'].forEach((zone, j) => {
      const wheel = grade?.[zone];
      if (!wheel) return;
      const strength = weights[j] * 4 * t * (1 - t);
      const hue = (wheel.hue ?? 0) / 30 + 12;
      const rgb = [0, 8, 4].map(offset => component(hue + offset, 0, (wheel.saturation ?? 0) * .65));
      const luma = rgb[0] * .213 + rgb[1] * .715 + rgb[2] * .072;
      for (let c = 0; c < 3; c++) table[i * 3 + c] += strength * (rgb[c] - luma + (wheel.luminance ?? 0) * .7);
    });
  }
  return table;
}

const detailRadius = sharpening => Math.min(3, Math.max(.5, sharpening?.radius ?? 1));
const grainWidth = grain => Math.max(1, 1 + (grain?.size ?? 25) / 16);

/** The settings for a PSD, which has no `scale`: the radius and the grain size themselves grow, as far as Photoshop goes. */
export function cameraRawForPsd({ scale = 1, ...settings }) {
  const { sharpening, texture, noiseReduction, grain } = settings;
  if (scale === 1) return settings;
  if (sharpening?.amount || texture || noiseReduction?.luminance || noiseReduction?.color) {
    const radius = Math.min(3, Math.max(.5, detailRadius(sharpening) * scale));
    settings.sharpening = { ...sharpening, radius: Math.round(radius * 10) / 10 };
  }
  if (grain?.amount) settings.grain = { ...grain, size: Math.max(0, Math.min(100, Math.round((grainWidth(grain) * scale - 1) * 16))) };
  return settings;
}

// Work in display RGB on the embedded artwork. This is a preview of the
// editable Camera Raw descriptor, independent of Adobe's RAW development engine.
export function cameraRaw(data, width, height, settings, surface, blur = (radius, scale = 1) => blurredPixels(surface, radius * scale, createBlankCanvas)) {
  const { exposure = 0, temperature = 0, tint = 0, contrast = 0, whites = 0, blacks = 0,
    shadows = 0, highlights = 0, vibrance = 0, saturation = 0, clarity = 0, texture = 0,
    dehaze = 0, sharpening, noiseReduction, grain, postCropVignette, hsl, scale: pageScale = 1 } = settings;
  const exposureScale = 2 ** (exposure / 2.2);
  const red = exposureScale * (1 + temperature / 250 + tint / 500);
  const green = exposureScale * (1 - tint / 350);
  const blue = exposureScale * (1 - temperature / 250 + tint / 500);
  if (sharpening?.amount || texture || noiseReduction?.luminance || noiseReduction?.color) {
    adjustDetail(data, blur(detailRadius(sharpening), pageScale), sharpening, noiseReduction, texture);
  }
  const broad = clarity && blur(Math.max(2, Math.min(width, height) / 60));
  const hue = hsl && colorTable(hsl.hue), sat = hsl && colorTable(hsl.saturation), lum = hsl && colorTable(hsl.luminance);
  const vignette = (postCropVignette?.amount ?? 0) / 100;
  const midpoint = (postCropVignette?.midpoint ?? 50) / 100;
  const feather = Math.max(.005, (postCropVignette?.feather ?? 50) / 100);
  const roundness = (postCropVignette?.roundness ?? 0) / 100;
  const aspect = Math.min(width, height);
  const noise = (grain?.amount ?? 0) / 100;
  const size = grainWidth(grain) * pageScale;
  const roughness = (grain?.roughness ?? 50) / 100;
  const tones = toneTable(settings);
  const curves = settings.pointCurve;
  const Table = data instanceof Float32Array ? Float32Array : Uint8ClampedArray;
  const tables = curves && ['red', 'green', 'blue'].map(key => Table.from({ length: 256 },
    (_, x) => curveOutput(curves[key], curveOutput(curves.composite, x))));
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    let r = data[i] * red, g = data[i + 1] * green, b = data[i + 2] * blue;
    if (hsl) {
      const hi = Math.max(r, g, b), lo = Math.min(r, g, b), range = hi - lo;
      if (range > 0) {
        const h = Math.round(60 * (hi === r ? ((g - b) / range + 6) % 6 :
          hi === g ? (b - r) / range + 2 : (r - g) / range + 4));
        const angle = 12 + h / 30 + hue[h];
        const light = (hi + lo) / 2 + lum[h] * range * 0.4;
        const amp = range * (1 + sat[h]) / 2;
        r = component(angle, light, amp);
        g = component(angle + 8, light, amp);
        b = component(angle + 4, light, amp);
      }
    }
    const y = 0.213 * r + 0.715 * g + 0.072 * b;
    const t = clamp(y / 255), dark = 1 - t;
    let value = y + (y - 127.5) * contrast / 100 + (y - 170) * dehaze / 150 +
      4 * t * dark * (dark * shadows + t * highlights) + dark ** 4 * blacks + t ** 4 * whites;
    if (broad) {
      const delta = .213 * (data[i] - broad[i]) + .715 * (data[i + 1] - broad[i + 1]) + .072 * (data[i + 2] - broad[i + 2]);
      value += delta * clarity / 100;
    }
    if (vignette) {
      const x = ((i / 4) % width + 0.5) * 2 / width - 1;
      const v = (Math.floor(i / (4 * width)) + 0.5) * 2 / height - 1;
      const radius = Math.sqrt(x * x + v * v);
      const target = roundness > 0 ? Math.sqrt((x * width) ** 2 + (v * height) ** 2) / aspect :
        Math.max(Math.abs(x), Math.abs(v));
      const distance = radius + Math.abs(roundness) * (target - radius);
      const fade = clamp((distance - (.4 + .8 * midpoint)) / (1.5 * feather) + .5);
      value += vignette * fade * fade * (3 - 2 * fade) * (vignette > 0 ? 255 - value : value);
    }
    if (noise) {
      value += filmNoise((i / 4) % width, Math.floor(i / (4 * width)), size, roughness, pageScale) * noise * 100;
    }
    const muted = 1 - clamp((Math.max(r, g, b) - Math.min(r, g, b)) / 255);
    const scale = (1 + saturation / 100) * (1 + muted * vibrance / 100) * (1 + contrast / 100) * (1 + dehaze / 150);
    data[i] = value + (r - y) * scale;
    data[i + 1] = value + (g - y) * scale;
    data[i + 2] = value + (b - y) * scale;
    if (tables) {
      for (let c = 0; c < 3; c++) {
        const x = Math.max(0, Math.min(255, data[i + c]));
        const lo = Math.floor(x);
        data[i + c] = tables[c][lo] + (x - lo) * (tables[c][Math.min(255, lo + 1)] - tables[c][lo]);
      }
    }
    if (tones) {
      const offset = 3 * Math.round(t * 255);
      for (let c = 0; c < 3; c++) data[i + c] += tones[offset + c];
    }
  }
}
