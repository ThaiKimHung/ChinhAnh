import { createBlankCanvas } from './canvasUtils.js';

export const adjustmentNames = {
  'brightness/contrast': 'Độ sáng và tương phản',
  'hue/saturation': 'Đổi tông màu',
  vibrance: 'Độ rực màu',
  exposure: 'Phơi sáng',
  levels: 'Điểm đen và trắng',
  curves: 'Đường cong sáng',
  'color balance': 'Cân bằng màu',
  'black & white': 'Ảnh đen trắng',
  threshold: 'Đen trắng hai mức',
  posterize: 'Giảm số màu',
  invert: 'Đảo màu',
  'photo filter': 'Bộ lọc màu ảnh',
  'channel mixer': 'Trộn kênh màu',
  'color lookup': 'Bảng tra màu',
  'gradient map': 'Ánh xạ dải màu',
  'selective color': 'Chỉnh màu chọn lọc',
};

export const selectiveRanges = ['reds', 'yellows', 'greens', 'cyans', 'blues', 'magentas', 'whites', 'neutrals', 'blacks'];

const balance = { cyanRed: 0, magentaGreen: 0, yellowBlue: 0 };
const mix = (red, green, blue) => ({ red, green, blue, constant: 0 });
export function defaultAdjustment(type = 'brightness/contrast') {
  const defaults = {
    'brightness/contrast': { brightness: 0, contrast: 0, useLegacy: false },
    'hue/saturation': { master: { hue: 0, saturation: 0, lightness: 0 } },
    vibrance: { vibrance: 0, saturation: 0 },
    exposure: { exposure: 0, offset: 0, gamma: 1 },
    levels: { channels: [{ shadowInput: 0, highlightInput: 255, shadowOutput: 0, highlightOutput: 255, midtoneInput: 1 }] },
    curves: { channels: [[0, 64, 128, 192, 255].map(input => ({ input, output: input }))] },
    'color balance': { shadows: { ...balance }, midtones: { ...balance }, highlights: { ...balance }, preserveLuminosity: true },
    'black & white': { reds: 40, yellows: 60, greens: 40, cyans: 60, blues: 20, magentas: 80 },
    threshold: { level: 128 }, posterize: { levels: 4 },
    'photo filter': { color: { r: 236, g: 138, b: 0 }, density: .25, preserveLuminosity: true },
    'channel mixer': { monochrome: false, red: mix(100, 0, 0), green: mix(0, 100, 0), blue: mix(0, 0, 100), gray: mix(40, 40, 20) },
    'gradient map': { gradientType: 'solid', reverse: false, smoothness: 1,
      colorStops: [0, 1].map(location => ({ location, midpoint: .5, color: { r: location * 255, g: location * 255, b: location * 255 } })),
      opacityStops: [0, 1].map(location => ({ location, midpoint: .5, opacity: 1 })) },
    'selective color': { mode: 'relative', ...Object.fromEntries(selectiveRanges.map(k => [k, { c: 0, m: 0, y: 0, k: 0 }])) },
  };
  return { type, ...defaults[type] };
}

const clamp = v => Math.max(0, Math.min(1, v));
const luminance = (r, g, b) => .299 * r + .587 * g + .114 * b;
// Values come from files and drafts: anything not finite counts as neutral.
const limit = (v, max, min = -max) => Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : 0;

// Lab (D50) to sRGB: Bradford-adapted matrix and transfer curve from brucelindbloom.com.
function labToRgb(l, a, b) {
  const fy = (l + 16) / 116;
  const [x, y, z] = [fy + a / 500, fy, fy - b / 200].map((f, i) =>
    (f ** 3 > 216 / 24389 ? f ** 3 : (116 * f - 16) * 27 / 24389) * [.96422, 1, .82521][i]);
  return [
    3.1338561 * x - 1.6168667 * y - .4906146 * z,
    -.9787684 * x + 1.9161415 * y + .033454 * z,
    .0719453 * x - .2289914 * y + 1.4052427 * z,
  ].map(v => 255 * (v <= .0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - .055));
}

