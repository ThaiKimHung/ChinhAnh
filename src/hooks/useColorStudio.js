import { useCallback, useEffect, useRef, useState } from 'react';
import { albumEdit, mixColor, queuedStyles } from '../engine/colorEdits.js';
import { computeAutoEnhance, computeMatchColor } from '../engine/imagePipeline.js';
import { readAlbumPixels } from '../engine/albumPreview.js';
import { toEditableImageFile } from '../engine/imageFiles.js';
import { getImageRevision } from '../engine/skinMask.js';
import { sameSettings } from '../engine/history.js';
import { NATURAL_PORTRAIT } from '../engine/beautyWeights.js';

export async function readReference(file, signal) {
  const blob = await toEditableImageFile(file);
  const url = URL.createObjectURL(blob);
  try {
    return await readAlbumPixels({ blob, url, name: file.name }, signal);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function useColorStudio({
  activeImageId, images, activeTab, adjustments, activePreset, history, pushSnapshot,
  workDataRef, facesRef, latestParamsRef, loadedImageIdRef, sessionsRef, pendingStyleByIdRef,
  markDraftDirty, setAdjustments, setActivePreset, setBeauty, ensureFaces,
}) {
  const [trial, setTrial] = useState(null);
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [albumOpen, setAlbumOpen] = useState(false);
  const [receipt, setReceipt] = useState(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [preferFaces, setPreferFaces] = useState(false);
  const request = useRef(null);
  const batch = useRef(0);
  const entry = history.current();
  const live = trial && trial.id === activeImageId && activeTab === 'color' &&
    trial.entry === entry && trial.value === adjustments && trial.preset === activePreset ? trial : null;

  // Leaving the tool accepts the visible result. Drop the old undo branch
  // immediately so it cannot pin a previous image after switching albums.
  const scope = activeImageId + '/' + activeTab;
  const [lastScope, setLastScope] = useState(scope);
  if (trial && !live) setTrial(null);
  if (scope !== lastScope) {
    setLastScope(scope);
    setMessage('');
    setBusy(false);
    setAlbumOpen(false);
  }
  useEffect(() => () => request.current?.abort(), [scope]);
  const [lastImages, setLastImages] = useState(images);
  if (lastImages !== images) {
    setLastImages(images);
    const valid = new Set(images.map(image => image.id));
    setSelectedIds(new Set([...selectedIds].filter(id => valid.has(id))));
    if (receipt) {
      const remaining = receipt.filter(item => valid.has(item.id));
      setReceipt(remaining.length ? remaining : null);
    }
  }

  function setColor(fields) {
    latestParamsRef.current = { ...latestParamsRef.current, ...fields };
    setAdjustments(fields.adjustments);
    setActivePreset(fields.activePreset);
  }

  // A preset click remains an immediate, undoable edit. Auditioning other
  // presets and changing strength replace that same step until it is accepted.
  function preview(target, preset, label, amount = 100) {
    if (!workDataRef.current || loadedImageIdRef.current !== activeImageId) return;
    const base = live?.base ?? { adjustments, activePreset };
    const value = mixColor(base.adjustments, target, amount);
    const fields = { adjustments: value, activePreset: amount ? preset : base.activePreset };
    const original = live?.original ?? history.snapshot();
    if (!live && sameSettings(base, fields)) return;
    if (live) {
      history.updateCurrent(fields);
      markDraftDirty();
    } else {
      pushSnapshot(false, fields);
    }
    setColor(fields);
    setTrial({ id: activeImageId, entry: history.current(), value, preset: fields.activePreset,
      targetPreset: preset, target, amount, base, original, label });
  }

  function finish(cancel) {
    if (!live) return;
    request.current?.abort();
    setBusy(false);
    if (cancel || !live.amount || sameSettings(live.base, { adjustments, activePreset })) {
      history.reset(live.original.history, live.original.historyIdx);
      setColor(live.base);
      markDraftDirty();
    }
    setTrial(null);
  }

  async function analyze(file, portrait = false) {
    const data = workDataRef.current;
    if (!data) return;
    request.current?.abort();
    const ticket = new AbortController();
    request.current = ticket;
    const revision = getImageRevision(data);
    // Face reconciliation replaces the history entry in place but retains
    // its adjustments. New edits snapshot a new adjustments object.
    const before = history.current()?.adjustments;
    const params = latestParamsRef.current.adjustments;
    setBusy(true);
    setMessage('');
    try {
      const reference = file ? await readReference(file, ticket.signal) : null;
      if (ticket.signal.aborted || data !== workDataRef.current) return;
      let faces = facesRef.current;
      if (preferFaces && !faces) faces = await ensureFaces().catch(() => null);
      if (ticket.signal.aborted || data !== workDataRef.current ||
          revision !== getImageRevision(data) || before !== history.current()?.adjustments ||
          params !== latestParamsRef.current.adjustments) return;
      let hasColor = !reference;
      for (let i = 3; !hasColor && i < reference.data.length; i += 4) hasColor = reference.data[i] >= 10;
      if (!hasColor) {
        setMessage('Ảnh mẫu trong suốt. Hãy chọn ảnh có màu.');
        return;
      }
      const next = reference ? computeMatchColor(data, reference, faces) : computeAutoEnhance(data, faces);
      if (portrait) {
        const beauty = { ...latestParamsRef.current.beauty, ...NATURAL_PORTRAIT };
        const fields = { adjustments: next, activePreset: 'custom', beauty };
        setTrial(null);
        pushSnapshot(false, fields);
        setColor(fields);
        setBeauty(beauty);
        setMessage('Đã cân màu và làm mịn da nhẹ. Mở Chân dung để chỉnh riêng từng người.');
      } else {
        preview(next, 'custom', file ? 'Màu từ ảnh mẫu' : 'Cân màu tự động');
      }
      if (preferFaces && !faces?.length) setMessage('Không tìm thấy khuôn mặt. Đã cân màu theo toàn ảnh.');
    } catch {
      if (!ticket.signal.aborted) setMessage('Không đọc được ảnh mẫu. Hãy thử ảnh khác.');
    } finally {
      if (!ticket.signal.aborted) setBusy(false);
    }
  }

  const getSession = useCallback(id => {
    if (id !== loadedImageIdRef.current) return sessionsRef.current[id] ?? queuedStyles(pendingStyleByIdRef.current[id]).at(-1) ?? null;
    return { ...latestParamsRef.current, workData: workDataRef.current, faces: facesRef.current, ...history.snapshot() };
  }, [facesRef, history, latestParamsRef, loadedImageIdRef, pendingStyleByIdRef, sessionsRef, workDataRef]);

  function commitAlbum(results, undo = false) {
    if (loadedImageIdRef.current !== activeImageId) return;
    const valid = new Set(images.map(item => item.id));
    const albumEditId = Date.now() + '-' + ++batch.current;
    const change = albumEdit({
      results: results.filter(item => valid.has(item.id)).map(item => undo ? item : { ...item, albumEditId }),
      activeId: activeImageId, active: getSession(activeImageId), sessions: sessionsRef.current,
      pending: pendingStyleByIdRef.current, undo,
    });
    if (change.changes.length) {
      sessionsRef.current = change.sessions;
      pendingStyleByIdRef.current = change.pending;
      if (change.live) {
        pushSnapshot(false, change.live);
        history.updateCurrent({ albumEditId: change.live.albumEditId });
        setColor({ adjustments: change.live.adjustments, activePreset: change.live.activePreset });
      }
      markDraftDirty();
      setTrial(null);
    }
    if (!undo) setSelectedIds(new Set(results.map(item => item.id)));
    const count = change.changes.length;
    if (undo || count) setReceipt(undo ? null : change.changes);
    setMessage(undo
      ? `Đã hoàn tác ${count} ảnh.${results.length > count ? ' Đã bỏ qua ảnh bị xóa hoặc đã chỉnh tiếp.' : ''}`
      : count ? `Đã cập nhật màu cho ${count} ảnh.` : 'Các ảnh đã có thông số này.');
    setAlbumOpen(false);
  }

  const toggle = useCallback(id => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  return {
    selectedIds, toggle, receipt, message, busy, preferFaces, setPreferFaces,
    albumOpen, openAlbum: () => { setMessage(''); setAlbumOpen(true); },
    closeAlbum: () => setAlbumOpen(false), getSession, applyAlbum: commitAlbum,
    undoAlbum: () => commitAlbum(receipt, true),
    auto: () => analyze(null), quickPortrait: () => analyze(null, true), match: analyze,
    select: (id, values) => { request.current?.abort(); setBusy(false); setMessage(''); preview(values, id, 'Cường độ preset'); },
    strength: live && {
      label: live.label, amount: live.amount, change: amount => preview(live.target, live.targetPreset, live.label, amount),
      cancel: () => finish(true), accept: () => finish(false),
    },
  };
}
