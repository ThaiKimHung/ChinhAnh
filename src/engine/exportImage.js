import { getStraightenedSize, straightenCanvas } from './imagePipeline.js';
import { movedDetail } from './exportDetail.js';
import { hasPixelWorker, runPixelJob } from './pixelJobs.js';
import { perspectiveSteps } from './perspective.js';

// A full-resolution render can hold several RGBA buffers at the same time.
const MAX_CANVAS_SIDE = 16384;
const MAX_CANVAS_PIXELS = 32_000_000;
const MAX_ZIP_OFFSET = 0xffffffff;
const MAX_ZIP_ENTRIES = 0xffff;
const ZIP_UTF8 = 0x0800;
const ZIP_EPOCH_DATE = 0x0021;
const encoder = new TextEncoder();

export function cropBounds({ width, height }, rect) {
  const x = Math.min(width - 1, Math.max(0, Math.round((width * rect.x) / 100)));
  const y = Math.min(height - 1, Math.max(0, Math.round((height * rect.y) / 100)));
  return {
    x,
    y,
    width: Math.min(width - x, Math.max(1, Math.round((width * rect.w) / 100))),
    height: Math.min(height - y, Math.max(1, Math.round((height * rect.h) / 100))),
  };
}

function transformSize({ width, height }, operation) {
  switch (operation.type) {
    case 'rotate':
      return { width: height, height: width };
    case 'crop': {
      const bounds = cropBounds({ width, height }, operation.rect);
      return { width: bounds.width, height: bounds.height };
    }
    case 'straighten':
      return getStraightenedSize({ width, height }, operation.angle);
    default:
      return { width, height };
  }
}

export function getTransformedSize(size, operations = []) {
  return size ? operations.reduce(transformSize, size) : null;
}

export function isSupportedCanvasSize({ width, height }) {
  return width > 0 && height > 0 && width <= MAX_CANVAS_SIDE
    && height <= MAX_CANVAS_SIDE && width * height <= MAX_CANVAS_PIXELS;
}

/**
 * The `source` size to read a photo at for an export "from the original", and the `size` of the result
 * after its crops and turns. The photo's own size, or the largest that a canvas and `limit` pixels allow.
 */
export function originalExportSize(originalSize, geometry, limit = MAX_CANVAS_PIXELS) {
  let source = originalSize;
  for (let scale = 1; ;) {
    const size = getTransformedSize(source, geometry);
    const excess = Math.max(source.width * source.height / MAX_CANVAS_PIXELS, size.width * size.height / limit,
      (Math.max(source.width, source.height) / MAX_CANVAS_SIDE) ** 2);
    if (excess <= 1) return { source, size };
    scale *= Math.min(.9999, Math.sqrt(1 / excess));
    source = { width: Math.max(1, Math.floor(originalSize.width * scale)), height: Math.max(1, Math.floor(originalSize.height * scale)) };
  }
}

/** A picture enlarged by `scale`, or by as much of it as a canvas and the format can hold. */
export function enlargedSize({ width, height }, scale, format) {
  const side = format === 'image/webp' ? MAX_CANVAS_SIDE - 1 : MAX_CANVAS_SIDE;
  const most = Math.min(Math.sqrt(MAX_CANVAS_PIXELS / (width * height)), side / Math.max(width, height));
  const round = scale > most ? Math.floor : Math.round;
  return { width: Math.max(1, round(width * Math.min(scale, most))), height: Math.max(1, round(height * Math.min(scale, most))) };
}

function checkCanvasSize(width, height) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
    throw new Error('Kích thước ảnh không hợp lệ.');
  }
  if (!isSupportedCanvasSize({ width, height })) {
    throw new Error('Ảnh quá lớn để xử lý trên trình duyệt. Hãy dùng bản đang chỉnh hoặc tỷ lệ nhỏ hơn.');
  }
}

