import React, { useState } from 'react';
import { Wand2, Move, Maximize2, Minimize2, Undo, Shield, Eraser, Trash2 } from 'lucide-react';
import { SliderRow } from './controls';
import FaceStatus from './FaceStatus';
import FacePicker from './FacePicker';

export default function LiquifyPanel({
  brushSize,
  setBrushSize,
  brushStrength,
  setBrushStrength,
  liquifyMode,
  setLiquifyMode,
  lockMode = null,
  setLockMode,
  onClearLock,
  hasLock = false,
  onResetLiquify,
  hasCutoutMask,
  faceStatus,
  faceCount = 0,
  onFaceRetouch,
  faceThumbs = null,
  selectedFace = null,
  onSelectFace,
}) {
  const [faceAmount, setFaceAmount] = useState(50);
  const ready = faceStatus === 'found';
  return (
    <div className="space-y-4">
      <div className="space-y-2.5 rounded-xl border border-[#343537] bg-[#191a1c] p-3">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">Chỉnh khuôn mặt tự động</h3>
        <FaceStatus
          status={faceStatus}
          count={faceCount}
          foundText={(n) => (n > 1 ? `Đã nhận diện ${n} khuôn mặt.` : 'Đã nhận diện khuôn mặt.')}
        />
        <FacePicker thumbs={faceThumbs} selected={selectedFace} onSelect={onSelectFace} />
        <SliderRow label="Mức độ" min={10} max={100} unit="%" value={faceAmount} onChange={setFaceAmount} onReset={() => setFaceAmount(50)} />
        <div className="grid grid-cols-2 gap-2">
          {[
            ['eyes', 'Mắt to'], ['slim', 'Mặt thon'],
            ['nose', 'Gọn cánh mũi'], ['chin', 'Dài cằm'],
            ['smile', 'Nâng khóe môi'], ['lips', 'Môi đầy'],
          ].map(([kind, label]) => (
            <button key={kind} type="button" disabled={!ready}
              onClick={() => onFaceRetouch(kind, faceAmount / 100)}
              className="py-2 px-1 rounded-md border border-[#404144] bg-[#292a2c] hover:border-amber-400 hover:text-amber-300 disabled:opacity-45 text-xs font-medium cursor-pointer">
              {label}
            </button>
          ))}
        </div>
        <p className="text-[11px] text-slate-500">Mỗi lần nhấn sẽ chỉnh thêm một chút. Dùng nút Hoàn tác để lùi một bước.</p>
      </div>

      <div className="flex items-center justify-between">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
          Nắn bóp khuôn mặt &amp; dáng
        </h3>
        <button
          onClick={onResetLiquify}
          title={hasCutoutMask ? 'Khôi phục pixel ảnh gốc và bỏ mặt nạ tách nền' : 'Khôi phục pixel ảnh gốc'}
          className="text-[11px] text-slate-400 hover:text-rose-400 cursor-pointer"
        >
          Khôi phục pixel toàn ảnh
        </button>
      </div>
      {hasCutoutMask && (
        <p className="text-[11px] text-slate-400">
          Khôi phục toàn ảnh sẽ bỏ mặt nạ tách nền. Bạn có thể hoàn tác.
        </p>
      )}

      <div className="grid grid-cols-2 gap-2">
        {[
          { id: 'push', label: 'Đẩy (Bóp mặt/eo)', icon: Move },
          { id: 'pinch', label: 'Thu nhỏ', icon: Minimize2 },
          { id: 'bloat', label: 'Phóng to (Mắt/Môi)', icon: Maximize2 },
          { id: 'restore', label: 'Khôi phục vùng', icon: Undo },
        ].map((m) => {
          const Icon = m.icon;
          const active = !lockMode && liquifyMode === m.id;
          return (
            <button
              key={m.id}
              onClick={() => { setLockMode?.(null); setLiquifyMode(m.id); }}
              aria-pressed={active}
              className={`p-2.5 rounded-xl border text-xs font-medium flex items-center gap-2 transition cursor-pointer ${
                active
                  ? 'bg-amber-500/15 border-amber-500 text-amber-300'
                  : 'bg-[#212224] border-[#343537] text-slate-300 hover:bg-[#292a2c]'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span className="text-left leading-tight">{m.label}</span>
            </button>
          );
        })}
      </div>

      <div className="space-y-2 rounded-xl border border-[#343537] bg-[#191a1c] p-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold text-slate-300">Khóa vùng nắn</h3>
          <button
            onClick={onClearLock}
            disabled={!hasLock}
            className="flex items-center gap-1 text-[11px] text-slate-400 hover:text-rose-400 disabled:opacity-40 disabled:cursor-default cursor-pointer"
          >
            <Trash2 className="h-3 w-3" /> Bỏ toàn bộ khóa
          </button>
        </div>
        <div className="grid grid-cols-2 gap-2">
          {[
            { id: 'paint', label: 'Tô vùng khóa', icon: Shield },
            { id: 'erase', label: 'Xóa vùng khóa', icon: Eraser },
          ].map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => setLockMode?.(lockMode === id ? null : id)}
              aria-pressed={lockMode === id}
              className={`flex items-center justify-center gap-1.5 rounded-lg border px-2 py-2 text-xs cursor-pointer ${lockMode === id ? 'border-rose-400 bg-rose-500/15 text-rose-300' : 'border-[#404144] bg-[#292a2c] text-slate-300 hover:bg-[#343537]'}`}
            >
              <Icon className="h-3.5 w-3.5" /> {label}
            </button>
          ))}
        </div>
        <p className="text-[11px] leading-relaxed text-slate-500">Tô đỏ để giữ nguyên vùng ảnh khi nắn. Mép khóa được làm mềm. Lớp đỏ không xuất vào ảnh.</p>
      </div>

      <SliderRow
        label={lockMode ? 'Kích thước cọ khóa ( [ / ] )' : 'Kích thước vùng nắn ( [ / ] )'}
        min={15}
        max={180}
        value={brushSize}
        onChange={setBrushSize}
        onReset={() => setBrushSize(55)}
      />
      <SliderRow
        label="Cường độ nắn"
        min={10}
        max={100}
        value={brushStrength}
        onChange={setBrushStrength}
        onReset={() => setBrushStrength(55)}
      />

      <div className="text-[11px] text-slate-400 bg-[#212224] p-3 rounded-xl border border-[#343537] leading-relaxed">
        <Wand2 className="w-3.5 h-3.5 text-amber-400 inline mr-1.5" />
        Kéo nhẹ trên ảnh để bóp gọn hàm, chỉnh mũi, nâng vai hoặc chỉnh dáng tự nhiên.
      </div>
    </div>
  );
}
