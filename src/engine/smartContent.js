import { createBlankCanvas } from './canvasUtils.js';
import { blurredPixels } from './canvasBlur.js';
import { renderSmartFilters, filterPixels } from './smartFilters.js';
import { drawMaskedFilters } from './filterMask.js';
import { developDepth, displayCanvas } from './depth.js';

export { filterPixels };

export function sharesContent(a, b) {
  return a.id === b.id || (a.type === 'photo' && b.type === 'photo' && !!a.smartId && a.smartId === b.smartId);
}

// Only the source artwork is shared. Each instance keeps its own frame and mask.
export function editContent(layers, selected, changes) {
  return layers.map(layer => sharesContent(layer, selected) ? { ...layer, ...changes } : layer);
}

export function duplicateLayer(layers, selected, id, linked = false) {
  const smartId = linked ? selected.smartId || id : null;
  const next = layers.map(layer => linked && layer.id === selected.id ? { ...layer, smartId } : layer);
  const x = selected.type === 'adjustment' ? selected.x : selected.x > 90 ? selected.x - 8 : selected.x + 8;
  next.push({ ...selected, id, smartId, x });
  return next;
}

export function drawPhoto(ctx, image, layer, w, h, dw, dh, paintMask) {
  if (!layer.previewOnly && layer.smartFilters?.enabled && layer.filterMask && !layer.filterMask.disabled) {
    return drawMaskedFilters(ctx, layer, w, h, paintMask,
      target => drawPhoto(target, image, { ...layer, filterMask: null }, w, h, dw, dh),
      target => drawPhoto(target, image, { ...layer, previewOnly: true }, w, h, dw, dh));
  }
  if (layer.highDepth && !layer.previewOnly && layer.smartFilters?.enabled && layer.smartFilters.list.length) {
    const result = developDepth(layer, Math.ceil(w), Math.ceil(h));
    if (result) {
      const preview = displayCanvas(result);
      ctx.drawImage(preview, 0, 0, w, h);
      preview.width = 0;
      return;
    }
  }
  const { brightness = 0, contrast = 0, saturation = 0, blur = 0 } = layer.filters ?? {};
  const radius = blur * Math.min(w, h) / 2500;
  if (layer.flipX || layer.flipY) {
    ctx.translate(layer.flipX ? w : 0, layer.flipY ? h : 0);
    ctx.scale(layer.flipX ? -1 : 1, layer.flipY ? -1 : 1);
  }
  const paint = target => target.drawImage(image, (w - dw) / 2, (h - dh) / 2, dw, dh);
  if (layer.previewOnly) return paint(ctx);
  if (layer.smartFilters) return renderSmartFilters(ctx, paint, w, h, layer.smartFilters);
  if (!brightness && !contrast && !saturation && !radius) return paint(ctx);
  if (typeof ctx.filter === 'string') {
    ctx.filter = `brightness(${100 + brightness}%) contrast(${100 + contrast}%) saturate(${100 + saturation}%) blur(${radius}px)`;
    return paint(ctx);
  }
  // Safari versions without CanvasRenderingContext2D.filter.
  const surface = createBlankCanvas(Math.ceil(w), Math.ceil(h));
  try {
    const target = surface.getContext('2d');
    paint(target);
    const pixels = target.getImageData(0, 0, surface.width, surface.height);
    filterPixels(pixels.data, layer.filters);
    target.putImageData(pixels, 0, 0);
    if (radius) {
      const result = blurredPixels(surface, radius, createBlankCanvas);
      target.putImageData(new ImageData(result, surface.width, surface.height), 0, 0);
    }
    ctx.drawImage(surface, 0, 0, w, h);
  } finally {
    surface.width = 0;
  }
}
