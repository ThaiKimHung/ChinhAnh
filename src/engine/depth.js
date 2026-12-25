import { cameraRaw } from './cameraRaw.js';
import { addGrain, filterPixels, mixFilter, mosaic, unsharp } from './smartFilters.js';
import { convertProfile } from './colorProfiles.js';

const word = value => Math.round(Math.min(65535, Math.max(0, value)));

// Plain loops: `TypedArray.from` with a callback took 5 seconds on 24 megapixels.
export function changeDepth(data, bits) {
  const deep = data instanceof Uint16Array;
  if (bits === 16 ? deep : bits !== 8 || !deep) return data;
  const out = bits === 16 ? new Uint16Array(data.length) : new Uint8ClampedArray(data.length);
  if (bits === 16) for (let i = 0; i < out.length; i++) out[i] = data[i] * 257;
  else for (let i = 0; i < out.length; i++) out[i] = data[i] / 257;
  return out;
}

export function pixelsFor(image, bits, space) {
  const { width, height, colorSpace = 'srgb' } = image;
  let data = image.data;
  if (bits === 16) data = changeDepth(data, 16);
  if (space !== colorSpace) data = convertProfile(data, colorSpace, space);
  return { width, height, data: changeDepth(data, bits) };
}

export function displayCanvas(image) {
  const { width, height, data } = pixelsFor(image, 8, 'srgb');
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const bytes = new Uint8ClampedArray(data.buffer, data.byteOffset, data.length);
  canvas.getContext('2d').putImageData(new ImageData(bytes, width, height), 0, 0);
  return canvas;
}

// Two sliding box passes in floating point. Canvas filters would truncate
// the lower bits of spatial detail before sharpening and noise reduction.
// A page `scale` times as large needs boxes that spread as many times as far; the pixels at their ends count in part.
function blurFloat(data, width, height, radius, scale = 1) {
  const result = new Float32Array(data.length);
  const line = new Float32Array(Math.max(width, height));
  const whole = Math.max(1, Math.min(512, Math.round(radius)));
  const size = Math.sqrt(scale ** 2 * ((2 * whole + 1) ** 2 - 1) + 1);
  const r = Math.floor((size - 1) / 2), end = (size - 1) / 2 - r;
  function pass(src, n, count, step, stride) {
    for (let j = 0; j < count; j++) for (let c = 0; c < 4; c++) {
      const offset = j * stride + c;
      for (let i = 0; i < n; i++) line[i] = src[offset + i * step];
      let sum = line[0] * r;
      for (let i = 0; i <= r; i++) sum += line[Math.min(i, n - 1)];
      for (let i = 0; i < n; i++) {
        result[offset + i * step] = sum / size;
        sum += line[Math.min(i + r + 1, n - 1)] - line[Math.max(0, i - r)];
      }
      if (end) for (let i = 0; i < n; i++) {
        result[offset + i * step] += end * (line[Math.min(i + r + 1, n - 1)] + line[Math.max(0, i - r - 1)]) / size;
      }
    }
  }
  pass(data, width, height, 4, width * 4);
  pass(result, height, width, width * 4, 4);
  return result;
}

// Bilinear interpolation in associated alpha avoids color fringes near cutouts.
export function interpolate(data, w, h, u, v, output, index) {
  u = Math.min(w - 1, Math.max(0, u));
  v = Math.min(h - 1, Math.max(0, v));
  const x = Math.floor(u), y = Math.floor(v), fx = u - x, fy = v - y;
  const a = (y * w + x) * 4, b = a + (x + 1 < w ? 4 : 0);
  const step = y + 1 < h ? w * 4 : 0;
  const wa = (1 - fx) * (1 - fy) * data[a + 3], wb = fx * (1 - fy) * data[b + 3];
  const wc = (1 - fx) * fy * data[a + step + 3], wd = fx * fy * data[b + step + 3];
  const alpha = wa + wb + wc + wd;
  if (!alpha) return;
  for (let c = 0; c < 3; c++) output[index + c] = word((wa * data[a + c] + wb * data[b + c] +
    wc * data[a + step + c] + wd * data[b + step + c]) / alpha);
  output[index + 3] = word(alpha);
}