// ag-psd colour to 0..255 RGB; null for models that would need colour management (CMYK, gray).
function toRgb(color) {
  if (!color) return null;
  let rgb;
  if ('r' in color) rgb = [color.r, color.g, color.b];
  else if ('fr' in color) rgb = [color.fr * 255, color.fg * 255, color.fb * 255];
  else if ('h' in color) rgb = [5, 3, 1].map(n => {
    const k = (n + color.h * 6) % 6;
    return 255 * color.b * (1 - color.s * clamp(Math.min(k, 4 - k)));
  });
  else if ('l' in color) rgb = labToRgb(color.l * 100, color.a * (color.a < 0 ? 128 : 127), color.b * (color.b < 0 ? 128 : 127));
  return rgb?.every(Number.isFinite) ? rgb.map(v => Math.max(0, Math.min(255, v))) : null;
}

export function colorHex(color) {
  return '#' + (toRgb(color) ?? [0, 0, 0]).map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
}

// shortcut: tables up to 65 points and 16 MB of text; raise both if larger LUTs turn up.
const LUT_SIZE = 65, LUT_BYTES = 16e6;
const validSize = n => Number.isInteger(n) && n >= 2 && n <= LUT_SIZE;
const lutLines = text => text.split(/[\r\n]+/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));

// Adobe/Resolve .cube: red changes fastest.
function parseCube(text) {
  let size, min = [0, 0, 0], max = [1, 1, 1];
  const values = [];
  for (const line of lutLines(text)) {
    const [key, ...rest] = line.split(/\s+/);
    if (key === 'TITLE') continue;
    if (key === 'LUT_3D_SIZE') size = Number(rest[0]);
    else if (key === 'DOMAIN_MIN') min = rest.map(Number);
    else if (key === 'DOMAIN_MAX') max = rest.map(Number);
    else if (key === 'LUT_3D_INPUT_RANGE') [min, max] = [0, 1].map(i => Array(3).fill(Number(rest[i]))); // DaVinci Resolve
    else {
      const row = [key, ...rest].map(Number);
      if (row.length !== 3 || !row.every(Number.isFinite) || values.length >= 3 * LUT_SIZE ** 3) return null;
      values.push(...row);
    }
  }
  if (!validSize(size) || values.length !== 3 * size ** 3 || min.length !== 3 || max.length !== 3 ||
      !min.every((v, c) => Number.isFinite(v) && Number.isFinite(max[c]) && max[c] > v)) return null;
  return { size, min, max, table: Float32Array.from(values) };
}

// Autodesk/Lustre .3dl: an input shaper line, then integer triples with blue changing fastest.
function parse3dl(text) {
  let bits, shaper;
  const rows = [];
  for (const line of lutLines(text)) {
    const mesh = /^mesh\s+\d+\s+(\d+)$/i.exec(line);
    if (mesh) bits = Number(mesh[1]);
    if (/[a-z]/i.test(line)) continue;
    const row = line.split(/\s+/).map(Number);
    if (!row.every(v => Number.isFinite(v) && v >= 0)) return null;
    if (!shaper) shaper = row;
    else if (row.length !== 3 || rows.length >= LUT_SIZE ** 3) return null;
    else rows.push(row);
  }
  const size = shaper?.length, end = shaper?.at(-1);
  // Only evenly spaced input points; a real shaper curve stays preserved only.
  if (!validSize(size) || rows.length !== size ** 3 || !(end > 0) ||
      shaper.some((v, i) => Math.abs(v - end * i / (size - 1)) > end * .002 + 1)) return null;
  const peak = rows.reduce((high, row) => Math.max(high, ...row), 0);
  const scale = bits >= 8 && bits <= 16 ? 2 ** bits - 1 : [255, 1023, 4095, 16383, 65535].find(v => v >= peak);
  if (!scale) return null;
  const table = new Float32Array(rows.length * 3);
  rows.forEach((row, n) => {
    const r = Math.floor(n / size ** 2), g = Math.floor(n / size) % size, b = n % size;
    table.set(row.map(v => v / scale), 3 * (r + size * (g + size * b)));
  });
  return { size, min: [0, 0, 0], max: [1, 1, 1], table };
}

