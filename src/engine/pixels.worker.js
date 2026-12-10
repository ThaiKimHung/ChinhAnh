import { applyCutoutMatte } from './cutout.js';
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

  /** Edits made on the working copy, applied to the full-size photo. */
  resample({ output, original, edited, alphaMask, replaceMask }) {
    const { workData, cutoutAlpha } = resampleEdits(output, original, edited, alphaMask, replaceMask);
    return [{ data: workData.data, cutoutAlpha }, [workData.data.buffer]];
  },
};

self.postMessage({ ready: true });

self.onmessage = ({ data: { id, type, payload } }) => {
  try {
    const [result, transfer] = jobs[type](payload);
    self.postMessage({ id, result }, transfer);
  } catch (error) {
    self.postMessage({ id, error: String(error?.message ?? error) });
  }
};
