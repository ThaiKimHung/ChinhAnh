import { renderLayers, prepareLayers, createLayer } from './layers.js';
import { defaultEffect, pixels } from './layerEffects.js';
import { sampleAlbumPixels } from './albumPreview.js';
import { applyCutoutMatte } from './cutout.js';
import { buildOriginalSourceAsync, originalExportSize, originalScale } from './exportImage.js';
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
import { processImage, processImageAsync, processToCanvas } from './gpuPipeline.js';
import { hasBeautyEffect } from './beautyWeights.js';
import { detectFaces } from './faceJob.js';
import { hasPixelWorker, runPixelJob } from './pixelJobs.js';
import { createBlankCanvas, imagePixels, imageSizeOf, readImage, workingSizeOf } from './canvasUtils.js';
import { getEffectiveSkinMask, getImageRevision, getOverrideRevision, prepareSkinMask, settleSkinMask } from './skinMask.js';

// Cutting a person out runs on the CPU and is the one slow step, so it is cached
// for edits that do not affect it (text, frame, logo, another background),
// approximated on the GPU while the user is still dragging something, and made
// in a worker (prepareCutout) once they stop.

const PREVIEW_WORTH_MS = 40; // a cutout at least this slow is previewed first
const PIXELS_PER_MS = 20_000; // rough speed, until it has been measured on the photo
const PREVIEW_BACKDROP_PIXELS = 300_000;

/** Counts in-place edits of a cutout mask, so the cached cutout notices them. */
const maskRevisions = new WeakMap();
export function touchCutoutMask(alpha) {
  maskRevisions.set(alpha, (maskRevisions.get(alpha) ?? 0) + 1);
}
export const cutoutRevision = alpha => maskRevisions.get(alpha) ?? 0;

const sameKey = (a, b) => !!a && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));

/** The edited photo on a canvas, without any cutout. */
function photoCanvas({ workData, adjustments, beauty, skinOverride, faces, resolutionScale }) {
  const canvas = createBlankCanvas(workData.width, workData.height);
  const ctx = canvas.getContext('2d');
  if (!processToCanvas(workData, adjustments, beauty, skinOverride, faces, (source) => ctx.drawImage(source, 0, 0), resolutionScale)) {
    ctx.putImageData(processImage(workData, adjustments, beauty, skinOverride, faces, resolutionScale), 0, 0);
  }
  return canvas;
}

/** Release the one unoverlaid photo owned by this editor's cache. */
function clearPhoto(cache) {
  if (!cache?.photoCanvas) return;
  cache.photoCanvas.width = 0;
  cache.photoCanvas.height = 0;
  cache.photoCanvas = null;
  cache.photoKey = null;
}

// A short-lived, display-only approximation for bursts of colour edits.
// Keep the stage in working coordinates, and never feed this into exports.
export function quickColorCanvas(options, cache) {
  const { workData, beauty, textConfig, frameConfig, logoConfig } = options;
  if (workData.width * workData.height < 1_200_000 || cutoutOptions(options) ||
      hasBeautyEffect(beauty) || options.designLayers?.length || hasOverlay(textConfig, frameConfig, logoConfig)) return null;
  const revision = getImageRevision(workData);
  cache.quick ??= new WeakMap();
  let record = cache.quick.get(workData);
  if (!record || record.revision !== revision) {
    record = { revision, sample: sampleAlbumPixels(workData, 720), frames: new Map() };
    cache.quick.set(workData, record);
  }
  // Repeated A/B comparisons use the same immutable preset adjustments.
  // Keep only two small frames for this burst, never a full-size render.
  const hit = record.frames.get(options.adjustments);
  if (hit) return hit;
  const canvas = photoCanvas({ ...options, workData: record.sample, skinOverride: null, faces: null });
  canvas.isPreview = true;
  canvas.workingWidth = workData.width;
  canvas.workingHeight = workData.height;
  record.frames.set(options.adjustments, canvas);
  if (record.frames.size > 2) record.frames.delete(record.frames.keys().next().value);
  return canvas;
}

export function hasOverlay(text, frame, logo) {
  return !!((text?.enabled && text.content?.trim()) || (frame?.enabled && frame.width > 0)
    || (logo?.enabled && logo.img?.width > 0 && logo.img.height > 0));
}

