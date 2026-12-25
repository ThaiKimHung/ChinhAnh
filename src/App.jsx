import React, { useState, useRef, useEffect, useLayoutEffect, useCallback, useMemo } from 'react';
import TopBar from './components/TopBar';
import LeftNav from './components/LeftNav';
import RightPanel from './components/RightPanel';
import CanvasStage from './components/CanvasStage';
import ExportModal from './components/ExportModal';
import Filmstrip from './components/Filmstrip';
import { ColorActions, ColorStrength } from './components/ColorActions';
import AlbumColorModal from './components/AlbumColorModal';
import { readReference, useColorStudio } from './hooks/useColorStudio';
import { createLayer, forgetStyles, prepareLayers, psdPageLimit, retainLayers, renderLayers } from './engine/layers';
import { PSD_EXPORT_PIXELS } from './engine/documentLimits';
import { explainError } from './engine/errorMessage';
import { adjustmentNames } from './engine/adjustment';
import { sampleAlbumPixels } from './engine/albumPreview';
import { layerCoverage, matchCurves, usesColors } from './engine/regionMatch';
import { addMask, colorAlpha, subjectMaskSource } from './engine/subjectMask';
import { queuedStyles } from './engine/colorEdits';
import samplePortraitUrl from './assets/studio-portrait-sample.jpg';
import { createImageJobGuard } from './engine/imageJobs';
import { advanceBrushStroke, createBrushStroke, finishBrushStroke } from './engine/brushStroke';
import { createToneStroke, toneBrushDab } from './engine/toneBrush';
import { applyStyleToSession, HISTORY_MAX_ENTRIES, sameSettings, trimSessions } from './engine/history';
import {
  createZip,
  downloadBlob,
  encodeCanvas,
  extensionForFormat,
  getTransformedSize,
  isSupportedCanvasSize,
  legacyReplaceMask,
  sanitizeExportName,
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
  computeHistogram,
} from './engine/imagePipeline';
import { applyCloneStampStroke, cloneOffset } from './engine/inpaint';
import {
  beginLiveStroke,
  cloneSkinOverride,
  copySkinMask,
  createSkinOverride,
  endLiveStroke,
  getEffectiveSkinMask,
  getImageRevision,
  getOverrideRevision,
  isSkinMaskReady,
  paintSkinOverride,
  prepareSkinMask,
  rebuildSkinMask,
  settleSkinMask,
} from './engine/skinMask';
import { generateIdSheet, withPrintDpi } from './engine/idPhoto';
import { withCredit } from './engine/credit';
import { hasPerspective, lensPreview, NO_PERSPECTIVE } from './engine/perspective';
import { createLiquifySession, liquifyDab } from './engine/liquify';
import { brushOrigins, createOriginMap, forgetOrigins, isBlank, isOriginMap, transformOrigins } from './engine/originMap';
import { noteCopy, sameBytes, samePhoto, snapshotBuffers, snapshotLiveSession } from './engine/drafts';
import { detectFaces } from './engine/faceJob';
import { biggestFace, reconcileFaceEdits, resolveFaceSession, retouchFacesSteps, transformFaceEdits } from './engine/faces';
import { hasBeautyEffect, sharedBeauty } from './engine/beautyWeights';
import { DOCUMENT_FILE_ACCEPT, IMAGE_FILE_ACCEPT, isHeicFile, isImageFile, isPsdFile, isRawFile, openDocument, toEditableImageFile } from './engine/imageFiles';
import {
  cloneImageData,
  imageDataToCanvas,
  readImage,
  resetFrameScroll,
  skinRegionOverlay,
  transformAlphaMask,
  transformSkinOverride,
} from './engine/canvasUtils';
import { openPhoto } from './engine/openPhoto';
import { brushScale as brushScaleOf, detectDefaultWorkMaxDim } from './engine/workingSize';
import { transformPhotos } from './engine/transformPhotos';
import { prepareCutoutModel } from './engine/cutoutJob';
import { isPreviewGpuBusy, warmUpGpu } from './engine/gpuPipeline';
import { hasOverlay, prepareCutout, quickColorCanvas, renderCompositeCanvas, renderForExport, cutoutRevision, touchCutoutMask } from './engine/renderComposite';
import { useEditorHistory } from './hooks/useEditorHistory';
import { useCustomPresets } from './hooks/useCustomPresets';
import { useEditorShortcuts } from './hooks/useEditorShortcuts';
import { useViewportZoom } from './hooks/useViewportZoom';
import { useFaceDetection } from './hooks/useFaceDetection';
import { useLiquifyLock } from './hooks/useLiquifyLock';
import { usePointSelection } from './hooks/usePointSelection';
import { useEraseAi } from './hooks/useEraseAi';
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
const HISTOGRAM_DELAY_MS = 180;
const RETOUCH_SLICE_MS = 8;
const INTERRUPTIONS = ['pointerdown', 'keydown', 'drop', 'paste', 'pagehide'];
const BUFFERS = ['workData', 'cutoutAlpha', 'skinOverride', 'replaceMask', 'originMap'];
const SETTINGS = ['adjustments', 'beauty', 'bgState', 'textConfig', 'frameConfig', 'logoConfig', 'designLayers'];

async function sessionWithFaceAnchors(session) {
  const indices = Object.keys(session?.beauty?.perFace ?? {});
  if (session?.faceRefresh) {
    return resolveFaceSession(session, detectFaces).catch((error) => {
      if (indices.length) throw error;
      return { ...session, faceRefresh: null }; // nobody has settings of their own to lose
    });
  }
  if (!indices.length || indices.every((index) => session.faces?.[index])) return session;
  const faces = await detectFaces(session.workData).catch(() => []);
  if (!indices.every((index) => faces[index])) {
    throw new Error('Chưa nhận diện lại đủ khuôn mặt để giữ các chỉnh sửa riêng.');
  }
  return { ...session, faces };
}

const NO_LAYER_TOOL = { id: null, mode: 'move', size: 15, colorRange: 30, addColor: false };

