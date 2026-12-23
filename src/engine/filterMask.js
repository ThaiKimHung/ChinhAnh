import { createBlankCanvas } from './canvasUtils.js';
import { blurredPixels } from './canvasBlur.js';

function surface(width, height) {
  if (!(width > 0 && height > 0 && width <= 30000 && height <= 30000 && width * height <= 32000000)) {
    throw new Error('Mặt nạ bộ lọc quá lớn. Hãy giảm kích thước lớp ảnh.');
  }
  return createBlankCanvas(width, height);
}

export function alphaCanvas(mask, width, height, paintMask) {
  const canvas = surface(width, height);
  const ctx = canvas.getContext('2d');
  ctx.save();
  paintMask(ctx, mask, width, height);
  ctx.restore();
  const blur = mask.feather * Math.min(width, height) / 1000;
  if (blur) {
    const data = blurredPixels(canvas, blur, createBlankCanvas);
    ctx.putImageData(new ImageData(data, width, height), 0, 0);
  }
  return canvas;
}

// Add complementary premultiplied samples. Source-over would leave a seam
// at feathered edges, especially on layers with partially transparent pixels.
export function drawMaskedFilters(ctx, layer, w, h, paintMask, filtered, original) {
  const width = Math.ceil(w), height = Math.ceil(h);
  const alpha = alphaCanvas(layer.filterMask, width, height, paintMask);
  const front = surface(width, height), back = surface(width, height);
  try {
    const a = front.getContext('2d'), b = back.getContext('2d');
    for (const [target, draw, op] of [[a, filtered, 'destination-in'], [b, original, 'destination-out']]) {
      target.save();
      draw(target);
      target.restore();
      target.globalCompositeOperation = op;
      target.drawImage(alpha, 0, 0);
    }
    b.globalCompositeOperation = 'lighter';
    b.drawImage(front, 0, 0);
    ctx.drawImage(back, 0, 0, width, height);
  } finally {
    front.width = back.width = alpha.width = 0;
  }
}

function frame(layer, width, height) {
  const w = layer.width * width / 100, h = layer.height * height / 100;
  const cx = layer.x * width / 100, cy = layer.y * height / 100;
  const angle = layer.rotation * Math.PI / 180;
  const c = Math.abs(Math.cos(angle)), s = Math.abs(Math.sin(angle));
  const dx = (w * c + h * s) / 2, dy = (w * s + h * c) / 2;
  return { w, h, cx, cy, angle, bounds: {
    left: Math.floor(cx - dx), top: Math.floor(cy - dy),
    right: Math.ceil(cx + dx), bottom: Math.ceil(cy + dy),
  } };
}

// Some FEid records carry the user mask in the penultimate channel, others
// have a separate plane with its own document bounds. Never use RGB as a mask.
function plane(record) {
  if (record.extra) return record.extra;
  const data = record.channels.at(-2);
  if (!data) return null;
  const { left, top, right, bottom } = record;
  return { left, top, right, bottom, ...data };
}

export function importFilterMask(layer, node, width, height, decode) {
  const records = node.filterEffectsMasks;
  if (node.filterMask) layer.nativeSmart.overlay = node.filterMask;
  if (!records?.length || !node.placedLayer?.filter) return true;
  const record = records.find(plane);
  if (!record) return true;
  const extra = plane(record);
  const w = extra.right - extra.left, h = extra.bottom - extra.top;
  if (record.depth !== 8 || w < 1 || h < 1 || w > 30000 || h > 30000 || w * h > 32000000) return false;
  const g = frame(layer, width, height);
  let source, local;
  try {
    const pixels = decode({ ...record, extra });
    source = surface(w, h);
    const data = pixels.data;
    for (let i = 0; i < data.length; i += 4) {
      data[i + 3] = data[i];
      data[i] = data[i + 1] = data[i + 2] = 255;
    }
    source.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(data.buffer, data.byteOffset, data.length), w, h), 0, 0);
    local = surface(Math.max(1, Math.round(g.w)), Math.max(1, Math.round(g.h)));
    const ctx = local.getContext('2d');
    const filter = node.placedLayer.filter;
    if (filter.maskExtendWithWhite) ctx.fillRect(0, 0, local.width, local.height);
    ctx.translate(local.width / 2, local.height / 2);
    ctx.rotate(-g.angle);
    ctx.translate(extra.left - g.cx, extra.top - g.cy);
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(source, 0, 0);
    layer.filterMask = {
      shape: 'none', invert: false, feather: 0, strokes: [], source: local.toDataURL(),
      disabled: !filter.maskEnabled, imported: true,
    };
    return true;
  } catch {
    return false;
  } finally {
    if (source) source.width = 0;
    if (local) local.width = 0;
  }
}

function encode(layer, g, paintMask) {
  const { left, top, right, bottom } = g.bounds;
  const w = right - left, h = bottom - top;
  const doc = surface(w, h);
  const local = alphaCanvas(layer.filterMask, Math.ceil(g.w), Math.ceil(g.h), paintMask);
  try {
    const ctx = doc.getContext('2d');
    ctx.translate(g.cx - left, g.cy - top);
    ctx.rotate(g.angle);
    ctx.drawImage(local, -g.w / 2, -g.h / 2, g.w, g.h);
    const pixels = ctx.getImageData(0, 0, w, h).data;
    const data = new Uint8Array(w * h);
    for (let i = 0; i < data.length; i++) data[i] = pixels[i * 4 + 3];
    return { ...g.bounds, compressionMode: 0, data };
  } finally {
    local.width = doc.width = 0;
  }
}

export function exportFilterMask(layer, child, width, height, paintMask) {
  const placed = child.placedLayer;
  if (!placed?.filter) return;
  const mask = layer.filterMask;
  const native = layer.nativeSmart;
  const records = native?.masks;
  if (mask === null) {
    placed.filter = { ...placed.filter, maskEnabled: false };
    return;
  }
  if (native?.overlay) child.filterMask = native.overlay;
  if (mask === undefined) {
    if (records) child.filterEffectsMasks = records;
    return;
  }
  placed.filter = { ...placed.filter, maskEnabled: !mask.disabled };
  const g = frame(layer, width, height);
  const origin = native?.origin;
  if (mask.imported && records && origin && !mask.strokes.length && !mask.invert &&
      mask.shape === 'none' && !mask.feather && origin.rotation === layer.rotation &&
      ['cx', 'cy', 'w', 'h'].every(k => Math.abs(origin[k] - g[k]) < .001)) {
    child.filterEffectsMasks = records;
    return;
  }
  const extra = encode(layer, g, paintMask);
  const index = records?.findIndex(plane) ?? -1;
  if (index < 0) {
    const id = placed.placed ?? placed.id;
    child.filterEffectsMasks = [...(records ?? []), {
      id, ...g.bounds, depth: 8, channels: Array(26).fill(undefined), extra,
    }];
    return;
  }
  child.filterEffectsMasks = records.map((record, i) => {
    if (i !== index) return record;
    if (record.extra) return { ...record, extra };
    const channels = record.channels.slice();
    const sameBounds = Object.keys(g.bounds).every(k => record[k] === g.bounds[k]);
    channels[channels.length - 2] = sameBounds ? { compressionMode: 0, data: extra.data } : undefined;
    return sameBounds ? { ...record, channels } : { ...record, channels, extra };
  });
}
