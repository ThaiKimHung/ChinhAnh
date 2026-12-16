import { imagePixels, imageSizeOf, readImage, workingSizeOf } from './canvasUtils.js';
import { hasPixelWorker, runPixelJob } from './pixelJobs.js';

const WORKER_FILE_BYTES = 300_000; // smaller files open before a worker has started

/** Opens a photo to edit: { data: ImageData, originalSize }. Big files are decoded in a worker. */
export async function openPhoto({ url, blob }, maxDimension) {
  if (blob?.size > WORKER_FILE_BYTES && hasPixelWorker()) {
    try {
      const { data, width, height, originalSize } = await runPixelJob('open', { blob, maxDimension });
      return { data: new ImageData(data, width, height), originalSize };
    } catch {
      // The page itself can open more kinds of files.
    }
  }
  const image = await readImage(url);
  const originalSize = imageSizeOf(image);
  const { width, height } = workingSizeOf(originalSize, maxDimension);
  return { data: await imagePixels(image, width, height), originalSize };
}
