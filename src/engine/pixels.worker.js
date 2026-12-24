import { applyCutoutMatte } from './cutout.js';
import { scaledPixels, transformPixels, workingSizeOf } from './canvasUtils.js';
import { resampleEdits } from './exportImage.js';
import { bokehBackdrop } from './imagePipeline.js';

// Slow pixel work that would freeze the page (see pixelJobs.js).
const jobs = {
  /** The cut-out person, and the blurred backdrop if `blur` is set, as bitmaps. */
  cutout({ data, width, height, alpha, blur, matte }) {
    const photo = new ImageData(data, width, height);
    const started = performance.now();
    const backdrop = blur ? bokehBackdrop(photo, alpha, blur) : null;
    const hasSourceTransparency = !!backdrop?.hasSourceTransparency;
    applyCutoutMatte(photo, alpha, matte);
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext('2d').putImageData(photo, 0, 0);
    const foreground = canvas.transferToImageBitmap();
    const backdropBitmap = backdrop?.transferToImageBitmap() ?? null;
    return [
      { foreground, backdrop: backdropBitmap, hasSourceTransparency, cost: performance.now() - started },
      [foreground, backdropBitmap].filter(Boolean),
    ];
  },

  /** The pixels of a photo file, at most `maxDimension` on a side (0: as they are). */
  async open({ blob, maxDimension }) {
    const bitmap = await createImageBitmap(blob);
    const originalSize = { width: bitmap.width, height: bitmap.height };
    const { width, height } = workingSizeOf(originalSize, maxDimension);
    const { data } = scaledPixels(bitmap, width, height);
    bitmap.close();
    return [{ data, width, height, originalSize }, [data.buffer]];
  },

  /** Photos cropped, turned or flipped, all in the same way. */
  transform({ photos, operation }) {
    const result = photos.map((photo) => {
      const { data, width, height } = transformPixels(photo, operation);
      return { data, width, height };
    });
    return [result, result.map(({ data }) => data.buffer)];
  },

  /**
   * A photo file's pixels, `natural` pixels large and read at the size of `source`, turned and cropped
   * like the edit, and with the edits made on the working copy applied if `edits` is given.
   */
  async original({ src, natural, source, geometry, edits }) {
    const response = await fetch(src);
    if (!response.ok) throw new Error('Không thể đọc tệp ảnh.');
    const bitmap = await createImageBitmap(await response.blob());
    // Read another way up here than on the page, which then does it itself.
    if (bitmap.width !== natural.width || bitmap.height !== natural.height) throw new Error('Unexpected size');
    let pixels = scaledPixels(bitmap, source.width, source.height);
    bitmap.close();
    for (const operation of geometry) pixels = transformPixels(pixels, operation);
    let cutoutAlpha = null;
    if (edits) {
      ({ cutoutAlpha } = resampleEdits(pixels, edits.original, edits.edited, edits.alphaMask, edits.replaceMask));
    }
    const { data, width, height } = pixels;
    return [{ data, width, height, cutoutAlpha }, [data.buffer, ...(cutoutAlpha ? [cutoutAlpha.buffer] : [])]];
  },

  /** A picture as a compressed file. */
  async encode({ bitmap, format, quality }) {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
    bitmap.close();
    return [await canvas.convertToBlob({ type: format, quality }), []];
  },
};

self.postMessage({ ready: true });

self.onmessage = async ({ data: { id, type, payload } }) => {
  try {
    const [result, transfer] = await jobs[type](payload);
    self.postMessage({ id, result }, transfer);
  } catch (error) {
    self.postMessage({ id, error: String(error?.message ?? error) });
  }
};