function createCanvas(width, height) {
  checkCanvasSize(width, height);
  if (typeof document === 'undefined') return new OffscreenCanvas(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function getContext(canvas, options) {
  const context = canvas.getContext('2d', options);
  if (!context) throw new Error('Trình duyệt không đủ bộ nhớ để xử lý kích thước ảnh này.');
  return context;
}

export function transformImageCanvas(source, operation) {
  const bounds = operation.type === 'crop' ? cropBounds(source, operation.rect) : transformSize(source, operation);
  const { width, height } = bounds;
  if (operation.type === 'straighten') {
    checkCanvasSize(width, height);
    return straightenCanvas(source, operation.angle);
  }

  const canvas = createCanvas(width, height);
  const context = getContext(canvas);
  switch (operation.type) {
    case 'rotate':
      context.translate(width / 2, height / 2);
      context.rotate((operation.degrees * Math.PI) / 180);
      context.drawImage(source, -source.width / 2, -source.height / 2);
      break;
    case 'flip': {
      const horizontal = operation.direction === 'h';
      context.translate(horizontal ? width : 0, horizontal ? 0 : height);
      context.scale(horizontal ? -1 : 1, horizontal ? 1 : -1);
      context.drawImage(source, 0, 0);
      break;
    }
    case 'crop':
      context.drawImage(source, bounds.x, bounds.y, width, height, 0, 0, width, height);
      break;
    case 'perspective': {
      const steps = perspectiveSteps(getContext(source).getImageData(0, 0, width, height), operation);
      let step;
      do step = steps.next(); while (!step.done);
      context.putImageData(new ImageData(step.value, width, height), 0, 0);
      break;
    }
    default:
      throw new Error('Không nhận diện được thao tác cắt hoặc xoay ảnh.');
  }
  context.resetTransform(); // the caller may go on drawing
  return canvas;
}

export function getSamplingAxis(sourceSize, outputSize) {
  const indices = new Int32Array(outputSize);
  const weights = new Float32Array(outputSize);
  for (let i = 0; i < outputSize; i++) {
    const position = Math.max(0, Math.min(sourceSize - 1, ((i + 0.5) * sourceSize) / outputSize - 0.5));
    indices[i] = Math.floor(position);
    weights[i] = position - indices[i];
  }
  return { indices, weights };
}

function interpolate(data, topLeft, topRight, bottomLeft, bottomRight, tx, ty) {
  const top = data[topLeft] + (data[topRight] - data[topLeft]) * tx;
  const bottom = data[bottomLeft] + (data[bottomRight] - data[bottomLeft]) * tx;
  return top + (bottom - top) * ty;
}

function buildCorrection(original, edited) {
  if (original === edited || original.every((value, index) => value === edited[index])) return null;
  const correction = new Int16Array(original.length);
  for (let i = 0; i < original.length; i += 4) {
    const baseAlpha = original[i + 3];
    const editAlpha = edited[i + 3];
    correction[i + 3] = editAlpha - baseAlpha;
    for (let channel = 0; channel < 3; channel++) {
      correction[i + channel] = Math.round((edited[i + channel] * editAlpha - original[i + channel] * baseAlpha) / 255);
    }
  }
  return correction;
}

/**
 * How strongly each working pixel should be *replaced* by the edit instead of
 * having the change added to the full-resolution pixels. Adding works for
 * gentle retouching (fine detail survives), but after object removal, liquify,
 * cut & paste or cloning, the full-resolution original still holds the sharp
 * detail of what was removed or moved, which would come back as a ghost.
 * Large colour changes switch smoothly to the upscaled edit, with a small
 * dilation to cover the full footprint of a thin object. Transparency edits
 * that reach either endpoint also replace the original, without that dilation.
 */
function buildReplaceWeights(original, edited, width, height) {
  const n = width * height;
  const magnitude = new Float32Array(n);
  let weights = null;
  let any = false;
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const oldAlpha = original[i + 3];
    const newAlpha = edited[i + 3];
    if (oldAlpha !== newAlpha && (newAlpha === 0 || newAlpha === 255)) {
      weights ??= new Float32Array(n);
      weights[p] = 1;
    }
    const visible = Math.min(oldAlpha, newAlpha) / 255;
    if (!visible) continue;
    const m = Math.max(
      Math.abs(edited[i] - original[i]),
      Math.abs(edited[i + 1] - original[i + 1]),
      Math.abs(edited[i + 2] - original[i + 2]),
    ) * visible;
    magnitude[p] = m;
    if (m > REPLACE_FROM) any = true;
  }
  if (!any) return weights;
  // Max filter (radius 2) in both directions, then a smooth ramp.
  const R = 2;
  const tmp = new Float32Array(n);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let m = 0;
      for (let k = Math.max(0, x - R); k <= Math.min(width - 1, x + R); k++) m = Math.max(m, magnitude[y * width + k]);
      tmp[y * width + x] = m;
    }
  }
  weights ??= new Float32Array(n);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let m = 0;
      for (let k = Math.max(0, y - R); k <= Math.min(height - 1, y + R); k++) m = Math.max(m, tmp[k * width + x]);
      const t = Math.min(1, Math.max(0, (m - REPLACE_FROM) / (REPLACE_FULL - REPLACE_FROM)));
      const p = y * width + x;
      weights[p] = Math.max(weights[p], t * t * (3 - 2 * t));
    }
  }
  return weights;
}

