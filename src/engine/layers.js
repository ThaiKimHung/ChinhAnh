import { createBlankCanvas, drawAsOpaque, readImage } from './canvasUtils.js';
import { blurredMask, featherReach, softPixels } from './canvasBlur.js';
import { isSupportedCanvasSize } from './exportImage.js';
import { wrapCaption } from './overlayLayout.js';
import { drawPhoto } from './smartContent.js';
import { filtersForPage } from './smartFilters.js';
import { drawVector, softPath } from './psdVector.js';
import { blendLimit, limitPixels } from './blendIf.js';
import { hasStyles, patternsIn, styledSurface, styleReach } from './layerEffects.js';
import { applyAdjustment, defaultAdjustment, adjustmentNames } from './adjustment.js';
import { PSD_EXPORT_PIXELS, PSD_TOTAL_PIXELS } from './documentLimits.js';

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

// Keep the original mask samples while its position and content are unchanged.
export function originalMask(layer, width, height) {
  const m = layer.nativeMask;
  if (!m || width !== m.width || height !== m.height || layer.x !== m.x || layer.y !== m.y ||
      layer.width !== m.w || layer.height !== m.h || layer.rotation !== m.rotation) return;
  const mask = layer.mask;
  if (mask.source !== m.initial.source || mask.shape !== m.initial.shape || mask.invert !== m.initial.invert ||
      mask.feather !== m.initial.feather || JSON.stringify(mask.strokes) !== JSON.stringify(m.initial.strokes)) return;
  // Drafts of older versions show such a mask without its feather and density, though the file has them.
  return { ...m.mask, disabled: !!mask.disabled, ...(!m.soft && { hard: true }) };
}

// Whether the frame of a photo cuts some of it off on a page of this size.
function isCropped(layer, width, height) {
  if (layer.type !== 'photo' || layer.fit !== 'cover') return false;
  const image = original(layer), w = layer.width * width / 100, h = layer.height * height / 100;
  if (!image) return true;
  const scale = Math.max(w / image.naturalWidth, h / image.naturalHeight);
  return image.naturalWidth * scale > w + 0.002 || image.naturalHeight * scale > h + 0.002;
}

/**
 * How many pictures the size of this page the PSD writer makes of these layers and their masks. A `reduced` page cannot
 * keep the masks that came with the file. Rounded to whole pixels it also has slightly other proportions, so that any
 * frame can cut a little off its photo.
 */
export function layerPages(layers, { width, height }, reduced = false) {
  return layers.reduce((sum, layer) => {
    const { type, mask } = layer;
    const cropped = reduced ? type === 'photo' && layer.fit === 'cover' : isCropped(layer, width, height);
    const masked = (reduced || !originalMask(layer, width, height)) && (cropped ||
      (mask && ((mask.source && mask.source !== mask.hidesAll) || mask.strokes?.length || mask.feather || mask.invert || mask.shape !== 'none')));
    const [halfWidth, halfHeight] = halfBox(layer, width, height);
    return sum + ((type !== 'adjustment') + !!masked) * halfWidth * halfHeight / 2500;
  }, 0);
}

/**
 * The most pixels a PSD page made from a photo of `size` can have when it and all its pictures fit in memory together:
 * the layers with their masks, and `others` of the size of the page.
 */
export function psdPageLimit(layers, others, size) {
  const limit = reduced => Math.min(PSD_EXPORT_PIXELS, PSD_TOTAL_PIXELS / (others + layerPages(layers, size, reduced)));
  const own = limit(false);
  return size.width * size.height <= own ? own : limit(true);
}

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

/** Half the width and height of the box around a layer, in percent of the page. */
function halfBox(layer, width, height) {
  const c = Math.abs(Math.cos(radians(layer))), s = Math.abs(Math.sin(radians(layer)));
  const w = layer.width * width, h = layer.height * height;
  return [(w * c + h * s) / width / 2, (w * s + h * c) / height / 2];
}

/**
 * Moves a layer that is dragged to (x, y) onto the middle or an edge of the page or of one of the `others` when it is
 * within `reach` pixels of it, on a page shown `width` by `height`. `lines` says where it stopped, in percent.
 */
export function snapLayer(layer, x, y, width, height, others = [], reach = 6) {
  const half = halfBox(layer, width, height);
  const boxes = others.filter(o => o.visible && o.type !== 'adjustment').map(o => [[o.x, o.y], halfBox(o, width, height)]);
  const [across, down] = [[x, width], [y, height]].map(([at, size], axis) => {
    const stops = [[50, 50], [half[axis], 0], [100 - half[axis], 100]];
    for (const [middle, reaches] of boxes) {
      const edges = [middle[axis] - reaches[axis], middle[axis] + reaches[axis]];
      stops.push([middle[axis], middle[axis]], ...edges.flatMap(line => [[line + half[axis], line], [line - half[axis], line]]));
    }
    const [stop] = stops.map(([to, line]) => ({ to, line, by: Math.abs(at - to) * size / 100 }))
      .filter(({ by, to }) => by <= reach && to >= 0 && to <= 100).sort((a, b) => a.by - b.by);
    return stop ?? { to: at };
  });
  return { x: across.to, y: down.to, lines: { x: across.line, y: down.line } };
}