export default function App() {
  const fileInputRef = useRef(null);
  const addToFilmstrip = useCallback(() => fileInputRef.current?.click(), []);
  const bgFileInputRef = useRef(null);
  const logoFileInputRef = useRef(null);

  // Loaded images list (filmstrip) & per-image sessions
  const [images, setImages] = useState([]);
  const [activeImageId, setActiveImageId] = useState(null);
  const activeItem = images.find((item) => item.id === activeImageId);
  const [showFilmstrip, setShowFilmstrip] = useState(true);
  const [workMaxDim, setWorkMaxDim] = useState(detectDefaultWorkMaxDim);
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
  const cutoutAlphaRef = useRef(null);
  const replaceMaskRef = useRef(null);
  const originMapRef = useRef(null); // where moved pixels came from, only for a 16-bit photo
  const deepPhoto = activeItem?.colorInfo?.base?.data instanceof Uint16Array;
  // Manual corrections to the automatic skin mask ("Thêm/Bớt vùng da" brushes).
  const skinOverrideRef = useRef(null);
  const [skinOverlayCanvas, setSkinOverlayCanvas] = useState(null);
  const [originalData, setOriginalData] = useState(null);
  const [hasCutoutMask, setHasCutoutMask] = useState(false);

  // Undo / Redo history (memory-bounded)
  const history = useEditorHistory();

  // Display canvas & histogram passed to CanvasStage / RightPanel
  const [display, setDisplay] = useState(null);
  const displayCanvas = display?.canvas ?? null;
  const [histogram, setHistogram] = useState(null);
  const [imageSize, setImageSize] = useState(null);
  const [renderTick, setRenderTick] = useState(0);
  const cutoutCacheRef = useRef({});
  const latestRenderRef = useRef(null);
  const transformQueueRef = useRef({ waiting: [], last: Promise.resolve() });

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
  const presetLibrary = useCustomPresets();
  const { customPresets, addPreset, deletePreset } = presetLibrary;
  const [copiedStyle, setCopiedStyle] = useState(null);

  // Brush & Liquify
  const [brushTool, setBrushTool] = useState('none');
  const [toneRange, setToneRange] = useState('midtones');
  const [liquifyMode, setLiquifyMode] = useState('push');
  const [brushSize, setBrushSize] = useState(44);
  // Brush sizes are in working pixels: a larger working copy keeps the same part of the photo under the brush.
  const brushScale = brushScaleOf(imageSize?.width, imageSize?.height);
  const lastBrushScale = useRef(1);
  useEffect(() => {
    const ratio = brushScale / lastBrushScale.current;
    lastBrushScale.current = brushScale;
    if (ratio !== 1) setBrushSize((size) => Math.round(size * ratio));
  }, [brushScale]);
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
  const [cloneTurn, setCloneTurn] = useState({ angle: 0, scale: 100, flip: false });

  // Cut & paste (patch) tool: a rectangle of the photo moved over another spot

  // Background removal & refinement brush
  const [bgState, setBgState] = useState({ ...DEFAULT_BG_STATE });
  const [bgMaskBrush, setBgMaskBrush] = useState('none'); // 'none' | 'keep' | 'keep-direct' | 'erase'

  // Crop & Straighten
  const [cropActive, setCropActive] = useState(false);
  const [cropAspect, setCropAspect] = useState('free');
  const [cropRect, setCropRect] = useState({ x: 10, y: 10, w: 80, h: 80 });
  const [straightenAngle, setStraightenAngle] = useState(0);
  const [perspective, setPerspective] = useState(NO_PERSPECTIVE);

  // Text, Frame & Logo
  const [textConfig, setTextConfig] = useState({ ...DEFAULT_TEXT });
  const [frameConfig, setFrameConfig] = useState({ ...DEFAULT_FRAME });
  const [designLayers, setDesignLayers] = useState([]);
  const [layerTool, setLayerTool] = useState(NO_LAYER_TOOL);
  const selectedLayer = designLayers.find(layer => layer.id === layerTool.id)
    ?? designLayers.findLast(layer => layer.visible) ?? designLayers.at(-1);
  const currentTool = selectedLayer?.id === layerTool.id ? layerTool
    : { ...layerTool, id: selectedLayer?.id ?? null, mode: 'move' };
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
    designLayers,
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
      designLayers,
      imageSize,
      sourceSize,
    };
  }, [adjustments, activePreset, beauty, bgState, textConfig, frameConfig, logoConfig, designLayers, imageSize, sourceSize]);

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
    retryKey: activeTab,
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
      const buffers = includePixels || !prevEntry
        ? snapshotBuffers({
            workData: workDataRef.current,
            origData: origDataRef.current,
            cutoutAlpha: cutoutAlphaRef.current,
            skinOverride: skinOverrideRef.current,
            replaceMask: replaceMaskRef.current,
            originMap: originMapRef.current,
          }, prevEntry)
        : prevEntry;
      // Releasing a slider that did not move, or a brush that changed nothing, is not
      // an edit: recording it would waste undo steps and lose everything that can be redone.
      if (prevEntry && p.activePreset === prevEntry.activePreset && origDataRef.current === prevEntry.origData &&
          SETTINGS.every((key) => sameSettings(p[key], prevEntry[key])) &&
          BUFFERS.every((key) => buffers[key] === prevEntry[key])) return;
      markDraftDirty();
      pixelEditVersionRef.current++;

      const entry = {
        ...Object.fromEntries(BUFFERS.map((key) => [key, buffers[key]])),
        origData: origDataRef.current,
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
        designLayers: p.designLayers,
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

  // Drawn only while the original is being looked at.
  const showsOriginal = splitView || isComparingOriginal;
  const pickingColor = activeTab === 'design' && !showsOriginal && selectedLayer?.type === 'adjustment' &&
    !selectedLayer.locked && selectedLayer.visible && currentTool.mode === 'color';
  // A straighten or perspective slider is set: the stage turns its picture as a whole.
  const turnPreview = activeTab === 'crop' && inspectionBackground === null && !exportOpen &&
    !!(straightenAngle || hasPerspective(perspective));
  const originalCanvas = useMemo(() => {
    if (!showsOriginal || !originalData) return null;
    const canvas = imageDataToCanvas(originalData);
    if (activeItem?.psdLayers && !turnPreview) renderLayers(canvas.getContext('2d'), activeItem.psdLayers);
    return canvas;
  }, [originalData, showsOriginal, activeItem, turnPreview]);
  const lens = turnPreview ? perspective.lens : 0;
  const bentCanvas = useMemo(() => (lens && displayCanvas ? lensPreview(displayCanvas, lens) : null), [displayCanvas, lens]);
  const bentOriginal = useMemo(() => (lens && originalCanvas ? lensPreview(originalCanvas, lens) : null), [originalCanvas, lens]);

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

  /** The origin map to record an edit in: null for an 8-bit photo, and for a draft whose earlier edits were not recorded. */
  const ensureOriginMap = useCallback(() => {
    const replace = deepPhoto ? ensureReplaceMask() : null;
    if (!replace) return null;
    if (!originMapRef.current || !isOriginMap(originMapRef.current, workDataRef.current)) {
      originMapRef.current = isBlank(replace) ? createOriginMap(replace.length) : null;
    }
    return originMapRef.current;
  }, [deepPhoto, ensureReplaceMask]);

  /** After pixels in workDataRef changed: drop stale jobs, record history, re-render. */
  const commitPixelEdit = useCallback(() => {
    imageJobs.invalidate();
    invalidateFaces();
    pushSnapshot(true);
    setRenderTick((t) => t + 1);
  }, [imageJobs, invalidateFaces, pushSnapshot]);

  const handleInpainted = useCallback((pixels, mask, sources) => {
    const origins = ensureOriginMap(); // before the mask is painted
    const replace = ensureReplaceMask();
    if (replace && mask) {
      for (let i = 0; i < mask.length; i++) if (mask[i]) replace[i] = 255;
      if (origins) forgetOrigins(origins, mask, pixels.width, sources);
    }
    workDataRef.current = pixels;
    commitPixelEdit();
  }, [commitPixelEdit, ensureOriginMap, ensureReplaceMask]);

  const { mask: lockRef, canvas: lockCanvas, version: lockVersion, mode: lockMode, setMode: setLockMode,
    paint: paintLock, restore: restoreLock, finish: finishLock } = useLiquifyLock(workDataRef, markDraftDirty);
  const eraseAi = useEraseAi(activeTab === 'erase' && eraseMode === 'magic' && !!displayCanvas);
  const {
    maskCanvas: eraseMaskCanvas,
    version: eraseMaskVersion,
    hasMask: hasEraseMask,
    processing: eraseProcessing,
    cancelJob: cancelInpaint,
    reset: resetEraseMask,
    transform: transformEraseMask,
    drop: dropEraseMask,
    capture: captureEraseMask,
    restore: restoreEraseMask,
    paintSegment: paintEraseMaskSegment,
    finishSubtract, mergeSelection,
    clear: handleClearEraseMask,
    apply: handleApplyEraseMask,
  } = useEraseMask({
    brushSize,
    useAi: eraseAi.usable,
    traced: deepPhoto,
    workDataRef,
    imageJobs,
    markDraftDirty,
    onInpainted: handleInpainted,
    onNotice: setEditorNotice,
  });

  const point = usePointSelection(activeTab === 'erase' && eraseMode === 'magic', activeImageId, workDataRef, imageJobs, mergeSelection);
  const cancelPoint = point.cancel;
  const cancelEraseJob = useCallback(() => {
    cancelPoint();
    cancelInpaint();
  }, [cancelPoint, cancelInpaint]);
  const pickingObject = activeTab === 'erase' && eraseMode === 'magic' && point.mode === 'point';
  const subtracting = point.mode === 'subtract';

  const handleCutoutMask = useCallback((alpha, { id, source, revision }) => {
    // The cutout only fits the pixels it was made from; switching photos copies them.
    const fits = (pixels) => pixels === source
      ? getImageRevision(source) === revision
      : pixels.width === source.width && pixels.height === source.height && sameBytes(pixels.data, source.data);
    const other = sessionsRef.current[id];
    if (loadedImageIdRef.current !== id) {
      if (!other || !fits(other.workData)) return;
      const mode = other.bgState.mode === 'original' ? 'transparent' : other.bgState.mode;
      const session = applyStyleToSession(other, { cutoutAlpha: alpha, bgState: { ...other.bgState, mode } });
      sessionsRef.current[id] = { ...session, hasCutoutMask: true };
      markDraftDirty();
      return;
    }
    if (!workDataRef.current || !fits(workDataRef.current)) {
      setEditorNotice('Ảnh đã được chỉnh trong lúc tách nền. Hãy chạy lại Tách nền AI.');
      return;
    }
    cutoutAlphaRef.current = alpha;
    setHasCutoutMask(true);
    const current = latestParamsRef.current.bgState;
    const nextBg = { ...current, mode: current.mode === 'original' ? 'transparent' : current.mode };
    setBgState(nextBg);
    pushSnapshot(true, { bgState: nextBg });
    setRenderTick((t) => t + 1);
  }, [markDraftDirty, pushSnapshot]);

  const {
    processing: bgProcessing,
    progress: bgProgress,
    run: handleRunAiBgRemoval,
    start: findSubject,
    noteImageSwitch: noteBgImageSwitch,
  } = useBackgroundRemoval({ workDataRef, imageJobs, onMask: handleCutoutMask, onError: setEditorNotice });

  const captureCurrentSession = useCallback(() => {
    if (!workDataRef.current) return null;
    const p = latestParamsRef.current;
    return {
      origData: origDataRef.current,
      workData: workDataRef.current,
      cutoutAlpha: cutoutAlphaRef.current,
      hasCutoutMask: !!cutoutAlphaRef.current,
      skinOverride: skinOverrideRef.current,
      replaceMask: replaceMaskRef.current,
      originMap: originMapRef.current,
      faces: facesRef.current,
      faceRefresh: faceRefreshRef.current,
      selectedFace: selectedFaceRef.current,
      ...captureEraseMask(),
      liquifyLock: lockRef.current,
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
      designLayers: p.designLayers,
      ...history.snapshot(),
      geometry: geometryRef.current,
    };
  }, [captureEraseMask, lockRef, cloneSource, faceRefreshRef, facesRef, history, selectedFaceRef]);

  const saveCurrentSession = useCallback((imgId) => {
    if (!imgId || loadedImageIdRef.current !== imgId) return;
    const session = captureCurrentSession();
    if (!session) return;
    const others = { ...sessionsRef.current };
    delete others[imgId];
    // Last = most recently open.
    const saved = snapshotLiveSession(session);
    if (!saved.hasEraseMask) saved.eraseMaskCanvas = null;
    sessionsRef.current = trimSessions({ ...others, [imgId]: saved });
  }, [captureCurrentSession]);

  const restoreSession = useCallback(
    (imgId) => {
      const saved = sessionsRef.current[imgId];
      if (!saved) return false;
      const pending = queuedStyles(pendingStyleByIdRef.current[imgId]);
      const s = pending.reduce(applyStyleToSession, saved);
      if (pending.length) {
        delete pendingStyleByIdRef.current[imgId];
      }
      // Saved again when another photo is opened; until then it would only keep old undo steps alive.
      delete sessionsRef.current[imgId];

      origDataRef.current = s.origData;
      workDataRef.current = cloneImageData(s.workData);
      noteCopy(workDataRef.current, s.workData);
      copySkinMask(s.workData, workDataRef.current);
      updateGeometry(s.geometry || []);
      installFaces(imgId, workDataRef.current, s.geometry || [], s.faces, s.selectedFace, s.faceRefresh);
      setOriginalData(s.origData);
      cutoutAlphaRef.current = s.cutoutAlpha ? new Uint8ClampedArray(s.cutoutAlpha) : null;
      skinOverrideRef.current = cloneSkinOverride(s.skinOverride);
      replaceMaskRef.current = s.replaceMask?.slice() ?? null;
      originMapRef.current = s.originMap?.slice() ?? null;
      setHasCutoutMask(s.hasCutoutMask);

      restoreLock(s.liquifyLock);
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
      setDesignLayers(s.designLayers ?? []);
      setLogoConfig(s.logoConfig || { ...DEFAULT_LOGO });
      setBgMaskBrush('none');
      const size = s.imageSize ?? { width: s.workData.width, height: s.workData.height };
      const source = s.sourceSize ?? size;
      setImageSize(size);
      setSourceSize(source);
      latestParamsRef.current = { ...latestParamsRef.current, beauty: s.beauty, imageSize: size, sourceSize: source };
      setCropActive(false);
      setCropRect({ x: 10, y: 10, w: 80, h: 80 });
      setStraightenAngle(0);
      setPerspective(NO_PERSPECTIVE);
      loadedImageIdRef.current = imgId;
      setImageLoadStatus('');
      fitZoomToScreen(size.width, size.height);
      setRenderTick((t) => t + 1);
      return true;
    },
    [fitZoomToScreen, history, installFaces, restoreEraseMask, restoreLock, updateGeometry]
  );

  const loadImage = useCallback(
    async (item, targetId, maxDimension = workMaxDim, persistOnLoad = true) => {
      const job = imageJobs.start();
      setImageLoadStatus('Đang mở ảnh…');
      try {
        const { data: imgData, originalSize } = await openPhoto(item, maxDimension);
        if (!imageJobs.isCurrent(job)) return;
        if (!maxDimension && !isSupportedCanvasSize(originalSize)) {
          setEditorNotice('Ảnh gốc quá lớn cho canvas. Ảnh được mở ở chế độ chỉnh tối đa 2400 px.');
        }
        const { width: w, height: h } = imgData;

        origDataRef.current = imgData;
        workDataRef.current = cloneImageData(imgData);
        noteCopy(workDataRef.current, imgData);
        updateGeometry([]);
        setOriginalData(imgData);
        cutoutAlphaRef.current = null;
        skinOverrideRef.current = null;
        replaceMaskRef.current = new Uint8ClampedArray(w * h);
        originMapRef.current = null;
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
          ...snapshotBuffers({ workData: imgData, origData: imgData, cutoutAlpha: null, skinOverride: null, replaceMask: replaceMaskRef.current }),
          origData: imgData,
          adjustments: { ...DEFAULT_ADJUSTMENTS },
          activePreset: 'original',
          beauty: { ...DEFAULT_BEAUTY },
          bgState: initBg,
          textConfig: initText,
          frameConfig: initFrame,
          logoConfig: initLogo,
          designLayers: item.psdLayers ?? [],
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
        setDesignLayers(original.designLayers);
        setBgMaskBrush('none');
        setCropActive(false);
        setStraightenAngle(0);
        setPerspective(NO_PERSPECTIVE);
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
    setLayerTool(NO_LAYER_TOOL);
    brushStrokeRef.current = null;
    brushEditedRef.current = false;
    loadedImageIdRef.current = null;
    liquifySessionRef.current = null;
    smoothSessionRef.current = null;
    setActiveImageId(item?.id ?? null);
    setEditorNotice(item?.psdWarnings?.join(' ') || '');
    if (item?.psdLayers?.length) {
      setActiveTab('design');
      setMobilePanelOpen(true);
      setInspectionBackground(null);
      setSplitView(false);
    }
    setImageLoadStatus('');
    noteBgImageSwitch();
    cutoutCacheRef.current = {};
    setDisplay(null);
    setHistogram(null);
    if (item && restoreSession(item.id)) return;

    origDataRef.current = null;
    workDataRef.current = null;
    cutoutAlphaRef.current = null;
    skinOverrideRef.current = null;
    replaceMaskRef.current = null;
    originMapRef.current = null;
    installFaces(item?.id, null, [], null);
    dropEraseMask();
    restoreLock();
    updateGeometry([]);
    history.reset();
    setOriginalData(null);
    setDisplay(null);
    setHistogram(null);
    setImageSize(null);
    setSourceSize(null);
    setHasCutoutMask(false);
    if (item) void loadImage(item, item.id, maxDimension, persistOnLoad);
  }, [cancelEraseJob, dropEraseMask, restoreLock, history, imageJobs, installFaces, loadImage, noteBgImageSwitch, restoreSession, updateGeometry]);

  const handleSelectImage = useCallback(
    (item) => {
      if (!draftReadyRef.current || item.id === loadedImageIdRef.current) return;
      markDraftDirty();
      saveCurrentSession(imageJobs.activeId);
      showImage(item);
    },
    [draftReadyRef, imageJobs, markDraftDirty, saveCurrentSession, showImage]
  );

  const launchFilesRef = useRef([]); // picked while the draft is still loading
  const handleFilesSelected = useCallback(
    async (fileList, copyPixels) => {
      const picked = Array.from(fileList).filter(file => isImageFile(file) || isPsdFile(file));
      if (!picked.length) {
        if (fileList.length) setEditorNotice('Tệp đã chọn không phải ảnh được hỗ trợ. Hãy chọn JPG, PNG, WebP, HEIC, RAW máy ảnh, PSD hoặc PSB.');
        return;
      }
      if (!draftReadyRef.current) {
        launchFilesRef.current.push(...picked); // opened once the draft is there
        return;
      }
      if (picked.some(isHeicFile)) setImageLoadStatus('Đang chuyển ảnh HEIC…');
      const files = [];
      const errors = [];
      // Decode one document at a time to avoid simultaneous full-size PSD buffers.
      for (const file of picked) {
        if (isPsdFile(file)) setImageLoadStatus('Đang mở các lớp trong tệp PSD…');
        if (isRawFile(file)) setImageLoadStatus('Đang giải mã RAW trên máy… ' + file.name);
        try {
          const document = await openDocument(file);
          if (copyPixels?.data instanceof Uint16Array) {
            document.colorInfo = { bits: 16, space: 'srgb', base: copyPixels };
          }
          files.push(document);
        } catch (error) {
          const message = isRawFile(file) ? explainError(error, 'Không giải mã được RAW. Hãy thử bản DNG.').message
            : isPsdFile(file)
            ? explainError(error, 'Không đọc được PSD. Hãy thử tệp RGB 8 bit.').message
            : 'Không đọc được ảnh HEIC. Hãy chuyển sang JPG rồi thử lại.';
          errors.push(file.name + ' — ' + message);
        }
      }
      if (!files.length) {
        setImageLoadStatus('');
        setEditorNotice(errors.join(' '));
        return;
      }
      markDraftDirty();
      saveCurrentSession(imageJobs.activeId);

      const newItems = files.map((document) => ({
        ...document,
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        url: URL.createObjectURL(document.blob),
        isObjectUrl: true,
      }));
      setImages((prev) => [...prev, ...newItems]);
      showImage(newItems[0]);
      if (errors.length) setEditorNotice([...(newItems[0].psdWarnings ?? []), ...errors].join(' '));
    },
    [draftReadyRef, imageJobs, markDraftDirty, saveCurrentSession, showImage]
  );

  const startDesign = async (width, height) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    if (!blob) return setEditorNotice('Không tạo được trang mới. Hãy thử lại.');
    await handleFilesSelected([new File([blob], `Thiet-ke-${width}x${height}.png`, { type: 'image/png' })]);
    selectTab('design');
  };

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
    setCopiedStyle,
    showImage,
    sampleUrl: samplePortraitUrl,
  });

  useEffect(() => warmUpGpu(), []);
  const canCutOut = activeTab === 'background' && !!displayCanvas;
  useEffect(() => {
    if (canCutOut) prepareCutoutModel();
  }, [canCutOut]);

  // Files opened with the installed app ("Open with…" / file handlers).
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

  const studio = useColorStudio({
    activeImageId, images, activeTab, adjustments, activePreset, history, pushSnapshot,
    workDataRef, facesRef, latestParamsRef, loadedImageIdRef, sessionsRef, pendingStyleByIdRef,
    markDraftDirty, setAdjustments, setActivePreset, setBeauty, ensureFaces,
  });

  useDraftAutosave({
    draft,
    images,
    activeImageId,
    workMaxDim,
    copiedStyle,
    loadedImageIdRef,
    sessionsRef,
    pendingStyleByIdRef,
    captureCurrentSession,
    triggers: [
      activePreset, adjustments, beauty, bgState, cloneSource, eraseMaskVersion, lockVersion,
      frameConfig, history.meta, logoConfig, designLayers, renderTick, selectedFace, textConfig, studio.receipt,
    ],
  });

  const editorRenderOptions = useCallback((workData, cutoutAlpha = cutoutAlphaRef.current) => ({
    workData,
    cutoutAlpha,
    skinOverride: skinOverrideRef.current,
    faces: currentFaces,
    adjustments,
    beauty,
    bgState,
    textConfig,
    frameConfig,
    logoConfig,
    designLayers,
  }), [adjustments, beauty, bgState, currentFaces, frameConfig, logoConfig, designLayers, textConfig]);

  const renderEditorCanvas = useCallback(
    (workData, cutoutAlpha) => renderCompositeCanvas(editorRenderOptions(workData, cutoutAlpha)),
    [editorRenderOptions]
  );

  const previewQueue = useRef({ frame: null, draw: null });
  const lastColorEdit = useRef(null);
  const colorPanelActive = activeTab === 'color';
  useEffect(() => {
    const queue = previewQueue.current;
    return () => {
      cancelAnimationFrame(queue.frame);
      queue.frame = null;
      queue.draw = null;
    };
  }, []);

  // Re-render pipeline throttled with requestAnimationFrame. A cutout too slow for
  // that is previewed first; the exact one is made in the background once things are quiet.
  useEffect(() => {
    const workData = workDataRef.current;
    if (!workData || loadedImageIdRef.current !== activeImageId) {
      lastColorEdit.current = null;
      return;
    }
    const previous = lastColorEdit.current;
    const now = performance.now();
    const quick = colorPanelActive && previous?.source === workData &&
      previous.adjustments !== adjustments && now - previous.at < SETTLE_MS;
    lastColorEdit.current = colorPanelActive ? { source: workData, at: now, adjustments } : null;
    let settleTimer;
    const superseded = new AbortController();
    const cache = cutoutCacheRef.current;
    latestRenderRef.current = null;
    const render = (preview) => {
      if (loadedImageIdRef.current !== activeImageId || workDataRef.current !== workData) return;
      const options = editorRenderOptions(workData);
      // The stage turns this picture as a whole, but applying it moves the photo alone.
      if (turnPreview) Object.assign(options, { textConfig: {}, frameConfig: {}, logoConfig: {},
        designLayers: designLayers.filter(layer => layer.type === 'adjustment' && !layer.clipping),
        bgState: bgState.mode === 'image' ? { ...bgState, mode: 'transparent' } : bgState });
      const fastCanvas = preview && quick ? quickColorCanvas(options, cache) : null;
      if (!fastCanvas) cache.quick = null;
      const canvas = fastCanvas ?? renderCompositeCanvas({ ...options, cache, preview, keepStyles: true });
      latestRenderRef.current = canvas;
      setDisplay({ canvas, source: workData, revision: getImageRevision(workData), photoOnly: turnPreview });
      if (!canvas.isPreview) return;
      settleTimer = setTimeout(async () => {
        if (!fastCanvas) await prepareCutout(options, cache, superseded.signal).catch(() => {});
        if (!superseded.signal.aborted) render(false);
      }, SETTLE_MS);
    };
    // Replace the work instead of cancelling the frame. Continuous input
    // must not indefinitely postpone drawing the latest preset.
    const queue = previewQueue.current;
    const renderSoon = () => {
      queue.draw = () => {
        if (!superseded.signal.aborted) render(true);
      };
      if (queue.frame !== null) return;
      const flush = () => {
        queue.frame = null;
        if (!queue.draw) return;
        if (isPreviewGpuBusy()) {
          queue.frame = requestAnimationFrame(flush);
          return;
        }
        const draw = queue.draw;
        queue.draw = null;
        draw();
      };
      queue.frame = requestAnimationFrame(flush);
    };

    if (!hasBeautyEffect(beauty) || isSkinMaskReady(workData, currentFaces)) renderSoon();
    else {
      // Analysing the whole photo for skin at once would freeze the page.
      void prepareSkinMask(workData, currentFaces).then(() => {
        if (!superseded.signal.aborted) renderSoon();
      });
    }

    return () => {
      queue.draw = null;
      clearTimeout(settleTimer);
      superseded.abort();
    };
  }, [activeImageId, adjustments, beauty, colorPanelActive, currentFaces, editorRenderOptions, renderTick, hasCutoutMask, turnPreview, designLayers, bgState]);

  // The skin sliders need the skin mask: have it ready before the first one moves.
  useEffect(() => {
    const workData = workDataRef.current;
    if (workData && activeTab === 'portrait' && currentFaces) void prepareSkinMask(workData, currentFaces);
  }, [activeTab, currentFaces, renderTick]);

  // A render that was replaced takes up graphics memory (48 MB for 12 MP) until the
  // browser gets round to collecting it; exports may still be using theirs.
  const exportOpenRef = useRef(false);
  useLayoutEffect(() => {
    exportOpenRef.current = exportOpen;
  }, [exportOpen]);
  // Kept layer styles hold on to the pictures of their layers.
  useEffect(() => forgetStyles, [activeImageId]);

  useEffect(() => () => {
    if (!displayCanvas || displayCanvas.workingWidth || exportOpenRef.current) return;
    displayCanvas.width = 0;
    displayCanvas.height = 0;
  }, [displayCanvas]);

  // Only the colour panel shows the histogram, and reading pixels back makes the GPU wait.
  useEffect(() => {
    if (!displayCanvas || activeTab !== 'color') return;
    // Debounce instead of sampling mid-drag. A readback can block input
    // until every queued GPU pass has finished, even on a tiny thumbnail.
    const timer = setTimeout(() => {
      if (displayCanvas === latestRenderRef.current) setHistogram(computeHistogram(displayCanvas));
    }, HISTOGRAM_DELAY_MS);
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
      const sameGeometry = origDataRef.current === entry.origData;
      const savedFaces = entry.faces === undefined && sameGeometry ? facesRef.current : entry.faces ?? null;
      const savedSelection = entry.selectedFace === undefined && sameGeometry ? selectedFaceRef.current : entry.selectedFace;
      workDataRef.current = cloneImageData(entry.workData);
      noteCopy(workDataRef.current, entry.workData);
      copySkinMask(entry.workData, workDataRef.current);
      refineSkinMask(workDataRef.current);
      origDataRef.current = entry.origData;
      setOriginalData(entry.origData);
      cutoutAlphaRef.current = entry.cutoutAlpha ? new Uint8ClampedArray(entry.cutoutAlpha) : null;
      skinOverrideRef.current = cloneSkinOverride(entry.skinOverride);
      replaceMaskRef.current = entry.replaceMask?.slice() ?? null;
      originMapRef.current = entry.originMap?.slice() ?? null;
      updateGeometry(entry.geometry || []);
      installFaces(loadedImageIdRef.current, workDataRef.current, entry.geometry || [], savedFaces, savedSelection, entry.faceRefresh);
      imageJobs.invalidate();
      setHasCutoutMask(!!entry.cutoutAlpha);

      const w = entry.workData.width;
      const h = entry.workData.height;
      const prevSize = latestParamsRef.current.imageSize;
      const resized = !prevSize || prevSize.width !== w || prevSize.height !== h;
      if (resized || !sameGeometry) {
        resetEraseMask(w, h);
        restoreLock();
      }
      if (resized) {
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
      setDesignLayers(entry.designLayers ?? []);
      setLogoConfig(entry.logoConfig ? { ...entry.logoConfig } : { ...DEFAULT_LOGO });
      setRenderTick((t) => t + 1);
    },
    [cancelEraseJob, facesRef, fitZoomToScreen, imageJobs, installFaces, markDraftDirty, refineSkinMask, resetEraseMask, restoreLock, selectedFaceRef, updateGeometry]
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
    onBrushSize: (delta) => setBrushSize((s) => Math.min(Math.round(180 * brushScale), Math.max(Math.round(8 * brushScale), s + Math.round(delta * brushScale)))),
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
    ensureOriginMap,
  });
  const patchPreviewNotice = patch.previewPending ? 'Đang dựng bản xem trước…'
    : patch.previewFailed ? 'Không thể dựng bản xem trước miếng vá.' : '';
  const isBrushActive =
    (activeTab === 'portrait' && brushTool !== 'none') ||
    activeTab === 'liquify' ||
    (activeTab === 'erase' && !patchActive && !pickingObject) ||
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
      const origins = ensureOriginMap();
      session = { work: workData, matte, skinOverride, version: pixelEditVersionRef.current,
        field: createLiquifySession(workData, matte, replace, skinOverride, origins) };
      liquifySessionRef.current = session;
    }
    return session;
  }, [ensureOriginMap, ensureReplaceMask]);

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
  }, [cancelEraseJob, ensureLiquifySession, ensureReplaceMask, facesRef, imageJobs, lockRef, pushSnapshot, refineSkinMask, selectedFaceRef]);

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
      applyCloneStampStroke(workData, x, y, dx, dy, brushSize, strength, cloneToneMatch, bgState.mode !== 'original' ? cutoutAlphaRef.current : null, ensureReplaceMask(), origins, turn);
    } else if (activeTab === 'background' && bgMaskBrush !== 'none' && cutoutAlphaRef.current) {
      const { width, height } = workData;
      applyAlphaMaskBrushStroke(cutoutAlphaRef.current, width, height, x, y, brushSize, strength, bgMaskBrush, workData);
      touchCutoutMask(cutoutAlphaRef.current);
      liquifySessionRef.current = null;
    } else {
      return false;
    }
    return true;
  }, [activeTab, bgMaskBrush, bgState.mode, brushSize, brushStrength, brushTool, cloneToneMatch, cloneTurn, ensureLiquifySession, ensureOriginMap, ensureReplaceMask, eraseMode, liquifyMode, lockRef, toneRange]);

  const updateBrushPreview = useCallback(() => {
    brushEditedRef.current = true;
    imageJobs.invalidate();
    markDraftDirty();
    setRenderTick((t) => t + 1);
  }, [imageJobs, markDraftDirty]);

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
  }, [activeTab, applyBrushDab, brushSize, cancelEraseJob, cloneSource, eraseMode, eraseProcessing, paintEraseMaskSegment, lockMode, paintLock, subtracting, updateBrushPreview]);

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
  }, [activeTab, applyBrushDab, brushSize, eraseMode, paintEraseMaskSegment, paintLock, subtracting, updateBrushPreview]);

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
  }, [activeTab, applyBrushDab, brushTool, eraseMode, finishLock, finishSubtract, subtracting, invalidateFaces, liquifyMode, pushSnapshot, refineSkinMask, updateBrushPreview]);

  // Rotate, Flip, Straighten & Crop
  const transformPhoto = async (operation, imageId) => {
    const workData = workDataRef.current;
    const origData = origDataRef.current;
    if (!workData || !origData || loadedImageIdRef.current !== imageId) return false;
    cancelEraseJob();
    const job = imageJobs.start();
    const dropped = () => {
      if (loadedImageIdRef.current === imageId) setEditorNotice('Ảnh vừa được chỉnh nên chưa xoay hay cắt. Hãy bấm lại.');
      return false;
    };

    try {
      if (faceRefreshRef.current) {
        const found = await ensureFaces().catch((error) => {
          if (latestParamsRef.current.beauty.perFace) throw error;
          return []; // offline, and nobody has settings of their own to keep
        });
        if (found === null) return dropped();
      }
      const { faces } = await sessionWithFaceAnchors({ workData, faces: facesRef.current, beauty: latestParamsRef.current.beauty });
      const outdated = () => !imageJobs.isCurrent(job) || workDataRef.current !== workData;
      if (outdated()) return dropped();

      const { width: oldW, height: oldH } = origData;
      const unedited = samePhoto(workData, origData);
      const [nextOrig, movedWork] = await transformPhotos(unedited ? [origData] : [origData, workData], operation);
      if (outdated()) return dropped();
      const nextWork = movedWork ?? cloneImageData(nextOrig);
      if (unedited) noteCopy(nextWork, nextOrig);
      const { width, height } = nextWork;
      const nextSize = { width, height };
      const nextGeometry = [...geometryRef.current, operation];
      const moveFaces = () => transformFaceEdits({
        faces: faces ?? facesRef.current,
        beauty: latestParamsRef.current.beauty,
        selectedFace: selectedFaceRef.current,
      }, origData, operation);
      if (hasBeautyEffect(latestParamsRef.current.beauty)) {
        const moved = moveFaces().faces;
        await prepareSkinMask(nextWork, moved?.length ? moved : null);
        if (outdated()) return dropped();
      }
      // Only now: the sliders may have moved in the meantime.
      const nextFaces = moveFaces();
      const oldCutout = cutoutAlphaRef.current;
      const nextCutout = oldCutout?.length === oldW * oldH ? transformAlphaMask(oldCutout, oldW, oldH, operation) : oldCutout;
      const nextSkin = skinOverrideRef.current ? transformSkinOverride(skinOverrideRef.current, operation, width, height) : null;
      const nextReplace = replaceMaskRef.current ? transformAlphaMask(replaceMaskRef.current, oldW, oldH, operation) : null;
      const origins = originMapRef.current;
      const nextOrigins = origins && isOriginMap(origins, origData) ? transformOrigins(origins, origData, operation) : null;

      origDataRef.current = nextOrig;
      setOriginalData(nextOrig);
      workDataRef.current = nextWork;
      cutoutAlphaRef.current = nextCutout;
      skinOverrideRef.current = nextSkin;
      replaceMaskRef.current = nextReplace;
      originMapRef.current = nextOrigins;
      updateGeometry(nextGeometry);
      installFaces(loadedImageIdRef.current, nextWork, nextGeometry, nextFaces.faces?.length ? nextFaces.faces : null, nextFaces.selectedFace);
      setBeauty(nextFaces.beauty);
      latestParamsRef.current = { ...latestParamsRef.current, beauty: nextFaces.beauty, imageSize: nextSize };
      imageJobs.invalidate();

      transformEraseMask(operation, width, height);
      if (lockRef.current) restoreLock(transformAlphaMask(lockRef.current, oldW, oldH, operation));
      setCloneSource(null);
      setPickingCloneSource(false);
      setImageSize(nextSize);
      pushSnapshot(true, { beauty: nextFaces.beauty });
      fitZoomToScreen(width, height);
      setRenderTick((t) => t + 1);
      setEditorNotice('');
      return true;
    } catch (error) {
      if (imageJobs.isCurrent(job)) setEditorNotice(explainError(error, 'Không thể biến đổi ảnh.').message);
      return false;
    }
  };

  /** Crops, rotates or flips the photo. Quick clicks queue up; each works on the result of the one before. */
  const applyTransformCanvas = (operation) => {
    const queue = transformQueueRef.current;
    // A second click on "apply" would cut the photo twice.
    const imageId = loadedImageIdRef.current;
    if (queue.waiting.some(job => job.type === operation.type && job.imageId === imageId) && ['crop', 'straighten', 'perspective'].includes(operation.type)) return Promise.resolve(false);
    queue.waiting.push({ type: operation.type, imageId });
    const run = queue.last.then(() => transformPhoto(operation, imageId)).finally(() => { queue.waiting.shift(); });
    queue.last = run.catch(() => {});
    return run;
  };

  const handleRotate = (deg) => {
    void applyTransformCanvas({ type: 'rotate', degrees: deg });
  };

  const handleFlip = (dir) => {
    void applyTransformCanvas({ type: 'flip', direction: dir });
  };

  const handleApplyStraighten = async () => {
    if (straightenAngle === 0) return;
    if (await applyTransformCanvas({ type: 'straighten', angle: straightenAngle })) setStraightenAngle(now => now === straightenAngle ? 0 : now); // may have been moved since
  };

  const handleApplyPerspective = async () => {
    if (await applyTransformCanvas({ type: 'perspective', ...perspective })) setPerspective(now => now === perspective ? NO_PERSPECTIVE : now);
  };

  /** The frame shows what it cuts only on the photo as it is, without a preview. */
  const startCrop = () => {
    setCropActive(true);
    setStraightenAngle(0);
    setPerspective(NO_PERSPECTIVE);
  };

  const handleSelectCropAspect = (aspectId) => {
    setCropAspect(aspectId);
    startCrop();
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
    originMapRef.current = null;
    invalidateFaces();
    setHasCutoutMask(false);
    setBgMaskBrush('none');
    brushStrokeRef.current = null;
    brushEditedRef.current = false;
    liquifySessionRef.current = null;
    smoothSessionRef.current = null;
    restoreLock();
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
    const initialLayers = activeItem?.psdLayers ?? [];
    setDesignLayers(initialLayers);
    pushSnapshot(true, {
      adjustments: nextAdj,
      activePreset: 'original',
      beauty: nextBeauty,
      bgState: nextBg,
      textConfig: nextText,
      frameConfig: nextFrame,
      logoConfig: nextLogo,
      designLayers: initialLayers,
    });
    setRenderTick((t) => t + 1);
  };

  // Auto Enhance, Custom Presets, Copy/Paste Style
  const handleSaveCustomPreset = (name) => {
    setActivePreset(addPreset(name, adjustments).id);
  };

  const handleDeleteCustomPreset = (id) => {
    deletePreset(id);
    if (activePreset === id) setActivePreset('custom');
  };

  const handleCopyStyle = () => {
    markDraftDirty();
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

  // Which edits a 16-bit PSD can only hold in 8 bit, for the export dialog.
  const [reducedTools, setReducedTools] = useState();
  useEffect(() => {
    if (!exportOpen || !deepPhoto) return;
    let closed = false;
    import('./engine/edit16.js').then(({ reducedDepthToolsAsync }) => {
      if (closed || !workDataRef.current) return undefined;
      return reducedDepthToolsAsync({
        workData: workDataRef.current, origData: origDataRef.current, replaceMask: replaceMaskRef.current,
        originMap: originMapRef.current, cutoutAlpha: cutoutAlphaRef.current, bgState,
      }, () => closed);
    }).then((tools) => {
      if (!closed) setReducedTools(tools);
    }).catch(() => {}); // only a hint
    return () => {
      closed = true;
      setReducedTools(undefined);
    };
  }, [bgState, deepPhoto, exportOpen, renderTick]);

  const defaultFileName = activeItem ? activeItem.name.replace(/\.[^/.]+$/, '') + '-edited' : 'LenMau-Export';
  // A PSD holds the photo, the merged picture, the overlay and the layers, one of which is the caption.
  const caption = !textConfig.repeatWatermark && displayCanvas?.textAnchor;
  const psdLimit = size => psdPageLimit([...designLayers, ...(caption ? [{ type: 'text', rotation: 0, ...caption }] : [])],
    2 + hasOverlay(textConfig.repeatWatermark ? textConfig : null, frameConfig, logoConfig),
    size ?? { width: 1, height: 1 });
  const psdPixels = psdLimit(getTransformedSize(sourceSize ?? imageSize, geometry));

  async function activeExportCanvas(resolution, idSheetGrid, separateLayers = false) {
    if (!activeItem || loadedImageIdRef.current !== activeItem.id || !displayCanvas) {
      throw new Error('Hãy mở ảnh cần xuất trước.');
    }
    const refreshed = Boolean(faceRefreshRef.current || (idSheetGrid && facesRef.current === null));
    if (refreshed) {
      const id = loadedImageIdRef.current;
      const faces = await ensureFaces().catch((error) => {
        if (latestParamsRef.current.beauty.perFace) throw error;
        return [];
      });
      if (faces === null || loadedImageIdRef.current !== id) throw new Error('Ảnh đã thay đổi trong lúc chuẩn bị xuất. Hãy thử lại.');
    }
    const captured = captureCurrentSession();
    // An erase that finishes meanwhile replaces the picture but writes into these two.
    const current = { ...captured, replaceMask: captured.replaceMask?.slice() ?? null, originMap: captured.originMap?.slice() ?? null };
    const session = await sessionWithFaceAnchors(current);
    if (separateLayers) {
      const { workData, origData, replaceMask, originMap, cutoutAlpha, geometry } = session;
      const parts = await renderForExport(activeItem, { ...session, separateLayers }, resolution, null, workMaxDim, psdPixels);
      parts.photo.geometry = geometry;
      parts.photo.retouch = { workData, origData, replaceMask, originMap };
      if (cutoutAlpha) parts.photo.workMask = { data: cutoutAlpha, width: workData.width, height: workData.height };
      return parts;
    }
    const outdated = displayCanvas !== latestRenderRef.current || displayCanvas.isPreview || settleSkinMask(session.workData);
    const source = refreshed || resolution === 'original' || session !== current || outdated
      ? await renderForExport(activeItem, session, resolution, null, workMaxDim)
      : displayCanvas;
    if (!idSheetGrid) return source;
    // ID photos are framed around the head; detect now if not done yet.
    const faces = session.faces ?? (await detectFaces(source).catch(() => null));
    const face = faces?.[session.selectedFace ?? biggestFace(faces)] ?? null;
    return generateIdSheet(source, idSheetGrid, face);
  }

  const makeRetouchCopy = async () => {
    const deep = activeItem?.colorInfo?.bits === 16 || designLayers.some(layer => layer.highDepth);
    const parts = deep && await activeExportCanvas('working', null, true);
    let blob, copyPixels, notices = [];
    try {
      const source = deep ? parts.composite : await activeExportCanvas('working', null);
      if (deep) {
        const { exportPsd } = await import('./engine/psdExport.js');
        const { preparePhoto16 } = await import('./engine/edit16.js');
        const prepared = preparePhoto16(activeItem?.colorInfo, parts.photo, 16);
        const { warnings, ...pixels } = await exportPsd({ ...parts, colorInfo: prepared.colorInfo, profile: 'srgb', bits: 16, pixelsOnly: true });
        copyPixels = pixels;
        notices = [prepared.warning, ...warnings].filter(Boolean);
      }
      blob = await new Promise(resolve => source.toBlob(resolve, 'image/png'));
    } finally {
      if (deep) for (const canvas of [parts.base, parts.composite, parts.overlay]) if (canvas) canvas.width = 0;
    }
    if (!blob || loadedImageIdRef.current !== activeItem.id) throw new Error('Không tạo được bản sao. Hãy thử lại.');
    await handleFilesSelected([new File([blob], defaultFileName + '.png', { type: 'image/png' })], copyPixels);
    if (notices.length) setEditorNotice(notice => [notice, ...notices].filter(Boolean).join(' ')); // after those of the opened copy
    setActiveTab('portrait');
    setMobilePanelOpen(true);
  };

  const handleExport = async ({ format, quality, scale, fileName, idSheetGrid, resolution, bits, profile, printProfile, intent, credit }) => {
    if (format === 'psd') {
      if (resolution === 'working' && imageSize.width * imageSize.height > PSD_EXPORT_PIXELS) {
        throw new Error('Ảnh quá lớn để tạo PSD trong trình duyệt. Hãy chọn Từ ảnh gốc hoặc giảm kích thước ảnh.');
      }
      const { exportPsd } = await import('./engine/psdExport.js');
      const parts = await activeExportCanvas(resolution, null, true);
      try {
        const { preparePhoto16Async } = await import('./engine/edit16.js');
        const { colorInfo, warning } = await preparePhoto16Async(activeItem?.colorInfo, parts.photo, bits);
        const { blob, warnings } = await exportPsd({ ...parts, colorInfo, bits, profile, printProfile, intent, credit });
        if (warning) warnings.push(warning);
        downloadBlob(blob, sanitizeExportName(fileName.trim().replace(/\.ps[bd]$/i, ''), defaultFileName) + '.psd');
        if (warnings?.length) setEditorNotice(warnings.join(' '));
      } finally {
        for (const canvas of [parts.base, parts.composite, parts.overlay]) if (canvas) canvas.width = 0;
      }
      return;
    }
    const canvas = await activeExportCanvas(resolution, idSheetGrid);
    const encoded = await encodeCanvas(canvas, format, quality, idSheetGrid ? 1 : scale);
    // Print sheets carry 300 dpi so they print at their real size.
    const blob = await withCredit(idSheetGrid ? await withPrintDpi(encoded) : encoded, credit);
    const suffix = idSheetGrid ? '-AnhThe-' + idSheetGrid + 'cm' : '';
    const name = fileName?.trim().replace(/\.(?:jpe?g|png|webp)$/i, '');
    downloadBlob(blob, sanitizeExportName(name, defaultFileName) + suffix + '.' + extensionForFormat(format));
  };

  const handleExportBatch = async ({ format, quality, scale, fileName, resolution, credit, onProgress }) => {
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
        const blob = await withCredit(await encodeCanvas(canvas, format, quality, scale), credit);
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
      name: sanitizeExportName(fileName?.trim().replace(/\.zip$/i, ''), 'LenMau-Album') + '.zip',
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
    setEditorNotice('');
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

  const selectTab = (tab) => {
    setInspectionBackground(null);
    setActiveTab(tab);
    setMobilePanelOpen(true);
    if (tab !== 'crop') {
      setCropActive(false);
      setStraightenAngle(0);
      setPerspective(NO_PERSPECTIVE);
    }
    if (tab !== 'background') setBgMaskBrush('none');
    if (tab === 'design') setSplitView(false);
  };

  const changeLayers = (next, commit = true) => {
    if (activeImageId !== loadedImageIdRef.current) return;
    if (typeof next === 'function') next = next(latestParamsRef.current.designLayers);
    retainLayers(next);
    editSetting('designLayers', setDesignLayers)(next);
    if (commit) pushSnapshot(false, { designLayers: next });
  };

  const pictureOf = (work, designLayers) => {
    const canvas = renderCompositeCanvas({ ...editorRenderOptions(work), designLayers, textConfig: {}, frameConfig: {}, logoConfig: {} });
    const picture = canvas.getContext('2d').getImageData(0, 0, work.width, work.height);
    canvas.width = 0;
    return picture;
  };

  const pictureOfRef = useRef(pictureOf);
  useLayoutEffect(() => { pictureOfRef.current = pictureOf; });

  /** Gives what an adjustment layer covers the colours of a sample photo. */
  const matchLayer = async (id, file) => {
    const image = loadedImageIdRef.current;
    if (activeImageId !== image) return;
    const before = latestParamsRef.current.designLayers.find(layer => layer.id === id)?.adjustment;
    const reference = await readReference(file, new AbortController().signal);
    if (loadedImageIdRef.current !== image) return;
    // Nothing waits from here on, so the picture and the layers are those of now. This function itself is of an older render.
    const work = workDataRef.current, layers = latestParamsRef.current.designLayers, at = layers.findIndex(layer => layer.id === id);
    if (layers[at]?.type !== 'adjustment' || layers[at].locked) throw new Error('Lớp đã bị khóa hoặc xóa trong lúc đọc ảnh mẫu.');
    if (layers[at].adjustment !== before) throw new Error('Lớp đã được chỉnh trong lúc đọc ảnh mẫu. Hãy chọn lại ảnh mẫu nếu vẫn muốn cân màu.');
    const picture = sampleAlbumPixels(pictureOfRef.current(work, layers.slice(0, at)));
    const ground = usesColors(layers, at) ? sampleAlbumPixels(pictureOfRef.current(work, [])) : undefined;
    const adjustment = matchCurves(picture, layerCoverage(layers, at, picture.width, picture.height, ground), reference);
    if (!adjustment) throw new Error('Mặt nạ đang ẩn hết hoặc ảnh mẫu trong suốt nên không có màu để cân.');
    changeLayers(layers.map(layer => layer.id !== id ? layer
      : { ...layer, adjustment, name: layer.name === adjustmentNames[layer.adjustment.type] ? adjustmentNames.curves : layer.name }));
  };

  /** Masks an adjustment layer to the subject, to the background, or to the colour at a point of the picture below it. */
  const maskBySubject = async (id, background, point) => {
    const image = loadedImageIdRef.current, work = workDataRef.current;
    if (!work || activeImageId !== image) return;
    const layersNow = () => latestParamsRef.current.designLayers;
    // All that decides what the subject is, and the mask that would be replaced.
    const situation = () => {
      const layers = layersNow(), at = layers.findIndex(layer => layer.id === id);
      const { adjustments, beauty, bgState } = latestParamsRef.current;
      return [layers[at]?.locked, layers[at]?.visible, workDataRef.current, getImageRevision(work), adjustments, beauty, skinOverrideRef.current, getOverrideRevision(skinOverrideRef.current), bgState, cutoutAlphaRef.current, cutoutRevision(cutoutAlphaRef.current), layers[at]?.mask, ...layers.slice(0, at + 1).map(layer => layer.id === id || layer)];
    };
    const before = situation(), below = layersNow().slice(0, layersNow().findIndex(layer => layer.id === id));
    const apply = async (alpha) => {
      const source = await subjectMaskSource(alpha, work.width, work.height, background);
      await prepareLayers([{ mask: { source } }]);
      if (loadedImageIdRef.current !== image) return; // the other photo has its own notices
      const now = situation();
      if (now.length !== before.length || now.some((value, i) => value !== before[i])) {
        setEditorNotice('Ảnh hoặc lớp đã thay đổi trong lúc tạo mặt nạ. Hãy chọn lại.');
        return;
      }
      changeLayers(layersNow().map(layer => layer.id !== id ? layer
        : { ...layer, mask: { ...createLayer('adjustment').mask, source } }));
    };
    try {
      // The cutout of the photo is ready, and may be corrected by hand. Other layers change the picture.
      if (!point && cutoutAlphaRef.current && !below.some(layer => layer.visible && layer.type !== 'adjustment')) {
        await apply(cutoutAlphaRef.current);
        return;
      }
      const picture = pictureOf(work, below);
      if (!point) {
        await findSubject(picture, apply);
        return;
      }
      const alpha = await colorAlpha(picture, Math.floor(point.x), Math.floor(point.y), point.range);
      if (alpha) {
        const layer = point.add && layersNow().find(item => item.id === id);
        if (layer) addMask(alpha, layer.mask, work.width, work.height);
        await apply(alpha);
      } else setEditorNotice('Chỗ này trong suốt nên không có màu. Hãy chạm vào phần có ảnh.');
    } catch (error) {
      if (loadedImageIdRef.current === image) setEditorNotice(explainError(error, 'Không tạo được mặt nạ. Hãy thử lại.').message);
    }
  };

  const pickingRef = useRef(false);
  const pickColor = async (x, y) => {
    if (pickingRef.current) return; // the mask of the tap before is on its way
    pickingRef.current = true;
    await maskBySubject(selectedLayer.id, false, { x, y, range: currentTool.colorRange, add: currentTool.addColor });
    pickingRef.current = false;
  };

  const draftMessage = DRAFT_MESSAGES[draft.status];
  // On a phone the open tool panel needs the room that is left for the photo.
  const compactStage = mobilePanelOpen && !inspecting ? 'max-md:hidden' : '';

  return (
    <div className="relative h-dvh w-full flex flex-col bg-[#151618] text-slate-100 frame-clip" onScroll={resetFrameScroll}>
      <input
        ref={fileInputRef}
        type="file"
        accept={DOCUMENT_FILE_ACCEPT}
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
        {displayCanvas && <LeftNav
          activeTab={activeTab}
          onSelectTab={selectTab}
        />}

        <div className="relative flex-1 flex flex-col min-w-0 min-h-0">
          <CanvasStage
            hasImage={!!displayCanvas}
            displayCanvas={bentCanvas ?? displayCanvas}
            originalCanvas={bentOriginal ?? originalCanvas}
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
            onPickObject={inspecting ? null : pickingObject && !eraseProcessing ? point.pick
              : pickingColor ? pickColor : null}
            eraseMaskCanvas={!inspecting && activeTab === 'liquify' ? lockCanvas : !inspecting && activeTab === 'erase' && eraseMode === 'magic' ? eraseMaskCanvas : null}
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
            eraseMaskVersion={activeTab === 'liquify' ? lockVersion : eraseMaskVersion}
            cloneSource={!inspecting && activeTab === 'erase' && eraseMode === 'clone' ? cloneSource : null}
            pickingCloneSource={!inspecting && activeTab === 'erase' && eraseMode === 'clone' && pickingCloneSource}
            onPickCloneSource={
              !inspecting && activeTab === 'erase' && eraseMode === 'clone'
                ? (x, y) => {
                    markDraftDirty();
                    setCloneSource({ x, y });
                    setEditorNotice('');
                    setPickingCloneSource(false);
                  }
                : null
            }
            cropActive={!inspecting && cropActive && activeTab === 'crop'}
            cropRect={cropRect}
            setCropRect={setCropRect}
            cropAspect={cropAspect}
            straightenAngle={turnPreview ? straightenAngle : 0}
            perspective={turnPreview && hasPerspective(perspective) ? perspective : null}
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
            onStartDesign={startDesign}
            design={activeTab === 'design' && !inspecting && !showsOriginal && selectedLayer && !pickingColor
              ? { layers: designLayers, tool: currentTool, setTool: setLayerTool, onChange: changeLayers }
              : null}
          />

          {(imageLoadStatus || editorNotice || patchPreviewNotice) && (
            <div className="pointer-events-none absolute z-30 inset-x-3 top-3 flex justify-center">
              <p
                role={imageLoadStatus.startsWith('Đang') || patch.previewPending ? 'status' : 'alert'}
                className="pointer-events-auto max-h-48 overflow-y-auto max-w-md rounded-lg border border-amber-400/40 bg-[#232426] px-3 py-2 text-center text-sm text-amber-100 shadow-lg"
              >
                {imageLoadStatus || editorNotice || patchPreviewNotice}
                {!imageLoadStatus && editorNotice && <button type="button" className="sticky bottom-0 ml-2 inline-block bg-[#232426] px-1 underline cursor-pointer"
                  onClick={() => setEditorNotice('')}>Đóng</button>}
              </p>
            </div>
          )}

          {showFilmstrip && images.length > 0 && (
            <Filmstrip
              designPreview={!designLayers.length ? null : display?.photoOnly ? undefined : displayCanvas}
              selectedIds={studio.selectedIds}
              onToggleSelection={images.length > 1 ? studio.toggle : undefined}
              images={images}
              activeImageId={activeImageId}
              onSelect={handleSelectImage}
              onRemove={handleRemoveImage}
              onAdd={addToFilmstrip}
              className={compactStage}
            />
          )}
          {draftMessage && (
            <p
              role="status"
              className={`shrink-0 border-t border-[#343537] bg-[#191a1c] px-3 py-1 text-[11px] ${DRAFT_WARNING_STATES.includes(draft.status) ? 'text-amber-200' : `text-slate-400 ${compactStage}`}`}
            >
              {draftMessage}
            </p>
          )}
        </div>

        <RightPanel
          key={activeImageId}
          layers={designLayers}
          layerTool={currentTool}
          setLayerTool={setLayerTool}
          onLayersChange={changeLayers}
          canvasWidth={imageSize?.width}
          canvasHeight={imageSize?.height}
          onSelectTab={selectTab}
          onStartDesign={startDesign}
          onRetouchCopy={makeRetouchCopy}
          onMaskSubject={maskBySubject}
          onMatchLayer={matchLayer}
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
          onSelectPreset={studio.select}
          onAutoEnhance={studio.auto}
          onQuickPortrait={studio.quickPortrait}
          colorBusy={studio.busy}
          presetSource={display?.source}
          presetRevision={display?.revision}
          presetLibrary={presetLibrary}
          colorActions={<ColorActions studio={studio} imageCount={images.length} />}
          presetStrength={studio.strength && <ColorStrength strength={studio.strength} split={splitView} onSplit={() => setSplitView(v => !v)} />}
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
          toneRange={toneRange}
          setToneRange={setToneRange}
          onResetSkinRegion={handleResetSkinRegion}
          faceStatus={faceStatus}
          faceCount={currentFaces?.length ?? 0}
          faceThumbs={faceThumbs}
          selectedFace={selectedFace}
          onSelectFace={handleSelectFace}
          onFaceRetouch={handleFaceRetouch}
          brushSize={brushSize}
          brushScale={brushScale}
          setBrushSize={setBrushSize}
          brushStrength={brushStrength}
          setBrushStrength={setBrushStrength}
          lockMode={lockMode}
          setLockMode={setLockMode}
          hasLock={!!lockCanvas}
          onClearLock={() => { restoreLock(); markDraftDirty(); }}
          liquifyMode={liquifyMode}
          setLiquifyMode={setLiquifyMode}
          onResetLiquify={() => {
            if (!origDataRef.current) return;
            cancelEraseJob();
            imageJobs.invalidate();
            restoreLock();
            workDataRef.current = cloneImageData(origDataRef.current);
            replaceMaskRef.current = new Uint8ClampedArray(origDataRef.current.width * origDataRef.current.height);
            originMapRef.current = null;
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
          point={point}
          eraseAi={eraseAi}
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
          cloneTurn={cloneTurn}
          setCloneTurn={setCloneTurn}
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
            if (value === 0) return;
            setCropActive(false);
            setPerspective(NO_PERSPECTIVE);
          }}
          onApplyStraighten={handleApplyStraighten}
          perspective={perspective}
          setPerspective={(value) => {
            setPerspective(value);
            if (!hasPerspective(value)) return;
            setCropActive(false);
            setStraightenAngle(0);
          }}
          onApplyPerspective={handleApplyPerspective}
          cropAspect={cropAspect}
          onSelectCropAspect={handleSelectCropAspect}
          cropActive={cropActive}
          setCropActive={(active) => (active ? startCrop() : setCropActive(false))}
          movesPhotoOnly={designLayers.some(layer => layer.visible && layer.opacity > 0 && (layer.type !== 'adjustment' || layer.clipping)) || hasOverlay(textConfig, frameConfig, logoConfig) || (hasCutoutMask && bgState.mode === 'image')}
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

      {studio.albumOpen && displayCanvas && (
        <AlbumColorModal
          images={images}
          activeImageId={activeImageId}
          selectedIds={studio.selectedIds}
          preferFaces={studio.preferFaces}
          getSession={studio.getSession}
          onApply={studio.applyAlbum}
          onClose={studio.closeAlbum}
        />
      )}
      <ExportModal
        isOpen={exportOpen}
        onClose={() => setExportOpen(false)}
        imageSize={imageSize}
        originalSize={sourceSize}
        geometry={geometry}
        psdPixels={psdPixels}
        workingPsdPixels={psdLimit(imageSize)}
        sourceBits={designLayers.some(layer => layer.highDepth) ? 16 : activeItem?.colorInfo?.bits ?? 8}
        sourceSpace={activeItem?.colorInfo?.space ?? 'srgb'}
        reducedDepthTools={reducedTools}
        drawnLayers={textConfig.enabled || frameConfig.enabled || designLayers.some(({ type, visible }) => visible && ['text', 'rect', 'ellipse'].includes(type))}
        originalCmyk={activeItem?.colorInfo?.cmyk}
        originalPrintProfile={activeItem?.colorInfo?.printProfile}
        hasRaw={designLayers.some(layer => layer.rawName)}
        defaultFileName={defaultFileName}
        displayCanvas={displayCanvas}
        imageCount={images.length}
        onExport={handleExport}
        onExportBatch={handleExportBatch}
        onCopyToClipboard={handleCopyToClipboard}
      />
      {draft.status === 'loading' && (
        <div role="status" className="absolute inset-0 z-50 grid place-items-center bg-[#151618] text-sm text-slate-200">
          Đang mở bản nháp…
        </div>
      )}
    </div>
  );
}
