import { createBlankCanvas, readImage } from './canvasUtils.js';
import { blurredMask } from './canvasBlur.js';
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
    for (const { mask } of layer.nativeProperties?.groups ?? []) if (mask?.source) original(mask);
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
    for (const { mask } of layer.nativeProperties?.groups ?? []) if (mask?.source && !mask.disabled) await prepareImage(mask);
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

/**
 * Moves a layer that is dragged to (x, y) onto the middle or an edge of the page when it is within
 * `reach` pixels of it, on a page shown `width` by `height`. `lines` says where it stopped, in percent.
 */
export function snapLayer(layer, x, y, width, height, reach = 6) {
  const c = Math.abs(Math.cos(radians(layer))), s = Math.abs(Math.sin(radians(layer)));
  const w = layer.width * width, h = layer.height * height;
  const snap = (at, half, size) => {
    const [stop] = [[50, 50], [half, 0], [100 - half, 100]].map(([to, line]) => ({ to, line, by: Math.abs(at - to) * size / 100 }))
      .filter(({ by, to }) => by <= reach && to >= 0 && to <= 100).sort((a, b) => a.by - b.by);
    return stop ?? { to: at };
  };
  const across = snap(x, (w * c + h * s) / width / 2, width), down = snap(y, (w * s + h * c) / height / 2, height);
  return { x: across.to, y: down.to, lines: { x: across.line, y: down.line } };
}

// Paths are stored in the pixels of the opened document. Follow the layer when
// it moves (unless Photoshop unlinked the mask) and when the size changes.
export function placedVectorMask(layer, width, height) {
  const { vectorMask: mask, vectorFrame: from } = layer;
  if (!mask || !from) return mask;
  const linked = !mask.notLink;
  if (from.width === width && from.height === height && (!linked || (from.x === layer.x && from.y === layer.y &&
      from.w === layer.width && from.h === layer.height && from.rotation === layer.rotation))) return mask;
  const c = Math.cos(radians(layer)), s = Math.sin(radians(layer));
  const origin = { ...from, width: from.w, height: from.h };
  const place = (x, y) => {
    x /= from.width;
    y /= from.height;
    if (!linked) return [x * width, y * height];
    const [px, py] = layerPoint(origin, x * 100, y * 100, from.width, from.height);
    const u = (px - 50) * layer.width * width / 10000, v = (py - 50) * layer.height * height / 10000;
    return [layer.x * width / 100 + u * c - v * s, layer.y * height / 100 + u * s + v * c];
  };
  return { ...mask, paths: mask.paths.map(path => ({ ...path, knots: path.knots.map(knot => {
    const p = knot.points;
    return { ...knot, points: [...place(p[0], p[1]), ...place(p[2], p[3]), ...place(p[4], p[5])] };
  }) })) };
}

const pathOperators = { subtract: 'destination-out', intersect: 'destination-in', exclude: 'xor' };

/** Draw the coverage of a vector mask, given in canvas pixels, on an empty canvas. */
export function paintVectorMask(ctx, mask, width, height) {
  ctx.fillStyle = '#000000';
  if (mask.fillStartsWithAllPixels) ctx.fillRect(0, 0, width, height);
  const { paths } = mask;
  for (let i = 0, end; i < paths.length; i = end) {
    // Paths without an operation continue the previous component.
    for (end = i + 1; paths[end] && !paths[end].operation;) end++;
    ctx.globalCompositeOperation = pathOperators[paths[i].operation] ?? 'source-over';
    const nativeVector = { mask: { paths: paths.slice(i, end) }, left: 0, top: 0, w: width, h: height };
    drawVector(ctx, { color: '#000000', nativeVector }, width, height);
  }
  if (mask.invert) {
    ctx.globalCompositeOperation = 'xor';
    ctx.fillRect(0, 0, width, height);
  }
}

// Older drafts did not store the size of the opened document, which the paths need.
const hasVectorMask = layer => layer.vectorFrame && layer.vectorMask && !layer.vectorMask.disable && !layer.nativeVector;

