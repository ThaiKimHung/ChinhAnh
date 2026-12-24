import { invalidateSkinMask } from './skinMask.js';
import { smoothstep } from './exportDetail.js';

/** How much of a tonal range a pixel of luminance `l` (0..1) belongs to. Steeper ramps would swap neighbouring tones. */
export const TONE_RANGES = {
  shadows: l => 1 - smoothstep(0.15, 0.6, l),
  midtones: l => 4 * l * (1 - l),
  highlights: l => smoothstep(0.3, 1, l),
};

/** Dodging and burning within one stroke start from these pixels, so that going over a spot again adds nothing. */
export function createToneStroke({ data, width, height }) {
  return { base: data.slice(), coverage: new Uint8Array(width * height) };
}

/**
 * Lightens (`mode` 'dodge') or darkens ('burn') along the segment from (x0, y0) to (x1, y1).
 * Each pixel is scaled as a whole, which keeps its hue, and never beyond white.
 */
export function toneBrushDab(imageData, stroke, x0, y0, x1, y1, radius, strength, mode, range) {
  const { data, width, height } = imageData;
  const { base, coverage } = stroke;
  const r = Math.max(4, Math.round(radius)), r2 = r * r;
  const minX = Math.max(0, Math.floor(Math.min(x0, x1) - r)), maxX = Math.min(width - 1, Math.ceil(Math.max(x0, x1) + r));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1) - r)), maxY = Math.min(height - 1, Math.ceil(Math.max(y0, y1) + r));
  if (minX > maxX || minY > maxY) return;
  const dx = x1 - x0, dy = y1 - y0, length2 = dx * dx + dy * dy;
  const share = TONE_RANGES[range];
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const t = length2 && Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / length2));
      const d2 = (x - x0 - t * dx) ** 2 + (y - y0 - t * dy) ** 2;
      if (d2 >= r2) continue;
      const p = y * width + x, i = p * 4;
      const cover = Math.round((1 - d2 / r2) * Math.min(1, strength) * 255);
      if (cover <= coverage[p] || !base[i + 3]) continue;
      coverage[p] = cover;
      const red = base[i], green = base[i + 1], blue = base[i + 2];
      const amount = cover / 255 * share((0.299 * red + 0.587 * green + 0.114 * blue) / 255);
      const scale = mode === 'dodge' ? 1 + amount * (1 - Math.max(red, green, blue) / 255) : 1 - amount * 0.45;
      data[i] = red * scale;
      data[i + 1] = green * scale;
      data[i + 2] = blue * scale;
    }
  }
  invalidateSkinMask(imageData, { x0: minX, y0: minY, x1: maxX, y1: maxY });
}