// Seed explicit coverage when an older session receives its first tracked edit.
export function legacyReplaceMask(original, edited) {
  const weights = buildReplaceWeights(original.data, edited.data, edited.width, edited.height);
  return weights ? Uint8ClampedArray.from(weights, (weight) => weight * 255)
    : new Uint8ClampedArray(edited.width * edited.height);
}

const REPLACE_FROM = 6;
const REPLACE_FULL = 18;

/** Applies edits made on the working copy to `output`, the full-size photo (in place). */
export function resampleEdits(output, original, edited, alphaMask, replaceMask) {
  const sameSize = output.width === edited.width && output.height === edited.height;
  const difference = buildCorrection(original.data, edited.data);
  const mask = alphaMask?.length === edited.width * edited.height ? alphaMask : null;
  const explicitReplace = replaceMask?.length === edited.width * edited.height ? replaceMask : null;
  if (!difference && !explicitReplace && (!mask || sameSize)) return { workData: output, cutoutAlpha: mask };

  const xAxis = getSamplingAxis(edited.width, output.width);
  const yAxis = getSamplingAxis(edited.height, output.height);
  const resizedMask = mask && !sameSize ? new Uint8ClampedArray(output.width * output.height) : null;
  const pixels = output.data;
  const replace = !explicitReplace && difference && !sameSize
    ? buildReplaceWeights(original.data, edited.data, edited.width, edited.height) : null;
  const ed = edited.data;
  // Before the loop, which writes into `output`: what the moved pixels' sources hold at full size.
  const detail = !sameSize && (explicitReplace || replace) ? movedDetail(output, original, edited, explicitReplace ?? replace) : [];
  const premultiplied = (index, channel) => (ed[index + channel] * ed[index + 3]) / 255;

  // Premultiplied channel deltas preserve alpha transitions without pulling in hidden RGB.
  for (let y = 0, pixel = 0; y < output.height; y++) {
    const ty = yAxis.weights[y];
    const row = yAxis.indices[y];
    const firstRow = row * edited.width;
    const secondRow = Math.min(row + 1, edited.height - 1) * edited.width;
    for (let x = 0; x < output.width; x++, pixel++) {
      const tx = xAxis.weights[x];
      const left = xAxis.indices[x];
      const right = Math.min(left + 1, edited.width - 1);
      const topLeft = firstRow + left;
      const topRight = firstRow + right;
      const bottomLeft = secondRow + left;
      const bottomRight = secondRow + right;
      const tl = topLeft * 4;
      const tr = topRight * 4;
      const bl = bottomLeft * 4;
      const br = bottomRight * 4;

      if (resizedMask) {
        // Interpolate the visible coverage A*M, then recover M from A. Scaling
        // the two transparency planes independently can square a soft edge or
        // create a fringe between pixels that were both fully excluded.
        const alpha = interpolate(ed, tl + 3, tr + 3, bl + 3, br + 3, tx, ty);
        const top = mask[topLeft] * ed[tl + 3] * (1 - tx) + mask[topRight] * ed[tr + 3] * tx;
        const bottom = mask[bottomLeft] * ed[bl + 3] * (1 - tx) + mask[bottomRight] * ed[br + 3] * tx;
        resizedMask[pixel] = alpha > 0 ? (top * (1 - ty) + bottom * ty) / alpha
          : interpolate(mask, topLeft, topRight, bottomLeft, bottomRight, tx, ty);
      }
      // A mask pixel describes the full area of its working pixel. Nearest
      // sampling keeps thin removals covered while retaining soft mask values.
      const r = explicitReplace
        ? explicitReplace[(ty < 0.5 ? firstRow : secondRow) + (tx < 0.5 ? left : right)] / 255
        : replace ? interpolate(replace, topLeft, topRight, bottomLeft, bottomRight, tx, ty) : 0;
      if (!difference && !r) continue;

      const i = pixel * 4;
      const sourceAlpha = pixels[i + 3];
      const addedAlpha = sourceAlpha + (difference ? interpolate(difference, tl + 3, tr + 3, bl + 3, br + 3, tx, ty) : 0);
      const editAlpha = r > 0 ? interpolate(ed, tl + 3, tr + 3, bl + 3, br + 3, tx, ty) : 0;
      const targetAlpha = Math.min(255, Math.max(0, addedAlpha + (editAlpha - addedAlpha) * r));
      // Fine detail of the moved pixels' sources (opaque pixels only).
      let moved = null;
      let movedAt = 0;
      if (r > 0 && detail.length && sourceAlpha === 255 && editAlpha === 255) {
        for (const box of detail) {
          if (x >= box.x0 && x < box.x1 && y >= box.y0 && y < box.y1) {
            moved = box.data;
            movedAt = ((y - box.y0) * (box.x1 - box.x0) + x - box.x0) * 3;
            break;
          }
        }
      }
      const sourceColors = [pixels[i], pixels[i + 1], pixels[i + 2]];
      pixels[i + 3] = targetAlpha;
      for (let channel = 0; channel < 3; channel++) {
        const delta = difference ? interpolate(difference, tl + channel, tr + channel, bl + channel, br + channel, tx, ty) : 0;
        let premult = (sourceColors[channel] * sourceAlpha) / 255 + delta;
        if (r > 0) {
          const editPremult = premultiplied(tl, channel) * (1 - tx) * (1 - ty) + premultiplied(tr, channel) * tx * (1 - ty)
            + premultiplied(bl, channel) * (1 - tx) * ty + premultiplied(br, channel) * tx * ty;
          premult += (editPremult - premult) * r;
          if (moved) premult += moved[movedAt + channel] * r;
        }
        pixels[i + channel] = targetAlpha > 0 ? (premult * 255) / targetAlpha : 0;
      }
    }
  }
  return { workData: output, cutoutAlpha: resizedMask || mask };
}

