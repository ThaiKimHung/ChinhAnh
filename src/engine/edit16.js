import { hasBeautyEffect } from './beautyWeights.js';
import { pixelsFor, projectDepth, sampleDepth } from './depth.js';
import { cropBounds, getTransformedSize } from './exportImage.js';
import { DEFAULT_ADJUSTMENTS, processImage16 } from './imagePipeline.js';

function transform(image, operation) {
  const { width, height } = image;
  if (operation.type === 'flip') {
    return sampleDepth(image, width, height, operation.direction === 'h', operation.direction !== 'h');
  }
  if (operation.type === 'crop') {
    const crop = cropBounds(image, operation.rect);
    const data = new Uint16Array(4 * crop.width * crop.height);
    for (let y = 0; y < crop.height; y++) {
      const i = ((y + crop.y) * width + crop.x) * 4;
      data.set(image.data.subarray(i, i + crop.width * 4), y * crop.width * 4);
    }
    return { ...image, width: crop.width, height: crop.height, data };
  }
  const { width: rw, height: rh } = getTransformedSize(image, [operation]);
  const radians = (operation.type === 'rotate' ? operation.degrees : operation.angle) * Math.PI / 180;
  return projectDepth(image, { rw, rh, w: width, h: height, left: 0, top: 0,
    x: rw / 2, y: rh / 2, c: Math.cos(radians), s: Math.sin(radians) });
}

// The interactive brushes still record their resulting pixels at display
// precision. Use the rendered edit only where a stroke changed the original.
function applyRetouch(image, rendered, { workData, origData }) {
  const { width, height } = image;
  if (!origData || origData.data.length !== workData.data.length) return pixelsFor(rendered, 16, 'srgb');
  const data = image.data.slice();
  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) * workData.height / height - 0.5;
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) * workData.width / width - 0.5;
      let changed = false;
      for (let sy = Math.max(0, Math.floor(v)); !changed && sy <= Math.min(workData.height - 1, Math.ceil(v)); sy++) {
        for (let sx = Math.max(0, Math.floor(u)); sx <= Math.min(workData.width - 1, Math.ceil(u)); sx++) {
          const i = (sy * workData.width + sx) * 4;
          for (let c = 0; c < 4; c++) if (origData.data[i + c] !== workData.data[i + c]) changed = true;
        }
      }
      if (!changed) continue;
      const i = (y * width + x) * 4;
      for (let c = 0; c < 4; c++) data[i + c] = rendered.data[i + c] * 257;
    }
  }
  return { ...image, data };
}

export function preparePhoto16(colorInfo, photo, bits = colorInfo?.bits ?? 8) {
  const { workData, adjustments = DEFAULT_ADJUSTMENTS, beauty = {}, geometry = [],
    skinOverride, faces, cutoutAlpha, bgState, retouch } = photo;
  const tone = hasBeautyEffect(beauty) || JSON.stringify(adjustments) !== JSON.stringify(DEFAULT_ADJUSTMENTS);
  const cutout = cutoutAlpha && bgState?.mode !== 'original';
  if (!tone && !geometry.length && !retouch && !cutout) return { colorInfo };
  const source = colorInfo?.base;
  if (cutout || (bits !== 16 && !(source?.data instanceof Uint16Array))) {
    return { colorInfo: colorInfo && { ...colorInfo, base: undefined },
      warning: cutout && bits === 16 ? 'Phần tách và thay nền được dựng ở 8 bit.' : undefined };
  }
  const { width, height } = workData;
  let base = source ? geometry.reduce(transform, { ...source, ...pixelsFor(source, 16, source.colorSpace ?? 'srgb') }) :
    pixelsFor(workData, 16, 'srgb');
  base = sampleDepth(base, width, height);
  if (tone || retouch) {
    base = pixelsFor(base, 16, 'srgb');
    if (retouch && source) base = applyRetouch(base, workData, retouch);
    if (tone) base = processImage16(base, adjustments, beauty, skinOverride, faces);
  }
  return { colorInfo: { ...colorInfo, base },
    warning: retouch && source && bits === 16 ? 'Vùng chỉnh trực tiếp bằng cọ hoặc nắn ảnh dùng mẫu 8 bit.' : undefined };
}
