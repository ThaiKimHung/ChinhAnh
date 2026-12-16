import { useCallback, useEffect, useRef, useState } from 'react';
import { createBlankCanvas } from '../engine/canvasUtils';
import { createLiquifyLock, paintLiquifyLock } from '../engine/liquifyLock';

function hasCoverage(bytes) {
  for (let i = 0; i < bytes.length; i++) if (bytes[i]) return true;
  return false;
}

// Only the single-channel mask is stored with a photo. The rose overlay is
// rebuilt for the active photo and only touched brush tiles change on a drag.
function draw(mask, canvas, x, y, w, h) {
  if (w <= 0 || h <= 0) return;
  const ctx = canvas.getContext('2d');
  const tile = ctx.createImageData(w, h);
  const rgba = tile.data;
  for (let row = y, i = 0; row < y + h; row++) {
    let p = row * canvas.width + x;
    for (let col = 0; col < w; col++, p++, i += 4) {
      rgba[i] = 255;
      rgba[i + 1] = 45;
      rgba[i + 2] = 85;
      rgba[i + 3] = mask[p];
    }
  }
  ctx.putImageData(tile, x, y);
}

export function useLiquifyLock(workDataRef, markDirty) {
  const mask = useRef(null);
  const overlay = useRef(null);
  const frame = useRef(null);
  const dirty = useRef(null);
  const [mode, setMode] = useState(null);
  const [canvas, setCanvas] = useState(null);
  const [version, setVersion] = useState({ sequence: 0, box: null });
  const refresh = useCallback((left, top, right, bottom) => {
    const rect = dirty.current;
    if (rect) {
      rect.left = Math.min(left, rect.left);
      rect.top = Math.min(top, rect.top);
      rect.right = Math.max(right, rect.right);
      rect.bottom = Math.max(bottom, rect.bottom);
      return;
    }
    dirty.current = { left, top, right, bottom };
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      const box = dirty.current;
      dirty.current = null;
      draw(mask.current, overlay.current, box.left, box.top, box.right - box.left, box.bottom - box.top);
      setVersion(v => ({ sequence: v.sequence + 1, box }));
    });
  }, []);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const restore = useCallback((bytes = null) => {
    cancelAnimationFrame(frame.current);
    dirty.current = null;
    frame.current = null;
    const source = workDataRef.current;
    const valid = bytes && source && bytes.length === source.width * source.height && hasCoverage(bytes);
    mask.current = valid ? bytes.slice() : null;
    overlay.current = valid ? createBlankCanvas(source.width, source.height) : null;
    if (valid) draw(bytes, overlay.current, 0, 0, source.width, source.height);
    setCanvas(overlay.current);
    setMode(null);
    setVersion(v => ({ sequence: v.sequence + 1, box: null }));
  }, [workDataRef]);

  const paint = useCallback((x0, y0, x1, y1, radius, action) => {
    const { width, height } = workDataRef.current;
    if (Math.max(x0, x1) + radius < 0 || Math.min(x0, x1) - radius >= width ||
        Math.max(y0, y1) + radius < 0 || Math.min(y0, y1) - radius >= height) return;
    if (!mask.current) {
      if (action !== 'paint') return;
      mask.current = createLiquifyLock(width, height);
      overlay.current = createBlankCanvas(width, height);
      setCanvas(overlay.current);
    }
    const distance = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.max(1, Math.ceil(distance / Math.max(1, radius * 0.32)));
    let changed = false;
    for (let s = 1; s <= steps; s++) {
      const x = x0 + (x1 - x0) * s / steps;
      const y = y0 + (y1 - y0) * s / steps;
      if (paintLiquifyLock(mask.current, width, height, x, y, radius, action)) changed = true;
    }
    if (!changed) return;
    const left = Math.max(0, Math.floor(Math.min(x0, x1) - radius));
    const top = Math.max(0, Math.floor(Math.min(y0, y1) - radius));
    const right = Math.min(width, Math.ceil(Math.max(x0, x1) + radius + 1));
    const bottom = Math.min(height, Math.ceil(Math.max(y0, y1) + radius + 1));
    markDirty();
    refresh(left, top, right, bottom);
  }, [workDataRef, markDirty, refresh]);

  const finish = useCallback(() => {
    if (mask.current && !hasCoverage(mask.current)) restore();
  }, [restore]);

  return { mask, canvas, mode, setMode, version, restore, paint, finish };
}
