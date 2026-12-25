import { createBlankCanvas } from './canvasUtils.js';
import { blurredPixels } from './canvasBlur.js';
import { cameraRaw, pixelSample } from './cameraRaw.js';

const px = value => ({ units: 'Pixels', value });
export const filterTypes = {
  'brightness/contrast': ['Sáng và tương phản', 'Brightness/Contrast', { brightness: 15, contrast: 5, useLegacy: false }],
  'camera raw': ['Camera Raw', 'Camera Raw Filter', { saturation: 0 }],
  'gaussian blur': ['Làm mờ ảnh', 'Gaussian Blur', { radius: px(5) }],
  'motion blur': ['Mờ chuyển động', 'Motion Blur', { angle: 0, distance: px(24) }],
  'unsharp mask': ['Tăng nét', 'Unsharp Mask', { radius: px(2), amount: 0.8, threshold: 3 }],
  'add noise': ['Hạt phim', 'Add Noise', { amount: 0.06, distribution: 'uniform', monochromatic: true, randomSeed: 1345 }],
  mosaic: ['Ô vuông', 'Mosaic', { cellSize: px(16) }],
};

export function createFilter(type, overrides) {
  const [, name, defaults] = filterTypes[type];
  return {
    type, name, filter: { ...defaults, ...overrides },
    enabled: true, opacity: 1, blendMode: 'normal', hasOptions: true,
    foregroundColor: { r: 0, g: 0, b: 0 }, backgroundColor: { r: 255, g: 255, b: 255 },
  };
}

const sizes = { 'gaussian blur': 'radius', 'unsharp mask': 'radius', 'motion blur': 'distance', mosaic: 'cellSize' };

/**
 * The layer for a page of `width` by `height`. Sizes of its filters in pixels belong to a page of `layer.filterPage`; they
 * follow the scale at which `photo` is drawn, which cropping one side of the page may leave alone.
 */
export function filtersForPage(layer, width, height, photo) {
  const { filterPage: from, smartFilters: stack } = layer;
  if (!from || !stack || !photo || (from.width === width && from.height === height)) return layer;
  const fit = layer.fit === 'contain' ? Math.min : Math.max;
  const scale = page => fit(layer.width * page.width / photo.width, layer.height * page.height / photo.height);
  const factor = scale({ width, height }) / scale(from);
  const list = stack.list.map(item => {
    if (item.type === 'camera raw' || item.type === 'add noise') return { ...item, filter: { ...item.filter, scale: factor } };
    const key = sizes[item.type], size = item.filter?.[key];
    return size ? { ...item, filter: { ...item.filter, [key]: { ...size, value: size.value * factor } } } : item;
  });
  return { ...layer, filterPage: { width, height }, smartFilters: { ...stack, list } };
}

export function filterPixels(data, { brightness = 0, contrast = 0, saturation = 0 }) {
  const scale = (1 + brightness / 100) * (1 + contrast / 100);
  const bias = -127.5 * contrast / 100;
  for (let i = 0; i < data.length; i += 4) {
    const luma = 0.213 * data[i] + 0.715 * data[i + 1] + 0.072 * data[i + 2];
    for (let j = i; j < i + 3; j++) {
      data[j] = (data[j] + (data[j] - luma) * saturation / 100) * scale + bias;
    }
  }
}


export const filterBlends = {
  normal: 'Bình thường',
  multiply: 'Nhân tối',
  screen: 'Làm sáng',
  overlay: 'Phủ tương phản',
  lighten: 'Giữ vùng sáng',
  darken: 'Giữ vùng tối',
};

export function mixFilter(data, original, opacity, mode) {
  for (let i = 0; i < data.length; i++) {
    const a = original[i], b = data[i];
    let mixed = b;
    if ((i & 3) !== 3) {
      switch (mode) {
        case 'multiply': mixed = a * b / 255; break;
        case 'screen': mixed = 255 - (255 - a) * (255 - b) / 255; break;
        case 'overlay': mixed = a < 128 ? 2 * a * b / 255 : 255 - 2 * (255 - a) * (255 - b) / 255; break;
        case 'darken': mixed = Math.min(a, b); break;
        case 'lighten': mixed = Math.max(a, b); break;
      }
    }
    data[i] = a + (mixed - a) * opacity;
  }
}

