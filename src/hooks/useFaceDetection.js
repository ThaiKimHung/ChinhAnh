import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createFaceDetectionController, detectFaces } from '../engine/faces';

const THUMB = 64;

function faceGeometryKey(imageId, size, geometry) {
  return imageId && size ? `${imageId}:${size.width}x${size.height}:${JSON.stringify(geometry)}` : null;
}

/** Square thumbnails (data URLs) of each face with a little margin, for the person picker. */
function faceThumbnails(imageData, faces) {
  const full = document.createElement('canvas');
  full.width = imageData.width;
  full.height = imageData.height;
  full.getContext('2d').putImageData(imageData, 0, 0);
  const thumb = document.createElement('canvas');
  thumb.width = THUMB;
  thumb.height = THUMB;
  const ctx = thumb.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  return faces.map((f) => {
    const side = Math.max(f.w * imageData.width, f.h * imageData.height) * 1.4;
    const cx = (f.x + f.w / 2) * imageData.width;
    const cy = (f.y + f.h / 2) * imageData.height;
    ctx.fillStyle = '#1b1f29';
    ctx.fillRect(0, 0, THUMB, THUMB);
    ctx.drawImage(full, cx - side / 2, cy - side / 2, side, side, 0, 0, THUMB, THUMB);
    return thumb.toDataURL('image/jpeg', 0.8);
  });
}

/** Detection is refreshed explicitly after structural pixel edits. */
export function useFaceDetection({ imageId, imageSize, geometry, wanted, workDataRef, onRemapFaces }) {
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

  const thumbs = useMemo(() => {
    if (!snapshot.faces?.length || !snapshot.workData) return null;
    try { return faceThumbnails(snapshot.workData, snapshot.faces); }
    catch { return Array(snapshot.faces.length).fill(null); }
  }, [snapshot.faces, snapshot.workData]);
  const status = snapshot.status === 'idle' && key && wanted ? 'detecting' : snapshot.status;
  return { faces: snapshot.faces, status, facesRef, thumbs, selected: snapshot.selected, selectedFaceRef, faceRefreshRef, select, installFaces, invalidateFaces, ensureFaces };
}
