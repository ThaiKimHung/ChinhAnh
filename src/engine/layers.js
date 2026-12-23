import { createBlankCanvas, readImage } from './canvasUtils.js';
import { blurredPixels } from './canvasBlur.js';
import { wrapCaption } from './overlayLayout.js';
import { drawPhoto } from './smartContent.js';
import { drawVector } from './psdVector.js';
import { drawEffects } from './layerEffects.js';
import { applyAdjustment, defaultAdjustment, adjustmentNames } from './adjustment.js';

const names = { photo: 'Ảnh ghép', text: 'Chữ', rect: 'Hình chữ nhật', ellipse: 'Hình elip' };
let serial = 0;

export function createLayer(type, overrides = {}) {
  const { mask, ...properties } = overrides;
  const size = type === 'photo' ? [50, 50] : type === 'text' ? [80, 25] : [32, 24];
  return {
    id: globalThis.crypto?.randomUUID?.() ?? `layer-${Date.now()}-${++serial}`,
    type, name: names[type], visible: true, locked: false,
    x: 50, y: 50, width: size[0], height: size[1], rotation: 0,
    opacity: 100, blend: 'source-over',
    source: '', fit: 'cover',
    color: type === 'text' ? '#202124' : '#ffbf24',
    text: 'Lên Màu', fontFamily: 'Inter Variable', fontSize: 6,
    bold: true, italic: false, align: 'center',
    mask: { shape: 'none', invert: false, feather: 0, strokes: [], ...mask },
    ...(type === 'adjustment' && {
      width: 100, height: 100, adjustment: defaultAdjustment(),
      name: adjustmentNames[properties.adjustment?.type ?? 'brightness/contrast'] ?? 'Chỉnh màu',
    }),
    ...properties,
  };
}

// Keep pixels out of serializable layer state. Copies and history entries share
// one original, but closing a document should release even very large data URLs.
const originals = new WeakMap();
const bySource = new Map();
const loading = new Map();
const release = new FinalizationRegistry(source => {
  if (!bySource.get(source)?.deref()) bySource.delete(source);
});

function original(layer) {
  const existing = originals.get(layer);
  if (existing?.src === layer.source) return existing;
  const image = bySource.get(layer.source)?.deref();
  if (image) originals.set(layer, image);
  return image;
}

// Attach a reference to the new immutable objects synchronously, before
// React's deferred draw (which may not run at all for a background tab).
export function retainLayers(layers) {
  for (const layer of layers) {
    if (layer.type === 'photo') original(layer);
    if (layer.mask?.source) original(layer.mask);
    if (layer.filterMask?.source) original(layer.filterMask);
  }
}

async function prepareImage(layer) {
  if (!layer.source) return null;
  const { source } = layer;
  if (!source.startsWith('data:image/')) throw new Error('Vui lòng chọn tệp ảnh từ máy.');
  let image = original(layer);
  if (!image) {
    if (!loading.has(source)) {
      loading.set(source, readImage(source).then(decoded => {
        bySource.set(source, new WeakRef(decoded));
        release.register(decoded, source);
        return decoded;
      }).finally(() => loading.delete(source)));
    }
    image = await loading.get(source);
    originals.set(layer, image);
  }
  return { width: image.naturalWidth, height: image.naturalHeight };
}

export async function prepareLayers(layers = []) {
  return Promise.all(layers.map(async layer => {
    if (layer.mask?.source) await prepareImage(layer.mask);
    if (layer.filterMask?.source) await prepareImage(layer.filterMask);
    return layer.type === 'photo' ? prepareImage(layer) : null;
  }));
}

const radians = layer => layer.rotation * Math.PI / 180;

