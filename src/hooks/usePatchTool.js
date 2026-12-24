import { useCallback, useEffect, useMemo, useState } from 'react';
import { cloneImageData } from '../engine/canvasUtils';
import { pastePatch } from '../engine/patch';
import { isInKeyboardFocusedButton } from './clickedButton';

const NO_OFFSET = { dx: 0, dy: 0 };

/**
 * Cut & paste ("Cắt dán che"): a rectangle selection that is dragged onto the
 * spot to cover. A selection only belongs to the photo, size and tool it was
 * made with, so `key` (null while the tool is off) scopes it.
 *
 * `onPasted()` runs after pixels in `workDataRef` changed; `beforePaste()` first.
 */
export function usePatchTool({
  key, workDataRef, keyboardEnabled, beforePaste, onPasted, previewBase, renderPreview, matteRef, useMatte, ensureReplaceMask, ensureOriginMap,
}) {
  const [selection, setSelection] = useState(null); // { key, rect, offset, flip }
  const [feather, setFeather] = useState(16);
  const [toneMatch, setToneMatch] = useState(true);
  const [draggingKey, setDraggingKey] = useState(null);
  const [previewResult, setPreviewResult] = useState(null);

  const live = key && selection?.key === key ? selection : null;
  const rect = live?.rect ?? null;
  const offset = live?.offset ?? NO_OFFSET;
  const flip = live?.flip ?? false;

  const cancel = useCallback(() => {
    setSelection(null);
    setDraggingKey(null);
  }, []);
  const setDragging = (value) => setDraggingKey(value ? key : null);
  const setFlip = (update) =>
    setSelection((p) => (p ? { ...p, flip: typeof update === 'function' ? update(p.flip) : update } : p));
  /** From the canvas: a new rectangle / offset, or null to clear. */
  const change = (nextRect, nextOffset) =>
    setSelection(nextRect ? { key, rect: nextRect, offset: nextOffset, flip } : null);

  const previewRequest = useMemo(() => {
    if (!renderPreview || !previewBase || !rect || key === draggingKey || (!offset.dx && !offset.dy)) return null;
    return { rect, offset, options: { feather, toneMatch, flip }, useMatte };
  }, [draggingKey, feather, flip, key, offset, previewBase, rect, renderPreview, toneMatch, useMatte]);

  useEffect(() => {
    if (!previewRequest) return;
    const { rect, offset, options } = previewRequest;
    let canvas = null;
    // While the rectangle is moving only draw its outline. Re-run the editor
    // pipeline once the user has placed it or paused at a slider value.
    const timer = setTimeout(() => {
      const working = workDataRef.current;
      if (!working || working.width !== previewBase.width || working.height !== previewBase.height) return;
      let failed = false;
      try {
        const tmp = cloneImageData(working);
        const matte = useMatte && matteRef.current ? matteRef.current.slice() : null;
        if (pastePatch(tmp, rect, offset.dx, offset.dy, { ...options, matte })) canvas = renderPreview(tmp, matte);
      } catch {
        failed = true;
      }
      setPreviewResult({ request: previewRequest, canvas, failed });
    }, 80);
    return () => {
      clearTimeout(timer);
      // Preview canvases are only used by this request and never by export.
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    };
  }, [previewBase, previewRequest, renderPreview, workDataRef, matteRef, useMatte]);

  const preview = previewResult?.request === previewRequest ? previewResult : null;
  const apply = useCallback(() => {
    const workData = workDataRef.current;
    if (!workData || !rect || (offset.dx === 0 && offset.dy === 0)) return;
    beforePaste();
    const changed = pastePatch(workData, rect, offset.dx, offset.dy, { feather, toneMatch, flip, matte: useMatte ? matteRef.current : null, replaceMask: ensureReplaceMask?.(), originMap: ensureOriginMap?.() });
    cancel();
    if (changed) onPasted();
  }, [beforePaste, cancel, feather, flip, offset, onPasted, rect, toneMatch, workDataRef, matteRef, useMatte, ensureReplaceMask, ensureOriginMap]);

  // Enter pastes, Escape drops the selection.
  useEffect(() => {
    if (!keyboardEnabled || !rect) return;
    const onKey = (e) => {
      const target = e.target instanceof Element ? e.target : document.body;
      if (target.closest('textarea, select, dialog[open]') || target.closest('input')?.type === 'text') return;
      if (e.key === 'Enter') {
        if (isInKeyboardFocusedButton(target)) return;
        e.preventDefault();
        apply();
      } else if (e.key === 'Escape') {
        cancel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [apply, cancel, keyboardEnabled, rect]);

  return {
    rect, offset, flip, setFlip, feather, setFeather, toneMatch, setToneMatch, change, apply, cancel, setDragging,
    previewCanvas: preview?.canvas ?? null,
    previewPending: Boolean(previewRequest && !preview),
    previewFailed: preview?.failed ?? false,
  };
}
