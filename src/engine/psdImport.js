import { readPsd, getFilterEffectsMaskExtraImageData } from 'ag-psd';
import { importFilterMask } from './filterMask.js';
import { createBlankCanvas } from './canvasUtils.js';
import { createLayer, prepareLayers } from './layers.js';
import { adjustmentNames } from './adjustment.js';
import { importType } from './psdType.js';
import { importVector } from './psdVector.js';
import { rememberPlacement } from './psdSmart.js';
import { isRawFile } from './rawDecode.js';
import { attachPreviews } from './psd16.js';
import { displayCanvas } from './depth.js';
import { canConvertProfile, detectProfile } from './colorProfiles.js';

const MB = 1024 * 1024;
const MAX_PIXELS = 32_000_000;
const blends = new Map([
  ['normal', 'source-over'], ['pass through', 'source-over'],
  ...'multiply screen darken lighten overlay difference exclusion hue saturation color luminosity soft-light hard-light color-burn color-dodge'
    .split(' ').map(mode => [mode.replace('-', ' '), mode]),
]);

export function validatePsdHeader(bytes, embedded = false) {
  const header = new DataView(bytes);
  if (bytes.byteLength < 26 || header.getUint32(0) !== 0x38425053) throw new Error('Tệp này không phải PSD hợp lệ.');
  if (header.getUint16(4) !== 1 && !(embedded && header.getUint16(4) === 2)) throw new Error('Chưa hỗ trợ PSB. Hãy lưu dưới dạng PSD.');
  const height = header.getUint32(14), width = header.getUint32(18);
  if (!height || !width || width * height > MAX_PIXELS || Math.max(width, height) > 16384) {
    throw new Error('PSD quá lớn. Hãy giảm xuống tối đa 32 triệu điểm ảnh và 16.384 px mỗi cạnh.');
  }
  if (![8, 16].includes(header.getUint16(22)) || ![1, 3, 4].includes(header.getUint16(24))) {
    throw new Error('Hãy lưu PSD ở chế độ RGB, CMYK hoặc thang xám 8 hoặc 16 bit rồi mở lại.');
  }
}

async function readManaged(bytes, options, warnings) {
  const psd = readPsd(bytes, { ...options, useImageData: true, skipThumbnail: true,
    imageResourcesWhitelist: ['xmpMetadata', 'iccProfile', 'iccUntaggedProfile'] });
  const icc = !psd.imageResources?.iccUntaggedProfile && psd.imageResources?.iccProfile;
  if (psd.colorMode === 4) {
    const { readInks } = await import('./psdInks.js');
    await readInks(psd, icc, warnings);
    return attachPreviews(psd, displayCanvas);
  }
  const supported = icc && canConvertProfile(icc);
  const space = supported ? detectProfile(icc) ?? icc : 'srgb';
  if (icc && !supported) warnings?.add('Không đọc được cấu hình màu ICC này. Ứng dụng tạm dùng sRGB.');
  psd.colorInfo = { bits: psd.bitsPerChannel, space, icc: supported ? icc : undefined };
  return attachPreviews(psd, ({ width, height, data }) => displayCanvas({ width, height, data, colorSpace: space }));
}

function sourcePixels(psd, node) {
  const { width, height, data } = node.imageData;
  return { width, height, data, inkData: node.imageData.inkData, colorSpace: psd.colorInfo.space };
}

function png(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob(blob =>
    blob ? resolve(blob) : reject(new Error('Không thể tạo ảnh nền PSD.')), 'image/png'));
}

function readMetadata(psd) {
  const encoded = psd.imageResources?.xmpMetadata?.match(/<lm:layers>([A-Za-z0-9+/=]+)<\/lm:layers>/)?.[1];
  if (!encoded || encoded.length > 8 * MB) return new Map();
  try {
    const raw = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
    const entries = JSON.parse(new TextDecoder().decode(raw));
    return new Map(entries.filter(entry => Number.isInteger(entry?.id)).map(entry => [entry.id, entry]));
  } catch {
    return new Map();
  }
}

const inRange = (v, min, max) => Number.isFinite(v) && v >= min && v <= max;
const sameTransform = (a, b) => a?.length === 8 && b?.length === 8 && b.every((n, i) => Math.abs(n - a[i]) < 0.01);

