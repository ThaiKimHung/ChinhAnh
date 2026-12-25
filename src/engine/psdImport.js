import { readPsd, getFilterEffectsMaskExtraImageData } from 'ag-psd';
import { importFilterMask } from './filterMask.js';
import { createBlankCanvas } from './canvasUtils.js';
import { readBlendIf } from './blendIf.js';
import { compsOf, keepsAppearance, readComps, stays } from './layerComps.js';
import { blendsThrough, clippedGroups, createLayer, groupsOf, groupsWithoutStyles, prepareLayers } from './layers.js';
import { canPreview } from './adjustment.js';
import { fontAvailable, importType } from './psdType.js';
import { importVector, isPlainShape } from './psdVector.js';
import { attachPatterns } from './pattern.js';
import { rememberPlacement } from './psdSmart.js';
import { isRawFile } from './rawDecode.js';
import { attachPreviews, maskPreview, releasePreviews } from './psd16.js';
import { isSoft, softMask } from './mask16.js';
import { displayCanvas } from './depth.js';
import { canConvertProfile, detectProfile } from './colorProfiles.js';

const MB = 1024 * 1024;
const MAX_PIXELS = 32_000_000;
const blends = new Map([
  ['normal', 'source-over'], ['pass through', 'source-over'],
  ...'multiply screen darken lighten overlay difference exclusion hue saturation color luminosity soft-light hard-light color-burn color-dodge'
    .split(' ').map(mode => [mode.replace('-', ' '), mode]),
]);

export function validatePsdHeader(bytes) {
  const header = new DataView(bytes);
  // Version 2 is PSB. The first 26 bytes are laid out the same.
  if (bytes.byteLength < 26 || header.getUint32(0) !== 0x38425053 || ![1, 2].includes(header.getUint16(4))) {
    throw new Error('Tệp này không phải PSD hợp lệ.');
  }
  const height = header.getUint32(14), width = header.getUint32(18);
  if (!height || !width || width * height > MAX_PIXELS || Math.max(width, height) > 16384) {
    throw new Error('PSD quá lớn. Hãy giảm xuống tối đa 32 triệu điểm ảnh và 16.384 px mỗi cạnh.');
  }
  if (![8, 16].includes(header.getUint16(22)) || ![1, 3, 4].includes(header.getUint16(24))) {
    throw new Error('Hãy lưu PSD ở chế độ RGB, CMYK hoặc thang xám 8 hoặc 16 bit rồi mở lại.');
  }
}

const damaged = 'Tệp PSD bị hỏng hoặc tải chưa đủ. Hãy tải lại tệp hoặc lưu lại từ Photoshop.';

// ag-psd and the browsers only report causes as text.
function explain(cause) {
  const text = String(cause?.message);
  if (/[À-ỹ]/.test(text)) return cause; // already explained
  const message = /memory|allocation|array length|(create|put)ImageData/i.test(text)
    ? 'Không đủ bộ nhớ để mở PSD này. Hãy giảm kích thước hoặc gộp bớt lớp rồi thử lại.'
    : /exceed|bounds|out of range|past end|signature|zip|4GB|Invalid (length|layer|mask|real|channel|compression|linked)/i.test(text)
    ? damaged
    : 'PSD có tính năng ứng dụng chưa đọc được. Hãy lưu bản sao RGB với tùy chọn tương thích tối đa rồi mở lại.';
  return new Error(message, { cause });
}

