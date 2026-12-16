/** Full-resolution destination mask: 0 is free, 255 is frozen. */
export function createLiquifyLock(width, height) {
  return new Uint8Array(width * height);
}

/**
 * Paints one bounded dab without allocating an image-sized temporary. The inner
 * 70% is solid and the remaining edge uses smoothstep feathering. Max/min
 * compositing keeps repeated pointer events from hardening the feather.
 * Returns whether any mask byte changed; coordinates and radius are image pixels.
 */
export function paintLiquifyLock(mask, width, height, x, y, radius, mode = 'paint', strength = 1) {
  if (mask?.length !== width * height || !Number.isFinite(x) || !Number.isFinite(y) ||
      !Number.isFinite(radius) || radius <= 0 || !Number.isFinite(strength) ||
      (mode !== 'paint' && mode !== 'erase')) return false;
  const amount = Math.max(0, Math.min(1, strength));
  if (!amount) return false;
  const minX = Math.max(0, Math.ceil(x - radius)), maxX = Math.min(width - 1, Math.floor(x + radius));
  const minY = Math.max(0, Math.ceil(y - radius)), maxY = Math.min(height - 1, Math.floor(y + radius));
  const radius2 = radius * radius;
  const core2 = radius2 * 0.49;
  const solid = Math.round(255 * amount);
  let changed = false;
  for (let py = minY; py <= maxY; py++) {
    const dy2 = (py - y) ** 2;
    for (let px = minX; px <= maxX; px++) {
      const distance2 = (px - x) ** 2 + dy2;
      if (distance2 >= radius2) continue;
      let coverage = solid;
      if (distance2 > core2) {
        const edge = (1 - Math.sqrt(distance2) / radius) / 0.3;
        coverage = Math.round(255 * amount * edge * edge * (3 - 2 * edge));
      }
      const p = py * width + px;
      const next = mode === 'erase' ? Math.min(mask[p], 255 - coverage) : Math.max(mask[p], coverage);
      if (next !== mask[p]) {
        mask[p] = next;
        changed = true;
      }
    }
  }
  return changed;
}