// Only restore editable controls we understand. Never load URLs supplied by XMP or external links.
async function restoreControls(entry, node, sourceFor) {
  const l = entry?.layer;
  if (!l || !['photo', 'text', 'rect', 'ellipse'].includes(l.type) ||
      ![l.x, l.y].every(n => inRange(n, -200, 300)) || ![l.width, l.height].every(n => inRange(n, 0.001, 200)) ||
      !inRange(l.rotation, -360, 360) || !/^#[\da-f]{6}$/i.test(l.color)) return null;
  const fields = { x: l.x, y: l.y, width: l.width, height: l.height, rotation: l.rotation, color: l.color };
  if (l.type === 'photo') {
    if (!node.placedLayer || l.photoId !== node.placedLayer.id || !sameTransform(entry.transform, node.placedLayer.transform)) return null;
    const source = await sourceFor(l.photoId);
    if (!source) return null;
    const filters = {};
    for (const key of ['brightness', 'contrast', 'saturation', 'blur']) {
      const value = l.filters?.[key] ?? 0;
      if (!inRange(value, key === 'blur' ? 0 : -100, 100)) return null;
      filters[key] = value;
    }
    Object.assign(fields, { source, filters, fit: l.fit === 'contain' ? 'contain' : 'cover',
      flipX: !!l.flipX, flipY: !!l.flipY, smartId: l.photoId });
  } else if (l.type === 'text') {
    if (typeof l.text !== 'string' || l.text.length > 16000 || !inRange(l.fontSize, 0.1, 100) ||
        !['Inter Variable', 'Times New Roman', 'monospace'].includes(l.fontFamily) ||
        !['left', 'right', 'center'].includes(l.align)) return null;
    Object.assign(fields, { text: node.text?.text?.replace(/\s/g, '') === l.text.replace(/\s/g, '') ? l.text : (node.text?.text ?? l.text),
      fontSize: l.fontSize, fontFamily: l.fontFamily, bold: !!l.bold, italic: !!l.italic, align: l.align });
  }

  const m = l.mask;
  if (!m || !['rect', 'ellipse', 'none'].includes(m.shape) || !inRange(m.feather, 0, 100) || !Array.isArray(m.strokes)) return null;
  const strokes = [];
  for (const stroke of m.strokes) {
    if (!inRange(stroke?.size, 1, 100) || !Array.isArray(stroke.points) ||
        !stroke.points.every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))) return null;
    strokes.push({ size: stroke.size, restore: !!stroke.restore, points: stroke.points });
  }
  const source = m.sourceId && await sourceFor(m.sourceId);
  if (m.sourceId && !source) return null;
  fields.mask = { shape: m.shape, feather: m.feather, invert: !!m.invert, strokes, ...(source && { source }) };
  return createLayer(l.type, fields);
}

// Convert PSD's document-space grayscale channel into alpha in the raster layer's own space.
function maskSource(node, layer, width, height) {
  const m = node.mask;
  if (!m?.canvas) return undefined;
  const w = layer.width * width / 100, h = layer.height * height / 100;
  if (w * h > MAX_PIXELS || Math.max(w, h) > 16384) throw new Error('Mặt nạ PSD quá lớn để chỉnh trên thiết bị.');
  const canvas = createBlankCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
  const ctx = canvas.getContext('2d');
  const outside = m.defaultColor ?? 0;
  ctx.fillStyle = 'rgb(' + [outside, outside, outside].join(',') + ')';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(-layer.rotation * Math.PI / 180);
  ctx.drawImage(m.canvas, (m.left ?? 0) - layer.x * width / 100, (m.top ?? 0) - layer.y * height / 100);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < pixels.data.length; i += 4) {
    pixels.data[i + 3] = pixels.data[i];
    pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = 255;
  }
  ctx.putImageData(pixels, 0, 0);
  return canvas.toDataURL();
}