const naturalSize = image => ({ width: image.naturalWidth || image.width, height: image.naturalHeight || image.height });

/** The photo with its crops and rotations, before any other edit. */
function loadOriginal(image, session, limit) {
  const { source } = originalExportSize(naturalSize(image), session.geometry, limit);
  let origCanvas = createCanvas(source.width, source.height);
  const context = getContext(origCanvas);
  context.imageSmoothingQuality = 'medium'; // as in the worker
  context.drawImage(image, 0, 0, origCanvas.width, origCanvas.height);
  for (const operation of session.geometry || []) {
    const transformed = transformImageCanvas(origCanvas, operation);
    origCanvas.width = 0;
    origCanvas.height = 0;
    origCanvas = transformed;
  }

  try {
    return getContext(origCanvas).getImageData(0, 0, origCanvas.width, origCanvas.height);
  } catch {
    throw new Error('Không thể đọc ảnh ở độ phân giải gốc. Hãy thử xuất bản đang chỉnh.');
  } finally {
    origCanvas.width = 0;
    origCanvas.height = 0;
  }
}

const hasEdits = (session) => !!(session.origData && session.workData);

export const originalScale = ({ width, height }, { workData }) =>
  // The longer sides: rounding a working copy to whole pixels changes them least.
  Math.max(width, height) / Math.max(workData.width, workData.height);