// Undo rotation in pixels, not percentages, on non-square canvases.
// Out-of-bounds points remain unclamped to let the brush cross the layer edge.
export function layerPoint(layer, x, y, canvasWidth, canvasHeight) {
  const dx = (x - layer.x) * canvasWidth;
  const dy = (y - layer.y) * canvasHeight;
  const c = Math.cos(radians(layer)), s = Math.sin(radians(layer));
  return [
    50 + 100 * (dx * c + dy * s) / (layer.width * canvasWidth),
    50 + 100 * (dy * c - dx * s) / (layer.height * canvasHeight),
  ];
}

function drawText(ctx, layer, w, h, canvasWidth) {
  const size = layer.fontSize * canvasWidth / 100;
  if (!size || !layer.text) return;
  ctx.font = `${layer.italic ? 'italic ' : ''}${layer.bold ? 700 : 400} ${size}px ${layer.fontFamily}, sans-serif`;
  const measure = text => ctx.measureText(text).width;
  const lines = layer.text.split('\n').flatMap(line => wrapCaption(line, measure, w));
  const lineHeight = size * 1.3;
  const scale = Math.min(1, h / (lines.length * lineHeight), w / Math.max(...lines.map(measure)));
  ctx.translate(layer.align === 'left' ? 0 : layer.align === 'right' ? w : w / 2, h / 2);
  ctx.scale(scale, scale);
  ctx.textBaseline = 'middle';
  ctx.textAlign = layer.align;
  lines.forEach((line, i) => ctx.fillText(line, 0, (i - (lines.length - 1) / 2) * lineHeight));
}

function drawContent(ctx, layer, w, h, canvasWidth) {
  ctx.fillStyle = layer.color;
  if (layer.type === 'photo') {
    const image = original(layer);
    if (!image) throw new Error('Ảnh ghép chưa được nạp.');
    const { naturalWidth: iw, naturalHeight: ih } = image;
    const fit = layer.fit === 'contain' ? Math.min : Math.max;
    const scale = fit(w / iw, h / ih);
    const dw = iw * scale, dh = ih * scale;
    const clip = new Path2D();
    clip.rect(0, 0, w, h);
    ctx.clip(clip);
    ctx.imageSmoothingQuality = 'high';
    drawPhoto(ctx, image, layer, w, h, dw, dh, paintMask);
  } else if (layer.type === 'text') {
    drawText(ctx, layer, w, h, canvasWidth);
  } else if (layer.nativeVector) {
    drawVector(ctx, layer, w, h);
  } else if (layer.type === 'ellipse') {
    const path = new Path2D();
    path.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, 2 * Math.PI);
    ctx.fill(path);
  } else if (layer.type === 'rect') {
    ctx.fillRect(0, 0, w, h);
  }
}