/** Keep processing out of overlay drags; plain colour edits still draw directly. */
function photoWithOverlays(photo, cache, overlays) {
  if (!cache || !overlays) {
    clearPhoto(cache);
    return photoCanvas(photo);
  }
  const { workData, adjustments, beauty, skinOverride, faces, resolutionScale } = photo;
  // A brush stroke's approximate automatic mask can be rebuilt without changing
  // the photo revision. Its replacement must also refresh beauty processing.
  const skin = hasBeautyEffect(beauty) ? getEffectiveSkinMask(workData, skinOverride, faces) : null;
  const key = [workData, getImageRevision(workData), adjustments, beauty, faces, resolutionScale,
    skinOverride, getOverrideRevision(skinOverride), skin];
  if (!sameKey(cache.photoKey, key)) {
    clearPhoto(cache);
    cache.photoCanvas = photoCanvas(photo);
    cache.photoKey = key;
  }
  // The returned canvas belongs to the caller, which may resize it after display.
  // Overlays must never paint onto (or share the lifetime of) the cached photo.
  const canvas = createBlankCanvas(workData.width, workData.height);
  canvas.getContext('2d').drawImage(cache.photoCanvas, 0, 0);
  return canvas;
}

/** Everything a cutout is made from, out of the options of `renderCompositeCanvas`; null when it has none. */
export function cutoutOptions({
  workData, cutoutAlpha, adjustments, beauty, bgState, resolutionScale = 1, skinOverride = null, faces = null,
}) {
  if (!cutoutAlpha || bgState.mode === 'original' || cutoutAlpha.length !== workData.width * workData.height) return null;
  return { workData, cutoutAlpha, adjustments, beauty, bgState, resolutionScale, skinOverride, faces };
}

/** Cache keys: of the outline alone, and of the whole cutout. */
function cutoutKeys({ workData, cutoutAlpha, adjustments, beauty, bgState, resolutionScale, skinOverride, faces }) {
  const maskKey = [
    workData, getImageRevision(workData), cutoutAlpha, cutoutRevision(cutoutAlpha),
    bgState.feather, bgState.decontaminate,
  ];
  const key = [
    ...maskKey, adjustments, beauty, faces, skinOverride, getOverrideRevision(skinOverride),
    resolutionScale, bokehBlur({ bgState, resolutionScale }),
  ];
  return { maskKey, key };
}

/** Blur radius in 'bokeh' mode, otherwise 0. */
export const bokehBlur = ({ bgState, resolutionScale }) => (bgState.mode === 'bokeh' ? (bgState.blurAmount || 12) * resolutionScale : 0);

export const matteOptions = ({ bgState, resolutionScale }) => ({
  feather: bgState.feather ?? 0,
  resolutionScale,
  decontaminate: bgState.decontaminate !== false,
});

function storeLayers(cache, { maskKey, key }, layers, cost) {
  Object.assign(cache, { key, maskKey, layers, cost, rawMask: null, rawMaskKey: null });
}

/** The cut-out person, and the blurred backdrop in 'bokeh' mode. */
function cutoutLayers(options) {
  const { workData, cutoutAlpha, adjustments, beauty, skinOverride, faces, resolutionScale } = options;
  const processed = processImage(workData, adjustments, beauty, skinOverride, faces, resolutionScale);
  const blur = bokehBlur(options);
  const backdrop = blur ? bokehBackdrop(processed, cutoutAlpha, blur) : null;
  applyCutoutMatte(processed, cutoutAlpha, matteOptions(options));
  const foreground = createBlankCanvas(processed.width, processed.height);
  foreground.getContext('2d').putImageData(processed, 0, 0);
  return { foreground, backdrop };
}

function bitmapCanvas(bitmap) {
  const canvas = createBlankCanvas(bitmap.width, bitmap.height);
  canvas.getContext('2d').drawImage(bitmap, 0, 0);
  bitmap.close();
  return canvas;
}

/** `cutoutLayers` made in a worker. */
async function cutoutLayersInWorker(options) {
  const { workData, cutoutAlpha, adjustments, beauty, skinOverride, faces, resolutionScale } = options;
  const { width, height } = workData;
  const { data } = await processImageAsync(workData, adjustments, beauty, skinOverride, faces, resolutionScale);
  const alpha = cutoutAlpha.slice();
  const blur = bokehBlur(options);
  const result = await runPixelJob('cutout', { data, width, height, alpha, blur, matte: matteOptions(options) }, [data.buffer, alpha.buffer]);
  let backdrop = null;
  if (blur) {
    backdrop = result.backdrop && bitmapCanvas(result.backdrop);
    if (backdrop) backdrop.hasSourceTransparency = result.hasSourceTransparency;
  }
  return { layers: { foreground: bitmapCanvas(result.foreground), backdrop }, cost: result.cost };
}

