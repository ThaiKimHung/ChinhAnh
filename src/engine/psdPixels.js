import { changeDepth, developDepth, pixelsFor, projectDepth, sampleDepth } from './depth.js';
import { alphaCanvas } from './filterMask.js';
import { paintMask } from './layers.js';
import { adjustWords } from './adjustment.js';
import { compositeEffects16 } from './effects16.js';

function read(canvas) {
  const { width, height } = canvas;
  return { width, height, data: canvas.getContext('2d').getImageData(0, 0, width, height).data };
}

export function layerPixels(layer, geometry) {
  if (!layer.highDepth) return null;
  const width = Math.max(1, Math.round(geometry.w)), height = Math.max(1, Math.round(geometry.h));
  const mask = layer.filterMask;
  let alpha;
  if (mask && !mask.disabled) {
    const canvas = alphaCanvas(mask, width, height, paintMask);
    alpha = read(canvas).data;
    canvas.width = 0;
  }
  const local = developDepth(layer, width, height, alpha);
  return local && projectDepth(local, geometry);
}

// Keep the original mask samples while its position and content are unchanged.
export function originalMask(layer, width, height) {
  const m = layer.nativeMask;
  if (!m || width !== m.width || height !== m.height || layer.x !== m.x || layer.y !== m.y ||
      layer.width !== m.w || layer.height !== m.h || layer.rotation !== m.rotation) return;
  const mask = layer.mask;
  if (mask.source !== m.initial.source || mask.shape !== m.initial.shape || mask.invert !== m.initial.invert ||
      mask.feather !== m.initial.feather || JSON.stringify(mask.strokes) !== JSON.stringify(m.initial.strokes)) return;
  return { ...m.mask, disabled: !!mask.disabled };
}

const styleBlends = new Set(['multiply', 'screen', 'overlay', 'hard light', 'darken', 'lighten', 'difference', 'linear dodge']);
// Shape pixels already include the vector path. Independent vector masks on
// photos and clipping chains still need the display renderer.
function merge(children) {
  const [base, ...rest] = children;
  const { width, height, data } = base.imageData;
  if (!rest.length) return base.imageData;
  if (rest.some(l => !l.hidden && ((!l.imageData && !l.adjustment) || l.clipping ||
      (l.vectorMask && !l.vectorFill && !l.vectorStroke) ||
      (l.blendMode && l.blendMode !== 'normal' && (l.adjustment || !styleBlends.has(l.blendMode)))))) return null;
  const out = data.slice();
  for (const child of rest) {
    if (child.hidden || child.opacity === 0) continue;
    const { imageData: source, left = 0, top = 0, opacity } = child;
    const mask = child.mask?.disabled ? null : child.mask;
    const coverage = mask?.imageData ?? (mask?.canvas && read(mask.canvas));
    const maximum = coverage?.data instanceof Uint16Array ? 65535 : 255;
    const weight = (x, y) => {
      const u = x - (mask.left ?? 0), v = y - (mask.top ?? 0);
      return u >= 0 && v >= 0 && u < coverage.width && v < coverage.height
        ? coverage.data[(v * coverage.width + u) * 4] / maximum : (mask.defaultColor ?? 0) / 255;
    };
    if (child.adjustment) {
      if (!adjustWords(out, child.adjustment, opacity ?? 1,
        coverage && (i => weight(i % width, Math.floor(i / width))))) return null;
      continue;
    }
    if ((child.effects && !child.effects.disabled) || styleBlends.has(child.blendMode)) {
      compositeEffects16(out, width, height, child, coverage && weight);
      continue;
    }
    for (let y = Math.max(0, top); y < Math.min(height, top + source.height); y++) {
      for (let x = Math.max(0, left); x < Math.min(width, left + source.width); x++) {
        const i = (y * width + x) * 4, j = ((y - top) * source.width + x - left) * 4;
        let a = source.data[j + 3] * (opacity ?? 1) * (child.fillOpacity ?? 1) / 65535;
        if (coverage) a *= weight(x, y);
        if (!a) continue;
        const b = out[i + 3] / 65535 * (1 - a);
        for (let c = 0; c < 3; c++) out[i + c] = Math.round((source.data[j + c] * a + out[i + c] * b) / (a + b));
        out[i + 3] = Math.round((a + b) * 65535);
      }
    }
  }
  return { data: out, width, height };
}

export function preparePixels(children, composite, colorInfo, bits, space, warnings) {
  const { width, height } = composite;
  const base = colorInfo?.base;
  if (base && base.data instanceof Uint16Array && bits === 16) {
    children[0].imageData = sampleDepth(base, width, height);
  } else if (base && base.width === width && base.height === height) children[0].imageData = base;
  for (const child of children) {
    if (child.imageData || child.canvas) {
      child.imageData = pixelsFor(child.imageData ?? read(child.canvas), bits, space);
      delete child.canvas;
    }
    if (child.mask?.imageData && bits === 8) {
      const image = child.mask.imageData;
      child.mask.imageData = { width: image.width, height: image.height, data: changeDepth(image.data, 8) };
    }
  }
  if (bits === 16) {
    const merged = merge(children);
    if (merged) return merged;
    warnings.add('Ảnh xem trước gộp hiệu ứng dùng dữ liệu 8 bit. Các lớp ảnh 16 bit được lưu riêng.');
  }
  return pixelsFor(read(composite), bits, space);
}
