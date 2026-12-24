import React from 'react';
import { Sparkles, Eraser, Loader2, Crosshair, Trash2, CopyPlus, FlipHorizontal, Check, X } from 'lucide-react';
import { SliderRow } from './controls';

function eraseAiHint({ usable, status, progress }, waiting) {
  if (status === 'unsupported') return 'Máy này không chạy được AI, app sẽ xóa bằng cách thường.';
  if (!usable) return 'Đẹp hơn nhiều với vùng lớn. Ảnh vẫn được xử lý trên máy bạn.';
  if (status === 'loading' && waiting) return 'Đang tải bộ AI (chỉ lần đầu). Bỏ chọn để xóa ngay bằng cách thường.';
  if (status === 'loading') return `Đang tải bộ AI ${Math.round(progress * 100)}% (chỉ lần đầu, khoảng 62 MB)…`;
  if (status === 'failed') return 'Chưa tải được bộ AI, tạm xóa bằng cách thường. Hãy kiểm tra mạng.';
  return 'Đẹp hơn nhiều với vùng lớn. Ảnh được xử lý ngay trên máy bạn.';
}

const downloading = (progress) => `Đang tải bộ chọn vật thể ${Math.round(progress * 100)}%…`;

function pointHint({ notice, mode, progress }) {
  if (notice) return notice;
  if (mode === 'subtract') return 'Tô lên phần màu đỏ muốn giữ lại.';
  if (mode !== 'point') return 'Dùng cọ hoặc chấm chọn vật thể. Vùng màu đỏ sẽ được xóa.';
  if (progress !== null) return downloading(progress);
  return 'Chấm vào giữa vật thể để xem vùng đỏ trước khi xóa. Lần đầu tải khoảng 21 MB (máy không có card đồ họa phù hợp: 45 MB).';
}