export function paintMask(ctx, mask, w, h) {
  if (mask.source) {
    const image = original(mask);
    if (!image) throw new Error('Mặt nạ chưa được nạp.');
    ctx.drawImage(image, 0, 0, w, h);
  } else if (mask.invert) ctx.fillRect(0, 0, w, h);
  ctx.globalCompositeOperation = mask.invert ? 'destination-out' : mask.source ? 'destination-in' : 'source-over';
  ctx.beginPath();
  if (mask.shape === 'ellipse') ctx.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, 2 * Math.PI);
  else if (mask.shape === 'rect') ctx.rect(w * 0.1, h * 0.1, w * 0.8, h * 0.8);
  else ctx.rect(0, 0, w, h);
  ctx.fill();

  ctx.lineCap = ctx.lineJoin = 'round';
  for (const { points, size, restore } of mask.strokes) {
    if (!points.length) continue;
    ctx.globalCompositeOperation = restore ? 'source-over' : 'destination-out';
    ctx.lineWidth = size * Math.min(w, h) / 100;
    ctx.beginPath();
    const [x, y] = points[0];
    // Some canvas backends discard zero-length paths, even with round caps.
    if (points.every(([px, py]) => px === x && py === y)) {
      ctx.arc(x * w / 100, y * h / 100, ctx.lineWidth / 2, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    ctx.moveTo(x * w / 100, y * h / 100);
    for (const [px, py] of points) ctx.lineTo(px * w / 100, py * h / 100);
    ctx.stroke();
  }
}

function drawIsolated(ctx, layer, width, height, masked) {
  const w = Math.ceil(width), h = Math.ceil(height);
  const surface = createBlankCanvas(w, h);
  const alpha = masked ? createBlankCanvas(w, h) : null;
  try {
    const temp = surface.getContext('2d');
    temp.save();
    drawContent(temp, layer, w, h, ctx.canvas.width);
    temp.restore();
    if (!alpha) return drawEffects(ctx, layer, surface, width, height);
    paintMask(alpha.getContext('2d'), layer.mask, w, h);
    temp.globalCompositeOperation = 'destination-in';
    const blur = layer.mask.feather * Math.min(w, h) / 1000;
    if (blur && typeof temp.filter === 'string') {
      temp.filter = `blur(${blur}px)`;
    } else if (blur) {
      const pixels = blurredPixels(alpha, blur, createBlankCanvas);
      alpha.getContext('2d').putImageData(new ImageData(pixels, w, h), 0, 0);
    }
    temp.drawImage(alpha, 0, 0);
    drawEffects(ctx, layer, surface, width, height);
  } finally {
    surface.width = 0;
    if (alpha) alpha.width = 0;
  }
}

function adjustComposite(ctx, layer, masked) {
  const { width, height } = ctx.canvas;
  const alpha = masked ? createBlankCanvas(width, height) : null;
  try {
    if (alpha) {
      const target = alpha.getContext('2d');
      paintMask(target, layer.mask, width, height);
      const blur = layer.mask.feather * Math.min(width, height) / 1000;
      if (blur) {
        const pixels = blurredPixels(alpha, blur, createBlankCanvas);
        target.putImageData(new ImageData(pixels, width, height), 0, 0);
      }
    }
    applyAdjustment(ctx, layer.adjustment, layer.opacity / 100, alpha, layer.blend);
  } finally {
    if (alpha) alpha.width = 0;
  }
}

export function renderLayers(ctx, layers = []) {
  const { width, height } = ctx.canvas;
  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i];
    // Apply clipped adjustments to their base before blending it with the document.
    if (layer.type !== 'adjustment' && layers[i + 1]?.type === 'adjustment' && layers[i + 1].clipping) {
      const stack = [{ ...layer, opacity: 100, blend: 'source-over' }];
      while (layers[i + 1]?.type === 'adjustment' && layers[i + 1].clipping) {
        stack.push({ ...layers[++i], clipping: false });
      }
      if (!layer.visible || !layer.opacity) continue;
      const surface = createBlankCanvas(width, height);
      ctx.save();
      try {
        renderLayers(surface.getContext('2d'), stack);
        ctx.globalAlpha *= layer.opacity / 100;
        ctx.globalCompositeOperation = layer.blend;
        ctx.drawImage(surface, 0, 0);
      } finally {
        ctx.restore();
        surface.width = 0;
      }
      continue;
    }
    if (!layer.visible || !layer.opacity || !layer.width || !layer.height) continue;
    const w = width * layer.width / 100, h = height * layer.height / 100;
    ctx.save();
    try {
      const mask = layer.mask;
      const masked = mask && !mask.disabled && (mask.source || mask.shape !== 'none' || mask.invert || mask.strokes.length || mask.feather);
      if (layer.type === 'adjustment') {
        adjustComposite(ctx, layer, masked);
        continue;
      }
      ctx.globalAlpha *= layer.opacity / 100;
      ctx.globalCompositeOperation = layer.blend;
      ctx.translate(width * layer.x / 100, height * layer.y / 100);
      ctx.rotate(radians(layer));
      ctx.translate(-w / 2, -h / 2);
      if (masked || layer.effects) {
        drawIsolated(ctx, layer, w, h, masked);
      } else {
        drawContent(ctx, layer, w, h, width);
      }
    } finally {
      ctx.restore();
    }
  }
}
