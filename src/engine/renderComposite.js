import { applyCutoutMatte } from './cutout.js';
import { buildOriginalSource, getTransformedSize } from './exportImage.js';
import {
  DEFAULT_ADJUSTMENTS,
  DEFAULT_BEAUTY,
  DEFAULT_BG_STATE,
  DEFAULT_FRAME,
  DEFAULT_LOGO,
  DEFAULT_TEXT,
  bokehBackdrop,
  compositeWithBackground,
  renderTextAndFrame,
} from './imagePipeline.js';
import { processImage, processToCanvas } from './gpuPipeline.js';
import { createBlankCanvas, imageSizeOf, rasterize, readImage, workingSizeOf } from './canvasUtils.js';
import { getImageRevision, getOverrideRevision, settleSkinMask } from './skinMask.js';

// Cutting a person out runs on the CPU and is the one slow step, so it is cached
// for edits that do not affect it (text, frame, logo, another background) and
// approximated on the GPU while the user is still dragging something.

const PREVIEW_WORTH_MS = 40; // a cutout at least this slow is previewed first
const PREVIEW_BACKDROP_PIXELS = 300_000;

/** Counts in-place edits of a cutout mask, so the cached cutout notices them. */
const maskRevisions = new WeakMap();
export function touchCutoutMask(alpha) {
  maskRevisions.set(alpha, (maskRevisions.get(alpha) ?? 0) + 1);
}

const sameKey = (a, b) => !!a && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));

/** The edited photo on a canvas, without any cutout. */
function photoCanvas({ workData, adjustments, beauty, skinOverride, faces }) {
  const canvas = createBlankCanvas(workData.width, workData.height);
  const ctx = canvas.getContext('2d');
  if (!processToCanvas(workData, adjustments, beauty, skinOverride, faces, (source) => ctx.drawImage(source, 0, 0))) {
    ctx.putImageData(processImage(workData, adjustments, beauty, skinOverride, faces), 0, 0);
  }
  return canvas;
}

/** The cut-out person, and the blurred backdrop in 'bokeh' mode. */
function cutoutLayers({ workData, origCanvas, cutoutAlpha, adjustments, beauty, bgState, resolutionScale, skinOverride, faces }) {
  const processed = processImage(workData, adjustments, beauty, skinOverride, faces);
  const backdrop = bgState.mode === 'bokeh'
    ? bokehBackdrop(processed, cutoutAlpha, (bgState.blurAmount || 12) * resolutionScale)
    : origCanvas;
  applyCutoutMatte(processed, cutoutAlpha, {
    feather: bgState.feather ?? 0,
    resolutionScale,
    decontaminate: bgState.decontaminate !== false,
  });
  const foreground = createBlankCanvas(processed.width, processed.height);
  foreground.getContext('2d').putImageData(processed, 0, 0);
  return { foreground, backdrop };
}

/** The cutout mask as a canvas whose alpha is the mask. */
function maskCanvas(alpha, width, height) {
  const canvas = createBlankCanvas(width, height);
  const image = new ImageData(width, height);
  const { data } = image;
  for (let p = 0, i = 3; p < alpha.length; p++, i += 4) data[i] = alpha[p];
  canvas.getContext('2d').putImageData(image, 0, 0);
  return canvas;
}

/**
 * Like `cutoutLayers` but fast: same photo and outline, without cleaning the old
 * background's colour out of soft edges, and with a low-resolution backdrop.
 * Null when it cannot be approximated well.
 */
