import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { detectFaces } from '../engine/faceJob';
import { createFaceDetectionController } from '../engine/faces';

const THUMB = 64;
const AUTO_RETRIES = 3;
const AUTO_RETRY_MS = 6000;

function faceGeometryKey(imageId, size, geometry) {
  return imageId && size ? `${imageId}:${size.width}x${size.height}:${JSON.stringify(geometry)}` : null;
}

/** Square thumbnails (data URLs) of each face with a little margin, for the person picker. */
function faceThumbnails(imageData, faces) {
  const thumb = document.createElement('canvas');
  thumb.width = THUMB;
  thumb.height = THUMB;
  const ctx = thumb.getContext('2d', { willReadFrequently: true }); // toDataURL would wait for the GPU
  ctx.imageSmoothingQuality = 'high';
  return faces.map((f) => {
    const side = Math.max(f.w * imageData.width, f.h * imageData.height) * 1.4;
    const cx = (f.x + f.w / 2) * imageData.width;
    const cy = (f.y + f.h / 2) * imageData.height;
    ctx.fillStyle = '#1b1f29';
    ctx.fillRect(0, 0, THUMB, THUMB);
    const left = Math.floor(cx - side / 2), top = Math.floor(cy - side / 2);
    const part = document.createElement('canvas');
    part.width = part.height = Math.max(1, Math.round(side));
    part.getContext('2d', { willReadFrequently: true }).putImageData(imageData, -left, -top);
    ctx.drawImage(part, 0, 0, THUMB, THUMB);
    return thumb.toDataURL('image/jpeg', 0.8);
  });
}

/** Detection is refreshed explicitly after structural pixel edits. */
export function useFaceDetection({ imageId, imageSize, geometry, wanted, retryKey, workDataRef, onRemapFaces }) {
  const [snapshot, setSnapshot] = useState({ faces: null, selected: null, status: 'idle', workData: null, faceRefresh: null });
  const facesRef = useRef(null);
  const selectedFaceRef = useRef(null);
  const faceRefreshRef = useRef(null);
  const [controller] = useState(() => createFaceDetectionController({ detect: detectFaces }));
  const key = faceGeometryKey(imageId, imageSize, geometry);
  useLayoutEffect(() => {
    controller.setListeners((state) => {
      facesRef.current = state.faces;
      selectedFaceRef.current = state.selected;
      faceRefreshRef.current = state.faceRefresh;
      setSnapshot(state);
    }, (oldFaces, newFaces, selected) => onRemapFaces?.(oldFaces, newFaces, selected));
    controller.setContext(key);
    return () => controller.setListeners(() => {}, () => {});
  }, [controller, key, onRemapFaces]);

  const ensureFaces = useCallback(() => controller.ensure(workDataRef.current), [controller, workDataRef]);
  const invalidateFaces = useCallback(() => controller.invalidate(), [controller]);
  const installFaces = useCallback((id, workData, operations, faces, index = null, faceRefresh = null) => {
    controller.install(faceGeometryKey(id, workData, operations), faces ?? null, index, workData, faceRefresh);
  }, [controller]);
  const select = useCallback((index) => controller.select(index), [controller]);

  useEffect(() => {
    if (key && wanted && snapshot.status === 'idle' && workDataRef.current) ensureFaces().catch(() => {});
  }, [key, wanted, snapshot.status, workDataRef, ensureFaces]);

  // Loading the detector can fail for lack of a network: try again when that may have changed.
  const retryRef = useRef(null);
  useEffect(() => {
    retryRef.current = () => {
      if (wanted && snapshot.status === 'error') ensureFaces().catch(() => {});
    };
  });
  useEffect(() => retryRef.current(), [retryKey]);
  // A failure that is not over the network's absence (a stalled download, a worker that died) often passes: a few later tries.
  const autoRetry = useRef({ key: null, count: 0 });
  useEffect(() => {
    if (snapshot.status !== 'error' || !wanted) return undefined;
    if (autoRetry.current.key !== key) autoRetry.current = { key, count: 0 };
    if (autoRetry.current.count >= AUTO_RETRIES) return undefined;
    const timer = setTimeout(() => {
      autoRetry.current.count++;
      retryRef.current();
    }, AUTO_RETRY_MS * (autoRetry.current.count + 1));
    return () => clearTimeout(timer);
  }, [snapshot.status, wanted, key]);
  useEffect(() => {
    const onOnline = () => retryRef.current();
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, []);

  const thumbs = useMemo(() => {
    if (!(snapshot.faces?.length > 1) || !snapshot.workData) return null; // nobody to pick
    try { return faceThumbnails(snapshot.workData, snapshot.faces); }
    catch { return Array(snapshot.faces.length).fill(null); }
  }, [snapshot.faces, snapshot.workData]);
  const status = snapshot.status === 'idle' && key && wanted ? 'detecting' : snapshot.status;
  return { faces: snapshot.faces, status, facesRef, thumbs, selected: snapshot.selected, selectedFaceRef, faceRefreshRef, select, installFaces, invalidateFaces, ensureFaces };
}