export function placedGeometry(transform, width, height) {
  if (transform?.length !== 8 || !transform.every(Number.isFinite)) return null;
  const [x, y, bx, by, cx, cy, dx, dy] = transform;
  const w = Math.hypot(bx - x, by - y), h = Math.hypot(dx - x, dy - y);
  if (!w || !h || Math.abs(cx - bx - dx + x) > 0.1 || Math.abs(cy - by - dy + y) > 0.1 ||
      Math.abs((bx - x) * (dx - x) + (by - y) * (dy - y)) > 0.001 * w * h) return null;
  return { x: (x + cx) * 50 / width, y: (y + cy) * 50 / height, width: w * 100 / width, height: h * 100 / height,
    rotation: Math.atan2(by - y, bx - x) * 180 / Math.PI, flipY: (bx - x) * (dy - y) < (by - y) * (dx - x) };
}

function linkedSources(psd, documents, embeddedPixels) {
  const byId = new Map();
  let pixels = 0;
  return async id => {
    if (byId.has(id)) return byId.get(id);
    const bytes = psd.linkedFiles?.find(f => f.id === id)?.data;
    if (!bytes || bytes.length < 24) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(0) === 0x38425053) {
      try {
        const header = bytes.slice(0, 26).buffer;
        validatePsdHeader(header, true);
        const area = view.getUint32(14) * view.getUint32(18);
        if (pixels + area > 64_000_000) return null;
        const nested = await readManaged(bytes, {
          skipLayerImageData: true, skipThumbnail: true, skipLinkedFilesData: true,
          imageResourcesWhitelist: [], totalMemoryLimit: 192 * MB,
        });
        if (!nested.canvas) return null;
        if (nested.bitsPerChannel === 16) embeddedPixels.set(id, sourcePixels(nested, nested));
        const source = nested.canvas.toDataURL();
        nested.canvas.width = 0;
        pixels += area;
        documents.set(id, new Blob([bytes], { type: 'image/vnd.adobe.photoshop' }));
        byId.set(id, source);
        return source;
      } catch {
        return null;
      }
    }
    // Check actual embedded dimensions before giving compressed images to the decoder.
    const png = view.getUint32(0) === 0x89504e47;
    let area = png ? view.getUint32(16) * view.getUint32(20) : 0;
    if (!png && view.getUint16(0) === 0xffd8) {
      for (let i = 2; i + 9 < bytes.length && bytes[i] === 255; i += 2 + view.getUint16(i + 2)) {
        if ([192, 193, 194].includes(bytes[i + 1])) {
          area = view.getUint16(i + 5) * view.getUint16(i + 7);
          break;
        }
      }
    }
    if (!area || area > MAX_PIXELS || pixels + area > 64_000_000) return null;
    pixels += area;
    let raw = '';
    for (let i = 0; i < bytes.length; i += 16384) raw += String.fromCharCode(...bytes.subarray(i, i + 16384));
    const source = 'data:image/' + (png ? 'png' : 'jpeg') + ';base64,' + btoa(raw);
    byId.set(id, source);
    return source;
  };
}

export async function psdPreview(file) {
  if (file.size > 128 * MB) throw new Error('PSD vượt quá 128 MB.');
  const bytes = await file.arrayBuffer();
  validatePsdHeader(bytes);
  const { canvas } = await readManaged(bytes, { skipLayerImageData: true, skipThumbnail: true, skipLinkedFilesData: true,
    imageResourcesWhitelist: [], totalMemoryLimit: 192 * MB });
  if (!canvas) throw new Error('Không đọc được ảnh xem trước của PSD.');
  try {
    return canvas.toDataURL();
  } finally {
    canvas.width = 0;
  }
}

