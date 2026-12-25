import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, LoaderCircle, X } from 'lucide-react';
import { computeAutoEnhance, DEFAULT_ADJUSTMENTS, DEFAULT_BEAUTY, prepareAlbumColor, processImagePipeline } from '../engine/imagePipeline.js';
import { explainError } from '../engine/errorMessage.js';
import { detectFaces } from '../engine/faceJob.js';
import { getImageRevision } from '../engine/skinMask.js';
import { albumPreviewIds, albumQueue, readAlbumPixels, sampleAlbumPixels } from '../engine/albumPreview.js';

const MODES = [
  { id: 'adaptive', label: 'Cân riêng từng ảnh', description: 'Lấy tông ảnh đang mở, cân sáng và sắc độ theo từng ảnh.' },
  { id: 'auto', label: 'Tự động từng ảnh', description: 'Tự cân sáng và màu độc lập, không lấy ảnh tham chiếu.' },
  { id: 'copy', label: 'Sao chép màu', description: 'Dùng đúng thông số màu của ảnh đang mở cho cả nhóm.' },
];

function snapshot(session) {
  return {
    pixels: session?.workData ?? null,
    revision: session?.workData ? getImageRevision(session.workData) : 0,
    adjustments: JSON.stringify(session?.adjustments ?? DEFAULT_ADJUSTMENTS),
    faces: JSON.stringify(session?.faces ?? null),
  };
}

function stillCurrent(previous, session) {
  const current = snapshot(session);
  return previous.pixels === current.pixels && previous.revision === current.revision && previous.adjustments === current.adjustments && previous.faces === current.faces;
}

function PreviewCanvas({ pixels, label }) {
  const canvasRef = useRef(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !pixels) return;
    canvas.width = pixels.width;
    canvas.height = pixels.height;
    canvas.getContext('2d')?.putImageData(pixels, 0, 0);
    return () => { canvas.width = canvas.height = 0; };
  }, [pixels]);
  return (
    <div className="relative min-w-0 overflow-hidden rounded-lg bg-[#101218]">
      <canvas ref={canvasRef} role="img" aria-label={label} className="aspect-[4/3] w-full object-contain" />
      <span className="absolute bottom-1 left-1 rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-slate-100">{label}</span>
    </div>
  );
}

