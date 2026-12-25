// Photoshop masks are coverage values, not colors. Never run them through
// the RGB profile conversion or replace the original 16-bit channel data.
export function maskPreview({ data, width, height }) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const pixels = ctx.createImageData(width, height);
  const divisor = data instanceof Uint16Array ? 257 : 1;
  for (let i = 0; i < pixels.data.length; i += 4) {
    const value = Math.round(data[i] / divisor);
    pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = value;
    pixels.data[i + 3] = 255;
  }
  ctx.putImageData(pixels, 0, 0);
  return canvas;
}

const masksOf = node => [node.mask, node.realMask].filter(Boolean);

// Made when it is first asked for: a large file has too many pixels to hold twice.
function lazyCanvas(holder, make) {
  const set = value => Object.defineProperty(holder, 'canvas', { value, writable: true, enumerable: true, configurable: true });
  Object.defineProperty(holder, 'canvas', { get: () => set(make()).canvas, set, enumerable: true, configurable: true });
}

/** Add display canvases to ag-psd's useImageData tree, preserving source pixels. */
export function attachPreviews(psd, toPreview) {
  const pending = [psd];
  while (pending.length) {
    const node = pending.pop();
    if (node.imageData) lazyCanvas(node, () => toPreview(node.imageData));
    for (const mask of masksOf(node)) if (mask.imageData) lazyCanvas(mask, () => maskPreview(mask.imageData));
    if (node.children) for (const child of node.children) pending.push(child);
  }
  return psd;
}

/** Drops the pixels and canvases of a layer that has been read. */
export function releasePreviews(node) {
  for (const holder of [node, ...masksOf(node)]) {
    const made = Object.getOwnPropertyDescriptor(holder, 'canvas')?.value;
    if (made) made.width = 0;
    delete holder.canvas;
    delete holder.imageData;
  }
}