const lutCache = new WeakMap();
function readLut({ lookupType, lutFormat, dataOrder, lut3DFileData: data }) {
  const parse = { cube: parseCube, '3dl': parse3dl }[lutFormat];
  if ((lookupType && lookupType !== '3dlut') || dataOrder === 'bgr' || !parse ||
      !(data instanceof Uint8Array) || data.length > LUT_BYTES) return null;
  if (!lutCache.has(data)) lutCache.set(data, parse(new TextDecoder().decode(data)));
  return lutCache.get(data);
}

/** A color lookup adjustment from a .cube or .3dl file, stored the way Photoshop does. */
export async function lutAdjustment(file) {
  const [, name, format] = /^(.*)\.(cube|3dl)$/i.exec(file.name) ?? [];
  if (!format) throw new Error('Hãy chọn tệp LUT có đuôi .cube hoặc .3dl.');
  if (file.size > LUT_BYTES) throw new Error('Tệp LUT quá lớn. Giới hạn là 16 MB.');
  const adjustment = { type: 'color lookup', lookupType: '3dlut', name, lutFormat: format.toLowerCase(), dataOrder: 'rgb',
    lut3DFileName: file.name, lut3DFileData: new Uint8Array(await file.arrayBuffer()) };
  if (!readLut(adjustment)) throw new Error(`Không đọc được bảng màu trong “${file.name}”. Cần LUT 3D tối đa ${LUT_SIZE} điểm mỗi chiều.`);
  return adjustment;
}

export function curveOutput(points, x) {
  if (!points?.length) return x;
  const right = points.findIndex(point => point.input >= x);
  if (right < 0) return points.at(-1).output;
  if (!right) return points[0].output;
  const a = points[right - 1], b = points[right];
  return a.output + (x - a.input) * (b.output - a.output) / (b.input - a.input);
}

function channel(a, index, x) {
  const c = a.channels?.[index];
  if (a.type === 'curves') {
    if (a.values) return a.values[index]?.[Math.round(x)] ?? x;
    return curveOutput(c, x);
  }
  if (!c) return x;
  const level = clamp((x - c.shadowInput) / Math.max(1, c.highlightInput - c.shadowInput));
  return c.shadowOutput + (c.highlightOutput - c.shadowOutput) * level ** (1 / c.midtoneInput);
}

// Compile the expensive nonlinear functions once per slider change.
function table(a, index, precise) {
  const Values = precise ? Float32Array : Uint8ClampedArray;
  return Values.from({ length: precise ? 65536 : 256 }, (_, code) => {
    const x = precise ? code / 257 : code;
    switch (a.type) {
      case 'levels':
      case 'curves': return channel(a, 0, channel(a, index, x));
      case 'brightness/contrast':
        return (x - 127.5) * (1 + a.contrast / 100) + 127.5 + a.brightness;
      case 'exposure':
        return 255 * clamp((x / 255) ** 2.2 * 2 ** a.exposure + a.offset) ** (1 / (2.2 * a.gamma));
      case 'invert': return 255 - x;
      case 'posterize': return Math.round(x * (a.levels - 1) / 255) * 255 / (a.levels - 1);
    }
  });
}

