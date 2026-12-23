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
};

const balance = { cyanRed: 0, magentaGreen: 0, yellowBlue: 0 };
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
  };
  return { type, ...defaults[type] };
}

const clamp = v => Math.max(0, Math.min(1, v));
const luminance = (r, g, b) => .299 * r + .587 * g + .114 * b;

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

export function adjustWords(data, adjustment, opacity, coverage) {
  if (!Object.hasOwn(adjustmentNames, adjustment?.type)) return false;
  const transform = makeTransform({ ...defaultAdjustment(adjustment.type), ...adjustment }, true);
  const rgb = new Float64Array(3);
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    const strength = coverage ? opacity * coverage(i >> 2) : opacity;
    if (!strength) continue;
    transform(rgb, 0, data[i] / 257, data[i + 1] / 257, data[i + 2] / 257);
    for (let c = 0; c < 3; c++) {
      const value = Math.min(65535, Math.max(0, rgb[c] * 257));
      data[i + c] = Math.round(data[i + c] + (value - data[i + c]) * strength);
    }
  }
  return true;
}

// Process strips so a large export doesn't need several more full-size canvases.
// Preserve the backdrop alpha even for translucent pixels and non-normal blends.
export function applyAdjustment(ctx, adjustment, opacity = 1, maskCanvas = null, blend = 'source-over') {
  if (!Object.hasOwn(adjustmentNames, adjustment?.type) || opacity <= 0) return;
  const transform = makeTransform({ ...defaultAdjustment(adjustment.type), ...adjustment });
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
        const fraction = alpha ? opacity * alpha[i + 3] / 255 : opacity;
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
