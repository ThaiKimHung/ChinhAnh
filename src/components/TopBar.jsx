import React, { useEffect, useRef, useState } from 'react';
import {
  FolderOpen,
  Undo2,
  Redo2,
  SplitSquareHorizontal,
  Eye,
  ScanEye,
  ZoomIn,
  ZoomOut,
  Download,
  RotateCcw,
  Images,
  Settings2,
  X,
} from 'lucide-react';

const SHORTCUTS = [
  { keys: 'Ctrl / ⌘ + O', desc: 'Mở ảnh từ máy' },
  { keys: 'Ctrl / ⌘ + V', desc: 'Dán ảnh đã sao chép' },
  { keys: 'Ctrl / ⌘ + S', desc: 'Xuất ảnh' },
  { keys: 'Ctrl / ⌘ + Z', desc: 'Hoàn tác' },
  { keys: 'Ctrl / ⌘ + Y', desc: 'Làm lại' },
  { keys: 'Space + kéo', desc: 'Di chuyển ảnh' },
  { keys: 'Cuộn chuột', desc: 'Thu phóng tại con trỏ' },
  { keys: '[  /  ]', desc: 'Thu nhỏ / phóng to cọ' },
  { keys: ',  /  .', desc: 'Ảnh trước / ảnh sau trong danh sách' },
  { keys: 'Giữ phím \\', desc: 'Xem nhanh ảnh gốc' },
  { keys: '← ↑ → ↓', desc: 'Nhích lớp đang chọn (thêm Shift: 10 px)' },
  { keys: 'Delete', desc: 'Xóa lớp đang chọn' },
  { keys: 'Alt + nhấp', desc: 'Lấy mẫu để sao chép vùng ảnh' },
];

function ResolutionSelect({ value, onChange }) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
      aria-label="Độ phân giải tối đa khi nạp ảnh mới"
      className="block w-full px-3 py-2.5 rounded-md bg-[#242527] border border-[#3b3c3e] text-neutral-200 text-sm focus-visible:outline-amber-500 cursor-pointer"
    >
      <option value={1600}>1600px (Mượt)</option>
      <option value={2400}>2400px (Nét)</option>
      <option value={0}>Độ phân giải gốc</option>
    </select>
  );
}