export function sampleDepth(image, width, height, flipX = false, flipY = false, fit) {
  const { data, width: w, height: h } = image;
  if (w === width && h === height && !flipX && !flipY) return image;
  const output = new Uint16Array(width * height * 4);
  const scale = fit && (fit === 'contain' ? Math.min : Math.max)(width / w, height / h);
  const sx = scale ? 1 / scale : w / width, sy = scale ? 1 / scale : h / height;
  for (let y = 0; y < height; y++) {
    const v = (y + .5 - height / 2) * sy * (flipY ? -1 : 1) + h / 2 - .5;
    if (v < -.5 || v >= h - .5) continue;
    for (let x = 0; x < width; x++) {
      const u = (x + .5 - width / 2) * sx * (flipX ? -1 : 1) + w / 2 - .5;
      if (u >= -.5 && u < w - .5) interpolate(data, w, h, u, v, output, (y * width + x) * 4);
    }
  }
  return { width, height, data: output, colorSpace: image.colorSpace };
}

/** Draws a turned picture, pausing between bands of rows. */
export function* projectSteps(image, g) {
  const { width, height, data } = image;
  if (g.s === 0 && g.c === 1 && width === g.rw && height === g.rh) return image;
  const result = new Uint16Array(g.rw * g.rh * 4);
  for (let y = 0; y < g.rh; y++) {
    if (y % 128 === 0) yield;
    for (let x = 0; x < g.rw; x++) {
      const dx = x + .5 + g.left - g.x, dy = y + .5 + g.top - g.y;
      const u = (dx * g.c + dy * g.s) / g.w + .5;
      const v = (dy * g.c - dx * g.s) / g.h + .5;
      if (u >= 0 && u < 1 && v >= 0 && v < 1) {
        interpolate(data, width, height, u * width - .5, v * height - .5, result, (y * g.rw + x) * 4);
      }
    }
  }
  return { width: g.rw, height: g.rh, data: result, colorSpace: image.colorSpace };
}

export function projectDepth(image, g) {
  const steps = projectSteps(image, g);
  let step;
  do step = steps.next(); while (!step.done);
  return step.value;
}

function motionBlur(data, width, height, filter) {
  const radius = filter.distance.value;
  const angle = filter.angle * Math.PI / 180;
  const count = Math.max(2, Math.min(25, Math.round(radius) + 1));
  const out = new Float32Array(data.length);
  for (let j = 0; j < count; j++) {
    const d = (j / (count - 1) - .5) * radius;
    const dx = Math.round(Math.cos(angle) * d), dy = Math.round(-Math.sin(angle) * d);
    for (let y = Math.max(0, -dy); y < Math.min(height, height - dy); y++) {
      for (let x = Math.max(0, -dx); x < Math.min(width, width - dx); x++) {
        const i = (y * width + x) * 4, p = i + (dy * width + dx) * 4;
        for (let c = 0; c < 3; c++) out[i + c] += data[p + c] * data[p + 3];
        out[i + 3] += data[p + 3];
      }
    }
  }
  for (let i = 0; i < out.length; i += 4) {
    if (out[i + 3]) for (let c = 0; c < 3; c++) out[i + c] /= out[i + 3];
    out[i + 3] /= count;
  }
  return out;
}

export function developDepth(layer, width, height, maskAlpha) {
  const image = layer.highDepth;
  if (!image) return null;
  const sampled = sampleDepth(image, width, height, layer.flipX, layer.flipY, layer.fit);
  const stack = layer.smartFilters;
  const active = stack?.enabled ? stack.list.filter(f => f.enabled && f.opacity > 0) : [];
  if (!active.length) return sampled;
  const source = pixelsFor(sampled, 16, 'srgb').data;
  const data = new Float32Array(source.length);
  for (let i = 0; i < data.length; i++) data[i] = source[i] / 257;
  const blur = (radius, scale) => blurFloat(data, width, height, radius, scale);
  for (const { type, filter, opacity, blendMode } of active) {
    const original = opacity < 1 || blendMode !== 'normal' ? data.slice() : null;
    switch (type) {
      case 'camera raw': cameraRaw(data, width, height, filter, null, blur); break;
      case 'brightness/contrast': filterPixels(data, filter); break;
      case 'gaussian blur': data.set(blur(filter.radius.value)); break;
      case 'motion blur': data.set(motionBlur(data, width, height, filter)); break;
      case 'unsharp mask': unsharp(data, blur(filter.radius.value), filter); break;
      case 'add noise': addGrain(data, filter, width); break;
      case 'mosaic': mosaic(data, width, height, filter.cellSize.value); break;
      default: return null;
    }
    if (original) mixFilter(data, original, opacity, blendMode);
    for (let i = 0; i < data.length; i++) data[i] = Math.max(0, Math.min(255, data[i]));
  }
  const output = new Uint16Array(source.length);
  for (let i = 0; i < output.length; i++) {
    const strength = maskAlpha ? maskAlpha[i | 3] / 255 : 1;
    output[i] = word(source[i] + (data[i] * 257 - source[i]) * strength);
  }
  return { width, height, data: output, colorSpace: 'srgb' };
}
