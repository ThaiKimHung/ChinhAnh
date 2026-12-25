import { changeDepth, developDepth, pixelsFor, projectDepth, sampleDepth } from './depth.js';
import { alphaCanvas } from './filterMask.js';
import { paintMask, paintVectorMask } from './layers.js';
import { createBlankCanvas } from './canvasUtils.js';
import { featherReach } from './canvasBlur.js';
import { isSoft, soften, softMask } from './mask16.js';
import { adjustWords } from './adjustment.js';
import { blendLimit } from './blendIf.js';
import { blends16, compositeEffects16, limited16, over, place16, reach16, styled16 } from './effects16.js';

export const EIGHT_BIT = 'Ảnh gộp dùng dữ liệu 8 bit, các lớp ảnh 16 bit vẫn được lưu riêng.';

/** Whether the browser refused memory for an array or a canvas. */
export const outOfMemory = error => error instanceof RangeError || error?.name === 'InvalidStateError';

function contextOf(canvas) {
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new RangeError('No memory for a canvas');
  return context;
}

export function readPixels(canvas) {
  const { width, height } = canvas;
  return { width, height, data: contextOf(canvas).getImageData(0, 0, width, height).data };
}

export function layerPixels(layer, geometry) {
  if (!layer.highDepth) return null;
  const width = Math.max(1, Math.round(geometry.w)), height = Math.max(1, Math.round(geometry.h));
  const mask = layer.filterMask;
  let alpha;
  if (mask && !mask.disabled) {
    const canvas = alphaCanvas(mask, width, height, paintMask);
    alpha = readPixels(canvas).data;
    canvas.width = 0;
  }
  const local = developDepth(layer, width, height, alpha);
  return local && projectDepth(local, geometry);
}

const hasEffects = child => child.effects && !child.effects.disabled;
const visible = child => !child.hidden && child.opacity !== 0;

const strength = child => (child.opacity ?? 1) * (child.fillOpacity ?? 1);
const enabled = mask => mask && !mask.disabled && !mask.disable;
const ordinary = mode => !mode || mode === 'normal' || mode === 'pass through';

// The file keeps feather and density apart from the pixels of a mask, the picture needs them worked in.
function withSoftMask(node, { width, height }) {
  if (!isSoft(node.mask) || node.mask.disabled || !node.mask.imageData) return node;
  const { vectorMaskFeather, vectorMaskDensity, fromVectorData } = node.mask;
  return { ...node, mask: { ...softMask(node.mask, width, height), fromVectorData, ...(!fromVectorData && { vectorMaskFeather, vectorMaskDensity }) } };
}

// Nest the flat list of layers as exportPsd writes it.
function nest(children, paths, page) {
  const roots = [], stack = [];
  for (const child of children) {
    const groups = paths.get(child) ?? [];
    let nodes = roots;
    for (const [depth, group] of groups.entries()) {
      if (stack[depth]?.key !== group.key) {
        stack.length = depth;
        stack.push({ ...withSoftMask(group, page), children: [] });
        nodes.push(stack[depth]);
      }
      nodes = stack[depth].children;
    }
    stack.length = groups.length;
    nodes.push(withSoftMask(child, page));
  }
  return roots;
}

// Moving layers apart can leave a group with clipped layers alone: as in the preview, nothing is clipped to it.
const onlyClips = ({ children, clipping }) => clipping || !!children?.every(onlyClips);

const topmost = node => node.children?.length ? topmost(node.children.at(-1)) : node;

// Consecutive clipped layers belong to the nearest layer below them. Without
// one, their base is the background.
function chains(children) {
  const list = [{ clips: [] }];
  for (const child of children) {
    if (onlyClips(child)) list.at(-1).clips.push(child);
    else list.push({ base: child, clips: [] });
  }
  return list.flatMap(({ base, clips }) => {
    // After a group of clipped layers alone, the preview clips to the topmost layer, not to its whole group.
    const split = !!base?.children && clips.some(clip => clip.children && !clip.clipping);
    clips = clips.filter(visible);
    if (!base || visible(base)) return [{ base, clips, split }];
    // As in the preview, layers clipped to a hidden adjustment stay. A group of clipped layers alone counts from the layer next to it.
    return clips.filter(clip => base.adjustment || ((split || !clip.clipping) && topmost(base).adjustment)).map(clip => ({ base: clip, clips: [] }));
  });
}

// Layers that look the same drawn on their own or directly on the backdrop.
const independent = nodes => chains(nodes).every(({ base }) => !base ||
  (!base.adjustment && ordinary(base.blendMode) && !blendLimit(base.blendIf)?.below && (!base.children || base.blendMode === 'normal' || independent(base.children))));

