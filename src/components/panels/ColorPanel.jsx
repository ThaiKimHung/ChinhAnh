import React, { useState } from 'react';
import { SunMedium, ScanFace, Copy, ClipboardPaste, Plus } from 'lucide-react';
import { DEFAULT_ADJUSTMENTS, DEFAULT_HSL } from '../../engine/imagePipeline';
import { SliderRow, HistogramChart } from './controls';
import PresetLibrary from '../presets/PresetLibrary.jsx';

const HSL_CHANNELS = [
  { key: 'red', label: 'Đỏ', color: '#ef4444' },
  { key: 'orange', label: 'Cam / Da', color: '#f97316' },
  { key: 'yellow', label: 'Vàng', color: '#eab308' },
  { key: 'green', label: 'Lục', color: '#22c55e' },
  { key: 'blue', label: 'Lam', color: '#38bdf8' },
  { key: 'purple', label: 'Tím', color: '#a855f7' },
];

export default function ColorPanel({
  histogram,
  adjustments,
  onAdjustChange,
  onCommitHistory,
  activePreset,
  onSelectPreset,
  onAutoEnhance,
  onQuickPortrait,
  colorBusy,
  customPresets,
  onSaveCustomPreset,
  onDeleteCustomPreset,
  hasCopiedStyle,
  onCopyStyle,
  onPasteStyle,
  onApplyStyleAll,
  imageCount,
  presetSource,
  presetRevision,
  presetLibrary,
  colorActions,
  presetStrength,
}) {
  const [savingPreset, setSavingPreset] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [hslBand, setHslBand] = useState('red');
  const savePreset = () => {
    if (!presetName.trim()) return;
    onSaveCustomPreset(presetName.trim());
    setPresetName('');
    setSavingPreset(false);
  };
  const updateAdj = (key, val) => {
    onAdjustChange({ ...adjustments, [key]: val });
  };

  return (
    <>
      <section className="space-y-3">
        <h3>Chỉnh nhanh</h3>
        <div className="grid grid-cols-2 gap-2">
          <button disabled={colorBusy} onClick={onAutoEnhance}
            className="rounded-lg bg-amber-400 p-3 text-left text-xs font-semibold text-neutral-950 hover:bg-amber-300 cursor-pointer">
            <SunMedium size={21} className="mb-2" />Cân màu
            <span className="mt-1 block font-normal">Sáng và rõ hơn</span>
          </button>
          <button disabled={colorBusy} onClick={onQuickPortrait}
            className="rounded-lg bg-[#303133] p-3 text-left text-xs font-semibold text-white hover:bg-[#393a3c] cursor-pointer">
            <ScanFace size={21} className="mb-2 text-amber-400" />Da tự nhiên
            <span className="mt-1 block font-normal text-neutral-300">Cân màu, mịn da</span>
          </button>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            onClick={onCopyStyle}
            className="flex-1 py-1.5 px-2 rounded-lg bg-[#212224] hover:bg-[#292a2c] border border-[#343537] text-[11px] font-medium text-slate-300 flex items-center justify-center gap-1 cursor-pointer"
            title="Sao chép thông số màu & làm đẹp da"
          >
            <Copy className="w-3 h-3 text-amber-400" />
            <span>Chép màu</span>
          </button>
          <button
            onClick={onPasteStyle}
            disabled={!hasCopiedStyle}
            className="flex-1 py-1.5 px-2 rounded-lg bg-[#212224] hover:bg-[#292a2c] disabled:opacity-40 border border-[#343537] text-[11px] font-medium text-slate-300 flex items-center justify-center gap-1 cursor-pointer"
            title="Dán thông số màu đã sao chép"
          >
            <ClipboardPaste className="w-3 h-3 text-amber-400" />
            <span>Dán màu</span>
          </button>
          {imageCount > 1 && (
            <button
              onClick={onApplyStyleAll}
              className="py-1.5 px-2.5 rounded-lg bg-[#212224] hover:bg-[#292a2c] border border-[#343537] text-[11px] font-medium text-amber-300 cursor-pointer"
              title="Áp dụng bộ màu này cho tất cả ảnh trong dải ảnh"
            >
              Tất cả
            </button>
          )}
        </div>
      </section>

      {colorActions}

      <div>
        <div className="flex items-center justify-between mb-2.5">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
            Bộ lọc màu
          </h3>
          <div className="flex items-center gap-2.5">
            <button
              onClick={() => setSavingPreset((v) => !v)}
              className="text-[11px] text-amber-400 hover:text-amber-300 flex items-center gap-0.5 cursor-pointer"
              title="Lưu thành Preset cá nhân"
            >
              <Plus className="w-3 h-3" />
              <span>Lưu</span>
            </button>
            <button
              onClick={() => onSelectPreset('original', DEFAULT_ADJUSTMENTS)}
              className="text-[11px] text-slate-400 hover:text-amber-400 cursor-pointer"
            >
              Đặt lại
            </button>
          </div>
        </div>

        {savingPreset && (
          <div className="mb-2.5 flex items-center gap-1.5">
            <input
              type="text"
              value={presetName}
              onChange={(e) => setPresetName(e.target.value)}
              onKeyDown={(e) => {
                // Enter also ends a word typed with a Vietnamese input method.
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) savePreset();
              }}
              placeholder="Tên preset của bạn..."
              maxLength={80}
              className="flex-1 px-2.5 py-1.5 rounded-lg bg-[#151618] border border-[#404144] text-xs text-slate-100 focus:outline-none focus:border-amber-500"
            />
            <button
              onClick={savePreset}
              className="px-2.5 py-1.5 rounded-lg bg-amber-500 text-[#151618] text-xs font-bold cursor-pointer"
            >
              Lưu
            </button>
          </div>
        )}

        {presetStrength}
        <PresetLibrary
          source={presetSource}
          revision={presetRevision}
          customPresets={customPresets}
          library={presetLibrary}
          activePreset={activePreset}
          onSelectPreset={onSelectPreset}
          onDeleteCustomPreset={onDeleteCustomPreset}
        />
      </div>

      <div className="pt-3 border-t border-[#292a2c] space-y-3.5">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
          Ánh sáng &amp; Màu sắc
        </h3>
        <SliderRow
          label="Phơi sáng (Exposure)"
          value={adjustments.exposure}
          onChange={(v) => updateAdj('exposure', v)}
          onReset={() => updateAdj('exposure', 0)}
          onCommit={onCommitHistory}
        />
        <SliderRow
          label="Tương phản (Contrast)"
          value={adjustments.contrast}
          onChange={(v) => updateAdj('contrast', v)}
          onReset={() => updateAdj('contrast', 0)}
          onCommit={onCommitHistory}
        />
        <SliderRow
          label="Vùng sáng (Highlights)"
          value={adjustments.highlights}
          onChange={(v) => updateAdj('highlights', v)}
          onReset={() => updateAdj('highlights', 0)}
          onCommit={onCommitHistory}
        />
        <SliderRow
          label="Vùng tối (Shadows)"
          value={adjustments.shadows}
          onChange={(v) => updateAdj('shadows', v)}
          onReset={() => updateAdj('shadows', 0)}
          onCommit={onCommitHistory}
        />
        <SliderRow
          label="Nhiệt độ màu (Temp)"
          value={adjustments.temperature}
          onChange={(v) => updateAdj('temperature', v)}
          onReset={() => updateAdj('temperature', 0)}
          onCommit={onCommitHistory}
        />
        <SliderRow
          label="Sắc thái (Tint)"
          value={adjustments.tint}
          onChange={(v) => updateAdj('tint', v)}
          onReset={() => updateAdj('tint', 0)}
          onCommit={onCommitHistory}
        />
        <SliderRow
          label="Độ bão hòa (Saturation)"
          value={adjustments.saturation}
          onChange={(v) => updateAdj('saturation', v)}
          onReset={() => updateAdj('saturation', 0)}
          onCommit={onCommitHistory}
        />
        <SliderRow
          label="Độ rực màu (Vibrance)"
          value={adjustments.vibrance}
          onChange={(v) => updateAdj('vibrance', v)}
          onReset={() => updateAdj('vibrance', 0)}
          onCommit={onCommitHistory}
        />
        <SliderRow
          label="Độ khối (Clarity)"
          min={-50}
          max={100}
          value={adjustments.clarity ?? 0}
          onChange={(v) => updateAdj('clarity', v)}
          onReset={() => updateAdj('clarity', 0)}
          onCommit={onCommitHistory}
        />
        <SliderRow
          label="Màu film mờ (Fade)"
          min={0}
          max={100}
          value={adjustments.fade ?? 0}
          onChange={(v) => updateAdj('fade', v)}
          onReset={() => updateAdj('fade', 0)}
          onCommit={onCommitHistory}
        />
        <SliderRow
          label="Nhiễu hạt phim (Grain)"
          min={0}
          max={100}
          value={adjustments.grain ?? 0}
          onChange={(v) => updateAdj('grain', v)}
          onReset={() => updateAdj('grain', 0)}
          onCommit={onCommitHistory}
        />
        <SliderRow
          label="Độ nét (Sharpen)"
          min={0}
          max={100}
          value={adjustments.sharpen}
          onChange={(v) => updateAdj('sharpen', v)}
          onReset={() => updateAdj('sharpen', 0)}
          onCommit={onCommitHistory}
        />
        <SliderRow
          label="Tối góc (Vignette)"
          min={0}
          max={100}
          value={adjustments.vignette}
          onChange={(v) => updateAdj('vignette', v)}
          onReset={() => updateAdj('vignette', 0)}
          onCommit={onCommitHistory}
        />
      </div>

      {/* HSL Mixer */}
      <div className="pt-3 border-t border-[#292a2c] space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
            HSL từng kênh màu
          </h3>
          <button
            onClick={() => {
              const nextAdj = {
                ...adjustments,
                hsl: {
                  red: [...DEFAULT_HSL.red],
                  orange: [...DEFAULT_HSL.orange],
                  yellow: [...DEFAULT_HSL.yellow],
                  green: [...DEFAULT_HSL.green],
                  blue: [...DEFAULT_HSL.blue],
                  purple: [...DEFAULT_HSL.purple],
                },
              };
              onAdjustChange(nextAdj);
              onCommitHistory({ adjustments: nextAdj, activePreset: 'custom' });
            }}
            className="text-[11px] text-slate-400 hover:text-amber-400 cursor-pointer"
          >
            Đặt lại HSL
          </button>
        </div>
        <div className="flex items-center justify-between gap-1 bg-[#212224] p-1.5 rounded-xl border border-[#343537]">
          {HSL_CHANNELS.map((ch) => {
            const active = hslBand === ch.key;
            const vals = adjustments.hsl?.[ch.key] || [0, 0, 0];
            const modified = vals[0] !== 0 || vals[1] !== 0 || vals[2] !== 0;
            return (
              <button
                key={ch.key}
                onClick={() => setHslBand(ch.key)}
                title={ch.label}
                className={`relative flex-1 py-1.5 rounded-lg flex flex-col items-center gap-1 cursor-pointer transition ${
                  active ? 'bg-[#282e3e] ring-1 ring-amber-400/70' : 'hover:bg-[#292a2c]'
                }`}
              >
                <span className="w-3.5 h-3.5 rounded-full" style={{ backgroundColor: ch.color }} />
                {modified && <span className="w-1 h-1 rounded-full bg-amber-400" />}
              </button>
            );
          })}
        </div>

        {(() => {
          const cur = adjustments.hsl?.[hslBand] || [0, 0, 0];
          const chLabel = HSL_CHANNELS.find((c) => c.key === hslBand)?.label || '';
          const setBandIdx = (idx, v) => {
            const base = adjustments.hsl || DEFAULT_HSL;
            const nextBand = [...(base[hslBand] || [0, 0, 0])];
            nextBand[idx] = v;
            onAdjustChange({
              ...adjustments,
              hsl: { ...base, [hslBand]: nextBand },
            });
          };
          return (
            <div className="space-y-2.5">
              <div className="text-[11px] text-amber-300 font-medium">Kênh: {chLabel}</div>
              <SliderRow
                label="Tông màu (Hue)"
                min={-100}
                max={100}
                value={cur[0]}
                onChange={(v) => setBandIdx(0, v)}
                onReset={() => setBandIdx(0, 0)}
                onCommit={onCommitHistory}
              />
              <SliderRow
                label="Độ bão hòa (Sat)"
                min={-100}
                max={100}
                value={cur[1]}
                onChange={(v) => setBandIdx(1, v)}
                onReset={() => setBandIdx(1, 0)}
                onCommit={onCommitHistory}
              />
              <SliderRow
                label="Độ sáng (Lum)"
                min={-100}
                max={100}
                value={cur[2]}
                onChange={(v) => setBandIdx(2, v)}
                onReset={() => setBandIdx(2, 0)}
                onCommit={onCommitHistory}
              />
            </div>
          );
        })()}
      </div>
      <HistogramChart histogram={histogram} />
    </>
  );
}
