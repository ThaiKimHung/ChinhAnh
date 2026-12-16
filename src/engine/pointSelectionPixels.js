// Shared pure pixel helpers: no DOM or model loading on import.
export const POINT_SELECTION_MAX_INPUT = 1024;
export const POINT_SELECTION_MODEL = 'https://storage.googleapis.com/mediapipe-models/interactive_segmenter_v2/magic_touch/int8/1/interactive_segmentation.task';

export function validatePointImage(image, x, y) {
  const { width, height, data } = image ?? {};
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
      !Number.isSafeInteger(width * height * 4) ||
      !(data instanceof Uint8ClampedArray || data instanceof Uint8Array) || data.length !== width * height * 4) {
    throw new Error('Ảnh không hợp lệ để chọn vật thể.');
  }
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= width || y >= height) {
    throw new Error('Hãy chạm vào bên trong ảnh để chọn vật thể.');
  }
}

/** Copy only a bounded input for transfer; the editor's pixel buffer stays owned by the editor. */
export function pointSelectionInput({ data, width, height }, maxSide = POINT_SELECTION_MAX_INPUT) {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  if (w === width && h === height) return { data: data.slice(), width, height };
  // Copy a whole RGBA word per sample. Keep byte order unchanged even on
  // big-endian devices. Non-aligned byte views use DataView as a fallback.
  const words = new Uint32Array(w * h);
  const pixels = new Uint8ClampedArray(words.buffer);
  const source = data.byteOffset % 4 === 0 ? new Uint32Array(data.buffer, data.byteOffset, width * height) : null;
  const bytes = source ? null : new DataView(data.buffer, data.byteOffset, data.byteLength);
  const target = source ? null : new DataView(words.buffer);
  const columns = new Uint32Array(w);
  for (let x = 0; x < w; x++) columns[x] = Math.min(width - 1, Math.floor((x + 0.5) * width / w));
  for (let y = 0, to = 0; y < h; y++) {
    const row = Math.min(height - 1, Math.floor((y + 0.5) * height / h)) * width;
    if (source) {
      for (let x = 0; x < w; x++) words[to++] = source[row + columns[x]];
    } else {
      for (let x = 0; x < w; x++) target.setUint32(to++ * 4, bytes.getUint32((row + columns[x]) * 4));
    }
  }
  return { data: pixels, width: w, height: h };
}

/** MagicTouch v2 produces foreground confidence, not category IDs. Return a binary working-size mask. */
export function pointSelectionMask(confidence, maskWidth, maskHeight, width, height) {
  if (!Number.isInteger(maskWidth) || !Number.isInteger(maskHeight) || maskWidth < 1 || maskHeight < 1 ||
      !(confidence instanceof Float32Array) || confidence.length !== maskWidth * maskHeight) {
    throw new Error('Mô hình chọn vật thể trả về vùng chọn không hợp lệ.');
  }
  for (const value of confidence) {
    if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error('Mô hình chọn vật thể trả về độ tin cậy không hợp lệ.');
  }
  const result = new Uint8Array(width * height);
  for (let y = 0, p = 0; y < height; y++) {
    const sy = Math.min(maskHeight - 1, Math.floor((y + 0.5) * maskHeight / height));
    for (let x = 0; x < width; x++, p++) {
      const sx = Math.min(maskWidth - 1, Math.floor((x + 0.5) * maskWidth / width));
      result[p] = confidence[sy * maskWidth + sx] >= 0.5 ? 255 : 0;
    }
  }
  return result;
}
