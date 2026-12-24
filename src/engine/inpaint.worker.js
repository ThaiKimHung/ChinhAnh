import { inpaintMaskedRegion } from './inpaint.js';

self.onmessage = ({ data: { pixels, mask, width, height, traced } }) => {
  const sources = traced ? new Int32Array(width * height).fill(-1) : null;
  const changed = inpaintMaskedRegion({ data: pixels, width, height }, mask, sources);
  self.postMessage(changed ? { pixels, sources } : null, changed ? [pixels.buffer, ...(sources ? [sources.buffer] : [])] : []);
};