export default function TopBar({
  hasImage,
  onOpenFile,
  onUndo,
  onRedo,
  canUndo,
  canRedo,
  splitView,
  onToggleSplit,
  onCompareStart,
  onCompareEnd,
  inspecting,
  onToggleInspection,
  zoom,
  onZoomIn,
  onZoomOut,
  onZoomFit,
  onResetAll,
  onOpenExport,
  showFilmstrip,
  onToggleFilmstrip,
  imageCount,
  workMaxDim,
  onChangeWorkMaxDim,
}) {
  const [helpOpen, setHelpOpen] = useState(false);
  const helpRef = useRef(null);

  useEffect(() => {
    const dialog = helpRef.current;
    if (helpOpen && !dialog.open) dialog.showModal();
    if (!helpOpen && dialog.open) dialog.close();
  }, [helpOpen]);

  return (
    <>
      <header className="shrink-0 bg-[#191a1c] border-b border-[#343537] px-2 py-1.5 flex flex-wrap items-center justify-between gap-x-1 gap-y-1.5 md:h-14 md:flex-nowrap md:gap-2 md:px-4 md:py-0">
        {/* Brand + Open */}
        <div className="flex shrink-0 items-center gap-1.5 md:gap-2.5">
          <div className={`flex items-center gap-2 ${hasImage ? 'md:border-r md:border-[#343537] md:pr-3' : 'pl-1 md:pl-2'}`}>
            <img src={import.meta.env.BASE_URL + 'icon.svg'} alt="" className="size-8" />
            <span className={`whitespace-nowrap text-lg font-semibold tracking-tight ${hasImage ? 'hidden min-[28.75rem]:inline md:hidden lg:inline' : ''}`}>
              Lên Màu
            </span>
          </div>

          {hasImage && (
            <button
              onClick={onOpenFile}
              aria-label="Mở ảnh"
              title="Mở ảnh (Ctrl+O)"
              className="flex min-h-10 items-center gap-1.5 px-2 py-1.5 rounded-md bg-[#242527] hover:bg-[#323335] text-neutral-200 text-xs font-medium border border-[#3b3c3e] transition cursor-pointer md:min-h-0 md:px-3 pointer-coarse:md:min-h-9"
            >
              <FolderOpen className="size-4 text-amber-400" />
              <span className="hidden min-[22.5rem]:inline md:hidden lg:inline">Mở ảnh</span>
            </button>
          )}

          {hasImage && imageCount > 0 && (
            <button
              onClick={onToggleFilmstrip}
              aria-label={`Danh sách ảnh (${imageCount})`}
              aria-pressed={showFilmstrip}
              title="Hiện/Ẩn danh sách ảnh"
              className={`flex min-h-10 items-center gap-1.5 px-2 py-1.5 rounded-md text-xs font-medium border transition cursor-pointer md:min-h-0 md:px-2.5 pointer-coarse:md:min-h-9 ${
                showFilmstrip
                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                  : 'bg-[#242527] border-[#3b3c3e] text-neutral-300 hover:bg-[#323335]'
              }`}
            >
              <Images className="size-4" />
              <span>{imageCount}</span>
            </button>
          )}
        </div>

        {/* Center: Undo/Redo & Before/After & Zoom */}
        {hasImage && (
          <div className="order-last flex basis-full items-center justify-center md:order-none md:basis-auto md:gap-2">
            <div className="flex items-center md:gap-0.5">
              <button
                onClick={onUndo}
                disabled={!canUndo}
                title="Hoàn tác (Ctrl+Z)"
                className="grid size-8 min-[22.5rem]:size-10 place-items-center p-1.5 rounded-md text-neutral-300 hover:bg-[#343537] disabled:opacity-30 disabled:pointer-events-none transition cursor-pointer md:size-8 pointer-coarse:min-h-9 min-[22.5rem]:pointer-coarse:min-w-9"
              >
                <Undo2 className="w-4 h-4" />
              </button>
              <button
                onClick={onRedo}
                disabled={!canRedo}
                title="Làm lại (Ctrl+Y)"
                className="grid size-8 min-[22.5rem]:size-10 place-items-center p-1.5 rounded-md text-neutral-300 hover:bg-[#343537] disabled:opacity-30 disabled:pointer-events-none transition cursor-pointer md:size-8 pointer-coarse:min-h-9 min-[22.5rem]:pointer-coarse:min-w-9"
              >
                <Redo2 className="w-4 h-4" />
              </button>
            </div>

            <span className="hidden h-5 w-px bg-[#343537] sm:block" />
            <div className="flex items-center md:gap-0.5">
              <button
                onClick={onToggleSplit}
                aria-label="Chia đôi"
                aria-pressed={splitView}
                title="So sánh chia đôi Trước / Sau"
                className={`flex size-8 min-[22.5rem]:size-10 items-center justify-center gap-1.5 px-1.5 py-1 rounded-md text-xs font-medium transition cursor-pointer md:size-8 xl:w-auto xl:px-2 pointer-coarse:min-h-9 min-[22.5rem]:pointer-coarse:min-w-9 ${
                  splitView
                    ? 'bg-amber-400 text-[#151515]'
                    : 'text-neutral-300 hover:bg-[#343537]'
                }`}
              >
                <SplitSquareHorizontal className="size-4" />
                <span className="hidden xl:inline">Chia đôi</span>
              </button>
              <button
                onPointerDown={(e) => {
                  if (e.button === 0) onCompareStart();
                }}
                onPointerUp={onCompareEnd}
                onPointerLeave={onCompareEnd}
                onPointerCancel={onCompareEnd}
                onKeyDown={(e) => {
                  if (e.key === ' ' || e.key === 'Enter') onCompareStart();
                }}
                onKeyUp={(e) => {
                  if (e.key === ' ' || e.key === 'Enter') onCompareEnd();
                }}
                onBlur={onCompareEnd}
                aria-label="Giữ xem gốc"
                title="Nhấn giữ (hoặc giữ \) để xem ảnh gốc"
                className="flex size-8 min-[22.5rem]:size-10 items-center justify-center gap-1.5 px-1.5 py-1 rounded-md text-xs font-medium text-neutral-300 hover:bg-[#343537] active:bg-amber-500/20 active:text-amber-300 transition cursor-pointer md:size-8 xl:w-auto xl:px-2 pointer-coarse:min-h-9 min-[22.5rem]:pointer-coarse:min-w-9"
              >
                <Eye className="size-4" />
                <span className="hidden xl:inline">Giữ xem gốc</span>
              </button>
              <button
                type="button"
                onClick={onToggleInspection}
                aria-label="Soi ảnh"
                aria-pressed={inspecting}
                title="Soi viền và vùng đã chỉnh"
                className={`flex size-8 min-[22.5rem]:size-10 items-center justify-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium transition cursor-pointer md:size-8 xl:w-auto xl:px-2 pointer-coarse:min-h-9 min-[22.5rem]:pointer-coarse:min-w-9 ${
                  inspecting ? 'bg-amber-400 text-[#151515]' : 'text-neutral-300 hover:bg-[#343537]'
                }`}
              >
                <ScanEye className="size-4" />
                <span className="hidden xl:inline">Soi ảnh</span>
              </button>
            </div>

            <span className="hidden h-5 w-px bg-[#343537] sm:block" />
            <div className="flex items-center md:gap-0.5">
              <button
                onClick={onZoomOut}
                title="Thu nhỏ"
                className="grid h-10 w-8 place-items-center p-1.5 rounded-md text-neutral-300 hover:bg-[#343537] transition cursor-pointer md:size-8 pointer-coarse:min-h-9 min-[22.5rem]:pointer-coarse:min-w-9"
              >
                <ZoomOut className="size-4" />
              </button>
              <button
                onClick={onZoomFit}
                title="Vừa màn hình"
                aria-label={`Vừa màn hình (${Math.round(zoom * 100)}%)`}
                className="px-2 py-1 text-[11px] font-mono text-neutral-300 hover:text-amber-300 cursor-pointer pointer-coarse:min-h-9 pointer-coarse:min-w-9"
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                onClick={onZoomIn}
                title="Phóng to"
                className="grid h-10 w-8 place-items-center p-1.5 rounded-md text-neutral-300 hover:bg-[#343537] transition cursor-pointer md:size-8 pointer-coarse:min-h-9 min-[22.5rem]:pointer-coarse:min-w-9"
              >
                <ZoomIn className="size-4" />
              </button>
            </div>
          </div>
        )}

        {/* Right: Help, Reset & Export */}
        <div className="flex shrink-0 items-center gap-1 md:gap-2">
          <button
            onClick={() => setHelpOpen(true)}
            aria-label="Cài đặt và phím tắt"
            title="Cài đặt và phím tắt"
            className="flex min-h-10 items-center gap-2 rounded-md px-2 text-xs font-medium text-neutral-300 hover:bg-[#343537] hover:text-white transition cursor-pointer md:min-h-9"
          >
            <Settings2 className="size-4" />
            {!hasImage && <span>Cài đặt và phím tắt</span>}
          </button>

          {hasImage && (
            <>
              <button
                onClick={onResetAll}
                aria-label="Khôi phục gốc"
                title="Đặt lại toàn bộ về ảnh gốc"
                className="hidden items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#242527] hover:bg-rose-500/15 hover:border-rose-500/40 hover:text-rose-300 text-neutral-300 text-xs font-medium border border-[#3b3c3e] transition cursor-pointer md:flex pointer-coarse:min-h-9 pointer-coarse:min-w-9"
              >
                <RotateCcw className="size-4" />
                <span className="hidden xl:inline">Khôi phục gốc</span>
              </button>
              <button
                onClick={onOpenExport}
                className="flex min-h-10 items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-amber-400 hover:bg-amber-300 text-[#151515] text-xs font-bold transition cursor-pointer md:min-h-0 md:px-3.5 pointer-coarse:md:min-h-9"
              >
                <Download className="size-4" />
                <span>Xuất ảnh</span>
              </button>
            </>
          )}
        </div>
      </header>

      <dialog
        ref={helpRef}
        onClose={() => setHelpOpen(false)}
        onClick={(e) => {
          if (e.target === e.currentTarget) setHelpOpen(false);
        }}
        aria-labelledby="studio-settings-title"
        className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-xl border border-[#343537] bg-[#191a1c] shadow-2xl backdrop:bg-black/75"
      >
        <div className="flex items-center justify-between border-b border-[#343537] pl-5 pr-2">
          <h2 id="studio-settings-title" className="text-sm font-bold text-neutral-100">Cài đặt và phím tắt</h2>
          <button
            onClick={() => setHelpOpen(false)}
            aria-label="Đóng cài đặt"
            className="grid size-11 place-items-center rounded-md text-neutral-400 hover:text-neutral-200 hover:bg-[#343537] cursor-pointer"
          >
            <X className="size-[18px]" />
          </button>
        </div>
        <div className="space-y-4 p-4">
          <label className="block space-y-1.5 text-xs text-neutral-300">
            <span>Độ phân giải tối đa khi nạp ảnh mới</span>
            <ResolutionSelect value={workMaxDim} onChange={onChangeWorkMaxDim} />
          </label>
          {hasImage && (
            <button
              onClick={() => {
                onResetAll();
                setHelpOpen(false);
              }}
              className="flex min-h-10 w-full items-center gap-2 rounded-md border border-[#3b3c3e] bg-[#242527] px-3 text-xs font-medium text-neutral-300 hover:border-rose-500/40 hover:text-rose-300 md:hidden"
            >
              <RotateCcw className="size-4" />
              Khôi phục gốc
            </button>
          )}
          <div className="divide-y divide-[#343537]">
            <h3 className="pb-2 text-sm font-semibold text-neutral-200">Phím tắt</h3>
            {SHORTCUTS.map((s) => (
              <div key={s.keys} className="flex items-center justify-between gap-2 py-2 text-xs">
                <span className="text-neutral-300">{s.desc}</span>
                <kbd className="shrink-0 rounded border border-[#444547] bg-[#28292b] px-2 py-0.5 font-mono text-[11px] text-neutral-200">{s.keys}</kbd>
              </div>
            ))}
          </div>
        </div>
      </dialog>
    </>
  );
}