/** The photo at its own size, or as large as `limit` pixels allow, with the edits applied. */
export function buildOriginalSource(image, session = {}, limit) {
  const pixels = loadOriginal(image, session, limit);
  if (!hasEdits(session)) return { workData: pixels, cutoutAlpha: null, resolutionScale: 1 };
  const { workData, cutoutAlpha } = resampleEdits(pixels, session.origData, session.workData, session.cutoutAlpha, session.replaceMask);
  return { workData, cutoutAlpha, resolutionScale: originalScale(pixels, session) };
}

const plain = ({ data, width, height }) => ({ data, width, height });

/**
 * `buildOriginalSource` done in a worker, which decodes the photo file, turns it and
 * applies the edits, so that a 24 MP photo does not freeze the page. The worker's
 * decoder rounds a few colours (1.3% of the values, by 1) differently from drawing
 * the image on the graphics card, as the main thread does.
 */
export async function buildOriginalSourceAsync(image, session = {}, limit) {
  if (!hasPixelWorker()) return buildOriginalSource(image, session, limit);
  const natural = naturalSize(image);
  const { source, size: expected } = originalExportSize(natural, session.geometry, limit);
  const edited = hasEdits(session);
  let result;
  try {
    result = await runPixelJob('original', {
      src: image.currentSrc || image.src,
      natural,
      source,
      geometry: session.geometry || [],
      edits: edited ? {
        original: plain(session.origData),
        edited: plain(session.workData),
        alphaMask: session.cutoutAlpha,
        replaceMask: session.replaceMask,
      } : null,
    });
  } catch {
    return buildOriginalSource(image, session, limit);
  }
  if (result.width !== expected.width || result.height !== expected.height) return buildOriginalSource(image, session, limit);
  const { cutoutAlpha } = result;
  const workData = new ImageData(result.data, result.width, result.height);
  return { workData, cutoutAlpha, resolutionScale: edited ? originalScale(workData, session) : 1 };
}

export function extensionForFormat(format) {
  if (format === 'image/png') return 'png';
  if (format === 'image/webp') return 'webp';
  return 'jpg';
}

// Quality choices of the export dialog, in percent. Measured on 24 MP photos:
// 85 is ~2.9 MB, 95 is ~6.6 MB (PSNR of the luma 40.8 -> 44.6 dB, still 3x smaller
// than a camera file), 100 is the only JPEG level the browser writes without
// chroma subsampling, at ~20 MB. The slider covers the values in between.
export const EXPORT_QUALITY_PRESETS = [
  { value: 85, label: 'Nhỏ gọn', description: 'Tệp nhẹ, gửi nhanh' },
  { value: 95, label: 'Cao', description: 'Khó thấy khác biệt' },
  { value: 100, label: 'Tối đa', description: 'Giữ trọn màu, rất nặng' },
];
export const DEFAULT_EXPORT_QUALITY = 100; // the sharpest: nothing is lost unless the user asks for a smaller file

const WORTH_A_WORKER = 4_000_000; // pixels; a smaller canvas is read back in no time

/** Compresses a canvas. A big one goes to a worker: reading its pixels back froze the page for up to half a second. */
async function canvasBlob(canvas, format, quality) {
  if (canvas.width * canvas.height >= WORTH_A_WORKER && hasPixelWorker()) {
    try {
      const bitmap = await createImageBitmap(canvas);
      return await runPixelJob('encode', { bitmap, format, quality }, [bitmap]);
    } catch {
      // Compressed on the page instead.
    }
  }
  return new Promise((resolve) => canvas.toBlob(resolve, format, quality));
}