/**
 * Lines the layers in `ids` up inside the box around them all, on a page of `width` by `height`. `axis` is 0 for across
 * and 1 for down, `side` is -1 for the left or upper edge, 0 for the middle and 1 for the right or lower edge.
 */
export function alignLayers(layers, ids, axis, side, width, height) {
  const key = 'xy'[axis], half = layer => halfBox(layer, width, height)[axis];
  const chosen = layers.filter(layer => ids.includes(layer.id));
  const low = Math.min(...chosen.map(layer => layer[key] - half(layer))), high = Math.max(...chosen.map(layer => layer[key] + half(layer)));
  return layers.map(layer => {
    if (!chosen.includes(layer)) return layer;
    const to = side < 0 ? low + half(layer) : side ? high - half(layer) : (low + high) / 2;
    return Math.abs(to - layer[key]) < 1e-6 ? layer : { ...layer, [key]: to }; // a rounding error would cost it its original mask
  });
}

/** Whether the box of a layer hides everything below it on the page. */
export function coversPage(layer, width, height) {
  const half = halfBox(layer, width, height);
  return layer.visible && [layer.x, layer.y].every((at, axis) => half[axis] - Math.abs(at - 50) > 49.5);
}

/** Whether a photo layer shows its whole picture on exactly the whole page, as when a RAW is opened. */
export function fillsPage(layer, width, height) {
  const { highDepth: picture, visible, x, y } = layer;
  return !!picture && visible && [x, y, ...halfBox(layer, width, height)].every(value => Math.abs(value - 50) < .5) &&
    Math.abs(layer.width * width * picture.height / (layer.height * height * picture.width) - 1) < .01;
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
  return { ...mask, ...(mask.feather && { feather: mask.feather * width / from.width }), paths: mask.paths.map(path => ({ ...path, knots: path.knots.map(knot => {
    const p = knot.points;
    return { ...knot, points: [...place(p[0], p[1]), ...place(p[2], p[3]), ...place(p[4], p[5])] };
  }) })) };
}

const pathOperators = { subtract: 'destination-out', intersect: 'destination-in', exclude: 'xor' };

/** Draw the coverage of a vector mask, given in canvas pixels, on an empty canvas, which may go on `margin` pixels beyond the page. */
export function paintVectorMask(ctx, mask, width, height, margin = 0) {
  const fill = () => ctx.fillRect(-margin, -margin, width + 2 * margin, height + 2 * margin);
  ctx.fillStyle = '#000000';
  if (mask.fillStartsWithAllPixels) fill();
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
    fill();
  }
}

// Older drafts did not store the size of the opened document, which the paths need.
const hasVectorMask = layer => layer.vectorFrame && layer.vectorMask && !layer.vectorMask.disable && !layer.nativeVector;

// Blurs the coverage on a canvas and lets some of what it hides through, as `soften` does in 16 bits. With `inverse`, what
// goes on outside is full and not empty.
function softenCanvas(canvas, { feather = 0, density = 1 }, inverse = false) {
  if (!(feather > 0) && density === 1) return;
  const { width, height } = canvas, ctx = canvas.getContext('2d', { willReadFrequently: true });
  const invert = () => {
    ctx.globalCompositeOperation = 'xor';
    ctx.fillRect(0, 0, width, height);
    ctx.globalCompositeOperation = 'source-over';
  };
  ctx.fillStyle = '#000000';
  if (feather > 0) {
    if (inverse) invert();
    // Not with the filter of the browser, which is only close to a Gaussian and leaves narrow ones out.
    const pixels = ctx.getImageData(0, 0, width, height);
    softPixels(pixels.data, width, height, feather, true);
    ctx.putImageData(pixels, 0, 0);
    if (inverse) invert();
  }
  if (density < 1) {
    ctx.globalCompositeOperation = 'destination-over';
    ctx.globalAlpha = 1 - density;
    ctx.fillRect(0, 0, width, height);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }
}

