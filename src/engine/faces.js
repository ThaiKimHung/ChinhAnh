// Face detection (MediaPipe BlazeFace, loaded only when a face feature is used)
// and the geometry built on it: one-tap eye enlarging / face slimming dabs and
// an ID-photo crop sized from the head.
//
// Faces are stored normalised (0..1) so they stay valid for the working copy
// and the full-resolution export alike:
//   { x, y, w, h, score, leftEye, rightEye, nose, mouth }  (points are { x, y })

import { cropBounds, getTransformedSize } from './exportImage.js';
import { liquifyDabsSteps } from './liquify.js';
import { portraitAxes } from './faceGeometry.js';
import { perspectiveMaps } from './perspective.js';

const MODEL_BASE = 'https://storage.googleapis.com/mediapipe-models/face_detector';
// Short range: faces close to the camera (portraits). Full range: faces up to
// ~5 m away (group photos), also run on overlapping tiles for small faces.
const MODELS = {
  short: `${MODEL_BASE}/blaze_face_short_range/float16/1/blaze_face_short_range.tflite`,
  full: `${MODEL_BASE}/blaze_face_full_range/float16/1/blaze_face_full_range.tflite`,
};
const MAX_INPUT = 960;
// A download only counts as failed when no byte arrives for this long, so a slow
// connection can take as long as it needs while a dead one still gives up.
const STALL_MS = 25_000;
const BUNDLE_TIMEOUT_MS = 60_000;

/** The models or the WebAssembly could not be downloaded: worth retrying later, not a bug. */
export class ModelLoadError extends Error {
  name = 'ModelLoadError';
}

const downloads = new Map(); // url → Promise<Blob>; kept, so a retry never restarts a finished download
let beat = () => {}; // told about every chunk and stage of the detection in progress

/** The bytes of `url`, failing only after STALL_MS without progress. */
export async function fetchBlob(url, type, stallMs = STALL_MS) {
  const controller = new AbortController();
  let timer;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), stallMs);
  };
  arm();
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const reader = response.body.getReader();
    const parts = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      arm();
      beat();
    }
    return new Blob(parts, { type });
  } catch (error) {
    throw new ModelLoadError(controller.signal.aborted ? 'Tải mô hình nhận diện khuôn mặt quá lâu.' : `Không tải được mô hình nhận diện khuôn mặt (${error?.message ?? error}).`);
  } finally {
    clearTimeout(timer);
  }
}

function download(url, type) {
  if (!downloads.has(url)) {
    downloads.set(url, fetchBlob(url, type).catch((error) => {
      downloads.delete(url);
      throw error;
    }));
  }
  return downloads.get(url);
}

/** `promise` within `ms`, for a step that cannot report progress. */
function within(promise, ms) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new ModelLoadError('Tải mô hình nhận diện khuôn mặt quá lâu.')), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/**
 * Converts a MediaPipe FaceDetector result for an input canvas that shows
 * `rect` (source pixels) of a width × height source. Keypoints from MediaPipe
 * are normalised to the input.
 */
export function normalizeDetections(result, inputW, inputH, rect = null, width = inputW, height = inputH) {
  const r = rect ?? { x: 0, y: 0, w: width, h: height };
  const sx = r.w / inputW, sy = r.h / inputH;
  const faces = [];
  for (const d of result?.detections ?? []) {
    const b = d.boundingBox;
    if (!b || b.width <= 0 || b.height <= 0) continue;
    const kp = d.keypoints ?? [];
    // BlazeFace keypoints: right eye, left eye, nose tip, mouth, right ear, left ear
    // (the subject's right/left, i.e. right eye is on the image's left).
    const point = (k) => (kp[k] ? { x: (r.x + kp[k].x * r.w) / width, y: (r.y + kp[k].y * r.h) / height } : null);
    faces.push({
      x: (r.x + b.originX * sx) / width,
      y: (r.y + b.originY * sy) / height,
      w: (b.width * sx) / width,
      h: (b.height * sy) / height,
      score: d.categories?.[0]?.score ?? 0,
      rightEye: point(0),
      leftEye: point(1),
      nose: point(2),
      mouth: point(3),
    });
  }
  return faces;
}