function clipToVector(ctx, layer, width, height, place) {
  const alpha = createBlankCanvas(ctx.canvas.width, ctx.canvas.height);
  try {
    const target = alpha.getContext('2d');
    place?.(target);
    paintVectorMask(target, placedVectorMask(layer, width, height), width, height);
    ctx.save();
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(alpha, 0, 0);
    ctx.restore();
  } finally {
    alpha.width = 0;
  }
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

function drawIsolated(ctx, layer, width, height, masked, docWidth, docHeight) {
  // Percentages turn 20 pixels into 20.000000000000004.
  const [w, h] = [width, height].map(size => Math.max(1, Math.ceil(size - 1e-8)));
  const surface = createBlankCanvas(w, h);
  const alpha = masked ? createBlankCanvas(w, h) : null;
  try {
    const temp = surface.getContext('2d');
    temp.save();
    drawContent(temp, layer, w, h, docWidth);
    temp.restore();
    if (hasVectorMask(layer)) {
      clipToVector(temp, layer, docWidth, docHeight, target => {
        target.translate(w / 2, h / 2);
        target.rotate(-radians(layer));
        target.translate(-docWidth * layer.x / 100, -docHeight * layer.y / 100);
      });
    }
    if (!alpha) return drawEffects(ctx, layer, surface, width, height);
    paintMask(alpha.getContext('2d'), layer.mask, w, h);
    temp.globalCompositeOperation = 'destination-in';
    const blur = layer.mask.feather * Math.min(w, h) / 1000;
    if (blur && typeof temp.filter === 'string') {
      temp.filter = `blur(${blur}px)`;
    } else if (blur) {
      const pixels = blurredMask(alpha, blur, createBlankCanvas);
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
  const vector = hasVectorMask(layer);
  const alpha = masked || vector ? createBlankCanvas(width, height) : null;
  try {
    if (alpha) {
      const target = alpha.getContext('2d');
      if (masked) paintMask(target, layer.mask, width, height);
      else target.fillRect(0, 0, width, height);
      const blur = masked && layer.mask.feather * Math.min(width, height) / 1000;
      if (blur) {
        const pixels = blurredMask(alpha, blur, createBlankCanvas);
        target.putImageData(new ImageData(pixels, width, height), 0, 0);
      }
      if (vector) clipToVector(target, layer, width, height);
    }
    applyAdjustment(ctx, layer.adjustment, layer.opacity / 100, alpha, layer.blend);
  } finally {
    if (alpha) alpha.width = 0;
  }
}

function drawLayer(ctx, layer, width, height) {
  if (!layer.visible || !layer.opacity || !layer.width || !layer.height) return;
  const w = width * layer.width / 100, h = height * layer.height / 100;
  ctx.save();
  try {
    const mask = layer.mask;
    const masked = mask && !mask.disabled && (mask.source || mask.shape !== 'none' || mask.invert || mask.strokes.length || mask.feather);
    if (layer.type === 'adjustment') return adjustComposite(ctx, layer, masked);
    ctx.globalAlpha *= layer.opacity / 100;
    ctx.globalCompositeOperation = layer.blend;
    ctx.translate(width * layer.x / 100, height * layer.y / 100);
    ctx.rotate(radians(layer));
    ctx.translate(-w / 2, -h / 2);
    if (masked || layer.effects || hasVectorMask(layer)) {
      drawIsolated(ctx, layer, w, h, masked, width, height);
    } else {
      drawContent(ctx, layer, w, h, width);
    }
  } finally {
    ctx.restore();
  }
}

// Blend clipped layers as if the pixels below were opaque, then restore the
// original coverage. Adjustments already work this way.
function drawClipped(ctx, clips) {
  if (clips.every(layer => layer.type === 'adjustment' || !layer.visible)) return renderLayers(ctx, clips);
  const { width, height } = ctx.canvas;
  const alpha = new Uint8Array(width * height);
  const rows = Math.max(1, Math.floor(524288 / width));
  let solid = true;
  function strips(change) {
    for (let y = 0; y < height; y += rows) {
      const strip = ctx.getImageData(0, y, width, Math.min(rows, height - y));
      if (change(strip.data, y * width)) ctx.putImageData(strip, 0, y);
    }
  }
  strips((data, offset) => {
    let changed = false;
    for (let i = 3; i < data.length; i += 4) {
      alpha[offset + (i >> 2)] = data[i];
      if (data[i] !== 255) changed = true;
      data[i] = 255;
    }
    if (changed) solid = false;
    return changed;
  });
  renderLayers(ctx, clips);
  if (!solid) strips((data, offset) => {
    for (let i = 3; i < data.length; i += 4) data[i] = alpha[offset + (i >> 2)];
    return true;
  });
}

// Styles are drawn around and over the clipped artwork. Include parts of the
// base outside the document, or its styles would follow the document border.
function drawGroupEffects(ctx, base, group, width, height) {
  const cx = width * base.x / 100, cy = height * base.y / 100;
  const w = width * base.width / 200, h = height * base.height / 200;
  const c = Math.abs(Math.cos(radians(base))), s = Math.abs(Math.sin(radians(base)));
  const left = Math.floor(cx - w * c - h * s + 1e-8), top = Math.floor(cy - w * s - h * c + 1e-8);
  const surface = createBlankCanvas(Math.ceil(cx + w * c + h * s - 1e-8) - left, Math.ceil(cy + w * s + h * c - 1e-8) - top);
  try {
    const target = surface.getContext('2d');
    target.translate(-left, -top);
    drawLayer(target, { ...base, effects: undefined, opacity: 100, blend: 'source-over' }, width, height);
    target.clearRect(0, 0, width, height);
    target.drawImage(group, 0, 0);
    ctx.translate(left, top);
    drawEffects(ctx, base, surface, surface.width, surface.height);
  } finally {
    surface.width = 0;
  }
}

/** The PSD groups of a layer. Showing a layer of a hidden group takes it out of them. */
export const groupsOf = ({ visible, nativeProperties: props }) =>
  !props?.groups || (visible && !props.visible && props.groups.some(g => g.hidden)) ? [] : props.groups;

export const groupAlpha = groups => groups.reduce((alpha, g) => alpha * (g.opacity ?? 1) * (g.fillOpacity ?? 1), 1);

/** Whether an opacity is above what its groups allow. Layer opacity is a whole percentage, group opacity is not. */
export const exceeds = (opacity, limit) => opacity - limit > 0.005 + 1e-9;

// Imported opacity includes the parent groups. A clipped layer is drawn into
// its base, which already carries the groups they share.
function clippedOpacity(layer, base) {
  const keys = new Set(groupsOf(base).map(g => g.key));
  const shared = groupAlpha(groupsOf(layer).filter(g => keys.has(g.key)));
  return shared > 0 ? Math.min(100, layer.opacity / shared) : layer.opacity;
}

/**
 * Clipped layers that follow a whole group, as the PSD nests them: pairs of the
 * index of the first layer of the group and of the first layer clipped to all of
 * it, inner groups first. Clipped layers at the bottom of a group cover nothing in it.
 */
export function clippedGroups(layers) {
  const found = [];
  for (let i = 1; i < layers.length; i++) {
    if (!layers[i].clipping) continue;
    const own = groupsOf(layers[i]), path = groupsOf(layers[i - 1]), depth = own.length;
    if (path.length <= depth || own[depth - 1]?.key !== path[depth - 1]?.key) continue;
    let start = i - 1;
    while (start && groupsOf(layers[start - 1])[depth]?.key === path[depth].key) start--;
    while (start < i && layers[start].clipping) start++;
    if (start < i) found.push([start, i]);
  }
  return found;
}

// A group whose layers were moved apart is saved as one group for each run of
// layers. Tell the runs apart here too, so that saving does not change the look.
export function splitGroups(layers) {
  const seen = new Set();
  let runs = [];
  return layers.map(layer => {
    const own = groupsOf(layer), last = runs;
    let same = true;
    runs = own.map((group, i) => {
      same &&= last[i]?.key === group.key;
      if (same) return last[i];
      const run = { key: group.key, group: seen.has(group.key) ? { ...group, key: {} } : group };
      seen.add(group.key);
      return run;
    });
    return runs.every((run, i) => run.group === own[i]) ? layer
      : { ...layer, nativeProperties: { ...layer.nativeProperties, groups: runs.map(run => run.group) } };
  });
}

const shown = layer => layer.visible && layer.opacity;

const ordinary = mode => !mode || mode === 'normal' || mode === 'pass through';

/** Whether layer `i` is clipped to an adjustment. Such a layer is drawn as if it were not clipped. */
export function onAdjustment(layers, i) {
  if (!layers[i].clipping) return false;
  while (i && layers[i].clipping) i--;
  return !layers[i].clipping && layers[i].type === 'adjustment';
}

// Whether something in a group blends with what is below it, unless the group keeps it apart.
const blendsOut = (group, members) => members.some((layer, i) => {
  if (!shown(layer) || (layer.clipping && !onAdjustment(members, i))) return false;
  const groups = groupsOf(layer), inner = groups.slice(groups.findIndex(g => g.key === group.key) + 1);
  return layer.type === 'adjustment' || layer.blend !== 'source-over' || inner.some(g => !ordinary(g.blendMode));
});

/** Whether layers of a pass-through group change what is below the group. */
export const blendsThrough = (group, members) => (!group.blendMode || group.blendMode === 'pass through') && blendsOut(group, members);

// A group mask without a source only carries settings of the vector mask.
const rasterMask = ({ mask }) => mask?.source && !mask.disabled ? mask : null;
// Photoshop may have drawn the path into the raster mask already.
const pathMask = ({ mask, vectorMask }) => vectorMask && !vectorMask.disable && !rasterMask({ mask })?.fromVectorData ? vectorMask : null;
// `done` marks a group that is being drawn, so what it does to its layers as a whole is taken care of.
// Old drafts do not say what size the masks are for. They look as before.
const masks = group => !group.done && !!group.frame && !!(rasterMask(group) || pathMask(group));
// A mode that the canvas does not know is ignored by it, which leaves the normal one.
const groupBlend = ({ blendMode, done }) => done || ordinary(blendMode) ? 'source-over' : blendMode.replace(' ', '-');

/** Whether a group has to be drawn on its own first: for its mask, or because its layers must not blend with what is below. */
export const drawnApart = (group, members) => !group.done && members.some(shown) && (masks(group) || !ordinary(group.blendMode) ||
  (group.blendMode === 'normal' && blendsOut(group, members)));

// The masks of a group on the whole document, as alpha. The last ones used are kept for the next redraw.
const COVERAGE_PIXELS = 24_000_000;
const coverages = [];
let idle;
function groupCoverage(group, width, height) {
  clearTimeout(idle);
  idle = setTimeout(() => {
    for (const { canvas } of coverages.splice(0)) canvas.width = 0;
  }, 30_000);
  idle.unref?.(); // Node
  const { frame } = group, mask = rasterMask(group), vectorMask = pathMask(group);
  const at = coverages.findIndex(kept => kept.mask === mask && kept.vectorMask === vectorMask && kept.canvas.width === width && kept.canvas.height === height);
  if (at >= 0) {
    coverages.push(...coverages.splice(at, 1));
    return coverages.at(-1).canvas;
  }
  let room = COVERAGE_PIXELS - width * height;
  for (const { canvas } of coverages) room -= canvas.width * canvas.height;
  while (room < 0 && coverages.length) {
    const { canvas } = coverages.shift();
    room += canvas.width * canvas.height;
    canvas.width = 0;
  }
  const canvas = createBlankCanvas(width, height), ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (mask) {
    const { left = 0, top = 0, defaultColor = 0 } = mask, x = width / frame.width, y = height / frame.height;
    const image = original(mask);
    if (!image) throw new Error('Mặt nạ của nhóm chưa được nạp.');
    ctx.fillStyle = '#' + defaultColor.toString(16).padStart(2, '0').repeat(3);
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(image, left * x, top * y, image.naturalWidth * x, image.naturalHeight * y);
    // The mask is gray. Turn it into alpha.
    const rows = Math.max(1, Math.floor(524288 / width));
    for (let from = 0; from < height; from += rows) {
      const strip = ctx.getImageData(0, from, width, Math.min(rows, height - from));
      for (let i = 0; i < strip.data.length; i += 4) strip.data[i + 3] = strip.data[i];
      ctx.putImageData(strip, 0, from);
    }
  } else ctx.fillRect(0, 0, width, height);
  if (vectorMask) {
    clipToVector(ctx, { vectorMask: { ...vectorMask, notLink: true }, vectorFrame: frame }, width, height);
  }
  coverages.push({ mask, vectorMask, canvas });
  return canvas;
}

function cutTo(ctx, group) {
  if (masks(group)) stamp(ctx, groupCoverage(group, ctx.canvas.width, ctx.canvas.height), 1, 'destination-in');
}

// Draw a group on its own, then put it on what is below through its mask.
function drawApart(ctx, group, members, { coverage, fade }) {
  const { width, height } = ctx.canvas;
  const plain = { ...group, done: true };
  members = members.map(layer => ({ ...layer, nativeProperties: { ...layer.nativeProperties,
    groups: layer.nativeProperties.groups.map(g => g.key === group.key ? plain : g) } }));
  const through = blendsThrough(group, members);
  const surface = createBlankCanvas(width, height), shape = through && coverage && createBlankCanvas(width, height);
  try {
    const target = surface.getContext('2d');
    if (through) target.drawImage(ctx.canvas, 0, 0);
    render(target, members, { coverage: shape ? shape.getContext('2d') : undefined, fade });
    cutTo(target, group);
    if (through) {
      // What was below stays where the mask hides the group.
      stamp(ctx, groupCoverage(group, width, height), 1, 'destination-out');
      stamp(ctx, surface, 1, 'lighter');
    } else stamp(ctx, surface, 1, groupBlend(group));
    if (shape) cutTo(shape.getContext('2d'), group);
    if (coverage) stamp(coverage, shape || surface, 1);
  } finally {
    surface.width = 0;
    if (shape) shape.width = 0;
  }
}

// A clipped layer, to draw into its base. It blends with the base, and of its groups only masks that the base does not have count.
function asClip(layer, base) {
  const props = layer.nativeProperties;
  if (!props?.groups?.length) return { ...layer, clipping: false };
  const shared = new Set(base ? groupsOf(base).map(g => g.key) : []);
  return { ...layer, clipping: false, nativeProperties: { ...props,
    groups: props.groups.map(g => shared.has(g.key) ? { ...g, done: true } : { ...g, blendMode: undefined }) } };
}

// The outermost group from layer `start` on that has to be drawn apart, and where it ends.
function apart(layers, start) {
  for (const [depth, group] of groupsOf(layers[start]).entries()) {
    let end = start + 1;
    while (end < layers.length && groupsOf(layers[end])[depth]?.key === group.key) end++;
    if (drawnApart(group, layers.slice(start, end))) return { group, end, depth: depth + 1 };
  }
  return null;
}

// A layer raised above its group keeps its opacity. Then each layer fades on its own.
const fits = (members, limit) => members.every(layer => layer.clipping || !exceeds(layer.opacity / 100, limit));

// Combine a group, draw the layers clipped to it, then fade the result by the
// group opacity, which import multiplied into each layer.
function drawOnGroup(ctx, members, clips, depth, coverage) {
  const { width, height } = ctx.canvas;
  const groups = groupsOf(members[0]).slice(0, depth), limit = groupAlpha(groups);
  const through = blendsThrough(groups.at(-1), members), whole = !through && fits(members, limit);
  const own = clips.map(layer => ({ ...layer, opacity: clippedOpacity(layer, members[0]) }));
  const surface = createBlankCanvas(width, height);
  let copy;
  try {
    const group = surface.getContext('2d');
    if (through) {
      // The layers change the backdrop. Collect only their coverage apart, and cut the clipped layers to it.
      render(ctx, members, { coverage: group });
      copy = createBlankCanvas(width, height);
      const target = copy.getContext('2d');
      target.drawImage(ctx.canvas, 0, 0);
      drawClipped(target, own);
      target.globalCompositeOperation = 'destination-in';
      target.drawImage(surface, 0, 0);
    } else {
      render(group, !whole ? members : members.map(layer => ({ ...layer, opacity: Math.min(100, layer.opacity / limit),
        nativeProperties: { ...layer.nativeProperties, groups: layer.nativeProperties.groups.slice(depth) } })), { fade: whole });
      if (whole) cutTo(group, groups.at(-1)); // otherwise its layers are still in the group
      drawClipped(group, own);
    }
    stamp(ctx, copy ?? surface, whole ? limit : 1, through ? 'source-over' : groupBlend(groups.at(-1)));
    if (coverage) stamp(coverage, surface, whole ? limit : 1);
  } finally {
    surface.width = 0;
    if (copy) copy.width = 0;
  }
}

function stamp(ctx, surface, alpha, blend = 'source-over') {
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.globalCompositeOperation = blend;
  ctx.drawImage(surface, 0, 0);
  ctx.restore();
}

function drawGroup(ctx, base, clips, coverage) {
  const { width, height } = ctx.canvas;
  // Clipped adjustments also change the styles of their base.
  const adjusting = clips.every(layer => layer.type === 'adjustment');
  const surface = createBlankCanvas(width, height);
  try {
    const group = surface.getContext('2d');
    drawLayer(group, { ...base, effects: adjusting ? base.effects : undefined, opacity: 100, blend: 'source-over' }, width, height);
    drawClipped(group, clips.map(layer => ({ ...layer, opacity: clippedOpacity(layer, base) })));
    for (const target of coverage ? [ctx, coverage] : [ctx]) {
      const blend = target === ctx ? base.blend : 'source-over';
      if (adjusting || !base.effects) stamp(target, surface, base.opacity / 100, blend);
      else {
        target.save();
        try {
          target.globalAlpha *= base.opacity / 100;
          target.globalCompositeOperation = blend;
          drawGroupEffects(target, base, surface, width, height);
        } finally {
          target.restore();
        }
      }
    }
  } finally {
    surface.width = 0;
  }
}

// Outermost groups that Photoshop fades as a whole: translucent, or with translucent groups inside.
function fadedGroups(layers) {
  const found = new Map();
  for (let start = 0, end; start < layers.length; start = end) {
    const [group] = groupsOf(layers[start]);
    for (end = start + 1; group && end < layers.length && groupsOf(layers[end])[0]?.key === group.key;) end++;
    const members = layers.slice(start, end);
    if (group && members.filter(layer => shown(layer) && !layer.clipping).length > 1 && !blendsThrough(group, members) &&
        members.some(layer => groupAlpha(groupsOf(layer)) < 1) && fits(members, groupAlpha([group]))) found.set(start, end);
  }
  return found;
}

// `coverage` also collects where the layers draw, without their colors. `fade`
// combines translucent groups first, as below layers clipped to a whole group.
function render(ctx, layers, { coverage, fade } = {}) {
  const { width, height } = ctx.canvas;
  // Of groups that start together the outer one counts here; the others are found again inside it.
  const groups = new Map(clippedGroups(layers)), faded = fade ? fadedGroups(layers) : new Map();
  for (let i = 0; i < layers.length;) {
    const start = i, clipped = groups.get(i), whole = faded.get(i) >= (clipped ?? 0);
    let part = whole ? null : apart(layers, i);
    if (part?.end <= clipped) part = null; // found again inside
    // Not clipped to this group but to the adjustment at its top, which is the same as not clipped.
    const loose = !!part && part.end !== clipped && part.end < layers.length && onAdjustment(layers, part.end);
    if (part && (loose || !layers[part.end]?.clipping)) {
      drawApart(ctx, part.group, layers.slice(i, part.end), { coverage, fade });
      i = part.end;
      const free = [];
      while (loose && layers[i]?.clipping && !groups.has(i)) free.push({ ...layers[i++], clipping: false });
      if (free.length) render(ctx, free, { coverage, fade });
      continue;
    }
    const end = whole ? faded.get(i) : part?.end ?? clipped;
    // Without a layer to clip to, clipped layers follow the background.
    const base = !end && layers[i].clipping ? null : layers[i++];
    const clips = [];
    if (end) i = end;
    while (layers[i]?.clipping && (i === end || !groups.has(i))) clips.push(asClip(layers[i++], end ? layers[start] : base));
    if (end) {
      const members = layers.slice(start, end);
      if (members.some(shown) && (whole || clips.some(shown))) {
        drawOnGroup(ctx, members, clips, whole ? 1 : part?.depth ?? groupsOf(clips[0]).length + 1, coverage);
      } else render(ctx, members, { coverage, fade });
    } else if (!base) drawClipped(ctx, clips);
    else if (base.type === 'adjustment' && clips.length) render(ctx, [base, ...clips], { coverage });
    else if (!clips.length || !base.visible || !base.opacity) {
      drawLayer(ctx, base, width, height);
      if (coverage && base.type !== 'adjustment') drawLayer(coverage, { ...base, blend: 'source-over' }, width, height);
    } else drawGroup(ctx, base, clips, coverage);
  }
}

export function renderLayers(ctx, layers = []) {
  render(ctx, layers.some(layer => layer.clipping) ? splitGroups(layers) : layers);
}