// A shape whose path has feather or density: its color, as far as the frame goes.
function drawSoftShape(ctx, layer, w, h, soft) {
  const size = { width: Math.max(1, Math.ceil(w - 1e-8)), height: Math.max(1, Math.ceil(h - 1e-8)) };
  if (!isSupportedCanvasSize(size)) return drawVector(ctx, layer, w, h); // better hard than not at all
  // The path may go on beyond the frame, and then has no edge there. An inverted one is full as far as the frame goes.
  const { invert } = layer.nativeVector.mask, margin = invert ? 0 : feathered(soft.feather, size);
  const shape = createBlankCanvas(size.width + 2 * margin, size.height + 2 * margin);
  try {
    const target = shape.getContext('2d', { willReadFrequently: true });
    target.save();
    target.translate(margin, margin);
    drawVector(target, layer, w, h);
    target.restore();
    softenCanvas(shape, soft, invert);
    target.globalCompositeOperation = 'source-in';
    target.fillStyle = layer.color;
    target.fillRect(0, 0, shape.width, shape.height);
    ctx.drawImage(shape, margin, margin, size.width, size.height, 0, 0, size.width, size.height);
  } finally {
    shape.width = 0;
  }
}

// Room around a page for what is feathered in from outside, if the browser can make so large a canvas.
function feathered(feather, { width, height }) {
  const margin = featherReach(feather);
  return isSupportedCanvasSize({ width: width + 2 * margin, height: height + 2 * margin }) ? margin : 0;
}

function clipToVector(ctx, layer, width, height, place) {
  const mask = placedVectorMask(layer, width, height), { feather = 0, density = 1 } = mask, margin = feathered(feather, ctx.canvas);
  const alpha = createBlankCanvas(ctx.canvas.width + 2 * margin, ctx.canvas.height + 2 * margin);
  try {
    const target = alpha.getContext('2d');
    target.save();
    target.translate(margin, margin);
    place?.(target);
    paintVectorMask(target, mask, width, height, margin);
    target.restore();
    softenCanvas(alpha, { feather, density });
    ctx.save();
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(alpha, -margin, -margin);
    ctx.restore();
  } finally {
    alpha.width = 0;
  }
}

// The handwriting font lacks most Vietnamese letters: they come from the same font as in a caption.
export const layerFont = ({ italic, bold, fontFamily }, size) =>
  `${italic ? 'italic ' : ''}${bold ? 700 : 400} ${size}px ${fontFamily}, ${fontFamily === 'cursive' ? 'serif' : 'sans-serif'}`;