let lastCutout = Promise.resolve();

/**
 * Makes the exact cutout for these options of `renderCompositeCanvas` in the
 * background and leaves it in `cache`, so that rendering them is fast. Cutouts
 * are made one at a time; one that is no longer wanted when its turn comes is skipped.
 */
export function prepareCutout(renderOptions, cache, signal = null) {
  const turn = lastCutout.then(async () => {
    const options = cutoutOptions(renderOptions);
    if (!options || signal?.aborted || !hasPixelWorker()) return;
    const keys = cutoutKeys(options);
    if (sameKey(cache.key, keys.key)) return;
    const { layers, cost } = await cutoutLayersInWorker(options);
    // Edited meanwhile: the pieces may not belong together.
    if (sameKey(keys.key, cutoutKeys(options).key)) storeLayers(cache, keys, layers, cost);
  });
  lastCutout = turn.catch(() => {});
  return turn;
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
  const { workData, cutoutAlpha, adjustments, beauty, bgState, resolutionScale, skinOverride, faces } = options;
  const { width, height } = workData;
  const foreground = createBlankCanvas(width, height);
  const ctx = foreground.getContext('2d');
  if (!processToCanvas(workData, adjustments, beauty, skinOverride, faces, (source) => ctx.drawImage(source, 0, 0), resolutionScale)) return null;

  let backdrop = null;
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
 * `cache` (an object kept by the caller) reuses the processed photo for overlays,
 * or the cutout, between renders. With `preview`, a slow cutout may be approximated: the
 * canvas then has `isPreview` set and must be rendered again for good. `keepStyles` is for a picture that is soon drawn again.
 */
export function renderCompositeCanvas({
  workData,
  cutoutAlpha,
  adjustments,
  beauty,
  bgState,
  textConfig,
  frameConfig,
  logoConfig,
  designLayers = [],
  separateLayers = false,
  resolutionScale = 1,
  skinOverride = null,
  faces = null,
  cache = null,
  preview = false,
  keepStyles = false,
}) {
  const photo = { workData, cutoutAlpha, adjustments, beauty, bgState, resolutionScale, skinOverride, faces };
  const options = cutoutOptions(photo);

  let finalCanvas;
  let isPreview = false;
  if (!options) {
    finalCanvas = photoWithOverlays(photo, cache, designLayers.length > 0 || hasOverlay(textConfig, frameConfig, logoConfig));
  } else {
    clearPhoto(cache);
    const keys = cutoutKeys(options);
    let layers = cache && sameKey(cache.key, keys.key) ? cache.layers : null;
    if (!layers && preview && cache && (cache.cost ?? cutoutAlpha.length / PIXELS_PER_MS) > PREVIEW_WORTH_MS) {
      layers = previewLayers(options, cache, keys.maskKey);
      isPreview = !!layers;
    }
    if (!layers) {
      const started = performance.now();
      layers = cutoutLayers(options);
      if (cache) storeLayers(cache, keys, layers, performance.now() - started);
    }
    finalCanvas = compositeWithBackground(layers.foreground, layers.backdrop, bgState);
  }

  if (separateLayers) {
    const base = finalCanvas;
    const { width, height } = base;
    const composite = createBlankCanvas(width, height);
    const ctx = composite.getContext('2d');
    ctx.drawImage(base, 0, 0);
    renderLayers(ctx, designLayers);
    let overlay = null;
    const watermark = textConfig?.repeatWatermark ? textConfig : null;
    if (hasOverlay(watermark, frameConfig, logoConfig)) {
      overlay = createBlankCanvas(width, height);
      renderTextAndFrame(overlay.getContext('2d'), width, height, watermark, frameConfig, logoConfig, resolutionScale);
      ctx.drawImage(overlay, 0, 0);
    }
    const layers = [...designLayers];
    if (!watermark && textConfig?.enabled) {
      renderTextAndFrame(ctx, width, height, textConfig, null, null, resolutionScale, layout => {
        const family = textConfig.fontFamily || 'Inter';
        const effects = { dropShadow: [{ ...defaultEffect('dropShadow'), angle: 90,
          distance: pixels(2 * resolutionScale), size: pixels(10 * resolutionScale) }] };
        if (textConfig.strokeEnabled) {
          const rgb = parseInt((textConfig.strokeColor || '#000000').slice(1), 16);
          effects.stroke = [{ ...defaultEffect('stroke'), size: pixels(layout.strokeWidth / 2),
            color: { r: rgb >> 16, g: (rgb >> 8) & 255, b: rgb & 255 } }];
        }
        const fontFamily = family.includes('Courier') ? 'monospace' : family.includes('Georgia') ? 'Times New Roman' :
          family === 'cursive' ? 'cursive' : 'Inter Variable';
        // This font may be wider than the one on the screen: without room for it a line would break.
        ctx.font = `${textConfig.italic ? 'italic ' : ''}${textConfig.bold === false ? 400 : 700} ${layout.fitSize}px ${fontFamily}, sans-serif`;
        const lineWidth = Math.max(...layout.lines.map(line => ctx.measureText(line).width));
        layers.push(createLayer('text', {
          text: layout.lines.join('\n'), x: layout.x, y: layout.y, color: textConfig.color,
          width: Math.max(layout.width, 101 * lineWidth / width), height: layout.height,
          opacity: Math.max(5, textConfig.opacity ?? 85), bold: textConfig.bold !== false, italic: !!textConfig.italic,
          fontSize: 100 * layout.fitSize / width, effects, fontFamily,
        }));
      });
    }
    return { base, composite, overlay, overlayIndex: designLayers.length, layers, photo };
  }
  const outCtx = finalCanvas.getContext('2d');
  if (designLayers.length) renderLayers(outCtx, designLayers, { keep: keepStyles });
  finalCanvas.textAnchor = renderTextAndFrame(outCtx, finalCanvas.width, finalCanvas.height, textConfig, frameConfig, logoConfig, resolutionScale);
  finalCanvas.isPreview = isPreview;
  return finalCanvas;
}

const nextTask = () => new Promise((resolve) => setTimeout(resolve));

/** `renderCompositeCanvas` with the slow parts in the background. */
async function renderInBackground(renderOptions) {
  const cache = {};
  const options = { ...renderOptions };
  if (hasBeautyEffect(options.beauty)) {
    // The skin tone comes from the faces, as in the editor, also for photos that were never opened.
    options.faces ??= await detectFaces(options.workData).catch(() => null);
    await prepareSkinMask(options.workData, options.faces);
  }
  await prepareCutout(options, cache).catch(() => {}); // made on the spot instead
  // Each heavy step is a task of its own, so that the page can draw and react between them.
  await nextTask();
  // A one-shot export has no later overlay render to reuse an ordinary photo.
  const canvas = renderCompositeCanvas({ ...options, cache: cutoutOptions(options) ? cache : null });
  await nextTask();
  return canvas;
}

/**
 * Renders one filmstrip item for export.
 * `resolution` is 'working' (edit size), 'original' (source size, or as large as a canvas and `limit` pixels
 * allow) or anything else (re-decoded at `workMaxDim`). Items never opened use `style` (a pending “apply to all”) or defaults.
 */
export async function renderForExport(item, session, resolution, style, workMaxDim, limit) {
  if (session?.designLayers?.length) await prepareLayers(session.designLayers);
  if (session?.workData) settleSkinMask(session.workData);
  if (session && resolution === 'working') return renderInBackground(session);

  const image = await readImage(item.url);
  const settings = session ?? {
    adjustments: style?.adjustments ?? DEFAULT_ADJUSTMENTS,
    beauty: style?.beauty ?? DEFAULT_BEAUTY,
    bgState: DEFAULT_BG_STATE,
    textConfig: DEFAULT_TEXT,
    frameConfig: DEFAULT_FRAME,
    logoConfig: DEFAULT_LOGO,
    designLayers: item.psdLayers,
  };
  if (resolution === 'original') {
    const { size, source } = originalExportSize(imageSizeOf(image), session?.geometry, limit);
    if (session && size.width === session.workData.width && size.height === session.workData.height) {
      return renderInBackground(session);
    }
    const built = await buildOriginalSourceAsync(image, session ?? {}, limit);
    // A photo that was never opened has the settings of others, chosen on working copies.
    if (!session?.workData) built.resolutionScale = originalScale(source, { workData: workingSizeOf(imageSizeOf(image), workMaxDim) });
    return renderInBackground({ ...settings, ...built });
  }

  const { width, height } = workingSizeOf(imageSizeOf(image), workMaxDim);
  return renderInBackground({ ...settings, workData: await imagePixels(image, width, height) });
}
