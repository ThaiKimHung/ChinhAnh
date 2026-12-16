import { DEFAULT_BEAUTY, processImagePipeline } from './imagePipeline.js';

export const PRESET_PREVIEW_SIZE = 160;
export const PRESET_PREVIEW_CACHE_SIZE = 48;

/** Small, alpha-aware source copy; never touches the stage or its GPU buffers. */
export function makePresetPreviewSource(source, maxSize = PRESET_PREVIEW_SIZE) {
  if (!source?.width || !source?.height || !source.data) return null;
  const ratio = Math.min(1, maxSize / Math.max(source.width, source.height));
  const width = Math.max(1, Math.round(source.width * ratio));
  const height = Math.max(1, Math.round(source.height * ratio));
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const target = (y * width + x) * 4;
      let alpha = 0;
      const rgb = [0, 0, 0];
      // Four stratified samples avoid bringing hidden transparent RGB into edges.
      for (const dy of [0.25, 0.75]) {
        for (const dx of [0.25, 0.75]) {
          const sx = Math.min(source.width - 1, Math.floor((x + dx) * source.width / width));
          const sy = Math.min(source.height - 1, Math.floor((y + dy) * source.height / height));
          const index = (sy * source.width + sx) * 4;
          const a = source.data[index + 3];
          alpha += a;
          for (let channel = 0; channel < 3; channel++) rgb[channel] += source.data[index + channel] * a;
        }
      }
      for (let channel = 0; channel < 3; channel++) data[target + channel] = alpha ? rgb[channel] / alpha : 0;
      data[target + 3] = alpha / 4;
    }
  }
  return { data, width, height };
}

export function renderPresetPreview(source, values) {
  return processImagePipeline(new ImageData(source.data, source.width, source.height), values, DEFAULT_BEAUTY);
}

/** Bounded LRU cache, discarded whenever the source revision changes. */
export function cachePresetPreview(cache, key, value, limit = PRESET_PREVIEW_CACHE_SIZE) {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > limit) cache.delete(cache.keys().next().value);
}
