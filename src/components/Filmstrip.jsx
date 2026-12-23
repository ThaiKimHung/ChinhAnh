import React, { useEffect, useRef, useState } from 'react';
import { decodeThumbnail } from '../engine/albumPreview';
import { Plus, X } from 'lucide-react';

const THUMB_WIDTH = 160;

/**
 * A small copy of the photo. Showing the file itself would make the browser
 * decode a full camera image (and keep it in memory) for a thumbnail.
 */
function Thumbnail({ item, preview }) {
  const canvasRef = useRef(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (preview) {
      canvas.dataset.edited = 'true';
      canvas.width = THUMB_WIDTH;
      canvas.height = Math.max(1, Math.round(THUMB_WIDTH * preview.height / preview.width));
      canvas.getContext('2d').drawImage(preview, 0, 0, canvas.width, canvas.height);
      return;
    }
    // Preserve the last rendered design when switching to another photo.
    if (preview === undefined && canvas.dataset.edited) return;
    if (preview === null) delete canvas.dataset.edited;
    const controller = new AbortController();
    const { signal } = controller;
    const load = async () => {
      try {
        const raw = item.psdLayers?.find(layer => layer.rawName);
        const thumbnail = await decodeThumbnail(raw ? { url: raw.source } : item, signal, THUMB_WIDTH);
        try {
          if (signal.aborted) return;
          canvas.width = thumbnail.width;
          canvas.height = thumbnail.height;
          canvas.getContext('2d').drawImage(thumbnail.image, 0, 0, canvas.width, canvas.height);
        } finally {
          thumbnail.close();
        }
      } catch {
        if (!signal.aborted) setFailed(true);
      }
    };
    const observer = typeof IntersectionObserver === 'function' && new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void load();
    }, { rootMargin: '120px' });
    if (observer) observer.observe(canvas);
    else void load();
    return () => {
      controller.abort();
      if (observer) observer.disconnect();
    };
  }, [item, preview]);

  return failed
    ? <img src={item.url} alt={item.name} loading="lazy" decoding="async" className="w-full h-full object-cover" />
    : <canvas ref={canvasRef} role="img" aria-label={item.name} className="w-full h-full object-cover" />;
}

export default React.memo(function Filmstrip({ images, activeImageId, designPreview, onSelect, onRemove, onAdd, selectedIds, onToggleSelection, className = '' }) {

  const activeRef = useRef(null);
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeImageId, className]);

  return (
    <section aria-label="Danh sách ảnh" className={`flex h-18 shrink-0 items-center border-t border-[#343537] bg-[#191a1c] md:h-20 ${className}`}>
      <div className="flex h-full min-w-0 flex-1 items-center gap-2 overflow-x-auto overscroll-x-contain px-3">
        {images.map((item) => {
          const active = item.id === activeImageId;
          return (
            <div key={item.id} className="group relative size-17 shrink-0">
              <button
                ref={active ? activeRef : null}
                type="button"
                onClick={() => onSelect(item)}
                aria-current={active ? 'true' : undefined}
                className={`size-full cursor-pointer overflow-hidden rounded-md border-2 align-top focus-visible:outline-2 focus-visible:outline-white ${
                  active ? 'border-amber-400' : 'border-transparent opacity-80 hover:opacity-100'
                }`}
                title={item.name}
              >
                <Thumbnail item={item} preview={active ? designPreview : undefined} />
              </button>
              {onToggleSelection && (
                <label
                  title="Chọn để cân màu album"
                  className="absolute bottom-0 left-0 grid size-6 cursor-pointer place-items-center pointer-coarse:size-8"
                >
                  <input
                    type="checkbox"
                    checked={selectedIds?.has(item.id) ?? false}
                    onChange={() => onToggleSelection(item.id)}
                    aria-label={`Chọn ${item.name} để cân màu album`}
                    className="size-4 cursor-pointer accent-amber-400"
                  />
                </label>
              )}
              <button
                type="button"
                onClick={() => onRemove(item)}
                title="Xóa ảnh khỏi danh sách"
                aria-label={`Xóa ${item.name} khỏi danh sách`}
                className="absolute top-0 right-0 grid size-6 cursor-pointer place-items-center text-white transition-opacity [@media(hover:hover)]:opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:size-8"
              >
                <span className="grid size-5 place-items-center rounded-full bg-black/75 hover:bg-red-700">
                  <X className="size-3.5" />
                </span>
              </button>
            </div>
          );
        })}
      </div>
      <button
        type="button"
        onClick={onAdd}
        className="flex h-12 shrink-0 cursor-pointer flex-col items-center justify-center gap-1 border-l border-[#343537] px-3 text-xs text-neutral-300 hover:text-amber-400 md:px-4"
        title="Thêm ảnh"
      >
        <Plus className="size-4" />
        Thêm ảnh
      </button>
    </section>
  );
});
