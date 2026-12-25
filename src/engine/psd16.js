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

/** Add display canvases to ag-psd's useImageData tree, preserving source pixels. */
export function attachPreviews(psd, toPreview) {
  const pending = [psd];
  while (pending.length) {
    const node = pending.pop();
    if (node.imageData) node.canvas = toPreview(node.imageData);
    for (const mask of [node.mask, node.realMask]) {
      if (mask?.imageData) mask.canvas = maskPreview(mask.imageData);
    }
    if (node.children) for (const child of node.children) pending.push(child);
  }
  return psd;
}