export async function encodeCanvas(canvas, format, quality, scale = 1) {
  if (scale <= 0 || canvas.width < 1 || canvas.height < 1) throw new Error('Kích thước ảnh không hợp lệ.');
  checkCanvasSize(canvas.width, canvas.height);
  const { width, height } = enlargedSize(canvas, scale, format);
  const useSource = width === canvas.width && height === canvas.height && format !== 'image/jpeg';
  const output = useSource ? canvas : createCanvas(width, height);
  try {
    if (!useSource) {
      const context = getContext(output);
      if (format === 'image/jpeg') {
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, width, height);
      }
      context.imageSmoothingQuality = 'high';
      context.drawImage(canvas, 0, 0, width, height);
    }

    const blob = await canvasBlob(output, format, quality);
    if (blob?.type !== format && blob) throw new Error('Trình duyệt không hỗ trợ định dạng xuất ảnh này.');
    if (!blob?.size) throw new Error('Không thể tạo tệp ảnh. Hãy thử dùng kích thước nhỏ hơn.');
    return blob;
  } finally {
    if (!useSource) {
      output.width = 0;
      output.height = 0;
    }
  }
}

export function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}

export function sanitizeExportName(name, fallback = 'LenMau-Export') {
  const sanitized = (name || '').normalize('NFC').trim()
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, '-')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (!sanitized) return fallback;
  const neutralized = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(sanitized)
    ? sanitized.replace(/^([^.]+)/, '$1-') : sanitized;
  let shortName = '';
  let size = 0;
  for (const character of neutralized) {
    size += encoder.encode(character).length;
    if (size > 180) break;
    shortName += character;
  }
  return shortName.replace(/[.\s]+$/g, '');
}

export function uniqueExportName(baseName, format, usedNames) {
  const name = sanitizeExportName(baseName);
  const extension = extensionForFormat(format);
  let fileName = `${name}.${extension}`;
  for (let number = 2; usedNames.has(fileName.toLowerCase()); number++) {
    fileName = `${name}-${number}.${extension}`;
  }
  usedNames.add(fileName.toLowerCase());
  return fileName;
}

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let crc = index;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  return crc;
});

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}

function zipFileHeader(name, size, checksum, localOffset) {
  const central = localOffset !== undefined;
  const headerSize = central ? 46 : 30;
  const header = new Uint8Array(headerSize + name.length);
  const view = new DataView(header.buffer);
  const fields = central ? 2 : 0;
  view.setUint32(0, central ? 0x02014b50 : 0x04034b50, true);
  if (central) view.setUint16(4, 20, true);
  view.setUint16(4 + fields, 20, true);
  view.setUint16(6 + fields, ZIP_UTF8, true);
  view.setUint16(12 + fields, ZIP_EPOCH_DATE, true);
  view.setUint32(14 + fields, checksum, true);
  view.setUint32(18 + fields, size, true);
  view.setUint32(22 + fields, size, true);
  view.setUint16(26 + fields, name.length, true);
  if (central) view.setUint32(42, localOffset, true);
  header.set(name, headerSize);
  return header;
}

export async function createZip(entries) {
  if (!entries.length) throw new Error('Không có ảnh để đóng gói.');
  if (entries.length >= MAX_ZIP_ENTRIES) throw new Error('Có quá nhiều ảnh cho một tệp ZIP.');

  const localParts = [];
  const centralParts = [];
  let offset = 0;
  let centralSize = 0;
  for (const { name, blob } of entries) {
    const encodedName = encoder.encode(name);
    if (!name || name === '.' || name === '..' || /[/\\:\p{Cc}]/u.test(name) || encodedName.length > 0xffff) {
      throw new Error('Không thể đóng gói ảnh có tên tệp không hợp lệ.');
    }
    const nextOffset = offset + 30 + encodedName.length + blob.size;
    centralSize += 46 + encodedName.length;
    if (nextOffset + centralSize + 22 >= MAX_ZIP_OFFSET) throw new Error('Tệp ZIP quá lớn. Hãy xuất theo từng nhóm ảnh nhỏ hơn.');

    // JPEG, PNG, and WebP are already compressed, so only store the original bytes.
    const checksum = crc32(new Uint8Array(await blob.arrayBuffer()));
    localParts.push(zipFileHeader(encodedName, blob.size, checksum), blob);
    centralParts.push(zipFileHeader(encodedName, blob.size, checksum, offset));
    offset = nextOffset;
  }

  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...localParts, ...centralParts, end.buffer], { type: 'application/zip' });
}