function groupObstacle({ children, blendMode, mask, effects }, clips) {
  if (!blends16(blendMode) && blendMode !== 'pass through') return `chế độ hòa trộn “${blendMode}” chưa tính được ở 16 bit`;
  if (enabled(mask) && mask.source && !mask.imageData) return 'không đọc được mặt nạ của nhóm';
  if ((!blendMode || blendMode === 'pass through') && (clips.length || hasEffects({ effects })) && !independent(children)) {
    return 'hiệu ứng hoặc lớp cắt theo nhóm chưa tính được khi lớp bên trong hòa trộn với nền ngoài nhóm';
  }
  return null;
}

// Every layer or group that the 16-bit composite cannot show correctly.
function obstacles(nodes, nested = false) {
  return chains(nodes).flatMap(({ base, clips, split }) => {
    const found = clips.flatMap(clip => {
      const kind = clip.children ? 'Nhóm' : 'Lớp';
      if (split || (!base && nested)) return [[kind, clip.name, 'không có lớp bên dưới trong cùng nhóm để cắt theo']];
      return clip.children ? [[kind, clip.name, groupObstacle(clip, [clip])], ...obstacles(clip.children, true)]
        : [[kind, clip.name, obstacle(clip)]];
    });
    if (base?.children) found.unshift(['Nhóm', base.name, groupObstacle(base, clips)], ...obstacles(base.children, true));
    else if (base) {
      const limited = base.adjustment && clips.length &&
        (enabled(base.mask) || enabled(base.vectorMask) || strength(base) < 1 || !ordinary(base.blendMode) || blendLimit(base.blendIf));
      found.unshift(['Lớp', base.name, limited ? 'chưa tính được lớp cắt theo lớp chỉnh màu có mặt nạ, độ mờ, chế độ hòa trộn hoặc Blend If' : obstacle(base)]);
    }
    return found.filter(([, , reason]) => reason);
  });
}

function obstacle({ adjustment, imageData, blendMode }) {
  if (adjustment ? !adjustWords(new Uint16Array(0), adjustment, 1) : !imageData) {
    return adjustment ? 'kiểu chỉnh màu này chưa xem trước được' : 'lớp không có dữ liệu ảnh';
  }
  return blends16(blendMode) ? null : `chế độ hòa trộn “${blendMode}” chưa tính được ở 16 bit`;
}

// Shape pixels already include their path. Photoshop may also have rendered it
// into the pixel mask.
function pathCoverage(child, target) {
  const { vectorMask, vectorFill, vectorStroke, mask } = child;
  if (!vectorMask || vectorMask.disable || vectorFill || vectorStroke || (mask?.fromVectorData && !mask.disabled && (mask.imageData || mask.canvas))) return null;
  const region = child.imageData ? { left: child.left, top: child.top, ...child.imageData } : target;
  const left = Math.max(region.left ?? 0, target.left ?? 0), top = Math.max(region.top ?? 0, target.top ?? 0);
  const width = Math.min((region.left ?? 0) + region.width, (target.left ?? 0) + target.width) - left;
  const height = Math.min((region.top ?? 0) + region.height, (target.top ?? 0) + target.height) - top;
  if (width <= 0 || height <= 0) return () => 0;
  // What is close to the region also counts when the edge is soft.
  const { vectorMaskFeather: feather = 0, vectorMaskDensity: density = 1 } = mask?.hard ? {} : mask ?? {}, soft = feather > 0 || density < 1, margin = featherReach(feather);
  const w = width + 2 * margin, h = height + 2 * margin, canvas = createBlankCanvas(w, h);
  const plane = new (soft ? Uint16Array : Uint8Array)(w * h);
  try {
    const ctx = contextOf(canvas);
    ctx.translate(margin - left, margin - top);
    paintVectorMask(ctx, vectorMask, left + width, top + height, margin && margin + Math.max(0, -left, -top));
    const rows = Math.max(1, Math.floor(524288 / w));
    for (let y = 0; y < h; y += rows) {
      const { data } = ctx.getImageData(0, y, w, Math.min(rows, h - y));
      for (let i = 3, j = y * w; i < data.length; i += 4) plane[j++] = data[i] * (soft ? 257 : 1);
    }
    if (soft) soften(plane, w, h, { feather, density });
  } finally {
    canvas.width = 0;
  }
  const maximum = soft ? 65535 : 255;
  return (x, y) => plane[(y - top + margin) * w + x - left + margin] / maximum;
}

// Styles also depend on the coverage around the target.
function coverage(child, target) {
  if (hasEffects(child) && !child.adjustment) {
    const { left = 0, top = 0, width, height } = target, reach = reach16(child);
    target = { left: left - reach, top: top - reach, width: width + 2 * reach, height: height + 2 * reach };
  }
  const raster = maskCoverage(child), path = pathCoverage(child, target);
  return raster && path ? (x, y) => raster(x, y) * path(x, y) : raster ?? path;
}