/**
 * Overlapping square-ish tiles (source pixels) for finding small faces in a
 * large photo; empty when the whole photo is small enough on its own.
 */
export function tileRects(width, height) {
  const long = Math.max(width, height);
  if (long < 800) return [];
  const side = Math.max(480, Math.round(long / 3));
  const stride = Math.round(side * 0.75);
  const starts = (size) => {
    if (size <= side) return [0];
    const out = [];
    for (let v = 0; v + side < size; v += stride) out.push(v);
    out.push(size - side);
    return out;
  };
  const rects = [];
  for (const y of starts(height)) {
    for (const x of starts(width)) rects.push({ x, y, w: Math.min(side, width), h: Math.min(side, height) });
  }
  return rects;
}

/**
 * Drops duplicate detections of one face (overlapping boxes, or a partial box
 * from a tile edge inside a bigger one), keeping the most confident. Faces are
 * returned in reading order, so "Người 1" is the leftmost person of the top row.
 */
export function mergeFaces(faces) {
  const sorted = [...faces].sort((a, b) => b.score - a.score);
  const kept = [];
  for (const f of sorted) {
    const dup = kept.some((k) => {
      const ix = Math.max(0, Math.min(f.x + f.w, k.x + k.w) - Math.max(f.x, k.x));
      const iy = Math.max(0, Math.min(f.y + f.h, k.y + k.h) - Math.max(f.y, k.y));
      const inter = ix * iy;
      const minArea = Math.min(f.w * f.h, k.w * k.h);
      // Two boxes that each hold the other's centre are one face seen twice (a profile, say), however much they overlap.
      const inside = (a, b) => a.x + a.w / 2 > b.x && a.x + a.w / 2 < b.x + b.w && a.y + a.h / 2 > b.y && a.y + a.h / 2 < b.y + b.h;
      return inter / (f.w * f.h + k.w * k.h - inter) > 0.3 || inter / minArea > 0.6 || (inside(f, k) && inside(k, f));
    });
    if (!dup) kept.push(f);
  }
  return readingOrder(kept);
}

/** Faces row by row (top row first), each row left to right. */
export function readingOrder(faces) {
  const cy = (f) => f.y + f.h / 2;
  const rows = [];
  for (const f of [...faces].sort((a, b) => cy(a) - cy(b))) {
    const row = rows.at(-1);
    // Same row when the centre is within ~half a face height of the row's first face.
    if (row && cy(f) - cy(row[0]) < Math.max(row[0].h, f.h) * 0.6) row.push(f);
    else rows.push([f]);
  }
  return rows.flatMap((row) => row.sort((a, b) => a.x + a.w / 2 - (b.x + b.w / 2)));
}

const landmarks = ['leftEye', 'rightEye', 'nose', 'mouth'];

function faceFrame(face) {
  return face.frame ?? [
    { x: face.x, y: face.y },
    { x: face.x + face.w, y: face.y },
    { x: face.x, y: face.y + face.h },
  ];
}

function geometryPointMap(size, operation) {
  const { width, height } = size;
  if (operation.type === 'flip') {
    return operation.direction === 'h' ? ({ x, y }) => ({ x: 1 - x, y }) : ({ x, y }) => ({ x, y: 1 - y });
  }
  if (operation.type === 'crop') {
    const bounds = cropBounds(size, operation.rect);
    return ({ x, y }) => ({
      x: (x * width - bounds.x) / bounds.width,
      y: (y * height - bounds.y) / bounds.height,
    });
  }
  if (operation.type === 'perspective') {
    const { target } = perspectiveMaps(operation, width, height);
    return (point) => {
      const [x, y] = target(point.x * width, point.y * height);
      return { x: x / width, y: y / height };
    };
  }
  const output = getTransformedSize(size, [operation]);
  const rad = ((operation.degrees ?? operation.angle) * Math.PI) / 180;
  const sin = Math.sin(rad), cos = Math.cos(rad);
  return ({ x, y }) => {
    const dx = (x - 0.5) * width, dy = (y - 0.5) * height;
    return { x: 0.5 + (dx * cos - dy * sin) / output.width, y: 0.5 + (dx * sin + dy * cos) / output.height };
  };
}

