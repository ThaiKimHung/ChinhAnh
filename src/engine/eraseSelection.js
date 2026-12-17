import { dilateMask } from './inpaint.js';

/**
 * A selected object with a little of what surrounds it (6 px on a 1600 px photo).
 * The model's outline hugs the object; the soft edge left outside it would show
 * as a ghost of the object once it is erased.
 */
export function growSelection(selection, width, height) {
  return dilateMask(selection, width, height, Math.max(2, Math.round(Math.max(width, height) / 270)));
}

// A 24 MP selection would need another 96 MB for one full ImageData. Upload
// only tiles containing new pixels and leave existing brush strokes intact.
export function mergeEraseSelection(canvas, mask, selection) {
  if (!canvas || !mask || selection?.length !== mask.length ||
      !selection.includes(255) || !selection.includes(0)) return false;
  const { width, height } = canvas;
  const ctx = canvas.getContext('2d');
  const tw = Math.min(256, width), th = Math.min(256, height);
  const tile = ctx.createImageData(tw, th);
  const pixels = new Uint32Array(tile.data.buffer);
  tile.data.set([239, 68, 68, 255]);
  const red = pixels[0];
  for (let y = 0; y < height; y += th) {
    const h = Math.min(th, height - y);
    for (let x = 0; x < width; x += tw) {
      const w = Math.min(tw, width - x);
      let changed = false;
      for (let row = 0; row < h; row++) {
        let p = (y + row) * width + x;
        for (let col = 0; col < w; col++, p++) {
          if (selection[p] && !mask[p]) {
            mask[p] = 1;
            changed = true;
          }
          pixels[row * tw + col] = mask[p] ? red : 0;
        }
      }
      if (changed) ctx.putImageData(tile, x, y, 0, 0, w, h);
    }
  }
  return true;
}