function maskCoverage(child) {
  const mask = child.mask?.disabled ? null : child.mask;
  const plane = mask?.imageData ?? (mask?.canvas && readPixels(mask.canvas));
  if (!plane) return null;
  const { width, height, data } = plane;
  const { left = 0, top = 0 } = mask;
  const maximum = data instanceof Uint16Array ? 65535 : 255, outside = (mask.defaultColor ?? 0) / 255;
  return (x, y) => {
    const u = x - left, v = y - top;
    return u >= 0 && v >= 0 && u < width && v < height ? data[(v * width + u) * 4] / maximum : outside;
  };
}

// Compute the adjusted colors in tiles, then blend each with its backdrop.
function adjust({ data, width }, child, weight) {
  const { adjustment, blendMode } = child;
  const opacity = strength(child), limit = blendLimit(child.blendIf);
  const cover = weight && (i => weight(i % width, Math.floor(i / width)));
  if (ordinary(blendMode)) return adjustWords(data, adjustment, opacity, cover, limit);
  for (let start = 0; start < data.length; start += 4194304) {
    const tile = data.slice(start, start + 4194304);
    adjustWords(tile, adjustment, 1);
    for (let j = 0; j < tile.length; j += 4) {
      const i = start + j;
      if (!data[i + 3]) continue;
      let alpha = cover ? opacity * cover(i >> 2) : opacity;
      if (limit) alpha *= limited16(limit, tile, j, data, i, 1);
      over(data, i, tile, j, alpha, blendMode, true);
    }
  }
}

function draw(target, child, atop) {
  const { left = 0, top = 0, width, height, data } = target;
  const cover = coverage(child, target);
  const weight = cover && ((x, y) => cover(x + left, y + top));
  if (child.adjustment) return adjust(target, child, weight);
  const paint = hasEffects(child) ? compositeEffects16 : place16;
  paint(data, width, height, { ...child, left: (child.left ?? 0) - left, top: (child.top ?? 0) - top, page: { x: -left, y: -top } }, weight, atop);
}

function drawGroup(out, base, clips) {
  const { left = 0, top = 0, opacity, blendMode, blendIf } = base, { left: x0 = 0, top: y0 = 0 } = out;
  let group = { ...base.imageData, left, top }, placed;
  // Clipped adjustments also change the styles of their base, as in the
  // preview. Styles surround and cover other clipped layers.
  if (hasEffects(base) && clips.every(clip => clip.adjustment)) {
    const cover = coverage(base, out);
    const styled = styled16(out.width, out.height, { ...base, left: left - x0, top: top - y0, page: { x: -x0, y: -y0 } }, cover && ((x, y) => cover(x + x0, y + y0)));
    if (!styled) return;
    group = { ...styled.imageData, left: styled.left + x0, top: styled.top + y0 };
    placed = { imageData: group, left: group.left, top: group.top, opacity, blendMode, blendIf };
  } else {
    // Only the rows inside the target, and those its styles depend on.
    const reach = hasEffects(base) ? reach16(base) : 0;
    const from = Math.max(0, y0 - reach - top), to = Math.min(group.height, y0 + out.height + reach - top);
    if (to <= from) return;
    group = { width: group.width, height: to - from, left, top: top + from, data: group.data.slice(from * group.width * 4, to * group.width * 4) };
    placed = { ...base, imageData: group, top: group.top };
  }
  for (const clip of clips) draw(group, whole(out, clip), true);
  draw(out, placed);
}

// Where nodes draw, with their styles, as left, top, right and bottom.
function bounds(node) {
  const { imageData, children, left = 0, top = 0 } = node;
  const box = children ? children.map(bounds).reduce((a, b) => a.map((v, i) => Math[i < 2 ? 'min' : 'max'](v, b[i])), [Infinity, Infinity, -Infinity, -Infinity])
    : imageData ? [left, top, left + imageData.width, top + imageData.height] : [Infinity, Infinity, -Infinity, -Infinity];
  const reach = hasEffects(node) ? reach16(node) : 0;
  return box.map((v, i) => i < 2 ? v - reach : v + reach);
}

// Combine a group on its own transparent pixels, like one layer. Its styles may
// depend on layers just outside the target.
function isolate({ width, height, left = 0, top = 0 }, { children, ...group }) {
  if (hasEffects(group)) {
    const reach = reach16(group), box = bounds({ children });
    const right = Math.max(left + width, Math.min(left + width + reach, box[2])), bottom = Math.max(top + height, Math.min(top + height + reach, box[3]));
    left = Math.min(left, Math.max(left - reach, box[0]));
    top = Math.min(top, Math.max(top - reach, box[1]));
    width = right - left;
    height = bottom - top;
  }
  const imageData = { width, height, left, top, data: new Uint16Array(width * height * 4) };
  drawNodes(imageData, children);
  return { ...group, imageData, left, top };
}