function drawText(ctx, layer, w, h, canvasWidth) {
  const size = layer.fontSize * canvasWidth / 100;
  if (!size || !layer.text) return;
  ctx.font = layerFont(layer, size);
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

function drawContent(ctx, layer, w, h, canvasWidth, canvasHeight) {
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
    drawPhoto(ctx, image, filtersForPage(layer, canvasWidth, canvasHeight, { width: iw, height: ih }), w, h, dw, dh, paintMask);
  } else if (layer.type === 'text') {
    drawText(ctx, layer, w, h, canvasWidth);
  } else if (layer.nativeVector) {
    const soft = softPath(layer, w, h);
    if (soft) drawSoftShape(ctx, layer, w, h, soft);
    else drawVector(ctx, layer, w, h);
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

// Styles of large artwork take seconds to draw. The last ones are kept, so that the next redraw only repeats those that changed.
const STYLED_PIXELS = 48_000_000;
const styledCopies = [];
const STYLED_TIME = 120_000;
let keeping = false, redraw = 0, styledIdle, watchesFonts = false;

/** Lets go of the kept styles, and with them of the pictures of their layers. For when another document is opened. */
export function forgetStyles() {
  dropStyled(styledCopies);
}

function dropStyled(copies) {
  for (const copy of [...copies]) {
    styledCopies.splice(styledCopies.indexOf(copy), 1);
    copy.canvas.width = 0;
  }
}

const shallow = (a, b) => a === b || (Object.keys({ ...a, ...b }).every(key => Object.is(a[key], b[key])));
const sameGroups = (a, b) => !!a?.visible === !!b?.visible && (a?.groups?.length ?? 0) === (b?.groups?.length ?? 0) &&
  (a?.groups ?? []).every((group, i) => shallow(group, b.groups[i]));
// Drawing copies layers, but what it does not change stays the same object.
const sameLayer = (a, b, ignored) => a === b || Object.keys({ ...a, ...b }).every(key => ignored.has(key) || Object.is(a[key], b[key]) ||
  (key === 'nativeProperties' && sameGroups(a[key], b[key])));
const labels = new Set(['id', 'name', 'locked']);
// Of a single layer, styles need neither what is done with the result nor, without a path that stays in place, where it goes.
const placement = new Set([...labels, 'visible', 'opacity', 'blend', 'clipping', 'nativeProperties']);
const position = new Set([...placement, 'x', 'y', 'rotation']);
const upright = new Set([...placement, 'x', 'y']);
// Patterns do not turn with a layer, and those that are not linked with it do not move with it either.
const styleInputs = layer => {
  const patterns = patternsIn(layer.effects);
  return hasVectorMask(layer) || patterns.some(({ linked, align }) => !(linked ?? align ?? true)) ? placement : patterns.length ? upright : position;
};

/** Calls `draw` with what `make` returns, a canvas and its place. It is made again only if `layers` or `rest` are not those of a kept one. */
function withStyles(layers, rest, ignored, make, draw) {
  let copy = styledCopies.find(kept => kept.layers.length === layers.length && kept.rest.length === rest.length &&
    kept.rest.every((v, i) => Object.is(v, rest[i])) && kept.layers.every((layer, i) => sameLayer(layer, layers[i], ignored)));
  const found = !!copy;
  copy ??= make();
  if (!copy) return;
  copy.redraw = redraw;
  let kept = found;
  try {
    draw(copy);
    if (!keeping) return;
    clearTimeout(styledIdle);
    styledIdle = setTimeout(forgetStyles, STYLED_TIME);
    styledIdle.unref?.(); // Node
    if (!watchesFonts) {
      // Text is drawn in another font until its own has arrived.
      globalThis.document?.fonts?.addEventListener?.('loadingdone', forgetStyles);
      watchesFonts = true;
    }
    copy.used = Date.now();
    dropStyled(styledCopies.filter(other => copy.used - other.used > STYLED_TIME));
    if (found) return;
    const size = ({ canvas }) => canvas.width * canvas.height;
    let room = STYLED_PIXELS - styledCopies.reduce((sum, other) => sum + size(other), size(copy));
    // Those of this redraw and the last one stay: otherwise styles that do not all fit would push each other out every time.
    for (const other of styledCopies.filter(other => other.redraw < redraw - 1)) {
      if (room >= 0) break;
      room += size(other);
      dropStyled([other]);
    }
    if (room < 0) return;
    styledCopies.push(Object.assign(copy, { layers, rest }));
    kept = true;
  } finally {
    if (!kept) copy.canvas.width = 0;
  }
}

function drawIsolated(ctx, layer, width, height, masked, docWidth, docHeight) {
  const put = ({ canvas, padding: p }) => ctx.drawImage(canvas, -p, -p, width + 2 * p, height + 2 * p);
  const pageWidth = ctx.canvas.width, make = () => isolated(layer, width, height, masked, docWidth, docHeight, pageWidth);
  // Blurring takes long as well.
  if (hasStyles(layer.effects) || softPath(layer, width, height)) return withStyles([layer], ['layer', docWidth, docHeight, pageWidth], styleInputs(layer), make, put);
  const copy = make();
  try {
    put(copy);
  } finally {
    copy.canvas.width = 0;
  }
}

/** Where on the page patterns start that are linked with a layer. */
export function patternAnchor({ x, y, effectOffset, effectWidth }, width, height) {
  if (!effectOffset) return { x: 0, y: 0 };
  const scale = effectWidth ? width / effectWidth : 1;
  return { x: width * x / 100 + effectOffset.x * scale, y: height * y / 100 + effectOffset.y * scale };
}

function isolated(layer, width, height, masked, docWidth, docHeight, pageWidth) {
  // Percentages turn 20 pixels into 20.000000000000004.
  const [w, h] = [width, height].map(size => Math.max(1, Math.ceil(size - 1e-8)));
  const surface = createBlankCanvas(w, h);
  const alpha = masked ? createBlankCanvas(w, h) : null;
  const c = Math.cos(radians(layer)), s = Math.sin(radians(layer)), x = docWidth * layer.x / 100, y = docHeight * layer.y / 100;
  const place = { page: [c, -s, s, c, w / 2 - c * x - s * y, h / 2 + s * x - c * y], anchor: patternAnchor(layer, docWidth, docHeight) };
  let result;
  try {
    const temp = surface.getContext('2d');
    temp.save();
    drawContent(temp, layer, w, h, docWidth, docHeight);
    temp.restore();
    if (hasVectorMask(layer)) {
      clipToVector(temp, layer, docWidth, docHeight, target => {
        target.translate(w / 2, h / 2);
        target.rotate(-radians(layer));
        target.translate(-docWidth * layer.x / 100, -docHeight * layer.y / 100);
      });
    }
    if (!alpha) return result = styledSurface(layer, surface, pageWidth, place);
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
    return result = styledSurface(layer, surface, pageWidth, place);
  } finally {
    if (result?.canvas !== surface) surface.width = 0;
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
    applyAdjustment(ctx, layer.adjustment, layer.opacity / 100, alpha, layer.blend, blendLimit(layer.blendIf));
  } finally {
    if (alpha) alpha.width = 0;
  }
}

// Photoshop's Fill fades a layer without its styles. Without any it is the same as opacity.
const plainFill = ({ fill = 100, effects }) => hasStyles(effects) ? 1 : fill / 100;

function drawLayer(ctx, layer, width, height) {
  if (!layer.visible || !layer.opacity || !layer.width || !layer.height) return;
  const w = width * layer.width / 100, h = height * layer.height / 100;
  ctx.save();
  try {
    const mask = layer.mask;
    const masked = mask && !mask.disabled && (mask.source || mask.shape !== 'none' || mask.invert || mask.strokes.length || mask.feather);
    if (layer.type === 'adjustment') return adjustComposite(ctx, layer, masked);
    ctx.globalAlpha *= layer.opacity / 100 * plainFill(layer);
    ctx.globalCompositeOperation = layer.blend;
    ctx.translate(width * layer.x / 100, height * layer.y / 100);
    ctx.rotate(radians(layer));
    ctx.translate(-w / 2, -h / 2);
    if (masked || layer.effects || hasVectorMask(layer) || (softPath(layer, w, h) && isSupportedCanvasSize({ width: w, height: h }))) {
      drawIsolated(ctx, layer, w, h, masked, width, height);
    } else {
      drawContent(ctx, layer, w, h, width, height);
    }
  } finally {
    ctx.restore();
  }
}

// Blend clipped layers as if the pixels below were opaque, then restore the
// original coverage. Adjustments already work this way.
function drawClipped(ctx, clips) {
  if (clips.every(layer => layer.type === 'adjustment' || !layer.visible)) return renderAll(ctx, clips);
  drawAsOpaque(ctx, () => renderAll(ctx, clips));
}

// Styles are drawn around and over the clipped artwork. Include parts of the
// base outside the document, or its styles would follow the document border.
function groupEffects(base, group, width, height) {
  const cx = width * base.x / 100, cy = height * base.y / 100;
  const w = width * base.width / 200, h = height * base.height / 200;
  const c = Math.abs(Math.cos(radians(base))), s = Math.abs(Math.sin(radians(base)));
  const left = Math.floor(cx - w * c - h * s + 1e-8), top = Math.floor(cy - w * s - h * c + 1e-8);
  const surface = createBlankCanvas(Math.ceil(cx + w * c + h * s - 1e-8) - left, Math.ceil(cy + w * s + h * c - 1e-8) - top);
  let result;
  try {
    const target = surface.getContext('2d');
    target.translate(-left, -top);
    drawLayer(target, { ...base, effects: undefined, fill: undefined, opacity: 100, blend: 'source-over' }, width, height);
    target.clearRect(0, 0, width, height);
    target.drawImage(group, 0, 0);
    result = styledSurface(base, surface, width, { page: [1, 0, 0, 1, -left, -top], anchor: patternAnchor(base, width, height) });
    return { canvas: result.canvas, left: left - result.padding, top: top - result.padding };
  } finally {
    if (result?.canvas !== surface) surface.width = 0;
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
  const seen = new Map();
  let runs = [];
  return layers.map(layer => {
    const own = groupsOf(layer), last = runs;
    let same = true;
    runs = own.map((group, i) => {
      same &&= last[i]?.key === group.key;
      if (same) return last[i];
      const count = seen.get(group.key) ?? 0; // the same key at every redraw, or no styles could be kept
      const run = { key: group.key, group: count ? { ...group, key: group.key + '/' + count } : group };
      seen.set(group.key, count + 1);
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
  // The outermost group inside that is not a pass-through one keeps its layers together and blends as a whole.
  const whole = inner.find(g => g.blendMode && g.blendMode !== 'pass through');
  return whole ? whole.blendMode !== 'normal' : layer.type === 'adjustment' || layer.blend !== 'source-over' || !!blendLimit(layer.blendIf)?.below;
});

/** Whether layers of a pass-through group change what is below the group. */
export const blendsThrough = (group, members) => (!group.blendMode || group.blendMode === 'pass through') && blendsOut(group, members);

// A group mask without a source only carries settings of the vector mask.
const rasterMask = ({ mask }) => mask?.source && !mask.disabled ? mask : null;
// Photoshop may have drawn the path into the raster mask already.
const pathMask = ({ mask, vectorMask }) => vectorMask && !vectorMask.disable && !rasterMask({ mask })?.fromVectorData ? vectorMask : null;
// `done` marks a group that is being drawn, so what it does to its layers as a whole is taken care of.
// Old drafts do not say what size the masks are for. They look as before.
const styled = group => !group.done && !!group.frame && hasStyles(group.effects);
const masks = group => !group.done && !!group.frame && !!(rasterMask(group) || pathMask(group));
// A mode that the canvas does not know is ignored by it, which leaves the normal one.
const groupBlend = ({ blendMode, done }) => done || ordinary(blendMode) ? 'source-over' : blendMode.replace(' ', '-');

/** Whether a group has to be drawn on its own first: for its mask, or because its layers must not blend with what is below.
 * Its styles follow all its layers together. */
export const drawnApart = (group, members) => !group.done && members.some(shown) && (styled(group) || masks(group) || !ordinary(group.blendMode) ||
  (group.blendMode === 'normal' && blendsOut(group, members)));

/** The groups whose styles cannot be drawn, since layers inside blend with what is below the group. */
export function groupsWithoutStyles(layers) {
  const found = new Map();
  for (const layer of layers) for (const group of groupsOf(layer)) {
    if (!hasStyles(group.effects)) continue;
    if (!found.has(group.key)) found.set(group.key, { group, members: [] });
    found.get(group.key).members.push(layer);
  }
  return [...found.values()].filter(({ group, members }) => blendsThrough(group, members)).map(({ group }) => group);
}

// Drawing takes a group in parts, so this has to be known before.
function withoutStyles(layers) {
  const keys = new Set(groupsWithoutStyles(layers).map(group => group.key));
  return !keys.size ? layers : layers.map(layer => !groupsOf(layer).some(g => keys.has(g.key)) ? layer : { ...layer,
    nativeProperties: { ...layer.nativeProperties, groups: groupsOf(layer).map(g => keys.has(g.key) ? { ...g, effects: undefined } : g) } });
}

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
    const [feather, density] = mask.fromVectorData ? [mask.vectorMaskFeather, mask.vectorMaskDensity] : [mask.userMaskFeather, mask.userMaskDensity];
    const margin = feathered(feather * x, canvas), sheet = margin ? createBlankCanvas(width + 2 * margin, height + 2 * margin) : canvas;
    const target = sheet === canvas ? ctx : sheet.getContext('2d', { willReadFrequently: true });
    target.fillStyle = '#' + defaultColor.toString(16).padStart(2, '0').repeat(3);
    target.fillRect(0, 0, sheet.width, sheet.height);
    target.drawImage(image, left * x + margin, top * y + margin, image.naturalWidth * x, image.naturalHeight * y);
    // The mask is gray. Turn it into alpha.
    const rows = Math.max(1, Math.floor(524288 / sheet.width));
    for (let from = 0; from < sheet.height; from += rows) {
      const strip = target.getImageData(0, from, sheet.width, Math.min(rows, sheet.height - from));
      for (let i = 0; i < strip.data.length; i += 4) strip.data[i + 3] = strip.data[i];
      target.putImageData(strip, 0, from);
    }
    softenCanvas(sheet, { feather: feather * x, density }, defaultColor > 127);
    if (margin) {
      ctx.drawImage(sheet, -margin, -margin);
      sheet.width = 0;
    }
  } else ctx.fillRect(0, 0, width, height);
  if (vectorMask) {
    const { vectorMaskFeather: feather, vectorMaskDensity: density } = group.mask ?? {};
    clipToVector(ctx, { vectorMask: { ...vectorMask, notLink: true, feather, density }, vectorFrame: frame }, width, height);
  }
  coverages.push({ mask, vectorMask, canvas });
  return canvas;
}

function cutTo(ctx, group) {
  if (masks(group)) stamp(ctx, groupCoverage(group, ctx.canvas.width, ctx.canvas.height), 1, 'destination-in');
}

// Where a canvas has any pixels: left, top, right and bottom.
function inkBounds(canvas) {
  const { width, height } = canvas, ctx = canvas.getContext('2d'), rows = Math.max(1, Math.floor(524288 / width));
  let left = width, top = height, right = 0, bottom = 0;
  for (let y = 0; y < height; y += rows) {
    const { data } = ctx.getImageData(0, y, width, Math.min(rows, height - y));
    for (let row = 0, start = 3; start < data.length; row++, start += width * 4) {
      let first = 0, last = width - 1;
      while (first < width && !data[start + first * 4]) first++;
      if (first === width) continue;
      while (!data[start + last * 4]) last--;
      left = Math.min(left, first);
      right = Math.max(right, last + 1);
      top = Math.min(top, y + row);
      bottom = y + row + 1;
    }
  }
  return [left, top, right, bottom];
}

// What a group covers is drawn with its styles. They must not follow the page border where a layer goes on beyond it, so
// the last pixels are repeated there.
// shortcut: a layer that ends just outside the page has its styles too far out, and one that ends at the border has none
// there next to a layer that goes on; draw on a larger page to be exact.
function styledGroup(group, surface, members) {
  const { width, height } = surface, reach = styleReach(group.effects, width / group.frame.width);
  const [x, y, x1, y1] = inkBounds(surface), w = x1 - x, h = y1 - y;
  if (w <= 0) return null;
  const beyond = [!x, !y, x1 === width, y1 === height].map((touches, side) => touches && members.some(layer => {
    if (!shown(layer) || layer.type === 'adjustment' || layer.clipping) return false;
    const vertical = side % 2, half = halfBox(layer, width, height)[vertical], at = vertical ? layer.y : layer.x;
    return (half + (side < 2 ? -at : at - 100)) * (vertical ? height : width) > 50; // half a pixel
  }) ? reach : 0);
  const [left, top, right, bottom] = beyond, sheet = createBlankCanvas(left + w + right, top + h + bottom);
  let result;
  try {
    const target = sheet.getContext('2d');
    target.drawImage(surface, x, y, w, h, left, top, w, h);
    if (left) target.drawImage(surface, 0, y, 1, h, 0, top, left, h);
    if (right) target.drawImage(surface, width - 1, y, 1, h, left + w, top, right, h);
    if (top) target.drawImage(sheet, 0, top, sheet.width, 1, 0, 0, sheet.width, top);
    if (bottom) target.drawImage(sheet, 0, top + h - 1, sheet.width, 1, 0, top + h, sheet.width, bottom);
    // As in the 16-bit merge, gradients span the page.
    const point = group.referencePoint ?? { x: 0, y: 0 };
    const translucent = members.some(layer => shown(layer) && !layer.clipping && layer.type !== 'adjustment' && (layer.opacity < 100 || layer.fill < 100));
    result = styledSurface({ translucent, effects: group.effects, effectWidth: group.frame.width, area: { left: left - x, top: top - y, width, height } }, sheet, width,
      { page: [1, 0, 0, 1, left - x, top - y], anchor: { x: point.x * width / group.frame.width, y: point.y * height / group.frame.height } });
    return { canvas: result.canvas, left: x - left - result.padding, top: y - top - result.padding };
  } finally {
    if (result?.canvas !== sheet) sheet.width = 0;
  }
}

// Styles are made from a group at full opacity. Its layers carry that of the group and of those around it, or more.
function atFullOpacity(members, alpha) {
  const clipped = members.map((layer, i) => layer.clipping && !onAdjustment(members, i));
  const limit = Math.max(alpha, ...members.filter((layer, i) => shown(layer) && !clipped[i]).map(layer => layer.opacity / 100));
  return { limit, members: members.map((layer, i) => ({ ...layer, opacity: Math.min(100, layer.opacity / ((clipped[i] && alpha) || limit || 1)) })) };
}

// Draw a group on its own, then put it on what is below through its mask.
function drawApart(ctx, group, members, { coverage, fade }) {
  const { width, height } = ctx.canvas;
  const styles = styled(group), depth = groupsOf(members[0]).findIndex(g => g.key === group.key);
  const alpha = groupAlpha(groupsOf(members[0]).slice(0, depth + 1));
  const full = styles ? atFullOpacity(members, alpha) : { limit: 1, members }, { limit } = full, given = members;
  members = full.members.map(layer => ({ ...layer, nativeProperties: { ...layer.nativeProperties, groups: layer.nativeProperties.groups.map((g, i) =>
      ({ ...g, ...(g.key === group.key && { done: true }), ...(styles && i <= depth && { opacity: 1, fillOpacity: 1 }) })) } }));
  const through = blendsThrough(group, members);
  if (styles && !through) {
    return withStyles(given, ['group', group.key, width, height], labels, () => {
      const surface = createBlankCanvas(width, height), target = surface.getContext('2d');
      try {
        render(target, members, { fade: true });
        cutTo(target, group);
        return styledGroup(group, surface, members);
      } finally {
        surface.width = 0;
      }
    }, copy => {
      stamp(ctx, copy.canvas, limit, groupBlend(group), copy.left, copy.top);
      if (coverage) stamp(coverage, copy.canvas, limit, 'source-over', copy.left, copy.top);
    });
  }
  const surface = createBlankCanvas(width, height), shape = through && coverage && createBlankCanvas(width, height);
  try {
    const target = surface.getContext('2d');
    if (through) target.drawImage(ctx.canvas, 0, 0);
    render(target, members, { coverage: shape ? shape.getContext('2d') : undefined, fade: fade || styles });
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
  const groups = groupsOf(members[0]).slice(0, depth), alpha = groupAlpha(groups);
  const through = blendsThrough(groups.at(-1), members), styles = !through && styled(groups.at(-1));
  const whole = styles || (!through && fits(members, alpha));
  const full = styles ? atFullOpacity(members, alpha) : { limit: alpha, members: members.map(layer => ({ ...layer, opacity: Math.min(100, layer.opacity / alpha) })) }, { limit } = full;
  const own = clips.map(layer => ({ ...layer, opacity: clippedOpacity(layer, members[0]) }));
  const drawMembers = (group, fade) => {
    render(group, !whole ? members : full.members.map(layer => ({ ...layer, nativeProperties: { ...layer.nativeProperties, groups: layer.nativeProperties.groups.slice(depth) } })), { fade });
    if (whole) cutTo(group, groups.at(-1)); // otherwise its layers are still in the group
  };
  if (styles) {
    return withStyles([...members, ...clips], ['clipped group', depth, members.length, width, height], labels, () => {
      const surface = createBlankCanvas(width, height), canvas = createBlankCanvas(width, height);
      let made = null;
      try {
        const group = surface.getContext('2d'), target = canvas.getContext('2d');
        drawMembers(group, true);
        // As for a single layer, clipped adjustments also change the styles, which surround and cover other clipped layers.
        const adjusting = clips.every(layer => layer.type === 'adjustment');
        if (!adjusting) drawClipped(group, own);
        const result = styledGroup(groups.at(-1), surface, full.members);
        if (result) {
          target.drawImage(result.canvas, result.left, result.top);
          result.canvas.width = 0;
        }
        if (adjusting) drawClipped(target, own);
        return made = { canvas };
      } finally {
        surface.width = 0;
        if (!made) canvas.width = 0;
      }
    }, ({ canvas }) => {
      stamp(ctx, canvas, limit, groupBlend(groups.at(-1)));
      if (coverage) stamp(coverage, canvas, limit);
    });
  }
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
      drawMembers(group, whole);
      drawClipped(group, own);
    }
    stamp(ctx, copy ?? surface, whole ? limit : 1, through ? 'source-over' : groupBlend(groups.at(-1)));
    if (coverage) stamp(coverage, through ? surface : copy ?? surface, whole ? limit : 1);
  } finally {
    surface.width = 0;
    if (copy) copy.width = 0;
  }
}

function stamp(ctx, surface, alpha, blend = 'source-over', left = 0, top = 0) {
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.globalCompositeOperation = blend;
  ctx.drawImage(surface, left, top);
  ctx.restore();
}

// A layer with Blend If, and those clipped to it, is drawn on its own to see its colors before it is put on what is below.
function drawLimited(ctx, layer, limit, clips, coverage) {
  const { width, height } = ctx.canvas, surface = createBlankCanvas(width, height);
  try {
    const target = surface.getContext('2d'), alone = { ...layer, blendIf: undefined, opacity: 100, blend: 'source-over' };
    if (clips.length) drawGroup(target, alone, clips);
    else drawLayer(target, alone, width, height);
    limitPixels(target, ctx, limit);
    stamp(ctx, surface, layer.opacity / 100, layer.blend);
    if (coverage) stamp(coverage, surface, layer.opacity / 100);
  } finally {
    surface.width = 0;
  }
}

function drawGroup(ctx, base, clips, coverage) {
  const { width, height } = ctx.canvas;
  // Clipped adjustments also change the styles of their base.
  const adjusting = clips.every(layer => layer.type === 'adjustment'), styles = !adjusting && hasStyles(base.effects);
  const combine = () => {
    const surface = createBlankCanvas(width, height);
    let made = null;
    try {
      const group = surface.getContext('2d');
      drawLayer(group, { ...base, effects: adjusting ? base.effects : undefined, fill: adjusting ? base.fill : undefined, opacity: 100, blend: 'source-over' }, width, height);
      drawClipped(group, clips.map(layer => ({ ...layer, opacity: clippedOpacity(layer, base) })));
      return made = styles ? groupEffects(base, surface, width, height) : { canvas: surface };
    } finally {
      if (made?.canvas !== surface) surface.width = 0;
    }
  };
  const put = ({ canvas, left, top }) => {
    const alpha = base.opacity / 100 * (adjusting ? 1 : plainFill(base));
    stamp(ctx, canvas, alpha, base.blend, left, top);
    if (coverage) stamp(coverage, canvas, alpha, 'source-over', left, top);
  };
  if (styles) return withStyles([base, ...clips], ['clipped layer', width, height], labels, combine, put);
  const copy = combine();
  try {
    put(copy);
  } finally {
    copy.canvas.width = 0;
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
    const clips = [], limit = !end && base?.type !== 'adjustment' && shown(base ?? {}) && blendLimit(base.blendIf);
    if (end) i = end;
    while (layers[i]?.clipping && (i === end || !groups.has(i))) clips.push(asClip(layers[i++], end ? layers[start] : base));
    if (end) {
      const members = layers.slice(start, end);
      if (members.some(shown) && (whole || clips.some(shown))) {
        drawOnGroup(ctx, members, clips, whole ? 1 : part?.depth ?? groupsOf(clips[0]).length + 1, coverage);
      } else render(ctx, members, { coverage, fade });
    } else if (!base) drawClipped(ctx, clips);
    else if (base.type === 'adjustment' && clips.length) render(ctx, [base, ...clips], { coverage });
    else if (limit) drawLimited(ctx, base, limit, clips, coverage);
    else if (!clips.length || !base.visible || !base.opacity) {
      drawLayer(ctx, base, width, height);
      if (coverage && base.type !== 'adjustment') drawLayer(coverage, { ...base, blend: 'source-over' }, width, height);
    } else drawGroup(ctx, base, clips, coverage);
  }
}

const renderAll = (ctx, layers) => render(ctx, withoutStyles(splitGroups(layers)));

/** Draws layers on what is there. With `keep`, their styles stay in memory for a while, for a picture that is soon drawn again. */
export function renderLayers(ctx, layers = [], { keep = false } = {}) {
  keeping = keep;
  if (keep) redraw++;
  try {
    renderAll(ctx, layers);
  } finally {
    keeping = false;
  }
}
