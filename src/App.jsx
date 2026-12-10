import React, { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import TopBar from './components/TopBar';
import LeftNav from './components/LeftNav';
import RightPanel from './components/RightPanel';
import CanvasStage from './components/CanvasStage';
import ExportModal from './components/ExportModal';
import Filmstrip from './components/Filmstrip';
import samplePortraitUrl from './assets/studio-portrait-sample.jpg';
import { createImageJobGuard } from './engine/imageJobs';
import { advanceBrushStroke, createBrushStroke, finishBrushStroke } from './engine/brushStroke';
import { applyStyleToSession, HISTORY_MAX_ENTRIES, sameSettings } from './engine/history';
import {
  createZip,
  downloadBlob,
  encodeCanvas,
  extensionForFormat,
  getTransformedSize,
  isSupportedCanvasSize,
  legacyReplaceMask,
  sanitizeExportName,
  transformImageCanvas,
  uniqueExportName,
} from './engine/exportImage';
import {
  DEFAULT_ADJUSTMENTS,
  DEFAULT_BEAUTY,
  DEFAULT_BG_STATE,
  DEFAULT_TEXT,
  DEFAULT_LOGO,
  DEFAULT_FRAME,
  applySkinBrushStroke,
  applyAlphaMaskBrushStroke,
  computeAutoEnhance,
  computeHistogram,
} from './engine/imagePipeline';
import { applyCloneStampStroke } from './engine/inpaint';
import {
  beginLiveStroke,
  cloneSkinOverride,
  copySkinMask,
  createSkinOverride,
  endLiveStroke,
  getEffectiveSkinMask,
  paintSkinOverride,
  prepareSkinMask,
  rebuildSkinMask,
  settleSkinMask,
} from './engine/skinMask';
import { generateIdSheet, withPrintDpi } from './engine/idPhoto';
import { createLiquifySession, liquifyDab } from './engine/liquify';
import { biggestFace, detectFaces, reconcileFaceEdits, resolveFaceSession, retouchFacesSteps, transformFaceEdits } from './engine/faces';
import { hasBeautyEffect, sharedBeauty } from './engine/beautyWeights';
import { IMAGE_FILE_ACCEPT, isHeicFile, isImageFile, toEditableImageFile } from './engine/imageFiles';
import {
  cloneImageData,
  imageDataToCanvas,
  imageSizeOf,
  rasterize,
  readImage,
  resetFrameScroll,
  skinRegionOverlay,
  transformAlphaMask,
  transformSkinOverride,
  workingSizeOf,
} from './engine/canvasUtils';
import { warmUpGpu } from './engine/gpuPipeline';
import { prepareCutout, renderCompositeCanvas, renderForExport, touchCutoutMask } from './engine/renderComposite';
import { useEditorHistory } from './hooks/useEditorHistory';
import { useCustomPresets } from './hooks/useCustomPresets';
import { useEditorShortcuts } from './hooks/useEditorShortcuts';
import { useViewportZoom } from './hooks/useViewportZoom';
import { useFaceDetection } from './hooks/useFaceDetection';
import { useEraseMask } from './hooks/useEraseMask';
import { usePatchTool } from './hooks/usePatchTool';
import { useBackgroundRemoval } from './hooks/useBackgroundRemoval';
import {
  DRAFT_MESSAGES,
  DRAFT_WARNING_STATES,
  useDraftAutosave,
  useDraftRestore,
  useDraftState,
} from './hooks/useDraftPersistence';

const SETTLE_MS = 180; // quiet time before a previewed cutout is rendered exactly
const HISTOGRAM_MS = 150; // the histogram is only for looking at: no need to keep up with every frame
const RETOUCH_SLICE_MS = 8;
const INTERRUPTIONS = ['pointerdown', 'keydown', 'drop', 'paste', 'pagehide'];
const SETTINGS = ['adjustments', 'beauty', 'bgState', 'textConfig', 'frameConfig', 'logoConfig'];

function queuedStyles(value) {
  if (Array.isArray(value)) return value;
  return value ? [value] : [];
}

async function sessionWithFaceAnchors(session) {
  if (session?.faceRefresh) return resolveFaceSession(session);
  const indices = Object.keys(session?.beauty?.perFace ?? {});
  if (!indices.length || indices.every((index) => session.faces?.[index])) return session;
  const faces = await detectFaces(session.workData).catch(() => []);
  if (!indices.every((index) => faces[index])) {
    throw new Error('Chưa nhận diện lại đủ khuôn mặt để giữ các chỉnh sửa riêng.');
  }
  return { ...session, faces };
}

export default function App() {
  const fileInputRef = useRef(null);
  const bgFileInputRef = useRef(null);
  const logoFileInputRef = useRef(null);

  // Loaded images list (filmstrip) & per-image sessions
  const [images, setImages] = useState([]);
  const [activeImageId, setActiveImageId] = useState(null);
  const [showFilmstrip, setShowFilmstrip] = useState(true);
  const [workMaxDim, setWorkMaxDim] = useState(1600);
  const sessionsRef = useRef({});
  const pendingStyleByIdRef = useRef({});
  const [imageJobs] = useState(createImageJobGuard);
  const loadedImageIdRef = useRef(null);
  const geometryRef = useRef([]);
  const [geometry, setGeometry] = useState([]);
  const [sourceSize, setSourceSize] = useState(null);
  const [imageLoadStatus, setImageLoadStatus] = useState('');
  const draft = useDraftState();
  const { readyRef: draftReadyRef, markDirty: markDraftDirty } = draft;

  // Editor core buffers
  const origDataRef = useRef(null);
  const workDataRef = useRef(null);
  const origCanvasRef = useRef(null);
  const cutoutAlphaRef = useRef(null);
  const replaceMaskRef = useRef(null);
  // Manual corrections to the automatic skin mask ("Thêm/Bớt vùng da" brushes).
  const skinOverrideRef = useRef(null);
  const [skinOverlayCanvas, setSkinOverlayCanvas] = useState(null);
  const [originalCanvasState, setOriginalCanvasState] = useState(null);
  const [hasCutoutMask, setHasCutoutMask] = useState(false);

  // Undo / Redo history (memory-bounded)
  const history = useEditorHistory();

  // Display canvas & histogram passed to CanvasStage / RightPanel
  const [displayCanvas, setDisplayCanvas] = useState(null);
  const [histogram, setHistogram] = useState(null);
  const [imageSize, setImageSize] = useState(null);
  const [renderTick, setRenderTick] = useState(0);
  const cutoutCacheRef = useRef({});
  const histogramAtRef = useRef(0);

  // UI & Tool states
  const [activeTab, setActiveTab] = useState('color');
  const [splitView, setSplitView] = useState(false);
  const [isComparingOriginal, setIsComparingOriginal] = useState(false);
  const [inspectionBackground, setInspectionBackground] = useState(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false);
  const { zoom, pan, setPan, fitZoomToScreen, changeZoom, zoomAroundCentre, handleViewportResize } =
    useViewportZoom(workDataRef);

  // Adjustments, Beauty & Presets
  const [activePreset, setActivePreset] = useState('original');
  const [adjustments, setAdjustments] = useState({ ...DEFAULT_ADJUSTMENTS });
  const [beauty, setBeauty] = useState({ ...DEFAULT_BEAUTY });
  const { customPresets, addPreset, deletePreset } = useCustomPresets();
  const [copiedStyle, setCopiedStyle] = useState(null);

  // Brush & Liquify
  const [brushTool, setBrushTool] = useState('none');
  const [liquifyMode, setLiquifyMode] = useState('push');
  const [brushSize, setBrushSize] = useState(44);
  const [brushStrength, setBrushStrength] = useState(60);
  const brushStrokeRef = useRef(null);
  // Liquify keeps a displacement field over the pixels as they were when the
  // session began; any other pixel edit (or undo) starts a new session.
  const liquifySessionRef = useRef(null);
  // Same idea for the smoothing brush: it smooths toward the pixels as they
  // were when the session began, so scrubbing does not flatten skin endlessly.
  const smoothSessionRef = useRef(null);
  const pixelEditVersionRef = useRef(0);
  const brushEditedRef = useRef(false);

  // Object Removal (Magic Eraser + Clone Stamp)
  const [eraseMode, setEraseMode] = useState('magic');
  const [cloneSource, setCloneSource] = useState(null);
  const [pickingCloneSource, setPickingCloneSource] = useState(false);
  const cloneOffsetRef = useRef(null);
  const [cloneToneMatch, setCloneToneMatch] = useState(true);

  // Cut & paste (patch) tool: a rectangle of the photo moved over another spot

  // Background removal & refinement brush
  const [bgState, setBgState] = useState({ ...DEFAULT_BG_STATE });
  const [bgMaskBrush, setBgMaskBrush] = useState('none'); // 'none' | 'keep' | 'keep-direct' | 'erase'

  // Crop & Straighten
  const [cropActive, setCropActive] = useState(false);
  const [cropAspect, setCropAspect] = useState('free');
  const [cropRect, setCropRect] = useState({ x: 10, y: 10, w: 80, h: 80 });
  const [straightenAngle, setStraightenAngle] = useState(0);

  // Text, Frame & Logo
  const [textConfig, setTextConfig] = useState({ ...DEFAULT_TEXT });
  const [frameConfig, setFrameConfig] = useState({ ...DEFAULT_FRAME });
  const [logoConfig, setLogoConfig] = useState({ ...DEFAULT_LOGO });
  const [editorNotice, setEditorNotice] = useState('');

  // Latest params ref so async/event commits never read stale state
  const latestParamsRef = useRef({
    adjustments,
    activePreset,
    beauty,
    bgState,
    textConfig,
    frameConfig,
    logoConfig,
    imageSize,
    sourceSize,
  });
  useLayoutEffect(() => {
    latestParamsRef.current = {
      adjustments,
      activePreset,
      beauty,
      bgState,
      textConfig,
      frameConfig,
      logoConfig,
      imageSize,
      sourceSize,
    };
  }, [adjustments, activePreset, beauty, bgState, textConfig, frameConfig, logoConfig, imageSize, sourceSize]);

  // Faces for the one-tap retouch, skin tone and ID crop; detected while a face feature is in use.
  const {
    faces: currentFaces,
    status: faceStatus,
    facesRef,
    thumbs: faceThumbs,
    selected: selectedFace,
    selectedFaceRef,
    faceRefreshRef,
    select: selectFace,
    installFaces,
    invalidateFaces,
    ensureFaces,
  } = useFaceDetection({
    imageId: activeImageId,
    imageSize,
    geometry,
    wanted: activeTab === 'portrait' || activeTab === 'liquify' || hasBeautyEffect(beauty),
    workDataRef,
    onRemapFaces: (oldFaces, newFaces, oldSelected) => {
      const p = latestParamsRef.current;
      const resolved = reconcileFaceEdits({ faces: oldFaces, beauty: p.beauty, selectedFace: oldSelected }, newFaces);
      setBeauty(resolved.beauty);
      latestParamsRef.current = { ...p, beauty: resolved.beauty };
      history.updateCurrent({ faces: resolved.faces, selectedFace: resolved.selectedFace, beauty: resolved.beauty, faceRefresh: null });
      markDraftDirty();
      setRenderTick((tick) => tick + 1);
    },
  });

  const handleSelectFace = useCallback((index) => {
    if (index === selectedFaceRef.current) return;
    selectFace(index);
    markDraftDirty();
  }, [markDraftDirty, selectFace, selectedFaceRef]);

  const updateGeometry = useCallback((operations) => {
    geometryRef.current = operations;
    setGeometry(operations);
  }, []);



  const pushSnapshot = useCallback(
    (includePixels = false, paramOverrides = {}) => {
      if (!workDataRef.current) return;
      const p = { ...latestParamsRef.current, ...paramOverrides };
      const prevEntry = history.current();
      // Releasing a slider that did not move is not an edit: recording it would
      // waste undo steps and throw away everything that can be redone.
      if (!includePixels && prevEntry && p.activePreset === prevEntry.activePreset &&
          SETTINGS.every((key) => sameSettings(p[key], prevEntry[key]))) return;
      markDraftDirty();
      pixelEditVersionRef.current++;

      const entry = {
        workData: includePixels || !prevEntry ? cloneImageData(workDataRef.current) : prevEntry.workData,
        origData: origDataRef.current,
        origCanvas: includePixels || !prevEntry ? origCanvasRef.current : prevEntry.origCanvas,
        cutoutAlpha:
          includePixels || !prevEntry
            ? cutoutAlphaRef.current
              ? new Uint8ClampedArray(cutoutAlphaRef.current)
              : null
            : prevEntry.cutoutAlpha,
        skinOverride: includePixels || !prevEntry ? cloneSkinOverride(skinOverrideRef.current) : prevEntry.skinOverride,
        replaceMask: includePixels || !prevEntry ? replaceMaskRef.current?.slice() ?? null : prevEntry.replaceMask,
        faces: facesRef.current,
        faceRefresh: faceRefreshRef.current,
        selectedFace: selectedFaceRef.current,
        adjustments: { ...p.adjustments },
        activePreset: p.activePreset,
        beauty: { ...p.beauty },
        bgState: { ...p.bgState },
        textConfig: { ...p.textConfig },
        frameConfig: { ...p.frameConfig },
        logoConfig: { ...p.logoConfig },
        geometry: geometryRef.current,
      };

      // Undoing to this entry then does not have to analyse the photo again.
      if (entry.workData !== prevEntry?.workData) copySkinMask(workDataRef.current, entry.workData);
      history.append(entry);
    },
    [faceRefreshRef, facesRef, history, markDraftDirty, selectedFaceRef]
  );

  /**
   * Setter for one of the panels' settings. `latestParamsRef` is updated right
   * away so a commit in the same event (double-click to reset) sees the new value.
   */
  const editSetting = useCallback((key, setState) => (value) => {
    markDraftDirty();
    const next = typeof value === 'function' ? value(latestParamsRef.current[key]) : value;
    latestParamsRef.current = { ...latestParamsRef.current, [key]: next };
    setState(next);
  }, [markDraftDirty]);

  /** Makes a skin mask that was only patched under a brush exact again, in the background. */
  const refineSkinMask = useCallback((workData) => {
    void rebuildSkinMask(workData).then((changed) => {
      if (changed) setRenderTick((t) => t + 1);
    });
  }, []);

  const inspecting = inspectionBackground !== null;
  const handleZoomFit = () => imageSize && fitZoomToScreen(imageSize.width, imageSize.height);

  const ensureReplaceMask = useCallback(() => {
    const data = workDataRef.current;
    if (!data) return null;
    if (!replaceMaskRef.current || replaceMaskRef.current.length !== data.width * data.height) {
      replaceMaskRef.current = legacyReplaceMask(origDataRef.current, data);
    }
    return replaceMaskRef.current;
  }, []);

  /** After pixels in workDataRef changed: drop stale jobs, record history, re-render. */
  const commitPixelEdit = useCallback(() => {
    imageJobs.invalidate();
    invalidateFaces();
    pushSnapshot(true);
    setRenderTick((t) => t + 1);
  }, [imageJobs, invalidateFaces, pushSnapshot]);

  const handleInpainted = useCallback((pixels, mask) => {
    const replace = ensureReplaceMask();
    if (replace && mask) {
      for (let i = 0; i < mask.length; i++) if (mask[i]) replace[i] = 255;
    }
    workDataRef.current = pixels;
    commitPixelEdit();
  }, [commitPixelEdit, ensureReplaceMask]);

  const {
    maskCanvas: eraseMaskCanvas,
    version: eraseMaskVersion,
    hasMask: hasEraseMask,
    processing: eraseProcessing,
    cancelJob: cancelEraseJob,
    reset: resetEraseMask,
    drop: dropEraseMask,
    capture: captureEraseMask,
    restore: restoreEraseMask,
    paintSegment: paintEraseMaskSegment,
    clear: handleClearEraseMask,
    apply: handleApplyEraseMask,
  } = useEraseMask({
    brushSize,
    workDataRef,
    imageJobs,
    markDraftDirty,
    onInpainted: handleInpainted,
    onNotice: setEditorNotice,
  });

  const handleCutoutMask = useCallback((alpha) => {
    cutoutAlphaRef.current = alpha;
    setHasCutoutMask(true);
    const current = latestParamsRef.current.bgState;
    const nextBg = { ...current, mode: current.mode === 'original' ? 'transparent' : current.mode };
    setBgState(nextBg);
    pushSnapshot(true, { bgState: nextBg });
    setRenderTick((t) => t + 1);
  }, [pushSnapshot]);

  const {
    processing: bgProcessing,
    progress: bgProgress,
    run: handleRunAiBgRemoval,
    noteImageSwitch: noteBgImageSwitch,
  } = useBackgroundRemoval({ workDataRef, imageJobs, onMask: handleCutoutMask, onError: setEditorNotice });

  const captureCurrentSession = useCallback(() => {
    if (!workDataRef.current) return null;
    const p = latestParamsRef.current;
    return {
      origData: origDataRef.current,
      workData: workDataRef.current,
      origCanvas: origCanvasRef.current,
      cutoutAlpha: cutoutAlphaRef.current,
      hasCutoutMask: !!cutoutAlphaRef.current,
      skinOverride: skinOverrideRef.current,
      replaceMask: replaceMaskRef.current,
      faces: facesRef.current,
      faceRefresh: faceRefreshRef.current,
      selectedFace: selectedFaceRef.current,
      ...captureEraseMask(),
      cloneSource,
      imageSize: p.imageSize,
      sourceSize: p.sourceSize,
      adjustments: { ...p.adjustments },
      activePreset: p.activePreset,
      beauty: { ...p.beauty },
      bgState: { ...p.bgState },
      textConfig: { ...p.textConfig },
      frameConfig: { ...p.frameConfig },
      logoConfig: { ...p.logoConfig },
      ...history.snapshot(),
      geometry: geometryRef.current,
    };
  }, [captureEraseMask, cloneSource, faceRefreshRef, facesRef, history, selectedFaceRef]);

  const saveCurrentSession = useCallback((imgId) => {
    if (!imgId || loadedImageIdRef.current !== imgId) return;
    const session = captureCurrentSession();
    if (session) sessionsRef.current[imgId] = session;
  }, [captureCurrentSession]);

  const restoreSession = useCallback(
    (imgId) => {
      const saved = sessionsRef.current[imgId];
      if (!saved) return false;
      const pending = queuedStyles(pendingStyleByIdRef.current[imgId]);
      const s = pending.reduce(applyStyleToSession, saved);
      if (pending.length) {
        delete pendingStyleByIdRef.current[imgId];
        sessionsRef.current[imgId] = s;
      }

      origDataRef.current = s.origData;
      workDataRef.current = cloneImageData(s.workData);
      origCanvasRef.current = s.origCanvas;
      updateGeometry(s.geometry || []);
      installFaces(imgId, workDataRef.current, s.geometry || [], s.faces, s.selectedFace, s.faceRefresh);
      setOriginalCanvasState(s.origCanvas);
      cutoutAlphaRef.current = s.cutoutAlpha ? new Uint8ClampedArray(s.cutoutAlpha) : null;
      skinOverrideRef.current = cloneSkinOverride(s.skinOverride);
      replaceMaskRef.current = s.replaceMask?.slice() ?? null;
      setHasCutoutMask(s.hasCutoutMask);

      restoreEraseMask(s, s.workData.width, s.workData.height);
      setCloneSource(s.cloneSource);
      setPickingCloneSource(false);

      history.reset(s.history, s.historyIdx);

      setAdjustments(s.adjustments);
      setActivePreset(s.activePreset);
      setBeauty(s.beauty);

      setBgState(s.bgState);
      setTextConfig(s.textConfig);
      setFrameConfig(s.frameConfig);
      setLogoConfig(s.logoConfig || { ...DEFAULT_LOGO });
      setBgMaskBrush('none');
      const size = s.imageSize ?? { width: s.workData.width, height: s.workData.height };
      const source = s.sourceSize ?? size;
      setImageSize(size);
      setSourceSize(source);
      latestParamsRef.current = { ...latestParamsRef.current, beauty: s.beauty, imageSize: size, sourceSize: source };
      setCropActive(false);
      setStraightenAngle(0);
      loadedImageIdRef.current = imgId;
      setImageLoadStatus('');
      fitZoomToScreen(size.width, size.height);
      setRenderTick((t) => t + 1);
      return true;
    },
    [fitZoomToScreen, history, installFaces, restoreEraseMask, updateGeometry]
  );

  const loadImageFromUrl = useCallback(
    async (url, targetId, maxDimension = workMaxDim, persistOnLoad = true) => {
      const job = imageJobs.start();
      setImageLoadStatus('Đang mở ảnh…');
      try {
        const img = await readImage(url);
        if (!imageJobs.isCurrent(job)) return;
        const originalSize = imageSizeOf(img);
        if (!maxDimension && !isSupportedCanvasSize(originalSize)) {
          setEditorNotice('Ảnh gốc quá lớn cho canvas. Ảnh được mở ở chế độ chỉnh tối đa 2400 px.');
        }
        const { width: w, height: h } = workingSizeOf(originalSize, maxDimension);

        const { canvas: c, data: imgData } = rasterize(img, w, h);

        origDataRef.current = imgData;
        workDataRef.current = cloneImageData(imgData);
        origCanvasRef.current = c;
        updateGeometry([]);
        setOriginalCanvasState(c);
        cutoutAlphaRef.current = null;
        skinOverrideRef.current = null;
        replaceMaskRef.current = new Uint8ClampedArray(w * h);
        setHasCutoutMask(false);

        resetEraseMask(w, h);
        setCloneSource(null);
        setPickingCloneSource(false);

        const pending = queuedStyles(pendingStyleByIdRef.current[targetId]);
        delete pendingStyleByIdRef.current[targetId];

        const initBg = { ...DEFAULT_BG_STATE };
        const initText = { ...DEFAULT_TEXT };
        const initFrame = { ...DEFAULT_FRAME };
        const initLogo = { ...DEFAULT_LOGO };

        const original = {
          workData: cloneImageData(imgData),
          origData: imgData,
          origCanvas: c,
          cutoutAlpha: null,
          replaceMask: replaceMaskRef.current.slice(),
          adjustments: { ...DEFAULT_ADJUSTMENTS },
          activePreset: 'original',
          beauty: { ...DEFAULT_BEAUTY },
          bgState: initBg,
          textConfig: initText,
          frameConfig: initFrame,
          logoConfig: initLogo,
          geometry: [],
        };
        const styled = pending.reduce(applyStyleToSession, {
          ...original,
          history: [original],
          historyIdx: 0,
        });
        history.reset(styled.history, styled.historyIdx);

        setImageSize({ width: w, height: h });
        setSourceSize(originalSize);
        setAdjustments(styled.adjustments);
        setActivePreset(styled.activePreset);
        setBeauty(styled.beauty);
        setBgState(initBg);
        setTextConfig(initText);
        setFrameConfig(initFrame);
        setLogoConfig(initLogo);
        setBgMaskBrush('none');
        setCropActive(false);
        setStraightenAngle(0);
        setCropRect({ x: 10, y: 10, w: 80, h: 80 });
        loadedImageIdRef.current = targetId;
        if (persistOnLoad) markDraftDirty();
        setImageLoadStatus('');
        fitZoomToScreen(w, h);
        setRenderTick((t) => t + 1);
      } catch {
        if (imageJobs.isCurrent(job)) {
          setImageLoadStatus('Không mở được ảnh này. Hãy chọn một ảnh JPG, PNG hoặc WebP khác.');
        }
      }
    },
    [fitZoomToScreen, history, imageJobs, markDraftDirty, resetEraseMask, updateGeometry, workMaxDim]
  );

  const showImage = useCallback((item, maxDimension, persistOnLoad) => {
    cancelEraseJob();
    imageJobs.select(item?.id ?? null);
    brushStrokeRef.current = null;
    brushEditedRef.current = false;
    loadedImageIdRef.current = null;
    setActiveImageId(item?.id ?? null);
    setEditorNotice('');
    setImageLoadStatus('');
    noteBgImageSwitch();
    cutoutCacheRef.current = {};
    setDisplayCanvas(null);
    setHistogram(null);
    if (item && restoreSession(item.id)) return;

    origDataRef.current = null;
    workDataRef.current = null;
    origCanvasRef.current = null;
    cutoutAlphaRef.current = null;
    skinOverrideRef.current = null;
    replaceMaskRef.current = null;
    installFaces(item?.id, null, [], null);
    dropEraseMask();
    updateGeometry([]);
    history.reset();
    setOriginalCanvasState(null);
    setDisplayCanvas(null);
    setHistogram(null);
    setImageSize(null);
    setSourceSize(null);
    setHasCutoutMask(false);
    if (item) void loadImageFromUrl(item.url, item.id, maxDimension, persistOnLoad);
  }, [cancelEraseJob, dropEraseMask, history, imageJobs, installFaces, loadImageFromUrl, noteBgImageSwitch, restoreSession, updateGeometry]);

  const handleSelectImage = useCallback(
    (item) => {
      if (!draftReadyRef.current || item.id === loadedImageIdRef.current) return;
      markDraftDirty();
      saveCurrentSession(imageJobs.activeId);
      showImage(item);
    },
    [draftReadyRef, imageJobs, markDraftDirty, saveCurrentSession, showImage]
  );

  const handleFilesSelected = useCallback(
    async (fileList) => {
      const picked = Array.from(fileList).filter(isImageFile);
      if (!picked.length || !draftReadyRef.current) return;
      if (picked.some(isHeicFile)) setImageLoadStatus('Đang chuyển ảnh HEIC…');
      const results = await Promise.allSettled(picked.map((f) => toEditableImageFile(f)));
      const files = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
      if (files.length < picked.length) {
        setEditorNotice('Không đọc được một số ảnh HEIC. Hãy xuất ảnh sang JPG trên điện thoại rồi thử lại.');
      }
      if (!files.length) {
        setImageLoadStatus('');
        return;
      }
      markDraftDirty();
      saveCurrentSession(imageJobs.activeId);

      const newItems = files.map((f) => ({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name: f.name,
        url: URL.createObjectURL(f),
        isObjectUrl: true,
        blob: f,
      }));
      setImages((prev) => [...prev, ...newItems]);
      showImage(newItems[0]);
    },
    [draftReadyRef, imageJobs, markDraftDirty, saveCurrentSession, showImage]
  );

  const handleLoadSample = useCallback(() => {
    if (!draftReadyRef.current) return;
    markDraftDirty();
    saveCurrentSession(imageJobs.activeId);
    const item = {
      id: `sample-${Date.now()}`,
      name: 'Chân dung mẫu.jpg',
      url: samplePortraitUrl,
      isObjectUrl: false,
    };
    setImages((prev) => [...prev, item]);
    showImage(item);
  }, [draftReadyRef, imageJobs, markDraftDirty, saveCurrentSession, showImage]);

  const handleRemoveImage = useCallback(
    (item) => {
      markDraftDirty();
      if (item.isObjectUrl) {
        URL.revokeObjectURL(item.url);
      }
      delete sessionsRef.current[item.id];
      delete pendingStyleByIdRef.current[item.id];

      const remaining = images.filter((x) => x.id !== item.id);
      setImages(remaining);

      if (item.id === imageJobs.activeId) showImage(remaining[0]);
    },
    [images, imageJobs, markDraftDirty, showImage]
  );

  useDraftRestore({
    draft,
    sessionsRef,
    pendingStyleByIdRef,
    setImages,
    setWorkMaxDim,
    showImage,
    sampleUrl: samplePortraitUrl,
  });

  useEffect(() => warmUpGpu(), []);

  // Files opened with the installed app ("Open with…" / file handlers).
  const launchFilesRef = useRef([]);
  useEffect(() => {
    if (!('launchQueue' in window)) return;
    window.launchQueue.setConsumer(async ({ files }) => {
      if (!files?.length) return;
      launchFilesRef.current.push(...(await Promise.all(files.map((handle) => handle.getFile()))));
      if (draftReadyRef.current) {
        const pending = launchFilesRef.current.splice(0);
        void handleFilesSelected(pending);
      }
    });
  }, [draftReadyRef, handleFilesSelected]);
  useEffect(() => {
    if (draft.status === 'loading' || !launchFilesRef.current.length) return;
    void handleFilesSelected(launchFilesRef.current.splice(0));
  }, [draft.status, handleFilesSelected]);

  useDraftAutosave({
    draft,
    images,
    activeImageId,
    workMaxDim,
    loadedImageIdRef,
    sessionsRef,
    pendingStyleByIdRef,
    captureCurrentSession,
    triggers: [
      activePreset, adjustments, beauty, bgState, copiedStyle, eraseMaskVersion,
      frameConfig, history.meta, logoConfig, renderTick, selectedFace, textConfig,
    ],
  });

  const editorRenderOptions = useCallback((workData, cutoutAlpha = cutoutAlphaRef.current) => ({
    workData,
    origCanvas: origCanvasRef.current,
    cutoutAlpha,
    skinOverride: skinOverrideRef.current,
    faces: currentFaces,
    adjustments,
    beauty,
    bgState,
    textConfig,
    frameConfig,
    logoConfig,
  }), [adjustments, beauty, bgState, currentFaces, frameConfig, logoConfig, textConfig]);

  const renderEditorCanvas = useCallback(
    (workData, cutoutAlpha) => renderCompositeCanvas(editorRenderOptions(workData, cutoutAlpha)),
    [editorRenderOptions]
  );

  // Re-render pipeline throttled with requestAnimationFrame. A cutout too slow for
  // that is previewed first; the exact one is made in the background once things are quiet.
  useEffect(() => {
    const workData = workDataRef.current;
    if (!workData || loadedImageIdRef.current !== activeImageId) return;

    let settleTimer;
    const superseded = new AbortController();
    const cache = cutoutCacheRef.current;
    const render = (preview) => {
      if (loadedImageIdRef.current !== activeImageId || workDataRef.current !== workData) return;
      const options = editorRenderOptions(workData);
      const canvas = renderCompositeCanvas({ ...options, cache, preview });
      setDisplayCanvas(canvas);
      if (!canvas.isPreview) return;
      settleTimer = setTimeout(async () => {
        await prepareCutout(options, cache, superseded.signal).catch(() => {});
        if (!superseded.signal.aborted) render(false);
      }, SETTLE_MS);
    };
    const rafId = requestAnimationFrame(() => render(true));

    return () => {
      cancelAnimationFrame(rafId);
      clearTimeout(settleTimer);
      superseded.abort();
    };
  }, [activeImageId, editorRenderOptions, renderTick, hasCutoutMask]);

  // The skin sliders need the skin mask: have it ready before the first one moves.
  useEffect(() => {
    const workData = workDataRef.current;
    if (workData && activeTab === 'portrait' && currentFaces) void prepareSkinMask(workData, currentFaces);
  }, [activeTab, currentFaces, renderTick]);

  // Only the colour panel shows the histogram, and reading pixels back makes the GPU wait.
  useEffect(() => {
    if (!displayCanvas || activeTab !== 'color') return;
    const wait = Math.max(0, histogramAtRef.current + HISTOGRAM_MS - performance.now());
    const timer = setTimeout(() => {
      histogramAtRef.current = performance.now();
      setHistogram(computeHistogram(displayCanvas));
    }, wait);
    return () => clearTimeout(timer);
  }, [activeTab, displayCanvas]);

  // Tint the skin region while a skin-region brush is selected.
  const showSkinRegion = activeTab === 'portrait' && (brushTool === 'skin-add' || brushTool === 'skin-remove');
  useEffect(() => {
    const workData = workDataRef.current;
    if (!showSkinRegion || !workData) {
      setSkinOverlayCanvas(null);
      return;
    }
    setSkinOverlayCanvas(skinRegionOverlay(getEffectiveSkinMask(workData, skinOverrideRef.current, currentFaces)));
  }, [showSkinRegion, renderTick, activeImageId, currentFaces]);

  const handleResetSkinRegion = () => {
    if (!skinOverrideRef.current) return;
    skinOverrideRef.current = null;
    pushSnapshot(true);
    setRenderTick((t) => t + 1);
  };

  // Apply history entry helper
  const restoreHistoryEntry = useCallback(
    (entry) => {
      if (!entry) return;
      cancelEraseJob();
      brushStrokeRef.current = null;
      brushEditedRef.current = false;
      cloneOffsetRef.current = null;
      liquifySessionRef.current = null;
      smoothSessionRef.current = null;
      markDraftDirty();
      const sameGeometry = origCanvasRef.current === entry.origCanvas;
      const savedFaces = entry.faces === undefined && sameGeometry ? facesRef.current : entry.faces ?? null;
      const savedSelection = entry.selectedFace === undefined && sameGeometry ? selectedFaceRef.current : entry.selectedFace;
      workDataRef.current = cloneImageData(entry.workData);
      copySkinMask(entry.workData, workDataRef.current);
      refineSkinMask(workDataRef.current);
      origDataRef.current = entry.origData;
      origCanvasRef.current = entry.origCanvas;
      setOriginalCanvasState(entry.origCanvas);
      cutoutAlphaRef.current = entry.cutoutAlpha ? new Uint8ClampedArray(entry.cutoutAlpha) : null;
      skinOverrideRef.current = cloneSkinOverride(entry.skinOverride);
      replaceMaskRef.current = entry.replaceMask?.slice() ?? null;
      updateGeometry(entry.geometry || []);
      installFaces(loadedImageIdRef.current, workDataRef.current, entry.geometry || [], savedFaces, savedSelection, entry.faceRefresh);
      imageJobs.invalidate();
      setHasCutoutMask(!!entry.cutoutAlpha);

      const w = entry.workData.width;
      const h = entry.workData.height;
      const prevSize = latestParamsRef.current.imageSize;
      if (!prevSize || prevSize.width !== w || prevSize.height !== h) {
        resetEraseMask(w, h);
        setImageSize({ width: w, height: h });
        fitZoomToScreen(w, h);
      }

      setAdjustments({ ...entry.adjustments });
      setActivePreset(entry.activePreset);
      const nextBeauty = { ...entry.beauty };
      setBeauty(nextBeauty);
      latestParamsRef.current = { ...latestParamsRef.current, beauty: nextBeauty, imageSize: { width: w, height: h } };
      setBgState({ ...entry.bgState });
      setTextConfig({ ...entry.textConfig });
      setFrameConfig({ ...entry.frameConfig });
      setLogoConfig(entry.logoConfig ? { ...entry.logoConfig } : { ...DEFAULT_LOGO });
      setRenderTick((t) => t + 1);
    },
    [cancelEraseJob, facesRef, fitZoomToScreen, imageJobs, installFaces, markDraftDirty, refineSkinMask, resetEraseMask, selectedFaceRef, updateGeometry]
  );

  // Undo / Redo handlers
  const handleUndo = useCallback(() => restoreHistoryEntry(history.step(-1)), [history, restoreHistoryEntry]);
  const handleRedo = useCallback(() => restoreHistoryEntry(history.step(1)), [history, restoreHistoryEntry]);

  useEditorShortcuts({
    onUndo: handleUndo,
    onRedo: handleRedo,
    onExport: () => {
      if (workDataRef.current) setExportOpen(true);
    },
    onOpenFile: () => fileInputRef.current?.click(),
    onBrushSize: (delta) => setBrushSize((s) => Math.min(180, Math.max(8, s + delta))),
    onCompare: setIsComparingOriginal,
    onPasteFiles: handleFilesSelected,
  });

  // Brush / Liquify / Erase / Background Mask strokes
  const patchActive = activeTab === 'erase' && eraseMode === 'patch';
  const patch = usePatchTool({
    key: patchActive && imageSize ? `${activeImageId}:${imageSize.width}x${imageSize.height}` : null,
    workDataRef,
    keyboardEnabled: patchActive && !inspecting,
    beforePaste: cancelEraseJob,
    onPasted: commitPixelEdit,
    previewBase: inspecting || isComparingOriginal ? null : displayCanvas,
    renderPreview: renderEditorCanvas,
    matteRef: cutoutAlphaRef,
    useMatte: bgState.mode !== 'original',
    ensureReplaceMask,
  });
  const patchPreviewNotice = patch.previewPending ? 'Đang dựng bản xem trước…'
    : patch.previewFailed ? 'Không thể dựng bản xem trước miếng vá.' : '';
  const isBrushActive =
    (activeTab === 'portrait' && brushTool !== 'none') ||
    activeTab === 'liquify' ||
    (activeTab === 'erase' && !patchActive) ||
    (activeTab === 'background' && hasCutoutMask && bgState.mode !== 'original' && bgMaskBrush !== 'none');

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
      session = { work: workData, matte, skinOverride, version: pixelEditVersionRef.current,
        field: createLiquifySession(workData, matte, replace, skinOverride) };
      liquifySessionRef.current = session;
    }
    return session;
  }, [ensureReplaceMask]);

  /** One-tap eye enlarging / face slimming on the picked person, or on everyone. */
  const handleFaceRetouch = useCallback((kind, amount) => {
    const workData = workDataRef.current;
    const faces = facesRef.current;
    if (!workData || !faces?.length) return;
    cancelEraseJob();
    imageJobs.invalidate();
    const session = ensureLiquifySession(workData);
    const steps = retouchFacesSteps(session.field, workData, session.matte, faces, selectedFaceRef.current, kind, amount, ensureReplaceMask(), session.skinOverride);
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
  }, [cancelEraseJob, ensureLiquifySession, ensureReplaceMask, facesRef, imageJobs, pushSnapshot, refineSkinMask, selectedFaceRef]);

  const applyBrushDab = useCallback((fromX, fromY, x, y) => {
    const workData = workDataRef.current;
    if (!workData) return false;
    const strength = brushStrength / 100;
    if (activeTab === 'portrait' && (brushTool === 'skin-add' || brushTool === 'skin-remove')) {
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
      applySkinBrushStroke(workData, origDataRef.current, x, y, brushSize, strength, brushTool, base, ensureReplaceMask());
    } else if (activeTab === 'liquify') {
      if (liquifyMode === 'push' && fromX === x && fromY === y) return false;
      const session = ensureLiquifySession(workData);
      liquifyDab(session.field, workData, fromX, fromY, x, y, brushSize, strength, liquifyMode, session.matte, null, ensureReplaceMask(), session.skinOverride);
    } else if (activeTab === 'erase' && eraseMode === 'clone' && cloneOffsetRef.current) {
      const { dx, dy } = cloneOffsetRef.current;
      applyCloneStampStroke(workData, x, y, dx, dy, brushSize, strength, cloneToneMatch, bgState.mode !== 'original' ? cutoutAlphaRef.current : null, ensureReplaceMask());
    } else if (activeTab === 'background' && bgMaskBrush !== 'none' && cutoutAlphaRef.current) {
      const { width, height } = workData;
      applyAlphaMaskBrushStroke(cutoutAlphaRef.current, width, height, x, y, brushSize, strength, bgMaskBrush, workData);
      touchCutoutMask(cutoutAlphaRef.current);
      liquifySessionRef.current = null;
    } else {
      return false;
    }
    return true;
  }, [activeTab, bgMaskBrush, bgState.mode, brushSize, brushStrength, brushTool, cloneToneMatch, ensureLiquifySession, ensureReplaceMask, eraseMode, liquifyMode]);

  const updateBrushPreview = useCallback(() => {
    brushEditedRef.current = true;
    imageJobs.invalidate();
    markDraftDirty();
    setRenderTick((t) => t + 1);
  }, [imageJobs, markDraftDirty]);

  const handleStrokeStart = useCallback((x, y) => {
    if (!workDataRef.current) return;
    cancelEraseJob();
    brushEditedRef.current = false;
    beginLiveStroke(workDataRef.current);
    brushStrokeRef.current = createBrushStroke(x, y, brushSize);
    if (activeTab === 'erase' && eraseMode === 'magic') {
      paintEraseMaskSegment(x, y, x, y);
      return;
    }
    cloneOffsetRef.current = cloneSource ? { dx: cloneSource.x - x, dy: cloneSource.y - y } : null;
    if (applyBrushDab(x, y, x, y)) updateBrushPreview();
  }, [activeTab, applyBrushDab, brushSize, cancelEraseJob, cloneSource, eraseMode, paintEraseMaskSegment, updateBrushPreview]);

  const handleStrokeMove = useCallback((x0, y0, x1, y1) => {
    const stroke = brushStrokeRef.current;
    if (!stroke || !workDataRef.current) return;
    if (activeTab === 'erase' && eraseMode === 'magic') {
      paintEraseMaskSegment(x0, y0, x1, y1);
      return;
    }
    let applied = false;
    advanceBrushStroke(stroke, x1, y1, (...dab) => {
      applied = applyBrushDab(...dab) || applied;
    });
    if (applied) updateBrushPreview();
  }, [activeTab, applyBrushDab, eraseMode, paintEraseMaskSegment, updateBrushPreview]);

  const handleStrokeEnd = useCallback(() => {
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
  }, [activeTab, applyBrushDab, brushTool, eraseMode, invalidateFaces, liquifyMode, pushSnapshot, refineSkinMask, updateBrushPreview]);

  // Rotate, Flip, Straighten & Crop
  const applyTransformCanvas = async (operation) => {
    const workData = workDataRef.current;
    const origData = origDataRef.current;
    if (!workData || !origData) return false;
    cancelEraseJob();
    const job = imageJobs.start();
    const transformOne = (imgData) => {
      const src = imageDataToCanvas(imgData);
      const dst = transformImageCanvas(src, operation);
      return {
        canvas: dst,
        data: dst.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, dst.width, dst.height),
      };
    };

    try {
      if (faceRefreshRef.current && await ensureFaces() === null) return false;
      const { faces } = await sessionWithFaceAnchors({ workData, faces: facesRef.current, beauty: latestParamsRef.current.beauty });
      if (!imageJobs.isCurrent(job) || workDataRef.current !== workData) return false;

      const { width: oldW, height: oldH } = origData;
      const nextOrig = transformOne(origData);
      const nextWork = transformOne(workData);
      const { width, height } = nextWork.data;
      const nextSize = { width, height };
      const nextGeometry = [...geometryRef.current, operation];
      const nextFaces = transformFaceEdits({
        faces: faces ?? facesRef.current,
        beauty: latestParamsRef.current.beauty,
        selectedFace: selectedFaceRef.current,
      }, origData, operation);
      const oldCutout = cutoutAlphaRef.current;
      const nextCutout = oldCutout?.length === oldW * oldH ? transformAlphaMask(oldCutout, oldW, oldH, operation) : oldCutout;
      const nextSkin = skinOverrideRef.current ? transformSkinOverride(skinOverrideRef.current, operation, width, height) : null;
      const nextReplace = replaceMaskRef.current ? transformAlphaMask(replaceMaskRef.current, oldW, oldH, operation) : null;

      origDataRef.current = nextOrig.data;
      origCanvasRef.current = nextOrig.canvas;
      setOriginalCanvasState(nextOrig.canvas);
      workDataRef.current = nextWork.data;
      cutoutAlphaRef.current = nextCutout;
      skinOverrideRef.current = nextSkin;
      replaceMaskRef.current = nextReplace;
      updateGeometry(nextGeometry);
      installFaces(loadedImageIdRef.current, nextWork.data, nextGeometry, nextFaces.faces?.length ? nextFaces.faces : null, nextFaces.selectedFace);
      setBeauty(nextFaces.beauty);
      latestParamsRef.current = { ...latestParamsRef.current, beauty: nextFaces.beauty, imageSize: nextSize };
      imageJobs.invalidate();

      resetEraseMask(width, height);
      setCloneSource(null);
      setPickingCloneSource(false);
      setImageSize(nextSize);
      pushSnapshot(true, { beauty: nextFaces.beauty });
      fitZoomToScreen(width, height);
      setRenderTick((t) => t + 1);
      setEditorNotice('');
      return true;
    } catch (error) {
      if (imageJobs.isCurrent(job)) setEditorNotice(error?.message || 'Không thể biến đổi ảnh.');
      return false;
    }
  };

  const handleRotate = (deg) => {
    void applyTransformCanvas({ type: 'rotate', degrees: deg });
  };

  const handleFlip = (dir) => {
    void applyTransformCanvas({ type: 'flip', direction: dir });
  };

  const handleApplyStraighten = async () => {
    if (straightenAngle === 0) return;
    if (await applyTransformCanvas({ type: 'straighten', angle: straightenAngle })) setStraightenAngle(0);
  };

  const handleSelectCropAspect = (aspectId) => {
    setCropAspect(aspectId);
    setCropActive(true);
    if (aspectId === 'free' || !imageSize?.width || !imageSize?.height) {
      setCropRect({ x: 8, y: 8, w: 84, h: 84 });
      return;
    }
    const [aw, ah] = aspectId.split(':').map(Number);
    const targetRatio = aw / ah;
    const imgRatio = imageSize.width / imageSize.height;
    // hPct = wPct * (imgRatio / targetRatio)
    const pctRatio = imgRatio / targetRatio;
    let w = 84;
    let h = w * pctRatio;
    if (h > 88) {
      h = 88;
      w = h / pctRatio;
    }
    setCropRect({
      x: (100 - w) / 2,
      y: (100 - h) / 2,
      w,
      h,
    });
  };

  const handleApplyCrop = async () => {
    if (!cropActive || !workDataRef.current) return;
    if (!await applyTransformCanvas({ type: 'crop', rect: cropRect })) return;
    setCropActive(false);
    setCropRect({ x: 10, y: 10, w: 80, h: 80 });
  };

  const handleResetAll = () => {
    if (!origDataRef.current) return;
    cancelEraseJob();
    imageJobs.invalidate();
    workDataRef.current = cloneImageData(origDataRef.current);
    cutoutAlphaRef.current = null;
    skinOverrideRef.current = null;
    replaceMaskRef.current = new Uint8ClampedArray(origDataRef.current.width * origDataRef.current.height);
    invalidateFaces();
    setHasCutoutMask(false);
    setBgMaskBrush('none');
    brushStrokeRef.current = null;
    brushEditedRef.current = false;
    liquifySessionRef.current = null;
    smoothSessionRef.current = null;
    resetEraseMask(origDataRef.current.width, origDataRef.current.height);
    setCloneSource(null);
    setPickingCloneSource(false);
    cloneOffsetRef.current = null;
    patch.cancel();
    const nextAdj = { ...DEFAULT_ADJUSTMENTS };
    const nextBeauty = { ...DEFAULT_BEAUTY };
    const nextBg = { ...DEFAULT_BG_STATE };
    const nextText = { ...DEFAULT_TEXT };
    const nextFrame = { ...DEFAULT_FRAME };
    const nextLogo = { ...DEFAULT_LOGO };
    setAdjustments(nextAdj);
    setActivePreset('original');
    setBeauty(nextBeauty);
    setBgState(nextBg);
    setTextConfig(nextText);
    setFrameConfig(nextFrame);
    setLogoConfig(nextLogo);
    pushSnapshot(true, {
      adjustments: nextAdj,
      activePreset: 'original',
      beauty: nextBeauty,
      bgState: nextBg,
      textConfig: nextText,
      frameConfig: nextFrame,
      logoConfig: nextLogo,
    });
    setRenderTick((t) => t + 1);
  };

  // Auto Enhance, Custom Presets, Copy/Paste Style
  const handleAutoEnhance = () => {
    if (!workDataRef.current) return;
    const autoVals = computeAutoEnhance(workDataRef.current);
    setAdjustments(autoVals);
    setActivePreset('custom');
    pushSnapshot(false, { adjustments: autoVals, activePreset: 'custom' });
  };

  const handleSaveCustomPreset = (name) => {
    setActivePreset(addPreset(name, adjustments).id);
  };

  const handleDeleteCustomPreset = (id) => {
    deletePreset(id);
    if (activePreset === id) setActivePreset('custom');
  };

  const handleCopyStyle = () => {
    setCopiedStyle({
      adjustments: { ...adjustments },
      activePreset,
      beauty: sharedBeauty(beauty),
    });
  };

  const handlePasteStyle = () => {
    if (!copiedStyle) return;
    const nextAdj = { ...copiedStyle.adjustments };
    // Keep this photo's per-person skin levels.
    const nextBeauty = beauty.perFace ? { ...copiedStyle.beauty, perFace: beauty.perFace } : { ...copiedStyle.beauty };
    setAdjustments(nextAdj);
    setActivePreset(copiedStyle.activePreset);
    setBeauty(nextBeauty);
    pushSnapshot(false, {
      adjustments: nextAdj,
      activePreset: copiedStyle.activePreset,
      beauty: nextBeauty,
    });
  };

  const handleApplyStyleAll = () => {
    markDraftDirty();
    const style = {
      adjustments: { ...adjustments },
      activePreset,
      beauty: sharedBeauty(beauty),
    };
    setCopiedStyle(style);
    images.forEach((img) => {
      if (img.id === activeImageId) return;
      const session = sessionsRef.current[img.id];
      if (session) {
        sessionsRef.current[img.id] = applyStyleToSession(session, style);
      } else {
        const pending = queuedStyles(pendingStyleByIdRef.current[img.id]);
        pendingStyleByIdRef.current[img.id] = [...pending, style].slice(1 - HISTORY_MAX_ENTRIES);
      }
    });
  };

  const activeItem = images.find((item) => item.id === activeImageId);
  const defaultFileName = activeItem ? activeItem.name.replace(/\.[^/.]+$/, '') + '-edited' : 'LKMagic-Export';
  const fullResolutionSize = getTransformedSize(sourceSize, geometry);

  async function activeExportCanvas(resolution, idSheetGrid) {
    if (!activeItem || loadedImageIdRef.current !== activeItem.id || !displayCanvas) {
      throw new Error('Hãy mở ảnh cần xuất trước.');
    }
    const refreshed = Boolean(faceRefreshRef.current || (idSheetGrid && facesRef.current === null));
    if (refreshed) {
      const id = loadedImageIdRef.current;
      const faces = await ensureFaces();
      if (faces === null || loadedImageIdRef.current !== id) throw new Error('Ảnh đã thay đổi trong lúc chuẩn bị xuất. Hãy thử lại.');
    }
    const current = captureCurrentSession();
    const session = await sessionWithFaceAnchors(current);
    const outdated = displayCanvas.isPreview || settleSkinMask(session.workData);
    const source = refreshed || resolution === 'original' || session !== current || outdated
      ? await renderForExport(activeItem, session, resolution, null, workMaxDim)
      : displayCanvas;
    if (!idSheetGrid) return source;
    // ID photos are framed around the head; detect now if not done yet.
    const faces = session.faces ?? (await detectFaces(source).catch(() => null));
    const face = faces?.[session.selectedFace ?? biggestFace(faces)] ?? null;
    return generateIdSheet(source, idSheetGrid, face);
  }

  const handleExport = async ({ format, quality, scale, fileName, idSheetGrid, resolution }) => {
    const canvas = await activeExportCanvas(resolution, idSheetGrid);
    const encoded = await encodeCanvas(canvas, format, quality, idSheetGrid ? 1 : scale);
    // Print sheets carry 300 dpi so they print at their real size.
    const blob = idSheetGrid ? await withPrintDpi(encoded) : encoded;
    const suffix = idSheetGrid ? '-AnhThe-' + idSheetGrid + 'cm' : '';
    const name = fileName?.trim().replace(/\.(?:jpe?g|png|webp)$/i, '');
    downloadBlob(blob, sanitizeExportName(name, defaultFileName) + suffix + '.' + extensionForFormat(format));
  };

  const handleExportBatch = async ({ format, quality, scale, fileName, resolution, onProgress }) => {
    saveCurrentSession(activeImageId);
    const selected = images.map((item) => ({
      item,
      session: sessionsRef.current[item.id],
      style: queuedStyles(pendingStyleByIdRef.current[item.id]).at(-1),
    }));
    const entries = [];
    const failed = [];
    const usedNames = new Set();
    let firstError;
    for (const [index, { item, session, style }] of selected.entries()) {
      try {
        const readySession = await sessionWithFaceAnchors(session);
        const canvas = await renderForExport(item, readySession, resolution, style, workMaxDim);
        const blob = await encodeCanvas(canvas, format, quality, scale);
        const name = uniqueExportName(item.name.replace(/\.[^/.]+$/, '') + '-edited', format, usedNames);
        entries.push({ name, blob });
      } catch (error) {
        firstError ??= error;
        failed.push(item.name);
      }
      onProgress?.(index + 1, selected.length);
    }
    if (!entries.length) throw firstError ?? new Error('Không có ảnh để xuất.');
    return {
      failed,
      blob: await createZip(entries),
      name: sanitizeExportName(fileName?.trim().replace(/\.zip$/i, ''), 'LKMagic-Album') + '.zip',
    };
  };

  const handleCopyToClipboard = async (scale = 1, idSheetGrid = null, resolution = 'working') => {
    if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') return false;
    const imageBlob = activeExportCanvas(resolution, idSheetGrid)
      .then((canvas) => encodeCanvas(canvas, 'image/png', 1, idSheetGrid ? 1 : scale))
      .then((blob) => idSheetGrid ? withPrintDpi(blob) : blob);
    try {
      await Promise.all([
        imageBlob,
        navigator.clipboard.write([new ClipboardItem({ 'image/png': imageBlob })]),
      ]);
      return true;
    } catch {
      await imageBlob.catch(() => {});
      return false;
    }
  };

  const loadOverlayImage = async (pickedFile, kind) => {
    if (!pickedFile || !workDataRef.current) return;
    const job = imageJobs.start();
    let url;
    try {
      const file = await toEditableImageFile(pickedFile);
      url = URL.createObjectURL(file);
      const image = await readImage(url);
      if (!imageJobs.isCurrent(job)) return;
      if (kind === 'background') {
        const next = {
          ...latestParamsRef.current.bgState,
          mode: 'image',
          customBgUrl: null,
          customBgImg: image,
          customBgBlob: file,
        };
        setBgState(next);
        pushSnapshot(false, { bgState: next });
      } else {
        const next = {
          ...latestParamsRef.current.logoConfig,
          enabled: true,
          url: null,
          img: image,
          blob: file,
        };
        setLogoConfig(next);
        pushSnapshot(false, { logoConfig: next });
      }
    } catch {
      if (imageJobs.isCurrent(job)) setEditorNotice('Không đọc được ảnh đã chọn. Hãy thử một tệp khác.');
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  };

  const draftMessage = DRAFT_MESSAGES[draft.status];

  return (
    <div className="relative h-dvh w-full flex flex-col bg-[#0f1116] text-slate-100 frame-clip" onScroll={resetFrameScroll}>
      <input
        ref={fileInputRef}
        type="file"
        accept={IMAGE_FILE_ACCEPT}
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) handleFilesSelected(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={bgFileInputRef}
        type="file"
        accept={IMAGE_FILE_ACCEPT}
        className="hidden"
        onChange={(e) => {
          void loadOverlayImage(e.target.files?.[0], 'background');
          e.target.value = '';
        }}
      />
      <input
        ref={logoFileInputRef}
        type="file"
        accept={IMAGE_FILE_ACCEPT}
        className="hidden"
        onChange={(e) => {
          void loadOverlayImage(e.target.files?.[0], 'logo');
          e.target.value = '';
        }}
      />

      <TopBar
        hasImage={!!displayCanvas}
        onOpenFile={() => fileInputRef.current?.click()}
        onUndo={handleUndo}
        onRedo={handleRedo}
        canUndo={history.meta.canUndo}
        canRedo={history.meta.canRedo}
        splitView={splitView}
        onToggleSplit={() => setSplitView((v) => !v)}
        onCompareStart={() => setIsComparingOriginal(true)}
        onCompareEnd={() => setIsComparingOriginal(false)}
        inspecting={inspecting}
        onToggleInspection={() => setInspectionBackground((current) => current ? null : 'checkerboard')}
        zoom={zoom}
        onZoomIn={() => changeZoom((z) => Math.min(4, z * 1.25))}
        onZoomOut={() => changeZoom((z) => Math.max(Math.min(0.02, z), z / 1.25))}
        onZoomFit={handleZoomFit}
        onResetAll={handleResetAll}
        onOpenExport={() => setExportOpen(true)}
        showFilmstrip={showFilmstrip}
        onToggleFilmstrip={() => setShowFilmstrip((s) => !s)}
        imageCount={images.length}
        workMaxDim={workMaxDim}
        onChangeWorkMaxDim={(nextDimension) => {
          if (nextDimension === workMaxDim) return;
          markDraftDirty();
          setWorkMaxDim(nextDimension);
        }}
      />

      <div className="flex-1 flex min-h-0 flex-col md:flex-row">
        <LeftNav
          activeTab={activeTab}
          onSelectTab={(tab) => {
            setInspectionBackground(null);
            setActiveTab(tab);
            setMobilePanelOpen(true);
            if (tab !== 'crop') {
              setCropActive(false);
              setStraightenAngle(0);
            }
            if (tab !== 'background') {
              setBgMaskBrush('none');
            }
          }}
        />

        <div className="relative flex-1 flex flex-col min-w-0 min-h-0">
          <CanvasStage
            hasImage={!!displayCanvas}
            displayCanvas={displayCanvas}
            originalCanvas={originalCanvasState}
            imageSize={imageSize}
            zoom={zoom}
            setZoom={changeZoom}
            onViewportResize={handleViewportResize}
            pan={pan}
            setPan={setPan}
            splitView={splitView}
            isComparingOriginal={isComparingOriginal}
            inspectionBackground={inspectionBackground}
            onInspectionBackground={setInspectionBackground}
            onInspectionZoom={zoomAroundCentre}
            onZoomFit={handleZoomFit}
            isBrushActive={!inspecting && isBrushActive}
            brushSize={brushSize}
            onStrokeStart={handleStrokeStart}
            onStrokeMove={handleStrokeMove}
            onStrokeEnd={handleStrokeEnd}
            eraseMaskCanvas={!inspecting && activeTab === 'erase' && eraseMode === 'magic' ? eraseMaskCanvas : null}
            skinOverlayCanvas={inspecting ? null : skinOverlayCanvas}
            faceMarks={
              !inspecting && (activeTab === 'portrait' || activeTab === 'liquify') && currentFaces?.length > 1
                ? { faces: currentFaces, selected: selectedFace, onSelect: handleSelectFace }
                : null
            }
            patchActive={!inspecting && patchActive}
            patchRect={inspecting ? null : patch.rect}
            patchOffset={patch.offset}
            patchPreview={patch.previewCanvas}
            onPatchChange={patch.change}
            onPatchDragging={patch.setDragging}
            eraseMaskVersion={eraseMaskVersion}
            cloneSource={!inspecting && activeTab === 'erase' && eraseMode === 'clone' ? cloneSource : null}
            pickingCloneSource={!inspecting && activeTab === 'erase' && eraseMode === 'clone' && pickingCloneSource}
            onPickCloneSource={
              !inspecting && activeTab === 'erase' && eraseMode === 'clone'
                ? (x, y) => {
                    markDraftDirty();
                    setCloneSource({ x, y });
                    setPickingCloneSource(false);
                  }
                : null
            }
            cropActive={!inspecting && cropActive && activeTab === 'crop'}
            cropRect={cropRect}
            setCropRect={setCropRect}
            cropAspect={cropAspect}
            straightenAngle={!inspecting && activeTab === 'crop' ? straightenAngle : 0}
            canDragText={!inspecting && activeTab === 'text' && textConfig.enabled && !textConfig.repeatWatermark}
            textPos={{ x: textConfig.x, y: textConfig.y }}
            onDragText={(x, y) => {
              markDraftDirty();
              setTextConfig((t) => ({ ...t, x, y }));
            }}
            onCommitText={() => pushSnapshot(false)}
            onDropFiles={handleFilesSelected}
            onOpenFile={() => fileInputRef.current?.click()}
            onLoadSample={handleLoadSample}
          />

          {(imageLoadStatus || editorNotice || patchPreviewNotice) && (
            <div className="pointer-events-none absolute z-30 inset-x-3 top-3 flex justify-center">
              <p
                role={imageLoadStatus.startsWith('Đang') || patch.previewPending ? 'status' : 'alert'}
                className="max-w-md rounded-lg border border-amber-400/40 bg-[#1d2029] px-3 py-2 text-center text-sm text-amber-100 shadow-lg"
              >
                {imageLoadStatus || editorNotice || patchPreviewNotice}
              </p>
            </div>
          )}

          {showFilmstrip && images.length > 0 && (
            <Filmstrip
              images={images}
              activeImageId={activeImageId}
              onSelect={handleSelectImage}
              onRemove={handleRemoveImage}
              onAdd={() => fileInputRef.current?.click()}
            />
          )}
          {draftMessage && (
            <p
              role="status"
              className={`shrink-0 border-t border-[#252a37] bg-[#13161e] px-3 py-1 text-[11px] ${DRAFT_WARNING_STATES.includes(draft.status) ? 'text-amber-200' : 'text-slate-400'}`}
            >
              {draftMessage}
            </p>
          )}
        </div>

        <RightPanel
          activeTab={activeTab}
          mobilePanelOpen={!inspecting && mobilePanelOpen}
          onCloseMobilePanel={() => setMobilePanelOpen(false)}
          hasImage={!!displayCanvas}
          histogram={histogram}
          adjustments={adjustments}
          onAdjustChange={(nextAdj) => {
            editSetting('adjustments', setAdjustments)(nextAdj);
            editSetting('activePreset', setActivePreset)('custom');
          }}
          onCommitHistory={(overrides) => pushSnapshot(false, overrides)}
          activePreset={activePreset}
          onSelectPreset={(id, vals) => {
            const nextAdj = { ...vals };
            setActivePreset(id);
            setAdjustments(nextAdj);
            pushSnapshot(false, { adjustments: nextAdj, activePreset: id });
          }}
          onAutoEnhance={handleAutoEnhance}
          customPresets={customPresets}
          onSaveCustomPreset={handleSaveCustomPreset}
          onDeleteCustomPreset={handleDeleteCustomPreset}
          hasCopiedStyle={!!copiedStyle}
          onCopyStyle={handleCopyStyle}
          onPasteStyle={handlePasteStyle}
          onApplyStyleAll={handleApplyStyleAll}
          imageCount={images.length}
          beauty={beauty}
          setBeauty={editSetting('beauty', setBeauty)}
          brushTool={brushTool}
          setBrushTool={setBrushTool}
          onResetSkinRegion={handleResetSkinRegion}
          faceStatus={faceStatus}
          faceCount={currentFaces?.length ?? 0}
          faceThumbs={faceThumbs}
          selectedFace={selectedFace}
          onSelectFace={handleSelectFace}
          onFaceRetouch={handleFaceRetouch}
          brushSize={brushSize}
          setBrushSize={setBrushSize}
          brushStrength={brushStrength}
          setBrushStrength={setBrushStrength}
          liquifyMode={liquifyMode}
          setLiquifyMode={setLiquifyMode}
          onResetLiquify={() => {
            if (!origDataRef.current) return;
            cancelEraseJob();
            imageJobs.invalidate();
            workDataRef.current = cloneImageData(origDataRef.current);
            replaceMaskRef.current = new Uint8ClampedArray(origDataRef.current.width * origDataRef.current.height);
            invalidateFaces();
            cutoutAlphaRef.current = null;
            liquifySessionRef.current = null;
            brushStrokeRef.current = null;
            brushEditedRef.current = false;
            setHasCutoutMask(false);
            setBgMaskBrush('none');
            setEditorNotice('');
            pushSnapshot(true);
            setRenderTick((t) => t + 1);
          }}
          eraseMode={eraseMode}
          setEraseMode={setEraseMode}
          hasEraseMask={hasEraseMask}
          eraseProcessing={eraseProcessing}
          onApplyEraseMask={handleApplyEraseMask}
          onClearEraseMask={() => {
            cancelEraseJob();
            setEditorNotice('');
            handleClearEraseMask();
          }}
          cloneSource={cloneSource}
          pickingCloneSource={pickingCloneSource}
          setPickingCloneSource={setPickingCloneSource}
          cloneToneMatch={cloneToneMatch}
          setCloneToneMatch={setCloneToneMatch}
          patchRect={patch.rect}
          patchOffset={patch.offset}
          patchFeather={patch.feather}
          setPatchFeather={patch.setFeather}
          patchToneMatch={patch.toneMatch}
          setPatchToneMatch={patch.setToneMatch}
          patchFlip={patch.flip}
          setPatchFlip={patch.setFlip}
          onApplyPatch={patch.apply}
          onCancelPatch={patch.cancel}
          bgState={bgState}
          setBgState={editSetting('bgState', setBgState)}
          hasCutoutMask={hasCutoutMask}
          bgProcessing={bgProcessing}
          bgProgress={bgProgress}
          bgMaskBrush={bgMaskBrush}
          setBgMaskBrush={setBgMaskBrush}
          onRunAiBgRemoval={handleRunAiBgRemoval}
          onUploadBgImage={() => bgFileInputRef.current?.click()}
          onRotate={handleRotate}
          onFlip={handleFlip}
          straightenAngle={straightenAngle}
          setStraightenAngle={(value) => {
            setStraightenAngle(value);
            if (value !== 0) setCropActive(false);
          }}
          onApplyStraighten={handleApplyStraighten}
          cropAspect={cropAspect}
          onSelectCropAspect={handleSelectCropAspect}
          cropActive={cropActive}
          setCropActive={setCropActive}
          onApplyCrop={handleApplyCrop}
          textConfig={textConfig}
          setTextConfig={editSetting('textConfig', setTextConfig)}
          frameConfig={frameConfig}
          setFrameConfig={editSetting('frameConfig', setFrameConfig)}
          logoConfig={logoConfig}
          setLogoConfig={editSetting('logoConfig', setLogoConfig)}
          onUploadLogo={() => logoFileInputRef.current?.click()}
        />
      </div>

      <ExportModal
        isOpen={exportOpen}
        onClose={() => setExportOpen(false)}
        imageSize={imageSize}
        originalSize={sourceSize}
        fullResolutionSize={fullResolutionSize}
        defaultFileName={defaultFileName}
        displayCanvas={displayCanvas}
        imageCount={images.length}
        onExport={handleExport}
        onExportBatch={handleExportBatch}
        onCopyToClipboard={handleCopyToClipboard}
      />
      {draft.status === 'loading' && (
        <div role="status" className="absolute inset-0 z-50 grid place-items-center bg-[#0f1116] text-sm text-slate-200">
          Đang mở bản nháp…
        </div>
      )}
    </div>
  );
}