const whole = (out, node) => node.children ? isolate(out, node) : node;

// Fade the finished group over the untouched backdrop, which its layers may blend with.
function drawThrough(out, group) {
  const { width, left = 0, top = 0, data } = out;
  const before = data.slice(), cover = coverage(group, out), opacity = strength(group);
  drawNodes(out, group.children);
  for (let i = 0; i < data.length; i += 4) {
    const p = i >> 2, t = cover ? opacity * cover(p % width + left, Math.floor(p / width) + top) : opacity;
    if (t === 1) continue;
    const a = before[i + 3] * (1 - t), b = data[i + 3] * t;
    for (let c = 0; c < 3; c++) data[i + c] = a + b ? (before[i + c] * a + data[i + c] * b) / (a + b) + .5 : 0;
    data[i + 3] = a + b + .5;
  }
}

function drawSubtree(out, group) {
  const { children, blendMode } = group;
  const through = !blendMode || blendMode === 'pass through';
  if (hasEffects(group) || !ordinary(blendMode)) return draw(out, isolate(out, group));
  if (!enabled(group.mask) && !enabled(group.vectorMask) && (through || independent(children))) {
    if (strength(group) === 1) return drawNodes(out, children);
    // A single layer needs no copy of the document.
    const list = chains(children).filter(({ base, clips }) => base || clips.length);
    if (list.length === 1 && !list[0].clips.length && !list[0].base.children) {
      const [{ base }] = list;
      return draw(out, { ...base, opacity: (base.opacity ?? 1) * strength(group) });
    }
  }
  if (through) drawThrough(out, group);
  else draw(out, isolate(out, group));
}

function drawNodes(out, nodes) {
  for (const { base, clips } of chains(nodes)) {
    if (base && clips.length && !base.adjustment) drawGroup(out, whole(out, base), clips);
    else {
      if (base?.children) drawSubtree(out, base);
      else if (base) draw(out, base);
      for (const clip of clips) draw(out, whole(out, clip), !base);
    }
  }
}

const styled = nodes => nodes.some(node => hasEffects(node) || (node.vectorMask && node.mask?.vectorMaskFeather > 0 && !node.mask.hard) || (node.children && styled(node.children)));
// Nested groups that may each hold a copy of the target at the same time.
const copies = nodes => nodes.reduce((most, { children }) => children ? Math.max(most, 1 + copies(children)) : most, 0);

// Null when the copies of nested groups do not fit in memory.
function merge(background, nodes) {
  const { width, height, data } = background.imageData;
  if (chains(nodes).every(({ base, clips }) => !base && !clips.length)) return background.imageData;
  // Strips keep the copies of groups small. Layer styles and soft vector masks need the rows around them.
  const rows = styled(nodes) ? height : Math.ceil(524288 / width);
  if (width * Math.min(rows, height) * copies(nodes) > 60_000_000) return null;
  try {
    const out = { width, height, data: data.slice() };
    for (let top = 0; top < height; top += rows) {
      const count = Math.min(rows, height - top), start = top * width * 4;
      drawNodes({ width, height: count, left: 0, top, data: out.data.subarray(start, start + count * width * 4) }, nodes);
    }
    return out;
  } catch (error) {
    if (outOfMemory(error)) return null;
    throw error;
  }
}

export function preparePixels(children, composite, colorInfo, bits, space, warnings, paths = new Map()) {
  const { width, height } = composite;
  const base = colorInfo?.base;
  if (base && base.data instanceof Uint16Array && bits === 16) {
    children[0].imageData = sampleDepth(base, width, height);
  } else if (base && base.width === width && base.height === height) children[0].imageData = base;
  for (const child of children) {
    if (child.imageData || child.canvas) {
      child.imageData = pixelsFor(child.imageData ?? readPixels(child.canvas), bits, space);
      delete child.canvas;
    }
    if (child.mask?.imageData && bits === 8) {
      const image = child.mask.imageData;
      child.mask.imageData = { width: image.width, height: image.height, data: changeDepth(image.data, 8) };
    }
  }
  if (bits === 16) {
    const nodes = nest(children.slice(1), paths, composite);
    const reasons = obstacles(nodes);
    const merged = reasons.length ? null : merge(children[0], nodes);
    if (merged) return merged;
    if (!reasons.length) warnings.add('Không đủ bộ nhớ để gộp các lớp ở 16 bit. ' + EIGHT_BIT);
    for (const [kind, name, reason] of reasons) {
      warnings.add(`${kind} “${name || 'không tên'}”: ${reason}. ${EIGHT_BIT}`);
    }
  }
  return pixelsFor(readPixels(composite), bits, space);
}