export default function ErasePanel({
  brushSize,
  setBrushSize,
  brushStrength,
  setBrushStrength,
  eraseMode,
  setEraseMode,
  hasEraseMask,
  eraseProcessing,
  eraseAi,
  point,
  onApplyEraseMask,
  onClearEraseMask,
  cloneSource,
  pickingCloneSource,
  setPickingCloneSource,
  cloneToneMatch,
  setCloneToneMatch,
  cloneTurn,
  setCloneTurn,
  patchRect,
  patchOffset,
  patchFeather,
  setPatchFeather,
  patchToneMatch,
  setPatchToneMatch,
  patchFlip,
  setPatchFlip,
  onApplyPatch,
  onCancelPatch,
}) {
  const modeClass = (mode) => `p-2 rounded-xl border text-[11px] font-medium flex flex-col items-center justify-center gap-1 transition cursor-pointer ${
    eraseMode === mode
      ? 'bg-amber-500/15 border-amber-500 text-amber-300'
      : 'bg-[#212224] border-[#343537] text-slate-300 hover:bg-[#292a2c]'
  }`;
  const patchMoved = !!patchRect && (patchOffset.dx !== 0 || patchOffset.dy !== 0);
  return (
    <div className="space-y-4">
      <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
        Xóa vật thể thừa
      </h3>

      <div className="grid grid-cols-3 gap-1.5">
        <button
          onClick={() => {
            setEraseMode('magic');
            setPickingCloneSource(false);
          }}
          className={modeClass('magic')}
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span>Tô xóa tự động</span>
        </button>
        <button onClick={() => setEraseMode('clone')} className={modeClass('clone')}>
          <Crosshair className="w-3.5 h-3.5" />
          <span>Nhân bản vùng</span>
        </button>
        <button
          onClick={() => {
            setEraseMode('patch');
            setPickingCloneSource(false);
          }}
          className={modeClass('patch')}
        >
          <CopyPlus className="w-3.5 h-3.5" />
          <span>Cắt &amp; dán</span>
        </button>
      </div>

      {eraseMode === 'magic' && (
        <section className="space-y-2" aria-label="Chỉnh vùng xóa">
          <div className="grid grid-cols-3 gap-1">
            {[
              ['point', 'Chấm chọn'],
              ['paint', 'Tô thêm'],
              ['subtract', 'Tô bớt'],
            ].map(([id, label]) => (
              <button key={id} type="button" aria-pressed={point.mode === id}
                disabled={eraseProcessing || (point.busy && id === 'point')}
                onClick={() => point.choose(id)}
                className="min-h-10 rounded-lg border border-[#404144] bg-[#292a2c] text-xs text-slate-300 aria-pressed:border-amber-400 aria-pressed:bg-amber-500/10 aria-pressed:text-amber-300 disabled:opacity-50 cursor-pointer">
                {label}
              </button>
            ))}
          </div>
          <div className="text-[11px] leading-relaxed text-slate-400" role="status">
            {point.busy ? (
              <div className="flex items-center gap-2">
                <Loader2 size={14} className="animate-spin" /> {point.progress === null ? 'Đang chọn vật thể…' : downloading(point.progress)}
                <button className="ml-auto p-2 text-amber-300" onClick={() => point.choose('paint')}>Hủy chọn</button>
              </div>
            ) : pointHint(point)}
          </div>
        </section>
      )}

      {eraseMode !== 'patch' && !(eraseMode === 'magic' && point.mode === 'point') && (
        <SliderRow
          label="Kích thước cọ ( [ / ] )"
          min={8}
          max={180}
          value={brushSize}
          onChange={setBrushSize}
          onReset={() => setBrushSize(36)}
        />
      )}

      {eraseMode === 'patch' ? (
        <div className="space-y-3 pt-1">
          <ol className="text-[11px] text-slate-400 bg-[#212224] p-3 rounded-xl border border-[#343537] leading-relaxed list-decimal list-inside space-y-1">
            <li className={patchRect ? 'text-slate-500' : 'text-slate-200'}>Kéo chuột khoanh một vùng sạch trên ảnh.</li>
            <li className={patchRect && !patchMoved ? 'text-slate-200' : ''}>Kéo khung vàng đè lên chỗ cần che.</li>
            <li className={patchMoved ? 'text-slate-200' : ''}>Bấm <strong className="text-slate-200">Áp dụng</strong> (hoặc Enter). Esc để bỏ chọn.</li>
          </ol>

          <SliderRow
            label="Làm mềm viền"
            min={0}
            max={40}
            unit="px"
            value={patchFeather}
            onChange={setPatchFeather}
            onReset={() => setPatchFeather(16)}
          />

          <label className="flex items-start gap-2 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={patchToneMatch}
              onChange={(e) => setPatchToneMatch(e.target.checked)}
              className="mt-0.5 accent-amber-500"
            />
            <span>
              Hòa sáng tối theo vùng mới
              <span className="block text-[11px] text-slate-500">Mảng dán tự khớp màu với xung quanh chỗ đặt.</span>
            </span>
          </label>

          <button
            onClick={() => setPatchFlip((v) => !v)}
            disabled={!patchRect}
            className={`w-full py-2 px-3 rounded-lg border text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45 ${
              patchFlip ? 'bg-sky-500/15 border-sky-500 text-sky-300' : 'bg-[#292a2c] hover:bg-[#343537] border-[#404144] text-slate-300'
            }`}
          >
            <FlipHorizontal className="w-3.5 h-3.5" />
            <span>Lật ngang mảng dán</span>
          </button>

          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={onCancelPatch}
              disabled={!patchRect}
              className="py-2.5 px-3 rounded-xl bg-[#292a2c] hover:bg-[#343537] border border-[#404144] disabled:opacity-45 text-xs font-medium text-slate-300 flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              <span>Bỏ chọn</span>
            </button>
            <button
              onClick={onApplyPatch}
              disabled={!patchMoved}
              className="py-2.5 px-3 rounded-xl bg-gradient-to-r from-amber-500 to-amber-400 hover:from-amber-400 hover:to-amber-300 disabled:opacity-45 text-[#151618] font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              <span>Áp dụng</span>
            </button>
          </div>
        </div>
      ) : eraseMode === 'magic' ? (
        <div className="space-y-2.5 pt-1">
          <label className="flex items-start gap-2 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={eraseAi.usable}
              disabled={eraseAi.status === 'unsupported'}
              onChange={(e) => eraseAi.choose(e.target.checked)}
              className="mt-0.5 accent-amber-500"
            />
            <span>
              Xóa bằng AI
              <span className="block text-[11px] text-slate-500">{eraseAiHint(eraseAi, eraseProcessing)}</span>
            </span>
          </label>

          <button
            onClick={() => { point.choose('paint'); onApplyEraseMask(); }}
            disabled={!hasEraseMask || eraseProcessing || point.busy}
            className="w-full py-2.5 px-3 rounded-xl bg-gradient-to-r from-amber-500 to-amber-400 hover:from-amber-400 hover:to-amber-300 disabled:opacity-45 text-[#151618] font-bold text-xs flex items-center justify-center gap-2 shadow-lg shadow-amber-500/20 transition cursor-pointer"
          >
            {eraseProcessing ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>{eraseAi.usable && eraseAi.status === 'loading' ? `Đang tải AI ${Math.round(eraseAi.progress * 100)}%…`
                  : eraseAi.usable && eraseAi.steps > 1 ? `Đang xóa ${eraseAi.step}/${eraseAi.steps}…` : 'Đang xử lý xóa...'}</span>
              </>
            ) : (
              <>
                <Eraser className="w-4 h-4" />
                <span>Xóa vật thể đã tô</span>
              </>
            )}
          </button>

          {hasEraseMask && (
            <button
              onClick={onClearEraseMask}
              className="w-full py-2 px-3 rounded-lg bg-[#292a2c] hover:bg-[#343537] border border-[#404144] text-xs font-medium text-slate-300 flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Xóa vùng tô đỏ</span>
            </button>
          )}

          <div className="text-[11px] text-slate-400 bg-[#212224] p-3 rounded-xl border border-[#343537] leading-relaxed">
            Tô đỏ lên dây điện, rác, vết bẩn hoặc người thừa cần xóa trên ảnh rồi bấm{' '}
            <strong className="text-slate-200">Xóa vật thể đã tô</strong>. Nền xung quanh sẽ được vẽ tiếp vào vùng đã chọn.
          </div>
        </div>
      ) : (
        <div className="space-y-3 pt-1">
          <SliderRow
            label="Độ phủ cọ nhân bản"
            min={10}
            max={100}
            value={brushStrength}
            onChange={setBrushStrength}
            onReset={() => setBrushStrength(85)}
          />

          <label className="flex items-start gap-2 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={cloneToneMatch}
              onChange={(e) => setCloneToneMatch(e.target.checked)}
              className="mt-0.5 accent-amber-500"
            />
            <span>
              Hòa sáng tối theo vùng đích
              <span className="block text-[11px] text-slate-500">Tránh mảng vá sáng/tối hơn xung quanh. Tắt khi cần chép y nguyên.</span>
            </span>
          </label>

          <SliderRow label="Xoay mẫu" min={-180} max={180} unit="°" value={cloneTurn.angle}
            onChange={(angle) => setCloneTurn((t) => ({ ...t, angle }))} onReset={() => setCloneTurn((t) => ({ ...t, angle: 0 }))} />
          <SliderRow label="Cỡ mẫu" min={50} max={200} unit="%" value={cloneTurn.scale}
            onChange={(scale) => setCloneTurn((t) => ({ ...t, scale }))} onReset={() => setCloneTurn((t) => ({ ...t, scale: 100 }))} />
          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={cloneTurn.flip}
              onChange={(e) => { const flip = e.target.checked; setCloneTurn((t) => ({ ...t, flip })); }}
              className="accent-amber-500"
            />
            Lật ngang mẫu
          </label>

          <button
            onClick={() => setPickingCloneSource((v) => !v)}
            className={`w-full py-2.5 px-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-2 transition cursor-pointer ${
              pickingCloneSource
                ? 'bg-sky-500 text-[#151618] border-sky-400'
                : 'bg-[#292a2c] hover:bg-[#343537] border-[#404144] text-slate-200'
            }`}
          >
            <Crosshair className="w-4 h-4" />
            <span>
              {pickingCloneSource
                ? 'Click vào vùng sạch trên ảnh...'
                : 'Chọn điểm mẫu trên ảnh'}
            </span>
          </button>

          <div className="text-[11px] text-slate-400 bg-[#212224] p-3 rounded-xl border border-[#343537] leading-relaxed space-y-1">
            <div>
              Trạng thái:{' '}
              <span className={cloneSource ? 'text-emerald-400 font-semibold' : 'text-amber-400'}>
                {cloneSource
                  ? `Đã lấy mẫu (${Math.round(cloneSource.x)}, ${Math.round(cloneSource.y)})`
                  : 'Chưa chọn điểm mẫu'}
              </span>
            </div>
            <div>
              Mẹo: Giữ <strong className="text-slate-200">Alt + Click</strong> vào vùng nền sạch để lấy mẫu nhanh, sau đó kéo chuột đè lên vật thể cần xóa.
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
