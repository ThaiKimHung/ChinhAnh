import { cropBounds, getTransformedSize, isSupportedCanvasSize, transformImageCanvas } from './exportImage.js';
import { SKIN_OVERRIDE_NEUTRAL, createSkinOverride } from './skinMask.js';

export function cloneImageData(imgData) {
  return new ImageData(new Uint8ClampedArray(imgData.data), imgData.width, imgData.height);
}

export function imageDataToCanvas(imgData) {
  const c = document.createElement('canvas');
  c.width = imgData.width;
  c.height = imgData.height;
  c.getContext('2d', { willReadFrequently: true }).putImageData(imgData, 0, 0);
  return c;
}

export function createBlankCanvas(width, height) {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  return c;
}

/** Lets `draw` blend with the pixels of a canvas as if they were opaque, then gives them their own opacity back. */
export function drawAsOpaque(ctx, draw) {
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
  draw();
  if (!solid) strips((data, offset) => {
    for (let i = 3; i < data.length; i += 4) data[i] = alpha[offset + (i >> 2)];
    return true;
  });
}

export function readImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    // Decoded ahead of time; otherwise the first draw does it and blocks the page.
    image.onload = () => image.decode().catch(() => {}).then(() => resolve(image));
    image.onerror = () => reject(new Error('Không đọc được ảnh đã chọn. Hãy thử một tệp khác.'));
    image.src = url;
  });
}

/** Whether Chrome knows this kind of picture. Quick: nothing is decoded. */
export function canShow(url) {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(true);
    image.onerror = () => resolve(false);
    image.src = url;
  });
}

export function imageSizeOf(image) {
  return { width: image.naturalWidth, height: image.naturalHeight };
}

export function workingSizeOf(size, maxDimension) {
  const limit = maxDimension || (isSupportedCanvasSize(size) ? 0 : 2400);
  const scale = limit ? Math.min(1, limit / Math.max(size.width, size.height)) : 1;
  return {
    width: Math.max(1, Math.round(size.width * scale)),
    height: Math.max(1, Math.round(size.height * scale)),
  };
}

/** The pixels of a bitmap (or image) scaled to `width`×`height`. Also runs in workers. */
export function scaledPixels(source, width, height) {
  const canvas = typeof document === 'undefined' ? new OffscreenCanvas(width, height) : createBlankCanvas(width, height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Trình duyệt không đủ bộ nhớ để mở ảnh.');
  ctx.imageSmoothingQuality = 'medium';
  ctx.drawImage(source, 0, 0, width, height);
  const pixels = ctx.getImageData(0, 0, width, height);
  canvas.width = canvas.height = 0;
  return pixels;
}

/** `scaledPixels` of an <img>, by way of a bitmap: browsers scale the two differently. */
export async function imagePixels(image, width, height) {
  const bitmap = typeof createImageBitmap === 'function' ? await createImageBitmap(image).catch(() => null) : null;
  try {
    return scaledPixels(bitmap ?? image, width, height);
  } finally {
    bitmap?.close();
  }
}

/**
 * Where a geometry operation that moves whole pixels reads each output pixel
 * from: index `start`, then `+ dx` per column and `+ dy` per row. Null for others.
 */
function pixelWalk(width, height, operation) {
  const last = width * height - 1;
  if (operation.type === 'flip') {
    return operation.direction === 'h'
      ? { start: width - 1, dx: -1, dy: width }
      : { start: (height - 1) * width, dx: 1, dy: -width };
  }
  if (operation.type === 'crop') {
    const { x, y } = cropBounds({ width, height }, operation.rect);
    return { start: y * width + x, dx: 1, dy: width };
  }
  if (operation.type === 'rotate') {
    const turn = ((operation.degrees % 360) + 360) % 360;
    if (turn === 90) return { start: (height - 1) * width, dx: -width, dy: 1 };
    if (turn === 270) return { start: width - 1, dx: width, dy: -1 };
    if (turn === 180 && getTransformedSize({ width, height }, [operation]).width === width) return { start: last, dx: -1, dy: -width };
  }
  return null;
}

/** Applies a geometry operation to a photo ({ data, width, height }). Also runs in workers. */
export function transformPixels({ data, width, height }, operation) {
  const walk = pixelWalk(width, height, operation);
  if (walk && data.byteOffset % 4 === 0) {
    const size = getTransformedSize({ width, height }, [operation]);
    const from = new Uint32Array(data.buffer, data.byteOffset, width * height);
    const moved = new Uint32Array(size.width * size.height);
    for (let y = 0, p = 0; y < size.height; y++) {
      for (let x = 0, at = walk.start + y * walk.dy; x < size.width; x++, at += walk.dx) moved[p++] = from[at];
    }
    return new ImageData(new Uint8ClampedArray(moved.buffer), size.width, size.height);
  }
  const source = typeof document === 'undefined' ? new OffscreenCanvas(width, height) : createBlankCanvas(width, height);
  source.getContext('2d', { willReadFrequently: true }).putImageData(new ImageData(data, width, height), 0, 0);
  const result = transformImageCanvas(source, operation);
  return result.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, result.width, result.height);
}