/** Mounted only while open. Analysis is provisional until the single onApply call. */
export default function AlbumColorModal({ images, activeImageId, selectedIds, getSession, onApply, onClose, preferFaces = false }) {
  const dialogRef = useRef(null);
  const previewRef = useRef(null);
  const titleId = useId();
  const sourceId = useId();
  const getSessionRef = useRef(getSession);
  useEffect(() => { getSessionRef.current = getSession; }, [getSession]);
  const taskRef = useRef(null);
  const [mode, setMode] = useState('adaptive');
  const [chosenIds, setChosenIds] = useState(() => new Set(images.filter((item) => !selectedIds?.size || selectedIds.has(item.id)).map((item) => item.id)));
  const [job, setJob] = useState({ status: 'idle', completed: 0, total: 0, message: '' });
  const [prepared, setPrepared] = useState(null);
  const [previews, setPreviews] = useState([]);
  const busy = job.status === 'running';
  const targets = useMemo(() => images.filter((item) => chosenIds.has(item.id)), [images, chosenIds]);
  const source = useMemo(() => images.find((item) => item.id === activeImageId), [images, activeImageId]);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog.showModal();
    return () => {
      taskRef.current?.abort();
      dialog.close();
    };
  }, []);

  useEffect(() => {
    if (prepared) previewRef.current?.scrollIntoView({ block: 'nearest' });
  }, [prepared]);

  const invalidate = useCallback(() => {
    taskRef.current?.abort();
    taskRef.current = null;
    setPrepared(null);
    setPreviews([]);
    setJob({ status: 'idle', completed: 0, total: 0, message: '' });
  }, []);

  const dismiss = () => {
    taskRef.current?.abort();
    taskRef.current = null;
    dialogRef.current?.close();
    onClose();
  };

  const cancel = () => {
    invalidate();
    setJob({ status: 'idle', completed: 0, total: 0, message: 'Đã hủy xử lý. Chưa thay đổi ảnh nào.' });
  };

  const toggle = useCallback((id) => {
    invalidate();
    setChosenIds((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, [invalidate]);

  const imageOptions = useMemo(() => images.map((item) => (
    <label key={item.id} className="flex min-h-9 min-w-0 cursor-pointer items-center gap-2 px-1 text-xs text-slate-300">
      <input type="checkbox" checked={chosenIds.has(item.id)} onChange={() => toggle(item.id)} className="size-4 shrink-0 accent-amber-400" />
      <span className="truncate" title={item.name}>{item.name}{item.id === activeImageId ? ' · tham chiếu' : ''}</span>
    </label>
  )), [images, chosenIds, activeImageId, toggle]);

  const analyze = async () => {
    if (busy || !targets.length) return;
    taskRef.current?.abort();
    const controller = new AbortController();
    taskRef.current = controller;
    const { signal } = controller;
    const reference = getSessionRef.current(activeImageId);
    const referenceSnapshot = snapshot(reference);
    const referenceAdjustments = JSON.parse(referenceSnapshot.adjustments);
    const previewIds = albumPreviewIds(targets, activeImageId);
    const results = [], unread = [];
    const previewResults = [];
    setPrepared(null);
    setPreviews([]);
    setJob({ status: 'running', completed: 0, total: targets.length, message: 'Đang chuẩn bị ảnh…' });
    try {
      if (mode !== 'auto' && !reference?.workData) throw new Error('Ảnh tham chiếu chưa sẵn sàng. Hãy đóng và mở lại sau khi ảnh tải xong.');
      let referenceFaces = reference?.faces ?? null;
      if (mode === 'adaptive' && preferFaces && referenceFaces === null) {
        referenceFaces = await detectFaces(sampleAlbumPixels(reference.workData)).catch(() => null);
        signal.throwIfAborted();
      }
      const adaptColor = mode === 'adaptive' ? prepareAlbumColor(referenceAdjustments, reference.workData, referenceFaces) : null;
      for (const item of albumQueue(targets, activeImageId)) {
        signal.throwIfAborted();
        // Give the close/cancel control a turn before every decode and CPU pass.
        await new Promise((resolve) => setTimeout(resolve, 0));
        signal.throwIfAborted();
        const session = getSessionRef.current(item.id);
        const baseline = snapshot(session);
        const completed = results.length + unread.length;
        setJob({ status: 'running', completed, total: targets.length, message: `Đang xử lý ${item.name}` });
        const needsPixels = mode !== 'copy' || previewIds.has(item.id);
        let data = null;
        try {
          if (needsPixels) data = session?.workData ? sampleAlbumPixels(session.workData) : await readAlbumPixels(item, signal);
        } catch (error) {
          signal.throwIfAborted();
          unread.push(item.name);
          if (unread.length === targets.length) throw error;
          continue; // one broken file does not keep the others from their colours
        }
        signal.throwIfAborted();
        // Known face boxes are normalized, so they remain valid on the sample.
        const knownFaces = item.id === activeImageId && mode === 'adaptive' ? referenceFaces : session?.faces;
        const faces = mode !== 'copy' && preferFaces && knownFaces == null && !(mode === 'adaptive' && item.id === activeImageId)
          ? await detectFaces(data).catch(() => null)
          : knownFaces ?? null;
        signal.throwIfAborted();
        let adjustments;
        if (mode === 'copy' || (mode === 'adaptive' && item.id === activeImageId)) {
          adjustments = structuredClone(referenceAdjustments);
        } else if (mode === 'auto') {
          adjustments = computeAutoEnhance(data, faces);
        } else {
          adjustments = adaptColor(data, faces);
        }
        results.push({ id: item.id, adjustments, baseline });
        if (previewIds.has(item.id)) {
          // Preview color in isolation. Beauty, overlays and geometry stay in the sessions.
          const previewData = sampleAlbumPixels(data, 200);
          previewResults.push({
            id: item.id,
            name: item.name,
            before: processImagePipeline(previewData, JSON.parse(baseline.adjustments), DEFAULT_BEAUTY),
            after: processImagePipeline(previewData, adjustments, DEFAULT_BEAUTY),
          });
          setPreviews([...previewResults]);
        }
        setJob({ status: 'running', completed: completed + 1, total: targets.length, message: `Đã xử lý ${completed + 1}/${targets.length} ảnh` });
      }
      signal.throwIfAborted();
      setPrepared({ results, referenceSnapshot, mode });
      setJob({ status: 'ready', completed: targets.length, total: targets.length, message: 'Đã xem thử xong. Nhấn áp dụng để lưu màu cho nhóm.'
        + (unread.length ? ` Bỏ qua ảnh không đọc được: ${unread.join(', ')}.` : '') });
    } catch (error) {
      if (signal.aborted) return;
      setPrepared(null);
      setPreviews([]);
      setJob({ status: 'error', completed: 0, total: targets.length, message: explainError(error, 'Không thể xử lý album. Hãy thử lại.').message });
    } finally {
      if (taskRef.current === controller) taskRef.current = null;
    }
  };

  const apply = () => {
    if (!prepared || busy) return;
    const availableIds = new Set(images.map((item) => item.id));
    const stale = (prepared.mode !== 'auto' && !stillCurrent(prepared.referenceSnapshot, getSessionRef.current(activeImageId)))
      || prepared.results.some((result) => !availableIds.has(result.id) || !stillCurrent(result.baseline, getSessionRef.current(result.id)));
    if (stale) {
      invalidate();
      setJob({ status: 'error', completed: 0, total: 0, message: 'Có ảnh vừa được chỉnh sửa. Hãy xem thử lại để giữ các thay đổi mới nhất.' });
      return;
    }
    try {
      onApply(prepared.results.map(({ id, adjustments }) => ({ id, adjustments })));
      dismiss();
    } catch (error) {
      setJob((previous) => ({ ...previous, status: 'error', message: explainError(error, 'Chưa thể áp dụng màu. Hãy thử lại.').message }));
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={sourceId}
      onCancel={(event) => { event.preventDefault(); dismiss(); }}
      className="m-auto w-[calc(100%-1.5rem)] max-w-3xl max-h-[calc(100dvh-1.5rem)] overflow-hidden rounded-2xl border border-[#404144] bg-[#181b24] p-0 text-slate-100 shadow-2xl backdrop:bg-black/75"
    >
      <div className="flex h-[660px] max-h-[calc(100dvh-1.5rem-2px)] flex-col">
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-[#343537] px-4 py-3 sm:px-5">
          <div className="min-w-0">
            <h2 id={titleId} className="text-base font-bold">Cân màu album</h2>
            <p id={sourceId} className="mt-1 break-words text-xs text-slate-400">Ảnh tham chiếu: {source?.name ?? 'Ảnh đang mở'} · {targets.length}/{images.length} ảnh được chọn</p>
          </div>
          <button type="button" onClick={dismiss} aria-label="Đóng cân màu album" className="grid size-10 shrink-0 cursor-pointer place-items-center rounded-lg text-slate-300 hover:bg-[#252b39]"><X className="size-5" /></button>
        </header>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-5">
          <fieldset disabled={busy} className="grid min-w-0 gap-2 sm:grid-cols-3 disabled:opacity-60">
            <legend className="mb-2 text-xs font-semibold text-slate-300">Cách áp dụng màu</legend>
            {MODES.map((option) => (
              <label key={option.id} className={`flex cursor-pointer gap-2 rounded-xl border p-3 ${mode === option.id ? 'border-amber-400/70 bg-amber-400/10' : 'border-[#303747] bg-[#11151d]'}`}>
                <input type="radio" name="album-color-mode" value={option.id} checked={mode === option.id} onChange={() => { invalidate(); setMode(option.id); }} className="mt-0.5 accent-amber-400" />
                <span><span className="block text-xs font-semibold">{option.label}</span><span className="mt-1 block text-[11px] leading-relaxed text-slate-400">{option.description}</span></span>
              </label>
            ))}
          </fieldset>

          <fieldset disabled={busy} className="min-w-0 disabled:opacity-60">
            <legend className="mb-2 text-xs font-semibold text-slate-300">Ảnh được chọn</legend>
            <div className="mb-2 flex items-center justify-end gap-2">
              <div className="flex gap-3 text-xs">
                <button type="button" onClick={() => { invalidate(); setChosenIds(new Set(images.map((item) => item.id))); }} className="cursor-pointer text-amber-300 disabled:cursor-default">Chọn tất cả</button>
                <button type="button" onClick={() => { invalidate(); setChosenIds(new Set()); }} className="cursor-pointer text-slate-400 disabled:cursor-default">Bỏ chọn</button>
              </div>
            </div>
            <div className="grid max-h-32 gap-x-4 gap-y-1 overflow-y-auto rounded-lg border border-[#404144] bg-[#11151d] p-2 sm:grid-cols-2">
              {imageOptions}
            </div>
          </fieldset>

          <p className="text-xs leading-relaxed text-slate-400">Giữ nguyên làm đẹp từng người, bố cục, nền và chữ. Xem thử bên dưới chỉ hiển thị màu.</p>
          {previews.length > 0 && (
            <div ref={previewRef} className="grid gap-3 sm:grid-cols-3" aria-label="Ảnh xem thử đại diện">
              {previews.map((preview) => (
                <figure key={preview.id} className="min-w-0">
                  <div className="grid grid-cols-2 gap-1"><PreviewCanvas pixels={preview.before} label="Trước" /><PreviewCanvas pixels={preview.after} label="Sau" /></div>
                  <figcaption className="mt-1 truncate text-[11px] text-slate-400" title={preview.name}>{preview.name}</figcaption>
                </figure>
              ))}
            </div>
          )}

          {busy && <progress aria-label="Tiến độ cân màu album" max={job.total} value={job.completed} className="h-2 w-full accent-amber-400" />}
          {job.message && <p role={job.status === 'error' ? 'alert' : 'status'} className={`break-words text-xs ${job.status === 'error' ? 'text-rose-300' : 'text-slate-300'}`}>{job.message}</p>}
        </div>

        <footer className="grid shrink-0 grid-cols-3 items-stretch gap-2 border-t border-[#343537] px-3 py-3 sm:px-5">
          <button type="button" onClick={busy || prepared ? cancel : dismiss} className="min-h-10 cursor-pointer rounded-lg border border-[#404144] px-3 text-xs text-slate-300 hover:bg-[#252b39]">{busy ? 'Hủy xử lý' : prepared ? 'Hủy xem thử' : 'Đóng'}</button>
          <button type="button" onClick={analyze} disabled={busy || !targets.length} className="flex min-h-10 items-center justify-center gap-2 rounded-lg border border-amber-400/50 px-3 text-xs font-semibold text-amber-300 enabled:cursor-pointer enabled:hover:bg-amber-400/10 disabled:opacity-40">{busy && <LoaderCircle className="size-4 animate-spin" />}{busy ? `${job.completed}/${job.total} ảnh` : prepared ? 'Xem thử lại' : 'Xem thử tối đa 3 ảnh'}</button>
          <button type="button" onClick={apply} disabled={busy || !prepared} className="flex min-h-10 items-center justify-center gap-1.5 rounded-lg bg-amber-400 px-3 text-xs font-semibold text-slate-950 enabled:cursor-pointer enabled:hover:bg-amber-300 disabled:opacity-40"><Check className="size-4" />Áp dụng {prepared?.results.length ?? targets.length} ảnh</button>
        </footer>
      </div>
    </dialog>
  );
}
