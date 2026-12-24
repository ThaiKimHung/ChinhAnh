import { useCallback, useEffect, useRef, useState } from 'react';
import { createBlankCanvas } from '../engine/canvasUtils';
import { transformImageCanvas } from '../engine/exportImage';
import { growSelection, mergeEraseSelection } from '../engine/eraseSelection';
import { dilateMask } from '../engine/inpaint';
import { eraseWithAi } from '../engine/eraseAiJob';
import { inpaintInWorker } from '../engine/inpaintJob';

/**
 * Magic-eraser mask (what the user painted red) and the inpainting job that
 * fills it. The mask is a byte per pixel plus a canvas used for the overlay.
 * With `useAi` the AI model fills it, or the usual way if that fails.
 *
 * `onInpainted(imageData, mask, sources)` receives the filled pixels and, if `traced`, where they were copied from; `onNotice(text)` shows
 * messages to the user.
 */
export function useEraseMask({ brushSize, useAi, traced, workDataRef, imageJobs, markDraftDirty, onInpainted, onNotice }) {
  const maskRef = useRef(null);
  const maskCanvasRef = useRef(null);
  const [maskCanvas, setMaskCanvas] = useState(null);
  const [version, setVersion] = useState(0);
  const [hasMask, setHasMask] = useState(false);
  const [processing, setProcessing] = useState(false);
  const jobRef = useRef(null);

  const cancelJob = useCallback(() => {
    if (!jobRef.current) return;
    const { controller } = jobRef.current;
    jobRef.current = null;
    controller.abort();
    setProcessing(false);
  }, []);

  useEffect(() => () => jobRef.current?.controller.abort(), []);

  // Turned off while its model is still downloading: go on the usual way.
  useEffect(() => {
    if (!useAi) jobRef.current?.ai.abort();
  }, [useAi]);

  const bump = () => setVersion((v) => v + 1);

  /** Replaces the mask with an empty one of the given size. */
  const reset = useCallback((width, height) => {
    const mc = createBlankCanvas(width, height);
    maskCanvasRef.current = mc;
    setMaskCanvas(mc);
    maskRef.current = new Uint8Array(width * height);
    setHasMask(false);
    bump();
  }, []);

  /** Moves what was painted along with a crop, rotation or flip of the photo. */
  const transform = useCallback((operation, width, height) => {
    const old = maskCanvasRef.current;
    if (!hasMask || !old) {
      reset(width, height);
      return;
    }
    const mc = transformImageCanvas(old, operation);
    const { data } = mc.getContext('2d').getImageData(0, 0, width, height);
    const mask = new Uint8Array(width * height);
    for (let p = 0, i = 3; p < mask.length; p++, i += 4) mask[p] = data[i] > 127 ? 1 : 0;
    maskCanvasRef.current = mc;
    maskRef.current = mask;
    setMaskCanvas(mc);
    setHasMask(mask.includes(1));
    bump();
  }, [hasMask, reset]);

  /** Forgets the mask (no photo open). */
  const drop = useCallback(() => {
    maskRef.current = null;
    maskCanvasRef.current = null;
    setMaskCanvas(null);
    setHasMask(false);
  }, []);

  /** Session fields for the photo switcher and drafts. */
  const capture = useCallback(
    () => ({ eraseMask: maskRef.current, eraseMaskCanvas: maskCanvasRef.current, hasEraseMask: hasMask }),
    [hasMask]
  );

  /** Restores what `capture` returned for a width × height photo. */
  const restore = useCallback((saved, width, height) => {
    maskRef.current = saved.eraseMask ? new Uint8Array(saved.eraseMask) : new Uint8Array(width * height);
    const mc = createBlankCanvas(width, height);
    if (saved.eraseMaskCanvas) mc.getContext('2d').drawImage(saved.eraseMaskCanvas, 0, 0);
    maskCanvasRef.current = mc;
    setMaskCanvas(mc);
    setHasMask(saved.hasEraseMask);
    bump();
  }, []);

  const paintSegment = useCallback(
    (x0, y0, x1, y1, subtract = false) => {
      const mask = maskRef.current;
      const mc = maskCanvasRef.current;
      if (!mask || !mc) return;
      markDraftDirty();
      const w = mc.width;
      const h = mc.height;
      const ctx = mc.getContext('2d');
      ctx.save();
      ctx.globalCompositeOperation = subtract ? 'destination-out' : 'source-over';
      ctx.strokeStyle = '#ef4444';
      ctx.fillStyle = '#ef4444';
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.lineWidth = brushSize * 2;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x1, y1, brushSize, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / Math.max(2, brushSize * 0.35)));
      const r = brushSize;
      const r2 = r * r;
      for (let s = 0; s <= steps; s++) {
        const cx = x0 + ((x1 - x0) * s) / steps;
        const cy = y0 + ((y1 - y0) * s) / steps;
        const minX = Math.max(0, Math.floor(cx - r));
        const maxX = Math.min(w - 1, Math.ceil(cx + r));
        const minY = Math.max(0, Math.floor(cy - r));
        const maxY = Math.min(h - 1, Math.ceil(cy + r));
        for (let y = minY; y <= maxY; y++) {
          for (let x = minX; x <= maxX; x++) {
            if ((x - cx) * (x - cx) + (y - cy) * (y - cy) <= r2) mask[y * w + x] = subtract ? 0 : 1;
          }
        }
      }
      if (!subtract) setHasMask(true);
      bump();
    },
    [brushSize, markDraftDirty]
  );

  const finishSubtract = useCallback(() => setHasMask(!!maskRef.current?.includes(1)), []);

  // Never replace a hand-painted selection when a point query fails.
  const mergeSelection = useCallback(selection => {
    const canvas = maskCanvasRef.current;
    if (!canvas || selection?.length !== canvas.width * canvas.height) return false;
    if (!mergeEraseSelection(canvas, maskRef.current, growSelection(selection, canvas.width, canvas.height))) return false;
    setHasMask(true);
    markDraftDirty();
    bump();
    return true;
  }, [markDraftDirty]);

  const clear = useCallback(() => {
    markDraftDirty();
    maskRef.current?.fill(0);
    const mc = maskCanvasRef.current;
    if (mc) mc.getContext('2d').clearRect(0, 0, mc.width, mc.height);
    setHasMask(false);
    bump();
  }, [markDraftDirty]);

  /** Fills the painted area (in a worker). */
  const apply = useCallback(async () => {
    const source = workDataRef.current;
    const mask = maskRef.current;
    if (!source || !mask || jobRef.current) return;
    const job = { token: imageJobs.start(), controller: new AbortController(), ai: new AbortController() };
    jobRef.current = job;
    setProcessing(true);
    onNotice('');
    try {
      const grow = Math.max(1, Math.round(Math.min(source.width, source.height) / 700));
      const region = dilateMask(mask, source.width, source.height, grow);
      const { signal } = job.controller;
      let pixels = null, sources = null;
      if (useAi && region.includes(0)) {
        pixels = await eraseWithAi(source, region, AbortSignal.any([signal, job.ai.signal])).catch(() => null);
      }
      signal.throwIfAborted();
      if (!pixels) ({ pixels, sources } = await inpaintInWorker(source, region, signal, traced) ?? {});
      if (jobRef.current !== job || !imageJobs.isCurrent(job.token)) return;
      if (!pixels) {
        onNotice('Chưa đủ vùng nền để lấp chỗ đã tô. Hãy chừa nền xung quanh và thử vùng nhỏ hơn.');
        return;
      }
      onInpainted(new ImageData(pixels, source.width, source.height), region, sources);
      clear();
    } catch {
      if (jobRef.current === job && imageJobs.isCurrent(job.token) && !job.controller.signal.aborted) {
        onNotice('Không thể xử lý vùng đã tô. Hãy thử với vùng nhỏ hơn.');
      }
    } finally {
      if (jobRef.current === job) {
        jobRef.current = null;
        setProcessing(false);
      }
    }
  }, [clear, imageJobs, onInpainted, onNotice, traced, useAi, workDataRef]);

  return { maskCanvas, version, hasMask, processing, cancelJob, reset, transform, drop, capture, restore, paintSegment, finishSubtract, mergeSelection, clear, apply };
}