async function readManaged(bytes, options, warnings) {
  // ag-psd fills missing bytes at the end of a file with zeros and only logs it.
  const log = message => /exceed\w* buffer length/.test(message) &&
    warnings?.add('Tệp có thể bị cụt ở cuối nên thiếu một phần ảnh. Hãy đối chiếu với bản gốc.');
  const psd = readPsd(bytes, { ...options, debug: true, log, useImageData: true, skipThumbnail: true,
    imageResourcesWhitelist: ['xmpMetadata', 'iccProfile', 'iccUntaggedProfile', 'layerComps'] });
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
        !['Inter Variable', 'Times New Roman', 'monospace', 'cursive', 'Georgia', 'Courier New'].includes(l.fontFamily) ||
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
  const soft = isSoft(node.mask) && !!node.mask.imageData, m = soft ? softMask(node.mask, width, height) : node.mask;
  const image = soft ? maskPreview(m.imageData) : m.canvas;
  const w = layer.width * width / 100, h = layer.height * height / 100;
  if (w * h > MAX_PIXELS || Math.max(w, h) > 16384) throw new Error('Mặt nạ PSD quá lớn để chỉnh trên thiết bị.');
  const canvas = createBlankCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
  const ctx = canvas.getContext('2d');
  const outside = m.defaultColor ?? 0;
  ctx.fillStyle = '#' + outside.toString(16).padStart(2, '0').repeat(3);
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(-layer.rotation * Math.PI / 180);
  ctx.drawImage(image, (m.left ?? 0) - layer.x * width / 100, (m.top ?? 0) - layer.y * height / 100);
  if (soft) image.width = 0;
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < pixels.data.length; i += 4) {
    pixels.data[i + 3] = pixels.data[i];
    pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = 255;
  }
  ctx.putImageData(pixels, 0, 0);
  try {
    return canvas.toDataURL();
  } finally {
    canvas.width = 0;
  }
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

// Some writers, ag-psd among them, store "no warp" as a custom mesh that moves nothing.
function isFlat(warp) {
  if (!warp || warp.style === 'none') return true;
  const { bounds, customEnvelopeWarp: mesh } = warp;
  if (warp.style !== 'custom' || !bounds || mesh?.meshPoints?.length !== 16 || mesh.quiltSliceX || mesh.quiltSliceY ||
      warp.deformNumRows != null || warp.deformNumCols != null) return false;
  const [left, top, right, bottom] = ['left', 'top', 'right', 'bottom'].map(side => bounds[side]?.value);
  const slack = 1e-4 * Math.max(right - left, bottom - top);
  return mesh.meshPoints.every(({ x, y }, i) => Math.abs(x - left - (right - left) * (i % 4) / 3) <= slack &&
    Math.abs(y - top - (bottom - top) * Math.floor(i / 4) / 3) <= slack);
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
        validatePsdHeader(header);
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

async function openFile(file, options, warnings) {
  if (file.size > 320 * MB) throw new Error('Tệp PSD vượt quá 320 MiB. Hãy giảm kích thước trước khi mở.');
  const bytes = await file.arrayBuffer();
  validatePsdHeader(bytes);
  if (new DataView(bytes).getUint16(4) === 2) warnings?.add('Đã mở tệp PSB. Khi lưu, ứng dụng luôn ghi thành PSD.');
  try {
    return await readManaged(bytes, options, warnings);
  } catch (error) {
    throw explain(error);
  }
}

// Marks where a Smart Object without any picture sits.
function placeholderImage(width, height) {
  const [w, h] = [width, height].map(n => Math.min(16384, Math.max(1, Math.round(n))));
  return 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">` +
    `<path d="M0 0H${w}V${h}H0ZL${w} ${h}M${w} 0L0 ${h}" fill="#9ca3af" fill-opacity=".5" stroke="#4b5563" ` +
    `stroke-width="${Math.max(1, Math.min(w, h) / 100)}"/></svg>`);
}

function placeholderFrame({ nonAffineTransform, transform }, width, height) {
  const corners = nonAffineTransform ?? transform;
  const geometry = placedGeometry(corners, width, height);
  if (geometry) return geometry;
  let [left, top, right, bottom] = [0, 0, width, height];
  if (corners?.length === 8 && corners.every(Number.isFinite)) {
    const xs = corners.filter((_, i) => i % 2 === 0), ys = corners.filter((_, i) => i % 2);
    const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    if (box[2] > box[0] && box[3] > box[1]) [left, top, right, bottom] = box;
  }
  return { x: (left + right) * 50 / width, y: (top + bottom) * 50 / height,
    width: (right - left) * 100 / width, height: (bottom - top) * 100 / height };
}