/** Keep existing face identities while geometry changes their reading order. */
export function transformFaceEdits({ faces, beauty, selectedFace }, size, operation) {
  if (faces === null) return { faces, beauty, selectedFace: null };
  const map = geometryPointMap(size, operation);
  const transformed = [];
  for (const [sourceIndex, face] of faces.entries()) {
    const frame = faceFrame(face).map(map);
    const [tl, tr, bl] = frame;
    const bounds = [...frame, { x: tr.x + bl.x - tl.x, y: tr.y + bl.y - tl.y }];
    const left = Math.min(...bounds.map((p) => p.x));
    const top = Math.min(...bounds.map((p) => p.y));
    const right = Math.max(...bounds.map((p) => p.x));
    const bottom = Math.max(...bounds.map((p) => p.y));
    const x = Math.max(0, left), y = Math.max(0, top);
    const w = Math.min(1, right) - x, h = Math.min(1, bottom) - y;
    // A sliver left at the edge is not a usable face.
    if (w <= 0 || h <= 0 || w * h < (right - left) * (bottom - top) * 0.25) continue;
    const mapped = { ...face, x, y, w, h, frame, sourceIndex };
    for (const name of landmarks) {
      const p = face[name] ? map(face[name]) : null;
      mapped[name] = p && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1 ? p : null;
    }
    transformed.push(mapped);
  }

  const { perFace, ...shared } = beauty;
  const nextLevels = {};
  let nextSelected = null;
  const nextFaces = readingOrder(transformed).map(({ sourceIndex, ...face }, index) => {
    if (sourceIndex === selectedFace) nextSelected = index;
    if (perFace?.[sourceIndex]) nextLevels[index] = perFace[sourceIndex];
    return face;
  });
  return {
    faces: nextFaces,
    beauty: Object.keys(nextLevels).length ? { ...shared, perFace: nextLevels } : shared,
    selectedFace: nextSelected,
  };
}

/** Index of the biggest face (the main subject), or -1. */
export function biggestFace(faces) {
  let best = -1;
  faces?.forEach((f, i) => {
    if (best < 0 || f.w * f.h > faces[best].w * faces[best].h) best = i;
  });
  return best;
}

const detectorPromises = {};
const inWorker = typeof document === 'undefined';

// A module worker cannot load the classic build of the detector.
const detectorFiles = () => inWorker
  ? [import('@mediapipe/tasks-vision/vision_wasm_module_internal.js?url'), import('@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url')]
  : [import('@mediapipe/tasks-vision/vision_wasm_internal.js?url'), import('@mediapipe/tasks-vision/vision_wasm_internal.wasm?url')];

