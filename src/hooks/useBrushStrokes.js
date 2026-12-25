import { useCallback } from 'react';
import { advanceBrushStroke, createBrushStroke, finishBrushStroke } from '../engine/brushStroke';
import { cloneImageData } from '../engine/canvasUtils';
import { retouchFacesSteps } from '../engine/faces';
import { applyAlphaMaskBrushStroke, applySkinBrushStroke } from '../engine/imagePipeline';
import { applyCloneStampStroke, cloneOffset } from '../engine/inpaint';
import { createLiquifySession, liquifyDab } from '../engine/liquify';
import { brushOrigins } from '../engine/originMap';
import { touchCutoutMask } from '../engine/renderComposite';
import { beginLiveStroke, createSkinOverride, endLiveStroke, paintSkinOverride } from '../engine/skinMask';
import { createToneStroke, toneBrushDab } from '../engine/toneBrush';

const RETOUCH_SLICE_MS = 8;
const INTERRUPTIONS = ['pointerdown', 'keydown', 'drop', 'paste', 'blur', 'pagehide'];

/**
 * What painting on the photo does, for every tool with a brush, and the one-tap face shaping that shares the liquify session.
 * The refs stay with the editor, which also resets them when it shows another photo.
 */
export function useBrushStrokes({
  workDataRef, origDataRef, cutoutAlphaRef, skinOverrideRef, originMapRef, liquifySessionRef, pixelEditVersionRef,
  brushStrokeRef, smoothSessionRef, brushEditedRef, cloneOffsetRef, lockRef, facesRef, selectedFaceRef, activeTab, brushTool,
  toneRange, liquifyMode, brushSize, brushStrength, eraseMode, eraseProcessing, subtracting, cloneSource, cloneToneMatch,
  cloneTurn, useMatte, bgMaskBrush, lockMode, ensureReplaceMask, ensureOriginMap, cancelEraseJob, paintEraseMaskSegment,
  finishSubtract, paintLock, finishLock, pushSnapshot, refineSkinMask, invalidateFaces, markDraftDirty, imageJobs,
  setRenderTick, setEditorNotice,
}) {
  /** The liquify displacement session for the current pixels (a new one after any other pixel edit). */
  const ensureLiquifySession = useCallback((workData) => {
    const matte = cutoutAlphaRef.current;
    const skinOverride = skinOverrideRef.current;
    let session = liquifySessionRef.current;
    if (
      !session || session.work !== workData || session.matte !== matte || session.skinOverride !== skinOverride ||
      session.version !== pixelEditVersionRef.current
    ) {
      const replace = ensureReplaceMask();
      const origins = ensureOriginMap();
      session = { work: workData, matte, skinOverride, version: pixelEditVersionRef.current,
        field: createLiquifySession(workData, matte, replace, skinOverride, origins) };
      liquifySessionRef.current = session;
    }
    return session;
  }, [cutoutAlphaRef, ensureOriginMap, ensureReplaceMask, liquifySessionRef, pixelEditVersionRef, skinOverrideRef]);

  /** One-tap eye enlarging / face slimming on the picked person, or on everyone. */
  const handleFaceRetouch = useCallback((kind, amount) => {
    const workData = workDataRef.current;
    const faces = facesRef.current;
    if (!workData || !faces?.length) return;
    cancelEraseJob();
    imageJobs.invalidate();
    const session = ensureLiquifySession(workData);
    const steps = retouchFacesSteps(session.field, workData, session.matte, faces, selectedFaceRef.current, kind, amount, ensureReplaceMask(), session.skinOverride, lockRef.current);
    beginLiveStroke(workData);

    // Worked out in short slices so the page stays responsive. Anything else the
    // user does finishes it first, so no other edit can get in between.
    let timer;
    const work = (budget) => {
      const end = performance.now() + budget;
      do {
        if (!steps.next().done) continue;
        INTERRUPTIONS.forEach((type) => window.removeEventListener(type, finishNow, true));
        endLiveStroke(workData);
        pushSnapshot(true);
        session.version = pixelEditVersionRef.current;
        setRenderTick((t) => t + 1);
        refineSkinMask(workData);
        return;
      } while (performance.now() < end);
      timer = setTimeout(() => work(RETOUCH_SLICE_MS), 0);
    };
    function finishNow() {
      clearTimeout(timer);
      work(Infinity);
    }
    INTERRUPTIONS.forEach((type) => window.addEventListener(type, finishNow, true));
    work(RETOUCH_SLICE_MS);
  }, [cancelEraseJob, ensureLiquifySession, ensureReplaceMask, facesRef, imageJobs, lockRef, pixelEditVersionRef, pushSnapshot, refineSkinMask, selectedFaceRef, setRenderTick, workDataRef]);

  const applyBrushDab = useCallback((fromX, fromY, x, y) => {
    const workData = workDataRef.current;
    if (!workData) return false;
    const stroke = brushStrokeRef.current;
    const strength = brushStrength / 100 * stroke.pressure;
    if (activeTab === 'portrait' && (brushTool === 'dodge' || brushTool === 'burn')) {
      stroke.tone ??= createToneStroke(workData);
      toneBrushDab(workData, stroke.tone, fromX, fromY, x, y, brushSize, strength, brushTool, toneRange);
    } else if (activeTab === 'portrait' && (brushTool === 'skin-add' || brushTool === 'skin-remove')) {
      if (!skinOverrideRef.current) skinOverrideRef.current = createSkinOverride(workData.width, workData.height);
      paintSkinOverride(skinOverrideRef.current, x, y, brushSize, strength, brushTool === 'skin-add' ? 'add' : 'remove');
    } else if (activeTab === 'portrait' && brushTool !== 'none') {
      let base = null;
      if (brushTool === 'smooth') {
        let session = smoothSessionRef.current;
        if (!session || session.work !== workData || session.version !== pixelEditVersionRef.current) {
          session = { work: workData, version: pixelEditVersionRef.current, base: cloneImageData(workData) };
          smoothSessionRef.current = session;
        }
        base = session.base;
      }
      const origins = brushTool === 'heal' ? ensureOriginMap() : brushTool === 'restore' ? originMapRef.current : null;
      applySkinBrushStroke(workData, origDataRef.current, x, y, brushSize, strength, brushTool, base, ensureReplaceMask());
      if (origins) brushOrigins(origins, workData.width, workData.height, x, y, brushSize, strength, brushTool);
    } else if (activeTab === 'liquify') {
      if (liquifyMode === 'push' && fromX === x && fromY === y) return false;
      const session = ensureLiquifySession(workData);
      liquifyDab(session.field, workData, fromX, fromY, x, y, brushSize, strength, liquifyMode, session.matte, null, ensureReplaceMask(), session.skinOverride, lockRef.current);
    } else if (activeTab === 'erase' && eraseMode === 'clone' && cloneOffsetRef.current) {
      const { dx, dy, turn } = cloneOffset(cloneOffsetRef.current.source, cloneOffsetRef.current.start, x, y, cloneTurn);
      const origins = ensureOriginMap();
      applyCloneStampStroke(workData, x, y, dx, dy, brushSize, strength, cloneToneMatch, useMatte ? cutoutAlphaRef.current : null, ensureReplaceMask(), origins, turn);
    } else if (activeTab === 'background' && bgMaskBrush !== 'none' && cutoutAlphaRef.current) {
      const { width, height } = workData;
      applyAlphaMaskBrushStroke(cutoutAlphaRef.current, width, height, x, y, brushSize, strength, bgMaskBrush, workData);
      touchCutoutMask(cutoutAlphaRef.current);
      liquifySessionRef.current = null;
    } else {
      return false;
    }
    return true;
  }, [activeTab, bgMaskBrush, brushSize, brushStrength, brushStrokeRef, brushTool, cloneOffsetRef, cloneToneMatch, cloneTurn, cutoutAlphaRef, ensureLiquifySession, ensureOriginMap, ensureReplaceMask, eraseMode, liquifyMode, liquifySessionRef, lockRef, origDataRef, originMapRef, pixelEditVersionRef, skinOverrideRef, smoothSessionRef, toneRange, useMatte, workDataRef]);

  const updateBrushPreview = useCallback(() => {
    brushEditedRef.current = true;
    imageJobs.invalidate();
    markDraftDirty();
    setRenderTick((t) => t + 1);
  }, [brushEditedRef, imageJobs, markDraftDirty, setRenderTick]);

  const handleStrokeStart = useCallback((x, y, pressure = 1) => {
    if (!workDataRef.current) return;
    const magicErase = activeTab === 'erase' && eraseMode === 'magic';
    // What is painted now would be wiped when the running job ends.
    if (magicErase && eraseProcessing) return;
    if (activeTab === 'erase' && eraseMode === 'clone' && !cloneSource) {
      setEditorNotice('Hãy chọn điểm mẫu trên ảnh trước khi nhân bản.');
      return;
    }
    cancelEraseJob();
    brushEditedRef.current = false;
    brushStrokeRef.current = { ...createBrushStroke(x, y, brushSize), pressure };
    if (activeTab === 'liquify' && lockMode) {
      brushStrokeRef.current.lock = lockMode;
      paintLock(x, y, x, y, brushSize, lockMode);
      return;
    }
    beginLiveStroke(workDataRef.current);
    if (magicErase) {
      paintEraseMaskSegment(x, y, x, y, subtracting);
      return;
    }
    cloneOffsetRef.current = cloneSource ? { source: cloneSource, start: { x, y } } : null;
    if (applyBrushDab(x, y, x, y)) updateBrushPreview();
  }, [activeTab, applyBrushDab, brushEditedRef, brushSize, brushStrokeRef, cancelEraseJob, cloneOffsetRef, cloneSource, eraseMode, eraseProcessing, lockMode, paintEraseMaskSegment, paintLock, setEditorNotice, subtracting, updateBrushPreview, workDataRef]);

  const handleStrokeMove = useCallback((x0, y0, x1, y1, pressure = 1) => {
    const stroke = brushStrokeRef.current;
    if (!stroke || !workDataRef.current) return;
    stroke.pressure = pressure;
    if (stroke.lock) {
      paintLock(x0, y0, x1, y1, brushSize, stroke.lock);
      return;
    }
    if (activeTab === 'erase' && eraseMode === 'magic') {
      paintEraseMaskSegment(x0, y0, x1, y1, subtracting);
      return;
    }
    let applied = false;
    advanceBrushStroke(stroke, x1, y1, (...dab) => {
      applied = applyBrushDab(...dab) || applied;
    });
    if (applied) updateBrushPreview();
  }, [activeTab, applyBrushDab, brushSize, brushStrokeRef, eraseMode, paintEraseMaskSegment, paintLock, subtracting, updateBrushPreview, workDataRef]);

  const handleStrokeEnd = useCallback(() => {
    if (brushStrokeRef.current?.lock) {
      if (brushStrokeRef.current.lock === 'erase') finishLock();
      brushStrokeRef.current = null;
      return;
    }
    if (activeTab === 'erase' && eraseMode === 'magic' && subtracting) finishSubtract();
    if (activeTab === 'liquify' && liquifyMode === 'push') {
      finishBrushStroke(brushStrokeRef.current, (...dab) => {
        if (applyBrushDab(...dab)) updateBrushPreview();
      });
    }
    brushStrokeRef.current = null;
    cloneOffsetRef.current = null;
    if (workDataRef.current) endLiveStroke(workDataRef.current);
    if (brushEditedRef.current && workDataRef.current) {
      setRenderTick((t) => t + 1);
      if (activeTab === 'erase' && eraseMode === 'clone') invalidateFaces();
      pushSnapshot(true);
      refineSkinMask(workDataRef.current);
      // The liquify session stays valid across its own strokes.
      if (liquifySessionRef.current && activeTab === 'liquify') liquifySessionRef.current.version = pixelEditVersionRef.current;
      if (smoothSessionRef.current && activeTab === 'portrait' && brushTool === 'smooth') {
        smoothSessionRef.current.version = pixelEditVersionRef.current;
      }
    }
    brushEditedRef.current = false;
  }, [activeTab, applyBrushDab, brushEditedRef, brushStrokeRef, brushTool, cloneOffsetRef, eraseMode, finishLock, finishSubtract, invalidateFaces, liquifyMode, liquifySessionRef, pixelEditVersionRef, pushSnapshot, refineSkinMask, setRenderTick, smoothSessionRef, subtracting, updateBrushPreview, workDataRef]);

  return { handleFaceRetouch, handleStrokeStart, handleStrokeMove, handleStrokeEnd };
}