// Photoshop stores a picture of the vector mask, together with the painted one, as the mask, and the painted one apart from it.
// With feather or density, both are needed on their own. Returns whether the painted one hides all, which Photoshop writes without pixels.
function splitMasks(node) {
  const { mask, realMask, vectorMask } = node;
  if (!mask || !vectorMask) return false;
  const { vectorMaskFeather, vectorMaskDensity, userMaskFeather, userMaskDensity } = mask, own = { userMaskFeather, userMaskDensity };
  const vector = vectorMaskFeather > 0 || (vectorMaskDensity ?? 1) < 1;
  if (vector) node.vectorMask = { ...vectorMask, feather: vectorMaskFeather, density: vectorMaskDensity };
  const hidesAll = !!realMask && !realMask.canvas && !realMask.defaultColor;
  if (!mask.fromVectorData || !(vector || (hidesAll && !mask.canvas) || (realMask && isSoft({ ...realMask, ...own })))) return false;
  node.mask = { ...(realMask ?? { left: 0, top: 0, right: 0, bottom: 0, defaultColor: 255 }), ...own, vectorMaskFeather, vectorMaskDensity, fromVectorData: false };
  return hidesAll;
}

function isBlank({ data }) {
  for (let i = 3; i < data.length; i += 4) if (data[i]) return false;
  return true;
}

const quote = names => names.map(name => '“' + name + '”').join(', ');

export async function psdPreview(file) {
  const psd = await openFile(file, { skipLayerImageData: true, skipThumbnail: true, skipLinkedFilesData: true,
    imageResourcesWhitelist: [], totalMemoryLimit: 192 * MB });
  let canvas;
  try {
    ({ canvas } = psd); // made here
  } catch (error) {
    throw explain(error);
  }
  if (!canvas) throw new Error('Không đọc được ảnh xem trước của PSD.');
  try {
    return canvas.toDataURL();
  } finally {
    canvas.width = 0;
  }
}

export async function importPsd(file) {
  try {
    return await readDocument(file);
  } catch (error) {
    throw explain(error); // canvases are made while the layers are read
  }
}