function newCanvas(width, height) {
  if (inWorker) return new OffscreenCanvas(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

// The WebAssembly files are downloaded here (with progress) and handed to MediaPipe as blob: URLs.
const objectUrls = new Map(); // url → Promise<blob: URL>
function localUrl(path, type) {
  const url = new URL(path, globalThis.location.href).href;
  if (!objectUrls.has(url)) {
    objectUrls.set(url, download(url, type).then(URL.createObjectURL, (error) => {
      objectUrls.delete(url);
      throw error;
    }));
  }
  return objectUrls.get(url);
}

/**
 * The loader of the WebAssembly announces itself as self.ModuleFactory while it
 * is evaluated, and MediaPipe takes it from there once per detector. A module
 * worker evaluates the loader only once, so a second detector, created while the
 * first one was, or after it, finds nothing ("ModuleFactory not set"). Detectors
 * are therefore created one at a time, each with the factory put back by hand.
 */
let turn = Promise.resolve();

async function createDetector(kind) {
  const [{ FaceDetector }, [loaderPath, binaryPath]] = await Promise.all([
    within(import('@mediapipe/tasks-vision'), BUNDLE_TIMEOUT_MS),
    Promise.all(detectorFiles()).then(([loader, binary]) => Promise.all([
      localUrl(loader.default, 'text/javascript'),
      localUrl(binary.default, 'application/wasm'),
    ])),
  ]);
  const model = new Uint8Array(await (await download(MODELS[kind], 'application/octet-stream')).arrayBuffer());
  beat();
  const previous = turn;
  let release;
  turn = new Promise((resolve) => { release = resolve; });
  await previous;
  try {
    if (inWorker) globalThis.ModuleFactory = (await import(/* @vite-ignore */ loaderPath)).default;
    return await FaceDetector.createFromOptions(
      { wasmLoaderPath: loaderPath, wasmBinaryPath: binaryPath },
      { baseOptions: { modelAssetBuffer: model, delegate: 'CPU' }, runningMode: 'IMAGE', minDetectionConfidence: 0.5, ...(inWorker && { canvas: newCanvas(1, 1) }) },
    );
  } finally {
    release();
  }
}

function getDetector(kind) {
  detectorPromises[kind] ??= createDetector(kind).catch((error) => {
    detectorPromises[kind] = undefined;
    throw error;
  });
  return detectorPromises[kind];
}

function toCanvas(source) {
  if (!(source instanceof ImageData)) return source;
  const c = newCanvas(source.width, source.height);
  c.getContext('2d').putImageData(source, 0, 0);
  return c;
}

/** `rect` of `source` scaled to fit MAX_INPUT. */
function regionCanvas(source, rect) {
  const scale = Math.min(1, MAX_INPUT / Math.max(rect.w, rect.h));
  const c = newCanvas(Math.max(1, Math.round(rect.w * scale)), Math.max(1, Math.round(rect.h * scale)));
  c.getContext('2d').drawImage(source, rect.x, rect.y, rect.w, rect.h, 0, 0, c.width, c.height);
  return c;
}

/**
 * Detects faces in ImageData (or a canvas): close-up faces with the short
 * range model, distant ones with the full range model on the whole photo and
 * on overlapping tiles. Returns normalised faces, left to right.
 * Holds up the thread it runs on: the page uses faceJob.js. `onProgress` is called
 * whenever something moved on (a chunk of a download, a finished step).
 * Rejects with a ModelLoadError when the models cannot be downloaded.
 */
export async function detectFacesHere(source, onProgress = () => {}) {
  beat = onProgress;
  // Both models or nothing: a result without the full range one would be stored as the final answer.
  const [short, full] = await Promise.all([getDetector('short'), getDetector('full')]);
  onProgress();
  const src = toCanvas(source);
  const { width, height } = src;
  const whole = { x: 0, y: 0, w: width, h: height };
  // detect() is synchronous and can run ~14 times; yield between runs so the UI can paint.
  const yieldToUi = () => new Promise((resolve) => setTimeout(resolve, 0));
  const run = (detector, rect) => {
    const input = regionCanvas(src, rect);
    try {
      return normalizeDetections(detector.detect(input), input.width, input.height, rect, width, height);
    } finally {
      input.width = input.height = 0;
    }
  };
  try {
    const found = run(short, whole);
    for (const rect of [whole, ...tileRects(width, height)]) {
      await yieldToUi();
      onProgress();
      found.push(...run(full, rect));
    }
    return mergeFaces(found);
  } finally {
    // Only free the full-size copy when toCanvas made it; a caller's canvas stays intact.
    if (src !== source) src.width = src.height = 0;
  }
}

// --- One-tap retouching --------------------------------------------------------

/**
 * Liquify dabs that enlarge both eyes. `amount` 0..1. Coordinates are image
 * pixels for an image of width × height.
 */
export function eyeEnlargeDabs(face, width, height, amount = 0.5) {
  const [left, right] = faceFrame(face);
  const faceW = Math.hypot((right.x - left.x) * width, (right.y - left.y) * height);
  const radius = Math.max(8, faceW * 0.16);
  const dabs = [];
  for (const eye of [face.leftEye, face.rightEye]) {
    if (!eye) continue;
    const x = eye.x * width, y = eye.y * height;
    const count = Math.max(1, Math.round(2 + amount * 6));
    for (let k = 0; k < count; k++) dabs.push({ mode: 'bloat', x0: x, y0: y, x1: x, y1: y, radius, strength: 0.55 });
  }
  return dabs;
}

/**
 * Liquify push strokes that move both sides of the lower face toward the
 * middle (cheeks and jaw). `amount` 0..1.
 */
export function faceSlimDabs(face, width, height, amount = 0.5) {
  const [tl, tr, bl] = faceFrame(face);
  const wx = (tr.x - tl.x) * width, wy = (tr.y - tl.y) * height;
  const hx = (bl.x - tl.x) * width, hy = (bl.y - tl.y) * height;
  const fw = Math.hypot(wx, wy);
  const radius = Math.max(10, fw * 0.28);
  const travel = 0.06 * (0.4 + amount);
  const steps = 6;
  const dabs = [];
  for (const level of [0.62, 0.8, 0.95]) {
    const cornerX = tl.x * width + hx * level;
    const cornerY = tl.y * height + hy * level;
    // Jaw narrows toward the chin, so start the lower strokes further in.
    const inset = 0.02 + (level - 0.62) * 0.25;
    for (const side of [-1, 1]) {
      const start = 0.5 + side * (0.5 - inset);
      for (let s = 0; s < steps; s++) {
        const u0 = start - side * (travel * s) / steps;
        const u1 = start - side * (travel * (s + 1)) / steps;
        dabs.push({
          mode: 'push', x0: cornerX + wx * u0, y0: cornerY + wy * u0,
          x1: cornerX + wx * u1, y1: cornerY + wy * u1, radius, strength: 0.7,
        });
      }
    }
  }
  return dabs;
}

/** Relative to the eye line so the same edits also work on tilted faces. */
export function featureDabs(face, width, height, kind, amount) {
  const axes = portraitAxes(face, width, height);
  if (!axes || !(amount > 0)) return [];
  const { x, y, downX, downY, length } = axes;
  const dabs = [];
  function push(center, across, down, deltaX, deltaY, radius) {
    if (!center) return;
    const x0 = center.x * width + x * across + downX * down;
    const y0 = center.y * height + y * across + downY * down;
    const x1 = x0 + (x * deltaX + downX * deltaY) * amount;
    const y1 = y0 + (y * deltaX + downY * deltaY) * amount;
    dabs.push({ mode: 'push', x0, y0, x1, y1, radius: length * radius, strength: 0.75 });
  }
  if (kind === 'chin') push(face.mouth, 0, 0.58, 0, 0.09, 0.56);
  for (const side of [-1, 1]) {
    if (kind === 'nose') push(face.nose, side * 0.21, 0.03, -side * 0.055, 0, 0.24);
    if (kind === 'smile') push(face.mouth, side * 0.35, 0, side * 0.025, -0.085, 0.25);
    if (kind === 'lips') push(face.mouth, 0, side * 0.1, 0, side * 0.035, 0.23);
  }
  return dabs;
}

/** Zero displacement on other people, tapering to full strength outside their boxes. */
function protectOtherFaces(faces, index, width, height) {
  if (faces.length < 2) return null;
  const boxes = faces.filter((_, i) => i !== index).map((f) => ({
    left: f.x * width,
    right: (f.x + f.w) * width,
    top: f.y * height,
    bottom: (f.y + f.h) * height,
    feather: Math.max(3, f.w * width * 0.08),
  }));
  return (x, y) => {
    let weight = 1;
    for (const { left, right, top, bottom, feather } of boxes) {
      const dx = Math.max(0, left - x, x - right);
      const dy = Math.max(0, top - y, y - bottom);
      if (dx >= feather || dy >= feather) continue; // full strength; skips the slow hypot
      const t = Math.min(1, Math.hypot(dx, dy) / feather);
      weight = Math.min(weight, t * t * (3 - 2 * t));
    }
    return weight;
  };
}

/** One-tap face edits leave non-target faces unchanged, even when dab circles overlap. */
export function retouchFaces(field, target, matte, faces, selectedFace, kind, amount, replaceMask = null, skinOverride = null) {
  const steps = retouchFacesSteps(field, target, matte, faces, selectedFace, kind, amount, replaceMask, skinOverride);
  while (!steps.next().done);
}

/**
 * retouchFaces in small steps, so the page can stay responsive in between.
 * The pixels and masks are only written in the last step (see liquifyDabsSteps).
 */
export function* retouchFacesSteps(field, target, matte, faces, selectedFace, kind, amount, replaceMask = null, skinOverride = null, lockMask = null) {
  const { width, height } = target;
  const groups = [];
  for (const [index, face] of faces.entries()) {
    if (selectedFace !== null && selectedFace !== index) continue;
    groups.push({
      influence: protectOtherFaces(faces, index, width, height),
      dabs: kind === 'eyes' ? eyeEnlargeDabs(face, width, height, amount)
        : kind === 'slim' ? faceSlimDabs(face, width, height, amount)
        : featureDabs(face, width, height, kind, amount),
    });
  }
  yield* liquifyDabsSteps(field, target, groups, matte, replaceMask, skinOverride, lockMask);
}

// --- ID photo crop ---------------------------------------------------------------

/**
 * Crop (image pixels) of aspect w/h for an ID photo around `face`: the head
 * (BlazeFace's box covers brows to chin; hair adds about 45%) fills ~70% of
 * the photo height with a small margin above the hair, centred horizontally.
 * Returns null when the photo is too small around the face for that framing.
 */
export function idCropFromFace(width, height, aspect, face) {
  const boxH = face.h * height;
  const headTop = face.y * height - boxH * 0.45;
  const headH = boxH * 1.45;
  // A prior crop can shorten the visible box, so preserve its width too.
  const faceLeft = Math.max(0, face.x * width);
  const faceRight = Math.min(width, (face.x + face.w) * width);
  let ch = Math.max(headH / 0.7, (faceRight - faceLeft) / aspect);
  let cw = ch * aspect;
  if (cw > width || ch > height) {
    const shrink = Math.min(width / cw, height / ch);
    if (shrink < 0.8) return null; // the head would be far too large in the photo
    cw *= shrink;
    ch *= shrink;
  }
  const cx = (faceLeft + faceRight) / 2;
  const x = Math.min(width - cw, Math.max(0, cx - cw / 2));
  const y = Math.min(height - ch, Math.max(0, headTop - ch * 0.1));
  const crop = { x: Math.round(x), y: Math.round(y), w: Math.round(cw), h: Math.round(ch) };
  if (crop.x > faceLeft + 1 || crop.x + crop.w < faceRight - 1) return null;
  return crop;
}

/** Match detections one-to-one by overlap, with a small tolerance for detector jitter. */
export function reconcileFaceEdits({ faces, beauty, selectedFace }, nextFaces) {
  const candidates = [];
  for (const [oldIndex, a] of (faces ?? []).entries()) {
    for (const [newIndex, b] of nextFaces.entries()) {
      const iw = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
      const ih = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
      const intersection = iw * ih;
      const iou = intersection / (a.w * a.h + b.w * b.h - intersection);
      const distance = Math.hypot((a.x + a.w / 2) - (b.x + b.w / 2), (a.y + a.h / 2) - (b.y + b.h / 2));
      const scale = Math.max(a.w, a.h, b.w, b.h);
      if (iou >= 0.15 || (distance < scale * 0.2 && intersection > 0)) {
        candidates.push({ oldIndex, newIndex, score: iou - distance * 0.01 });
      }
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  const usedOld = new Set(), usedNew = new Set(), matches = [];
  for (const candidate of candidates) {
    if (usedOld.has(candidate.oldIndex) || usedNew.has(candidate.newIndex)) continue;
    usedOld.add(candidate.oldIndex);
    usedNew.add(candidate.newIndex);
    matches.push(candidate);
  }
  const { perFace, ...shared } = beauty;
  const levels = {};
  let selected = null;
  for (const { oldIndex, newIndex } of matches) {
    if (perFace?.[oldIndex]) levels[newIndex] = perFace[oldIndex];
    if (oldIndex === selectedFace) selected = newIndex;
  }
  return { faces: nextFaces, beauty: Object.keys(levels).length ? { ...shared, perFace: levels } : shared, selectedFace: selected };
}

/** Owns freshness and asynchronous detection independently of React rendering. */
export function createFaceDetectionController({ detect, onChange = () => {}, onRemap = () => {} }) {
  let key = null, generation = 0, pending = null;
  let state = { faces: null, selected: null, status: 'idle', workData: null };
  let previous = null;
  const publish = (next) => { state = next; onChange({ ...state, faceRefresh: previous }); };
  return {
    snapshot: () => ({ ...state, faceRefresh: previous }),
    setListeners(change, remap) {
      onChange = change;
      onRemap = remap;
    },
    setContext(nextKey) {
      if (nextKey === key) return;
      key = nextKey;
      generation++;
      pending = null;
      previous = null;
      publish({ faces: null, selected: null, status: 'idle', workData: null });
    },
    install(nextKey, faces, selected, workData = null, faceRefresh = null) {
      key = nextKey;
      generation++;
      pending = null;
      previous = faceRefresh;
      publish({ faces, selected: faces?.[selected] ? selected : null, status: faces === null ? 'idle' : faces.length ? 'found' : 'none', workData });
    },
    invalidate() {
      generation++;
      pending = null;
      if (state.faces !== null) previous = { faces: state.faces, selected: state.selected };
      publish({ faces: null, selected: null, status: 'idle', workData: null });
    },
    select(index) {
      publish({ ...state, selected: state.faces?.[index] ? index : null });
    },
    ensure(workData) {
      if (!key || !workData) return Promise.resolve(null);
      if (state.faces !== null) return Promise.resolve(state.faces);
      if (pending) return pending;
      const current = generation;
      publish({ ...state, status: 'detecting' });
      pending = detect(workData).then((found) => {
        if (current !== generation) return null;
        const old = previous;
        const selected = old ? reconcileFaceEdits({ faces: old.faces, beauty: {}, selectedFace: old.selected }, found).selectedFace : null;
        if (old) onRemap(old.faces, found, old.selected);
        previous = null;
        pending = null;
        publish({ faces: found, selected, status: found.length ? 'found' : 'none', workData });
        return found;
      }).catch((error) => {
        if (current !== generation) return null;
        pending = null;
        publish({ faces: null, selected: null, status: 'error', workData: null });
        throw error;
      });
      return pending;
    },
  };
}

/** Resolve saved sessions before export, preserving per-person edits after pixel edits. */
export async function resolveFaceSession(session, detect) {
  if (!session.faceRefresh && session.faces !== null && session.faces !== undefined) return session;
  const faces = await detect(session.workData);
  const result = session.faceRefresh
    ? reconcileFaceEdits({ faces: session.faceRefresh.faces, beauty: session.beauty ?? {}, selectedFace: session.faceRefresh.selected }, faces)
    : { faces, beauty: session.beauty, selectedFace: null };
  return { ...session, ...result, faceRefresh: null };
}