const change = (x, amount) => amount > 0 ? x + (1 - x) * amount / 100 : x * (1 + amount / 100);
function hueComponent(angle, lightness, amplitude) {
  const k = angle % 12;
  return 255 * (lightness - amplitude * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
}

function makeTransform(a, precise = false) {
  switch (a.type) {
    case 'hue/saturation':
    case 'black & white': {
      const mix = [a.reds, a.yellows, a.greens, a.cyans, a.blues, a.magentas, a.reds];
      const settings = { hue: 0, saturation: 0, lightness: 0, ...(a.colorize ? a.colorization : a.master) };
      return (d, i, r, g, b) => {
        const high = Math.max(r, g, b), low = Math.min(r, g, b), range = high - low;
        const hue = !range ? 0 : high === r ? ((g - b) / range + 6) % 6 :
          high === g ? (b - r) / range + 2 : (r - g) / range + 4;
        if (a.type === 'black & white') {
          const j = Math.floor(hue), t = hue - j;
          d[i] = d[i + 1] = d[i + 2] = low + range * (mix[j] * (1 - t) + mix[j + 1] * t) / 100;
          return;
        }
        const l = (high + low) / 510;
        const light = change(l, settings.lightness);
        const sat = a.colorize ? settings.saturation / 100 :
          range ? change(range / (255 * (1 - Math.abs(2 * l - 1))), settings.saturation) : 0;
        const angle = (a.colorize ? 0 : hue * 2) + settings.hue / 30 + 12;
        const amp = sat * Math.min(light, 1 - light);
        d[i] = hueComponent(angle, light, amp);
        d[i + 1] = hueComponent(angle + 8, light, amp);
        d[i + 2] = hueComponent(angle + 4, light, amp);
      };
    }
    case 'threshold': return (d, i, r, g, b) => {
      d[i] = d[i + 1] = d[i + 2] = luminance(r, g, b) >= a.level ? 255 : 0;
    };
    case 'vibrance': return (d, i, r, g, b) => {
      const y = luminance(r, g, b);
      const muted = 1 - (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
      const amount = (1 + a.saturation / 100) * (1 + muted * a.vibrance / 100);
      d[i] = y + (r - y) * amount;
      d[i + 1] = y + (g - y) * amount;
      d[i + 2] = y + (b - y) * amount;
    };
    // Multiply by the filter colour, mix by density (common approximation); luminosity is restored
    // with SetLum/ClipColor from the W3C Compositing and Blending spec.
    case 'photo filter': {
      const color = toRgb(a.color);
      if (!color) return null;
      const density = limit(a.density, 1, 0);
      const [fr, fg, fb] = color.map(v => 1 + density * (v / 255 - 1));
      return (d, i, r, g, b) => {
        let x = r * fr, y = g * fg, z = b * fb;
        if (a.preserveLuminosity && density) {
          const lum = luminance(r, g, b), shift = lum - luminance(x, y, z);
          x += shift; y += shift; z += shift;
          const low = Math.min(x, y, z), high = Math.max(x, y, z);
          if (low < 0) {
            const k = lum / (lum - low);
            x = lum + (x - lum) * k; y = lum + (y - lum) * k; z = lum + (z - lum) * k;
          }
          if (high > 255) {
            const k = (255 - lum) / (high - lum);
            x = lum + (x - lum) * k; y = lum + (y - lum) * k; z = lum + (z - lum) * k;
          }
        }
        d[i] = x; d[i + 1] = y; d[i + 2] = z;
      };
    }
    // Weighted sum of the source channels plus a constant, in percent (Adobe's Channel Mixer help).
    case 'channel mixer': {
      const rows = (a.monochrome ? ['gray', 'gray', 'gray'] : ['red', 'green', 'blue'])
        .map(name => ['red', 'green', 'blue', 'constant'].map(k => limit(a[name]?.[k], 200) / 100));
      return (d, i, r, g, b) => {
        for (let c = 0; c < 3; c++) {
          const m = rows[c];
          d[i + c] = m[0] * r + m[1] * g + m[2] * b + m[3] * 255;
        }
      };
    }
    // Luminance picks a point on the gradient; segments are linear around the left stop's midpoint,
    // as effects16.js does. Photoshop's smoothness spline and transparency stops are not applied.
    case 'gradient map': {
      const stops = (Array.isArray(a.colorStops) ? a.colorStops : [])
        .map(stop => ({ at: stop?.location, mid: stop?.midpoint, rgb: toRgb(stop?.color) }));
      if (a.gradientType === 'noise' || !stops.length || !stops.every(s => s.rgb && Number.isFinite(s.at))) return null;
      stops.sort((x, y) => x.at - y.at);
      return (d, i, r, g, b) => {
        const y = luminance(r, g, b) / 255, t = a.reverse ? 1 - y : y;
        let j = 0;
        while (j < stops.length - 1 && stops[j].at < t) j++;
        const left = stops[Math.max(0, j - 1)], right = stops[j];
        const u = clamp((t - left.at) / (right.at - left.at || 1));
        const mid = Number.isFinite(left.mid) ? Math.max(.001, Math.min(.999, left.mid)) : .5;
        const f = u < mid ? .5 * u / mid : .5 + .5 * (u - mid) / (1 - mid);
        for (let c = 0; c < 3; c++) d[i + c] = left.rgb[c] + (right.rgb[c] - left.rgb[c]) * f;
      };
    }
    // Reverse-engineered approximation used by FFmpeg (libavfilter/vf_selectivecolor.c).
    case 'selective color': {
      const settings = selectiveRanges.map(range => ['c', 'm', 'y', 'k'].map(k => limit(a[range]?.[k], 100) / 100));
      const value = [0, 0, 0], sum = [0, 0, 0];
      const add = (range, weight) => {
        if (weight <= 0) return;
        const set = settings[range];
        for (let c = 0; c < 3; c++) {
          let delta = (-1 - set[c]) * set[3] - set[c];
          if (a.mode !== 'absolute') delta *= 1 - value[c];
          sum[c] += Math.max(-value[c], Math.min(1 - value[c], delta)) * weight;
        }
      };
      return (d, i, r, g, b) => {
        value[0] = r / 255; value[1] = g / 255; value[2] = b / 255;
        sum.fill(0);
        const [x, y, z] = value;
        const high = Math.max(x, y, z), low = Math.min(x, y, z), middle = x + y + z - high - low;
        add(x === high ? 0 : y === high ? 2 : 4, high - middle);
        add(x === low ? 3 : y === low ? 5 : 1, middle - low);
        add(6, 2 * low - 1);
        add(7, 1 - (Math.abs(2 * high - 1) + Math.abs(2 * low - 1)) / 2);
        add(8, 1 - 2 * high);
        d[i] = r + sum[0] * 255; d[i + 1] = g + sum[1] * 255; d[i + 2] = b + sum[2] * 255;
      };
    }
    // Tetrahedral interpolation (Kasson et al.) on the file's own table, in float.
    case 'color lookup': {
      const lut = readLut(a);
      if (!lut) return null;
      const { size, min, max, table: cells } = lut;
      const rs = 3, gs = 3 * size, bs = 3 * size * size;
      const at = (v, c) => clamp((v / 255 - min[c]) / (max[c] - min[c])) * (size - 1);
      return (d, i, r, g, b) => {
        const x = at(r, 0), y = at(g, 1), z = at(b, 2);
        const xi = Math.min(size - 2, Math.floor(x)), yi = Math.min(size - 2, Math.floor(y)), zi = Math.min(size - 2, Math.floor(z));
        let u = x - xi, v = y - yi, w = z - zi, first = rs, second = gs, third = bs, swap;
        if (u < v) { swap = u; u = v; v = swap; swap = first; first = second; second = swap; }
        if (v < w) { swap = v; v = w; w = swap; swap = second; second = third; third = swap; }
        if (u < v) { swap = u; u = v; v = swap; swap = first; first = second; second = swap; }
        const p = xi * rs + yi * gs + zi * bs;
        for (let c = 0; c < 3; c++) {
          d[i + c] = 255 * ((1 - u) * cells[p + c] + (u - v) * cells[p + first + c] +
            (v - w) * cells[p + first + second + c] + w * cells[p + rs + gs + bs + c]);
        }
      };
    }
    case 'color balance': {
      const shifts = ['cyanRed', 'magentaGreen', 'yellowBlue'].map(k =>
        Float32Array.from({ length: 256 }, (_, n) => {
          const s = clamp(1 - n / 128), h = clamp(n / 128 - 1);
          return s * a.shadows[k] + (1 - s - h) * a.midtones[k] + h * a.highlights[k];
        }));
      return (d, i, r, g, b) => {
        const y = Math.round(luminance(r, g, b));
        const dr = shifts[0][y], dg = shifts[1][y], db = shifts[2][y];
        const offset = a.preserveLuminosity ? luminance(dr, dg, db) : 0;
        d[i] = r + dr - offset;
        d[i + 1] = g + dg - offset;
        d[i + 2] = b + db - offset;
      };
    }
    default: {
      const red = table(a, 1, precise), green = table(a, 2, precise), blue = table(a, 3, precise);
      return (d, i, r, g, b) => {
        d[i] = red[precise ? Math.round(r * 257) : r];
        d[i + 1] = green[precise ? Math.round(g * 257) : g];
        d[i + 2] = blue[precise ? Math.round(b * 257) : b];
      };
    }
  }
}

// null when the settings are only preserved: unknown type, noise gradient, unreadable LUT or colour.
function compile(adjustment, precise) {
  if (!Object.hasOwn(adjustmentNames, adjustment?.type)) return null;
  return makeTransform({ ...defaultAdjustment(adjustment.type), ...adjustment }, precise);
}

export const canPreview = adjustment => !!compile(adjustment);

const byte = v => Math.min(255, Math.max(0, v));

export function adjustWords(data, adjustment, opacity, coverage, limit) {
  const transform = compile(adjustment, true);
  if (!transform) return false;
  const rgb = new Float64Array(3);
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    let strength = coverage ? opacity * coverage(i >> 2) : opacity;
    if (!strength) continue;
    transform(rgb, 0, data[i] / 257, data[i + 1] / 257, data[i + 2] / 257);
    if (limit) strength *= limit(byte(rgb[0]), byte(rgb[1]), byte(rgb[2]), data[i] / 257, data[i + 1] / 257, data[i + 2] / 257);
    for (let c = 0; c < 3; c++) {
      const value = Math.min(65535, Math.max(0, rgb[c] * 257));
      data[i + c] = Math.round(data[i + c] + (value - data[i + c]) * strength);
    }
  }
  return true;
}

// Process strips so a large export doesn't need several more full-size canvases.
// Preserve the backdrop alpha even for translucent pixels and non-normal blends.
export function applyAdjustment(ctx, adjustment, opacity = 1, maskCanvas = null, blend = 'source-over', limit = null) {
  const transform = opacity > 0 && compile(adjustment);
  if (!transform) return;
  const { width, height } = ctx.canvas;
  const rows = Math.min(height, Math.max(1, Math.floor(524288 / width)));
  const mask = maskCanvas?.getContext('2d');
  const scratch = blend !== 'source-over' && blend !== 'normal' ? createBlankCanvas(width, rows) : null;
  try {
    for (let y = 0; y < height; y += rows) {
      const h = Math.min(rows, height - y);
      const original = ctx.getImageData(0, y, width, h);
      const alpha = mask?.getImageData(0, y, width, h).data;
      const out = original.data;
      const adjusted = scratch ? ctx.createImageData(width, h) : original;
      const d = adjusted.data;
      for (let i = 0; i < out.length; i += 4) {
        if (!out[i + 3]) continue;
        const r = out[i], g = out[i + 1], b = out[i + 2];
        transform(d, i, r, g, b);
        let fraction = alpha ? opacity * alpha[i + 3] / 255 : opacity;
        if (limit) fraction *= limit(d[i], d[i + 1], d[i + 2], r, g, b);
        if (scratch) d[i + 3] = fraction * 255;
        else if (fraction !== 1) {
          d[i] = r + fraction * (d[i] - r);
          d[i + 1] = g + fraction * (d[i + 1] - g);
          d[i + 2] = b + fraction * (d[i + 2] - b);
        }
      }
      if (scratch) {
        scratch.getContext('2d').putImageData(adjusted, 0, 0);
        // Blend against opaque RGB so Canvas does not fade the correction at translucent edges.
        const coverage = new Uint8Array(width * h);
        for (let i = 3; i < out.length; i += 4) {
          coverage[i >> 2] = out[i];
          out[i] = 255;
        }
        ctx.putImageData(original, 0, y);
        ctx.save();
        try {
          ctx.globalCompositeOperation = blend;
          ctx.drawImage(scratch, 0, y);
          out.set(ctx.getImageData(0, y, width, h).data);
        } finally {
          ctx.restore();
          for (let i = 3; i < out.length; i += 4) out[i] = coverage[i >> 2];
          ctx.putImageData(original, 0, y);
        }
      } else ctx.putImageData(original, 0, y);
    }
  } finally {
    if (scratch) scratch.width = scratch.height = 0;
  }
}