// A seeded generator keeps grain stable across redraws, undo and reopening.
export function addGrain(data, { randomSeed, amount, distribution, monochromatic, scale = 1 }, width) {
  let seed = randomSeed | 0, x, y, shift;
  // On a page `scale` times as large, a grain is as wide, or it would hardly be seen. It cannot be less than a pixel, only fainter.
  amount *= Math.min(1, scale);
  const uniform = scale <= 1 ? () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296) - 0.5
    : () => pixelSample(x, y, scale, shift += 4099);
  const sample = distribution === 'gaussian' ? () => uniform() + uniform() + uniform() : () => 2 * uniform();
  for (let i = 0; i < data.length; i += 4) {
    x = i / 4 % width;
    y = Math.floor(i / 4 / width);
    shift = randomSeed | 0;
    const grain = sample();
    for (let c = 0; c < 3; c++) data[i + c] += (monochromatic || !c ? grain : sample()) * amount * 255;
  }
}

/**
 * The settings for a PSD, where a grain is always one pixel: more of it looks as strong. Photoshop goes to 400%.
 * shortcut: from about 20% on, this much grain lightens the darkest tones and darkens the lightest; store the page in the PSD to be exact.
 */
export function grainForPsd({ scale, ...settings }) {
  return { ...settings, amount: Math.min(4, settings.amount * scale) };
}

export function unsharp(data, blurred, { amount, threshold }) {
  for (let i = 0; i < data.length; i++) {
    if ((i & 3) === 3) continue;
    const diff = data[i] - blurred[i];
    if (Math.abs(diff) >= threshold) data[i] += amount * diff;
  }
}

export function mosaic(data, w, h, size) {
  const cell = Math.max(2, Math.round(size));
  for (let y = 0; y < h; y += cell) {
    for (let x = 0; x < w; x += cell) {
      const endY = Math.min(y + cell, h), endX = Math.min(x + cell, w);
      let r = 0, g = 0, b = 0, a = 0;
      for (let j = y; j < endY; j++) {
        for (let i = 4 * (j * w + x); i < 4 * (j * w + endX); i += 4) {
          const alpha = data[i + 3];
          r += data[i] * alpha;
          g += data[i + 1] * alpha;
          b += data[i + 2] * alpha;
          a += alpha;
        }
      }
      if (!a) continue;
      for (let j = y; j < endY; j++) {
        for (let i = 4 * (j * w + x); i < 4 * (j * w + endX); i += 4) {
          data[i] = r / a;
          data[i + 1] = g / a;
          data[i + 2] = b / a;
        }
      }
    }
  }
}

function motion(surface, { angle, distance }) {
  const { width, height } = surface;
  const temp = createBlankCanvas(width, height);
  try {
    const ctx = temp.getContext('2d');
    const samples = Math.max(2, Math.min(25, Math.round(distance.value) + 1));
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 1 / samples;
    const radians = angle * Math.PI / 180;
    for (let i = 0; i < samples; i++) {
      const t = distance.value * (i / (samples - 1) - 0.5);
      ctx.drawImage(surface, Math.cos(radians) * t, -Math.sin(radians) * t);
    }
    return ctx.getImageData(0, 0, width, height).data;
  } finally {
    temp.width = 0;
  }
}

export function renderSmartFilters(ctx, paint, w, h, stack) {
  const active = stack.enabled && stack.list.filter(item => item.enabled && item.opacity > 0 && filterTypes[item.type]);
  if (!active?.length) return paint(ctx);
  const surface = createBlankCanvas(Math.ceil(w), Math.ceil(h));
  try {
    const target = surface.getContext('2d', { willReadFrequently: true });
    paint(target);
    const { width, height } = surface;
    const pixels = target.getImageData(0, 0, width, height);
    const data = pixels.data;
    for (const { type, filter, opacity, blendMode } of active) {
      const original = opacity < 1 || blendMode !== 'normal' ? data.slice() : null;
      switch (type) {
        case 'add noise': addGrain(data, filter, width); break;
        case 'mosaic': mosaic(data, width, height, filter.cellSize.value); break;
        case 'motion blur': data.set(motion(surface, filter)); break;
        case 'gaussian blur': data.set(blurredPixels(surface, filter.radius.value, createBlankCanvas)); break;
        case 'unsharp mask': unsharp(data, blurredPixels(surface, filter.radius.value, createBlankCanvas), filter); break;
        case 'camera raw': cameraRaw(data, width, height, filter, surface); break;
        case 'brightness/contrast': filterPixels(data, filter); break;
      }
      if (original) mixFilter(data, original, opacity, blendMode);
      target.putImageData(pixels, 0, 0);
    }
    ctx.drawImage(surface, 0, 0, w, h);
  } finally {
    surface.width = 0;
  }
}