function previewLayers(options, cache, maskKey) {
  const { workData, origCanvas, cutoutAlpha, adjustments, beauty, bgState, resolutionScale, skinOverride, faces } = options;
  const { width, height } = workData;
  const foreground = createBlankCanvas(width, height);
  const ctx = foreground.getContext('2d');
  if (!processToCanvas(workData, adjustments, beauty, skinOverride, faces, (source) => ctx.drawImage(source, 0, 0))) return null;

  let backdrop = origCanvas;
  if (bgState.mode === 'bokeh') {
    const scale = Math.min(1, Math.sqrt(PREVIEW_BACKDROP_PIXELS / (width * height)));
    const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
    const small = createBlankCanvas(w, h);
    const smallCtx = small.getContext('2d');
    smallCtx.drawImage(foreground, 0, 0, w, h);
    const smallAlpha = new Uint8ClampedArray(w * h);
    for (let y = 0; y < h; y++) {
      const row = Math.min(height - 1, Math.floor((y + 0.5) / scale)) * width;
      for (let x = 0; x < w; x++) smallAlpha[y * w + x] = cutoutAlpha[row + Math.min(width - 1, Math.floor((x + 0.5) / scale))];
    }
    backdrop = bokehBackdrop(smallCtx.getImageData(0, 0, w, h), smallAlpha, (bgState.blurAmount || 12) * resolutionScale * scale);
    if (backdrop?.hasSourceTransparency) return null;
  }

  // The last exact cutout has the right outline as long as the mask is unchanged.
  let outline = sameKey(cache.maskKey, maskKey) ? cache.layers.foreground : null;
  if (!outline) {
    if (!sameKey(cache.rawMaskKey, maskKey)) {
      cache.rawMask = maskCanvas(cutoutAlpha, width, height);
      cache.rawMaskKey = maskKey;
    }
    outline = cache.rawMask;
  }
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(outline, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
  return { foreground, backdrop };
}

/**
 * Runs color/beauty processing, cutout matte, background compositing and text/frame overlay.
 *
 * `cache` (an object kept by the caller) reuses the cutout between renders of
 * the same photo. With `preview`, a slow cutout may be approximated: the
 * canvas then has `isPreview` set and must be rendered again for good.
 */
export function renderCompositeCanvas({
  workData,
  origCanvas,
  cutoutAlpha,
  adjustments,
  beauty,
  bgState,
  textConfig,
  frameConfig,
  logoConfig,
  resolutionScale = 1,
  skinOverride = null,
  faces = null,
  cache = null,
  preview = false,
}) {
  const { width, height } = workData;
  const useCutout = cutoutAlpha && bgState.mode !== 'original' && cutoutAlpha.length === width * height;
  const options = { workData, origCanvas, cutoutAlpha, adjustments, beauty, bgState, resolutionScale, skinOverride, faces };

  let finalCanvas;
  let isPreview = false;
  if (!useCutout) {
    finalCanvas = photoCanvas(options);
  } else {
    const maskKey = [
      workData, getImageRevision(workData), cutoutAlpha, maskRevisions.get(cutoutAlpha) ?? 0,
      bgState.feather, bgState.decontaminate,
    ];
    const key = [
      ...maskKey, adjustments, beauty, faces, skinOverride, getOverrideRevision(skinOverride), origCanvas,
      resolutionScale, bgState.mode === 'bokeh' ? bgState.blurAmount || 12 : null,
    ];
    let layers = cache && sameKey(cache.key, key) ? cache.layers : null;
    if (!layers && preview && cache?.cost > PREVIEW_WORTH_MS) {
      layers = previewLayers(options, cache, maskKey);
      isPreview = !!layers;
    }
    if (!layers) {
      const started = performance.now();
      layers = cutoutLayers(options);
      if (cache) Object.assign(cache, { key, maskKey, layers, cost: performance.now() - started, rawMask: null, rawMaskKey: null });
    }
    finalCanvas = compositeWithBackground(layers.foreground, layers.backdrop, bgState, resolutionScale);
  }

  const outCtx = finalCanvas.getContext('2d');
  finalCanvas.textAnchor = renderTextAndFrame(outCtx, finalCanvas.width, finalCanvas.height, textConfig, frameConfig, logoConfig, resolutionScale);
  finalCanvas.isPreview = isPreview;
  return finalCanvas;
}

/**
 * Renders one filmstrip item for export.
 * `resolution` is 'working' (edit size), 'original' (full source size) or anything else
 * (re-decoded at `workMaxDim`). Items never opened use `style` (a pending “apply to all”) or defaults.
 */
export async function renderForExport(item, session, resolution, style, workMaxDim) {
  if (session?.workData) settleSkinMask(session.workData);
  if (session && resolution === 'working') return renderCompositeCanvas(session);

  const image = await readImage(item.url);
  const settings = session ?? {
    adjustments: style?.adjustments ?? DEFAULT_ADJUSTMENTS,
    beauty: style?.beauty ?? DEFAULT_BEAUTY,
    bgState: DEFAULT_BG_STATE,
    textConfig: DEFAULT_TEXT,
    frameConfig: DEFAULT_FRAME,
    logoConfig: DEFAULT_LOGO,
  };
  if (resolution === 'original') {
    const fullSize = getTransformedSize(imageSizeOf(image), session?.geometry);
    if (session && fullSize.width === session.workData.width && fullSize.height === session.workData.height) {
      return renderCompositeCanvas(session);
    }
    return renderCompositeCanvas({ ...settings, ...buildOriginalSource(image, session ?? {}) });
  }

  const { width, height } = workingSizeOf(imageSizeOf(image), workMaxDim);
  const { canvas, data } = rasterize(image, width, height);
  return renderCompositeCanvas({ ...settings, workData: data, origCanvas: canvas });
}
