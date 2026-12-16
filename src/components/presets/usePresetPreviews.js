import { useEffect, useRef } from 'react';
import { cachePresetPreview, makePresetPreviewSource, renderPresetPreview } from '../../engine/presetPreview.js';

export function usePresetPreviews(container, source, revision, presets) {
  const cacheRef = useRef({ source: null, revision: null, cache: new Map() });
  useEffect(() => {
    const root = container.current;
    if (!root || !source) return;
    const previous = cacheRef.current;
    if (previous.source !== source || previous.revision !== revision) {
      cacheRef.current = { source, revision, cache: new Map() };
    }
    const cache = cacheRef.current.cache;
    cacheRef.current.thumbnail ??= makePresetPreviewSource(source);
    const thumbnail = cacheRef.current.thumbnail;
    if (!thumbnail) return;
    let disposed = false;
    let worker = null;
    let active = null;
    let paused = false;
    let timer;
    const visible = new Set();
    const failed = new Set();
    cacheRef.current.painted ??= new WeakSet();
    const painted = cacheRef.current.painted;
    const nodes = new Map([...root.querySelectorAll('[data-preset-preview]')].map((node) => [node.dataset.presetPreview, node]));
    const byId = new Map(presets.map((preset) => [preset.id, preset]));
    const draw = (id, pixels) => {
      const node = nodes.get(id);
      if (!node || disposed) return;
      if (painted.has(node)) return;
      node.width = pixels.width;
      node.height = pixels.height;
      node.getContext('2d')?.putImageData(new ImageData(pixels.data, pixels.width, pixels.height), 0, 0);
      painted.add(node);
    };
    const finish = ({ id, result, error }) => {
      if (disposed) return;
      active = null;
      if (error) failed.add(id);
      else {
        cachePresetPreview(cache, id, result);
        if (!paused && visible.has(id)) draw(id, result);
      }
      pump();
    };
    let attempted = false;
    const startWorker = () => {
      attempted = true;
      try {
        worker = new Worker(new URL('../../engine/presetPreview.worker.js', import.meta.url), { type: 'module' });
        worker.onmessage = ({ data }) => finish(data);
        worker.onerror = () => {
          worker?.terminate(); worker = null; active = null; pump();
        };
        worker.postMessage({ type: 'source', source: thumbnail });
      } catch { worker = null; }
    };
    const pump = () => {
      if (disposed || paused || active) return;
      for (const id of visible) {
        // A visible canvas still owns its pixels after LRU eviction. Without
        // IntersectionObserver the visible set can exceed the cache capacity.
        if (painted.has(nodes.get(id))) continue;
        if (cache.has(id)) { draw(id, cache.get(id)); continue; }
        if (failed.has(id) || !byId.has(id)) continue;
        active = id;
        if (!attempted) startWorker();
        if (worker) worker.postMessage({ id, values: byId.get(id).values });
        else timer = setTimeout(() => {
          if (disposed) return;
          if (paused) { active = null; return; }
          try { finish({ id, result: renderPresetPreview(thumbnail, byId.get(id).values) }); }
          catch { finish({ id, error: true }); }
        }, 20);
        return;
      }
    };
    const observer = typeof IntersectionObserver === 'function' ? new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const id = entry.target.dataset.presetPreview;
        if (entry.isIntersecting) visible.add(id);
        else {
          visible.delete(id);
          painted.delete(entry.target);
          // Keep offscreen canvas buffers tiny as well as bounding cached pixels.
          if (entry.target.width !== 1 || entry.target.height !== 1) entry.target.width = entry.target.height = 1;
        }
      }
      pump();
    }, { threshold: 0.01 }) : null;
    for (const [id, node] of nodes) {
      if (!painted.has(node) && (node.width !== 1 || node.height !== 1)) node.width = node.height = 1;
      if (observer) observer.observe(node);
      else visible.add(id);
    }
    const pause = (event) => {
      if (event.target?.matches?.('input[type="range"]')) { paused = true; clearTimeout(resumeTimer); }
    };
    let resumeTimer;
    const resume = () => {
      clearTimeout(resumeTimer);
      resumeTimer = setTimeout(() => { paused = false; pump(); }, 120);
    };
    document.addEventListener('pointerdown', pause, true);
    document.addEventListener('keydown', pause, true);
    document.addEventListener('pointerup', resume, true);
    document.addEventListener('pointercancel', resume, true);
    document.addEventListener('keyup', resume, true);
    window.addEventListener('blur', resume);
    pump();
    return () => {
      disposed = true;
      clearTimeout(timer); clearTimeout(resumeTimer);
      worker?.terminate(); observer?.disconnect();
      document.removeEventListener('pointerdown', pause, true);
      document.removeEventListener('keydown', pause, true);
      document.removeEventListener('pointerup', resume, true);
      document.removeEventListener('pointercancel', resume, true);
      document.removeEventListener('keyup', resume, true);
      window.removeEventListener('blur', resume);
    };
  }, [container, source, revision, presets]);
}