async function readDocument(file) {
  const warnings = new Set();
  // Room for all that exportPsd writes: 64 million pixels in 16 bits.
  const psd = await openFile(file, { totalMemoryLimit: 512 * MB }, warnings);
  const { width, height, children = [] } = psd;
  const documents = new Map();
  const embeddedPixels = new Map();
  const imageSource = linkedSources(psd, documents, embeddedPixels);
  const rawSources = new Map();
  const sourceFor = id => rawSources.has(id) ? rawSources.get(id)?.source : imageSource(id);
  const metadata = readMetadata(psd);
  const layers = [];
  const withoutSource = [], withoutPicture = [], withoutFont = [];
  const comps = (psd.imageResources?.layerComps?.list ?? []).filter(({ id }, i, all) => id && all.findIndex(comp => comp.id === id) === i);
  let background;
  const first = children[0];
  if (first?.imageData && !first.hidden && !first.left && !first.top && first.imageData.width === width &&
      first.imageData.height === height && !first.effects && !first.placedLayer && !first.text && !first.mask && !readBlendIf(first.blendingRanges, psd.colorMode) &&
      !first.vectorMask && !first.vectorFill && !first.adjustment && (!comps.length || stays(first)) && first.blendMode === 'normal' &&
      first.opacity === 1 && (first.fillOpacity ?? 1) === 1 && !metadata.has(first.id)) background = first.canvas;

  // Without pixels to show, opening would lose the layer.
  function keepRaster(node, kind) {
    if (!node.canvas?.width || !node.canvas.height) {
      throw new Error('Không đọc được ' + kind + ' “' + node.name + '”. Đã dừng để giữ nguyên nội dung.');
    }
    warnings.add('Không đọc được ' + kind + ' “' + node.name + '” nên đã chuyển thành ảnh. PSD xuất ra sẽ không sửa được phần này như bản gốc.');
    return null;
  }

  let groupKey = 0;
  async function visit(node, visible, opacity, locked, groups = []) {
    visible = visible && !node.hidden;
    // Fill fades a layer but not its styles, also those it gets later, so it is a setting of its own. Adjustments have none.
    const fill = !node.children && !node.adjustment && (node.fillOpacity ?? 1) < 1 ? Math.round(node.fillOpacity * 100) : undefined;
    opacity *= (node.opacity ?? 1) * (fill === undefined ? node.fillOpacity ?? 1 : 1);
    locked ||= !!(node.protected?.all || node.protected?.position);
    const hidden = splitMasks(node);
    // A mask in one color, such as Hide All, comes without pixels. A white one changes nothing.
    const black = hidden || !!node.mask && !node.mask.canvas && !node.vectorMask && !node.mask.fromVectorData && !node.mask.defaultColor;
    const hidesAll = black && !isSoft(node.mask);
    if (black || (node.mask && !node.mask.canvas && !node.children && isSoft(node.mask))) {
      const canvas = createBlankCanvas(1, 1), ctx = canvas.getContext('2d');
      ctx.fillStyle = black ? '#000000' : '#ffffff';
      ctx.fillRect(0, 0, 1, 1);
      Object.assign(node.mask, { left: 0, top: 0, right: 1, bottom: 1, defaultColor: black ? 0 : 255, canvas, ...(!hidesAll && { imageData: ctx.getImageData(0, 0, 1, 1) }) });
    }
    const blendIf = readBlendIf(node.blendingRanges, psd.colorMode);
    const missingPatterns = [...new Set([node, ...(node.comps?.settings ?? [])].flatMap(({ effects }) => attachPatterns(effects, psd.patterns)))];
    if (missingPatterns.length) {
      warnings.add('Không đọc được họa tiết ' + quote(missingPatterns) + ' của “' + node.name + '”. Ảnh xem trước và PSD xuất ra có thể thiếu họa tiết này.');
    }
    if (!blends.has(node.blendMode)) {
      warnings.add('Một số chế độ hòa trộn có thể khác bản gốc.');
    }
    if (node.children) {
      const { name, effects, blendMode, hidden, opened, clipping, vectorMask, referencePoint, protected: protection } = node;
      const group = { key: ++groupKey, frame: { width, height }, name, effects, blendMode, hidden, opened, clipping, vectorMask, referencePoint,
        protected: protection, opacity: node.opacity, fillOpacity: node.fillOpacity };
      if (comps.length && node.comps) Object.assign(group, { comps: readComps(node), compsWidth: width });
      if (blendIf) {
        group.blendIf = blendIf;
        warnings.add('Nhóm “' + name + '” có Blend If. Ảnh xem trước chưa tính phần này. PSD xuất ra vẫn giữ.');
      }
      if (node.mask) {
        const { canvas, ...mask } = node.mask;
        group.mask = canvas ? { ...mask, source: canvas.toDataURL() } : mask;
      }
      if (clipping) warnings.add('Nhóm “' + name + '” được cắt theo lớp bên dưới. Ảnh xem trước chưa cắt nhóm này nên có thể khác bản gốc. PSD xuất ra vẫn giữ phần cắt.');
      warnings.add('Các lớp trong nhóm được liệt kê riêng.');
      return visitAll(node.children, visible, opacity, locked, [...groups, group]);
    }
    if (background && node === first) return;
    if (layers.length >= 150) throw new Error('PSD có hơn 150 lớp. Hãy gộp bớt lớp trước khi mở.');
    if (node.adjustment && !canPreview(node.adjustment)) {
      warnings.add('Có lớp chỉnh màu chỉ được giữ khi xuất PSD, chưa thể xem trước trong ứng dụng.');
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
    if ((node.vectorFill || node.vectorStroke) && !isPlainShape(node) && (node.vectorMask?.feather || node.vectorMask?.density < 1)) {
      warnings.add('Lớp hình “' + node.name + '”: ảnh xem trước chưa tính độ mềm và mật độ của đường vector khi hình có viền hoặc tô chuyển màu. PSD xuất ra vẫn giữ các giá trị này.');
    }
    if (node.vectorFill && isPlainShape(node) && node.vectorMask?.density < 1 && width * height > 10_000_000) {
      warnings.add('Lớp hình “' + node.name + '” phủ màu nhạt cả trang nên được tính như một lớp cỡ trang. Ảnh lớn có thể phải lưu PSD ở cỡ nhỏ hơn.');
    }
    let controls = node.adjustment ? null : await restoreControls(entry, node, sourceFor);
    let layer = controls;
    if (node.adjustment) {
      layer = createLayer('adjustment', { adjustment: node.adjustment });
    } else if (node.text && !placed) {
      layer = importType(node, width, height, controls?.type === 'text' ? controls : null, fontAvailable);
      if (!layer) controls = keepRaster(node, 'lớp chữ');
      else if (layer.missingFonts) withoutFont.push(layer);
    } else if (!placed && (node.vectorFill || node.vectorStroke)) {
      layer = importVector(node, width, height, controls);
      if (!layer) controls = keepRaster(node, 'đường vector');
      if (controls) layer.mask = controls.mask;
    }
    if (!layer && placed && isFlat(placed.warp)) {
      const geometry = placedGeometry(placed.nonAffineTransform ?? placed.transform, width, height);
      const source = geometry && await sourceFor(placed.id);
      if (source) layer = createLayer('photo', { ...geometry, source, smartId: placed.id, fit: 'contain' });
    }
    const missing = !!placed && !file?.data;
    // Export saves a placeholder as empty pixels.
    const empty = !node.canvas?.width || !node.canvas.height ||
      ((missing || (placed && entry?.layer?.placeholder)) && isBlank(node.imageData));
    if (!layer && placed && empty) {
      const box = placeholderFrame(placed, width, height);
      layer = createLayer('photo', { ...box, fit: 'contain', smartId: placed.id, previewOnly: true, missingSource: true,
        placeholder: true, source: placeholderImage(box.width * width / 100, box.height * height / 100) });
      withoutPicture.push(node.name);
    }
    if (!layer) {
      if (empty) {
        warnings.add('Đã bỏ qua lớp trống hoặc không có ảnh xem trước.');
        return;
      }
      if (missing) withoutSource.push(node.name);
      else if (placed) warnings.add('Một số Smart Object dùng ảnh xem trước. Tệp nguồn hoặc liên kết vẫn được giữ khi xuất PSD.');
      const w = node.canvas.width, h = node.canvas.height;
      layer = createLayer('photo', {
        source: node.canvas.toDataURL(), fit: 'contain', width: w * 100 / width, height: h * 100 / height,
        x: (node.left + w / 2) * 100 / width, y: (node.top + h / 2) * 100 / height,
        smartId: placed?.id, previewOnly: !!placed, ...(missing && { missingSource: true }),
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
      rememberPlacement(layer, node, file, width, height);
      const cameraRaw = layer.rawName ? layer.smartFilters?.list.findIndex(item => item.type === 'camera raw') ?? -1 : -1;
      if (cameraRaw >= 0) {
        layer.smartFilters = { ...layer.smartFilters,
          list: layer.smartFilters.list.map((item, i) => i === cameraRaw ? { ...item, fromRaw: true } : item) };
      }
      if (importFilterMask(layer, node, width, height, getFilterEffectsMaskExtraImageData) === false) {
        layer.filterMaskUnreadable = true;
        warnings.add('Một số mặt nạ bộ lọc chỉ được giữ khi xuất PSD. Hãy kiểm tra lại trong Photoshop.');
      }
    }
    if (!controls && hidesAll) layer.mask.hidesAll = layer.mask.source = createBlankCanvas(1, 1).toDataURL();
    else if (!controls && node.mask && (node.mask.imageData || node.mask.canvas)) layer.mask.source = maskSource(node, layer, width, height);
    if (node.mask?.disabled) layer.mask.disabled = true;
    if (node.mask?.imageData && (psd.bitsPerChannel === 16 || isSoft(node.mask))) {
      const mask = Object.fromEntries(Object.keys(node.mask).filter(key => key !== 'canvas').map(key => [key, node.mask[key]])); // does not make the canvas
      layer.nativeMask = { mask, soft: true, width, height, x: layer.x, y: layer.y, w: layer.width, h: layer.height,
        rotation: layer.rotation, initial: layer.mask };
    }
    if (node.effects) {
      const { x, y } = node.referencePoint ?? { x: 0, y: 0 };
      Object.assign(layer, { effects: node.effects, effectWidth: width, effectOffset: { x: x - width * layer.x / 100, y: y - height * layer.y / 100 } });
    }
    // Pixels kept in place of an unreadable shape already follow its path.
    if (node.vectorMask && !layer.nativeVector && (placed || !(node.vectorFill || node.vectorStroke))) {
      layer.vectorMask = node.vectorMask;
      layer.vectorFrame = { width, height, x: layer.x, y: layer.y, w: layer.width, h: layer.height, rotation: layer.rotation };
    }
    if (fill !== undefined) layer.fill = fill;
    if (node.clipping) layer.clipping = true;
    if (blendIf) {
      layer.blendIf = blendIf;
      warnings.add(psd.colorMode === 3 ? 'Có lớp dùng Blend If. Ảnh xem trước có thể hơi khác Photoshop. PSD xuất ra vẫn giữ.'
        : 'Có lớp dùng Blend If. Ảnh xem trước chỉ tính theo độ sáng chung, chưa tính từng kênh màu.');
    }
    await prepareLayers([layer]);
    Object.assign(layer, { name: node.name || layer.name, visible, locked,
      blend: blends.get(node.blendMode) ?? 'source-over', opacity: Math.round(opacity * 100) });
    layer.nativeProperties = {
      groups, visible, locked, opacity: layer.opacity, blend: layer.blend,
      original: { hidden: node.hidden, opacity: node.opacity, fillOpacity: node.fillOpacity, fill,
        protected: node.protected, blendMode: node.blendMode },
    };
    const states = compsOf(node, layer, groups, comps, width, height);
    if (states.length) layer.comps = states;
    layers.push(layer);
  }
  // Photoshop shows nothing where the layer to clip to has no pixels. Such a
  // layer is not imported, so the next one down must not take its place.
  async function visitAll(nodes, ...parents) {
    let empty;
    for (const node of nodes) {
      const count = layers.length, lost = node.clipping && empty;
      await visit(lost ? { ...node, clipping: false, hidden: true, comps: { settings: [{ compList: comps.map(({ id }) => id), enabled: false }] } } : node, ...parents);
      if (!background || node !== first) releasePreviews(node);
      const added = layers.length > count;
      if (!node.clipping) empty = added || (background && node === first) ? null : node;
      else if (lost && added) {
        warnings.add((node.children ? 'Nhóm “' : 'Lớp “') + node.name + '” được cắt theo “' + lost.name +
          '”, nhưng phần đó không có điểm ảnh nên Photoshop không hiện gì. Ứng dụng đã ẩn và bỏ cắt để không bị gắn nhầm vào phần khác.');
      }
    }
  }
  await visitAll(children, true, 1, false);
  if (keepsAppearance(layers)) warnings.add('Layer Comps của tệp này còn lưu hiệu ứng, độ hiện hoặc vị trí mặt nạ riêng. Ứng dụng chỉ đổi hiện, ẩn và vị trí lớp. PSD xuất ra vẫn giữ phần còn lại.');
  await prepareLayers(layers.filter(layer => layer.nativeProperties?.groups?.length)); // the masks of their groups
  for (const { name } of groupsWithoutStyles(layers)) {
    warnings.add('Nhóm “' + name + '” có hiệu ứng, nhưng lớp bên trong hòa trộn với phần nằm dưới nhóm. Ảnh xem trước chưa có hiệu ứng này. PSD xuất ra vẫn giữ.');
  }
  for (const [start, end] of clippedGroups(layers)) {
    const group = groupsOf(layers[start])[groupsOf(layers[end]).length];
    if (group.clipping || blendsThrough(group, layers.slice(start, end))) {
      warnings.add('Lớp “' + layers[end].name + '” được cắt theo nhóm “' + group.name + '”. Ảnh xem trước của phần cắt này có thể khác bản gốc.');
    }
  }
  if (withoutSource.length) {
    warnings.add('Thiếu tệp nguồn của Smart Object ' + quote(withoutSource) +
      '. Đang dùng ảnh xem trước. PSD xuất ra vẫn giữ liên kết gốc. Chọn Thay ảnh trong Thiết kế để dùng ảnh mới.');
  }
  if (withoutPicture.length) {
    warnings.add('Không có ảnh để hiện Smart Object ' + quote(withoutPicture) +
      '. Ô gạch chéo chỉ đánh dấu vị trí. Chọn Thay ảnh trong Thiết kế để đặt ảnh mới.');
  }
  if (withoutFont.length) {
    warnings.add('Máy này thiếu phông ' + [...new Set(withoutFont.flatMap(layer => layer.missingFonts))].join(', ') +
      ' của lớp chữ ' + quote(withoutFont.map(layer => layer.name)) + '. Đang xem bằng phông khác. PSD vẫn giữ tên phông gốc.');
  }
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
