import { transformPixels } from './canvasUtils.js';
import { hasPixelWorker, runPixelJob } from './pixelJobs.js';

/**
 * Crops, turns or flips `photos` (ImageData). Always all of them in the same place:
 * a worker may round differently, and the edited photo is compared with the original.
 */
export async function transformPhotos(photos, operation) {
  if (hasPixelWorker()) {
    try {
      const plain = photos.map(({ data, width, height }) => ({ data, width, height }));
      const moved = await runPixelJob('transform', { photos: plain, operation });
      return moved.map(({ data, width, height }) => new ImageData(data, width, height));
    } catch {
      // Below, which also gives the right message if the operation itself is at fault.
    }
  }
  return photos.map((photo) => transformPixels(photo, operation));
}