function isBlank(mask) {
  const whole = mask.byteOffset % 4 === 0 ? mask.length >> 2 : 0;
  const words = new Uint32Array(mask.buffer, whole ? mask.byteOffset : 0, whole);
  for (let i = 0; i < whole; i++) if (words[i]) return false;
  for (let i = whole * 4; i < mask.length; i++) if (mask[i]) return false;
  return true;
}

/** Applies a geometry operation (rotate/flip/straighten/crop) to a single-channel alpha mask. */
export function transformAlphaMask(alpha, width, height, operation) {
  const walk = pixelWalk(width, height, operation);
  if (walk) {
    const size = getTransformedSize({ width, height }, [operation]);
    const moved = new Uint8ClampedArray(size.width * size.height);
    if (isBlank(alpha)) return moved; // as most masks are
    for (let y = 0, p = 0; y < size.height; y++) {
      for (let x = 0, from = walk.start + y * walk.dy; x < size.width; x++, from += walk.dx) moved[p++] = alpha[from];
    }
    return moved;
  }
  const src = createBlankCanvas(width, height);
  const ctx = src.getContext('2d');
  const img = ctx.createImageData(width, height);
  const d = img.data;
  for (let p = 0, i = 0; p < alpha.length; p++, i += 4) {
    d[i] = 255;
    d[i + 1] = 255;
    d[i + 2] = 255;
    d[i + 3] = alpha[p];
  }
  ctx.putImageData(img, 0, 0);
  const dst = transformImageCanvas(src, operation);
  const out = dst.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, dst.width, dst.height).data;
  const next = new Uint8ClampedArray(dst.width * dst.height);
  for (let p = 0, i = 0; p < next.length; p++, i += 4) next[p] = out[i + 3];
  return next;
}

/**
 * onScroll handler for layout frames that must never scroll. Browsers without
 * `overflow: clip` can still scroll an overflow:hidden box when a control gets
 * focus, which silently shifts the whole view; snap it back.
 */
export function resetFrameScroll(event) {
  const el = event.currentTarget;
  if (el.scrollTop || el.scrollLeft) {
    el.scrollTop = 0;
    el.scrollLeft = 0;
  }
}

/**
 * Applies a crop/rotate/flip/straighten to the skin-region override (kept on the
 * 1/4-resolution grid) and fits it to the new image size.
 */
export function transformSkinOverride(override, operation, newWidth, newHeight) {
  const moved = transformAlphaMask(override.data, override.width, override.height, operation);
  const { width: movedW, height: movedH } = getTransformedSize({ width: override.width, height: override.height }, [operation]);
  const next = createSkinOverride(newWidth, newHeight);
  for (let y = 0; y < next.height; y++) {
    for (let x = 0; x < next.width; x++) {
      const sx = Math.min(movedW - 1, Math.floor(((x + 0.5) * movedW) / next.width));
      const sy = Math.min(movedH - 1, Math.floor(((y + 0.5) * movedH) / next.height));
      next.data[y * next.width + x] = moved[sy * movedW + sx] ?? SKIN_OVERRIDE_NEUTRAL;
    }
  }
  return next;
}

/** Orange tint of the effective skin mask, drawn over the photo while painting the skin region. */
export function skinRegionOverlay(skin) {
  const canvas = createBlankCanvas(skin.width, skin.height);
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(skin.width, skin.height);
  for (let p = 0, i = 0; p < skin.mask.length; p++, i += 4) {
    img.data[i] = 255;
    img.data[i + 1] = 140;
    img.data[i + 2] = 40;
    img.data[i + 3] = Math.round(skin.mask[p] * 0.75);
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}