export async function importPsd(file, embedded = false) {
  if (file.size > 128 * MB) throw new Error('Tệp PSD vượt quá 128 MB. Hãy giảm kích thước trước khi mở.');
  const bytes = await file.arrayBuffer();
  validatePsdHeader(bytes, embedded);
  let psd;
  const warnings = new Set();
  try {
    psd = await readManaged(bytes, { totalMemoryLimit: 384 * MB }, warnings);
  } catch {
    throw new Error('Không đọc được PSD. Hãy thử lưu bản RGB nhỏ hơn với tùy chọn tương thích tối đa.');
  }
  const { width, height, children = [] } = psd;
  const documents = new Map();
  const embeddedPixels = new Map();
  const imageSource = linkedSources(psd, documents, embeddedPixels);
  const rawSources = new Map();
  const sourceFor = id => rawSources.has(id) ? rawSources.get(id)?.source : imageSource(id);
  const metadata = readMetadata(psd);
  const layers = [];
  let background;
  const first = children[0];
  if (first?.canvas && !first.hidden && !first.left && !first.top && first.canvas.width === width &&
      first.canvas.height === height && !first.effects && !first.placedLayer && !first.text && !first.mask &&
      !first.vectorMask && !first.vectorFill && !first.adjustment && first.blendMode === 'normal' &&
      first.opacity === 1 && (first.fillOpacity ?? 1) === 1 && !metadata.has(first.id)) background = first.canvas;

  let groupKey = 0;
  async function visit(node, visible, opacity, locked, groups = []) {
    visible = visible && !node.hidden;
    opacity *= (node.opacity ?? 1) * (node.fillOpacity ?? 1);
    locked ||= !!(node.protected?.all || node.protected?.position);
    if (node.children) {
      const { name, effects, blendMode, hidden, opened, vectorMask, protected: protection } = node;
      const group = { key: ++groupKey, name, effects, blendMode, hidden, opened, vectorMask,
        protected: protection, opacity: node.opacity, fillOpacity: node.fillOpacity };
      if (node.mask?.canvas) {
        const { canvas, ...mask } = node.mask;
        group.mask = { ...mask, source: canvas.toDataURL() };
      }
      warnings.add('Các lớp trong nhóm được liệt kê riêng. Hiệu ứng nhóm có thể hiển thị khác khi xem trước.');
      for (const child of node.children) await visit(child, visible, opacity, locked, [...groups, group]);
      return;
    }
    if (node.canvas === background && background) return;
    if (layers.length >= 150) throw new Error('PSD có hơn 150 lớp. Hãy gộp bớt lớp trước khi mở.');
    if (node.adjustment && !adjustmentNames[node.adjustment.type]) {
      warnings.add('Có lớp chỉnh màu chỉ được giữ khi xuất PSD, chưa thể xem trước trong ứng dụng.');
    }
    if ((node.clipping && !node.adjustment) || !blends.has(node.blendMode)) {
      warnings.add('Một số lớp điều chỉnh, mặt nạ cắt hoặc chế độ hòa trộn có thể khác bản gốc.');
    }
    const entry = metadata.get(node.id);
    const placed = node.placedLayer;
    const file = placed && psd.linkedFiles?.find(item => item.id === placed.id);
    if (file?.data && isRawFile(file) && !rawSources.has(placed.id)) {
      rawSources.set(placed.id, null);
      try {
        const { rawSource } = await import('./rawDocument.js');
        rawSources.set(placed.id, await rawSource(new File([file.data], file.name), { highDepth: true }));
      } catch {
        warnings.add('Không giải mã được RAW nhúng. Đang dùng ảnh xem trước và giữ tệp nguồn khi xuất.');
      }
    }
    const controls = node.adjustment ? null : await restoreControls(entry, node, sourceFor);
    let layer = controls;
    if (node.adjustment) {
      layer = createLayer('adjustment', { adjustment: node.adjustment });
    } else if (node.text && !placed) {
      layer = importType(node, width, height, controls?.type === 'text' ? controls : null);
      if (!layer) throw new Error('Không đọc được lớp chữ “' + node.name + '”. Đã dừng để giữ nguyên nội dung.');
    } else if (!placed && (node.vectorFill || node.vectorStroke)) {
      layer = importVector(node, width, height);
      if (!layer) throw new Error('Không đọc được đường vector “' + node.name + '”. Đã dừng để giữ nguyên nội dung.');
      if (controls) layer.mask = controls.mask;
    }
    if (!layer && placed && (!placed.warp || placed.warp.style === 'none')) {
      const geometry = placedGeometry(placed.nonAffineTransform ?? placed.transform, width, height);
      const source = geometry && await sourceFor(placed.id);
      if (source) layer = createLayer('photo', { ...geometry, source, smartId: placed.id, fit: 'contain' });
    }
    if (!layer) {
      if (!node.canvas?.width || !node.canvas.height) {
        if (placed) throw new Error('Smart Object “' + node.name + '” thiếu nội dung và ảnh xem trước. Hãy nhúng tệp nguồn trong Photoshop.');
        warnings.add('Đã bỏ qua lớp trống hoặc không có ảnh xem trước.');
        return;
      }
      if (placed) warnings.add('Một số Smart Object dùng ảnh xem trước. Tệp nguồn hoặc liên kết vẫn được giữ khi xuất PSD.');
      const w = node.canvas.width, h = node.canvas.height;
      layer = createLayer('photo', {
        source: node.canvas.toDataURL(), fit: 'contain', width: w * 100 / width, height: h * 100 / height,
        x: (node.left + w / 2) * 100 / width, y: (node.top + h / 2) * 100 / height,
        smartId: placed?.id, previewOnly: !!placed,
      });
      if (psd.bitsPerChannel === 16 && !placed) layer.highDepth = sourcePixels(psd, node);
      else if (!placed && node.imageData?.inkData) layer.nativeInks = { width: w, height: h, inkData: node.imageData.inkData };
    }
    if (placed) {
      if (documents.has(placed.id)) layer.embeddedPsd = documents.get(placed.id);
      if (!layer.previewOnly && rawSources.get(placed.id)) {
        layer.rawName = file.name;
        layer.highDepth = rawSources.get(placed.id).highDepth;
      } else if (!layer.previewOnly && embeddedPixels.has(placed.id)) layer.highDepth = embeddedPixels.get(placed.id);
      if (!file && layer.previewOnly) throw new Error('Thiếu tệp nguồn của Smart Object “' + node.name + '”. Hãy nhúng ảnh gốc trước khi mở.');
      rememberPlacement(layer, node, file, width, height);
      if (importFilterMask(layer, node, width, height, getFilterEffectsMaskExtraImageData) === false) {
        layer.filterMaskUnreadable = true;
        warnings.add('Một số mặt nạ bộ lọc chỉ được giữ khi xuất PSD. Hãy kiểm tra lại trong Photoshop.');
      }
    }
    if (!controls && node.mask?.canvas) layer.mask.source = maskSource(node, layer, width, height);
    if (node.mask?.disabled) layer.mask.disabled = true;
    if (node.mask?.imageData && psd.bitsPerChannel === 16) {
      const { canvas: _canvas, ...mask } = node.mask;
      layer.nativeMask = { mask, width, height, x: layer.x, y: layer.y, w: layer.width, h: layer.height,
        rotation: layer.rotation, initial: layer.mask };
    }
    if (node.effects) Object.assign(layer, { effects: node.effects, effectWidth: width });
    if (node.vectorMask && !layer.nativeVector) layer.vectorMask = node.vectorMask;
    if (node.clipping) layer.clipping = true;
    await prepareLayers([layer]);
    Object.assign(layer, { name: node.name || layer.name, visible, locked,
      blend: blends.get(node.blendMode) ?? 'source-over', opacity: Math.round(opacity * 100) });
    layer.nativeProperties = {
      groups, visible, locked, opacity: layer.opacity, blend: layer.blend,
      original: { hidden: node.hidden, opacity: node.opacity, fillOpacity: node.fillOpacity,
        protected: node.protected, blendMode: node.blendMode },
    };
    layers.push(layer);
  }
  for (const child of children) await visit(child, true, 1, false);
  if (!layers.length && !background) {
    if (!psd.canvas) throw new Error('PSD không có dữ liệu ảnh để mở.');
    warnings.add('Đã mở ảnh gộp vì không có lớp ảnh riêng đọc được.');
    background = psd.canvas;
  }
  if (!background) warnings.add('Ảnh nền trong suốt. Hãy chọn lớp trong Thiết kế để sửa ảnh, vì công cụ chỉnh màu chỉ tác động lên nền.');
  if (background && (psd.colorMode === 4 || psd.bitsPerChannel === 16 || psd.colorInfo.space !== 'srgb')) {
    psd.colorInfo.base = sourcePixels(psd, background === psd.canvas ? psd : first);
  }
  return { width, height, base: await png(background ?? createBlankCanvas(width, height)), layers,
    colorInfo: psd.colorInfo, warnings: [...warnings] };
}
