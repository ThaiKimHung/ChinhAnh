// Draws the stage canvas: the edited photo (or the original / a split view),
// then the overlays of the active tool.

/**
 * @param {HTMLCanvasElement} canvas  resized to the photo
 * @param {object} o
 *   display, original: canvases; compare: show the original only;
 *   splitAt: 0..100 or null; skinOverlay, eraseMask: overlay canvases;
 *   patchPreview: an optional composited canvas
 */
export function drawStage(canvas, { display, original, compare, splitAt = null, skinOverlay, eraseMask, patchPreview }) {
  // Let CSS scale a temporary colour preview. Comparisons and tool overlays
  // still require the full working coordinates for alignment.
  const full = compare || splitAt !== null || skinOverlay || eraseMask || patchPreview;
  const width = full && display.workingWidth || display.width;
  const height = full && display.workingHeight || display.height;
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const ctx = canvas.getContext('2d');
  // `copy` replaces transparent pixels too, avoiding a separate full-photo
  // clear before every slider update. Restore source-over for tool overlays.
  ctx.globalCompositeOperation = 'copy';
  const photo = compare && original ? original : patchPreview ?? display;
  if (full && photo.workingWidth) ctx.drawImage(photo, 0, 0, width, height);
  else ctx.drawImage(photo, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
  if (compare && original) return;
  if (splitAt !== null && original) {
    const splitX = Math.round((canvas.width * splitAt) / 100);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, splitX, canvas.height);
    ctx.clip();
    ctx.globalCompositeOperation = 'copy';
    ctx.drawImage(original, 0, 0, width, height);
    ctx.restore();
  }

  if (skinOverlay) {
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(skinOverlay, 0, 0, canvas.width, canvas.height);
    ctx.restore();
  }

  if (eraseMask) {
    ctx.save();
    ctx.globalAlpha = 0.52;
    ctx.drawImage(eraseMask, 0, 0);
    ctx.restore();
  }
}
