import React, { useRef } from 'react';
import { Images, Pipette, Undo2 } from 'lucide-react';
import { IMAGE_FILE_ACCEPT } from '../engine/imageFiles';
import { SliderRow } from './panels/controls';

const button = 'flex items-center justify-center gap-1.5 rounded-lg border border-[#303645] bg-[#1b1f29] px-2 py-2 text-[11px] text-slate-200 hover:bg-[#272e3e] disabled:opacity-50 cursor-pointer';

export function ColorActions({ studio, imageCount }) {
  const input = useRef(null);
  const count = studio.selectedIds.size || imageCount;
  return (
    <div className="space-y-2">
      <div className="flex gap-1.5">
        <input ref={input} type="file" aria-label="Ảnh tham chiếu màu" accept={IMAGE_FILE_ACCEPT} hidden
          onChange={e => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) studio.match(file);
          }} />
        <button type="button" className={button + ' flex-1'} disabled={studio.busy} onClick={() => input.current?.click()}>
          <Pipette size={14} className="text-amber-400" /> Lấy màu từ ảnh
        </button>
        {imageCount > 1 && (
          <button type="button" className={button + ' flex-1'} disabled={studio.busy} onClick={studio.openAlbum}>
            <Images size={14} className="text-amber-400" /> Đồng bộ ({count})
          </button>
        )}
      </div>
      <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
        <input type="checkbox" className="accent-amber-400" checked={studio.preferFaces}
          onChange={e => studio.setPreferFaces(e.target.checked)} />
        Tìm khuôn mặt khi cân màu
      </label>
      {(studio.busy || studio.message) && <p role="status" className="text-[11px] text-amber-200">
        {studio.busy ? 'Đang phân tích màu…' : studio.message}
      </p>}
      {studio.receipt && <button type="button" className="flex items-center gap-1 text-[11px] text-amber-300 cursor-pointer" onClick={studio.undoAlbum}>
        <Undo2 size={13} /> Hoàn tác đồng bộ ({studio.receipt.length})
      </button>}
    </div>
  );
}

export function ColorStrength({ strength, split, onSplit }) {
  return (
    <div className="rounded-xl border border-amber-400/25 bg-amber-400/5 p-2.5 space-y-2">
      <SliderRow label={strength.label} min={0} max={100} unit="%" value={strength.amount}
        onChange={strength.change} onReset={() => strength.change(100)} />
      <div className="flex items-center justify-between gap-1 text-[11px]">
        <button className="text-slate-300 aria-pressed:text-amber-300 cursor-pointer" aria-pressed={split} onClick={onSplit}>Trước / Sau</button>
        <button className="px-2 text-slate-300 cursor-pointer" onClick={strength.cancel}>Hủy thử màu</button>
        <button className="rounded-md px-3 py-1.5 bg-amber-400 text-[#10131a] font-semibold cursor-pointer" onClick={strength.accept}>Áp dụng màu</button>
      </div>
    </div>
  );
}
