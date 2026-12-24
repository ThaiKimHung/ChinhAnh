import React from 'react';
import { Sparkles, Eraser, Paintbrush, Plus, Minus, Sun, Moon } from 'lucide-react';
import { DEFAULT_BEAUTY } from '../../engine/imagePipeline';
import { SliderRow } from './controls';
import FaceStatus from './FaceStatus';
import FacePicker from './FacePicker';
import { NATURAL_PORTRAIT, personLevels, withPersonLevels } from '../../engine/beautyWeights';

const LOOKS = [
  ['Tự nhiên', NATURAL_PORTRAIT],
  ['Trong trẻo', { skinSmooth: 42, skinBrighten: 32, skinRosy: 6 }],
  ['Hồng nhẹ', { skinSmooth: 25, skinBrighten: 12, skinRosy: 29 }],
];

const BEAUTY_SLIDERS = [
  { key: 'skinSmooth', label: 'Làm mịn da (Skin Smooth)' },
  { key: 'skinBrighten', label: 'Làm sáng da (Brighten)' },
  { key: 'skinRosy', label: 'Da hồng hào (Rosy)' },
];

const ZONE_SLIDERS = [
  { key: 'underEyes', label: 'Sáng vùng dưới mắt' },
  { key: 'blush', label: 'Hồng gò má' },
];

export default function PortraitPanel({
  onSelectTab,
  onCommitHistory,
  beauty,
  setBeauty,
  brushTool,
  setBrushTool,
  toneRange,
  setToneRange,
  onResetSkinRegion,
  faceStatus,
  faceCount = 0,
  faceThumbs = null,
  selectedFace = null,
  onSelectFace,
  brushSize,
  setBrushSize,
  brushStrength,
  setBrushStrength,
}) {
  // With one person picked, the sliders set that person's own levels.
  const person = selectedFace;
  const levels = personLevels(beauty, person);
  const hasOwn = person !== null && !!beauty.perFace?.[person];
  const customized = Object.keys(beauty.perFace ?? {}).map(Number);
  const applyLook = (look, reset = false) => {
    const next = person === null
      ? { ...look, ...(!reset && beauty.perFace && { perFace: beauty.perFace }) }
      : withPersonLevels(beauty, person, look);
    setBeauty(next);
    onCommitHistory({ beauty: next });
  };
  const setLevel = (key, value) =>
    setBeauty((b) => (person === null ? { ...b, [key]: value } : withPersonLevels(b, person, { ...personLevels(b, person), [key]: value })));
  const useShared = () => {
    const next = withPersonLevels(beauty, person, null);
    setBeauty(next);
    onCommitHistory({ beauty: next });
  };
  return (
    <>
      <div className="space-y-3.5">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
            Làm đẹp da tự động
          </h3>
          <button
            onClick={() => applyLook(DEFAULT_BEAUTY, true)}
            className="text-[11px] text-slate-400 hover:text-amber-400 cursor-pointer"
          >
            {person === null && customized.length ? 'Đặt lại tất cả' : 'Đặt lại'}
          </button>
        </div>
        <p className="text-[11px] text-slate-400 leading-relaxed">
          Chọn kiểu da rồi chỉnh thêm nếu cần. Giữ nút hình mắt để xem ảnh gốc.
        </p>
        <FacePicker thumbs={faceThumbs} selected={person} onSelect={onSelectFace} customized={customized} />
        {person !== null && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
            <span>{hasOwn ? `Người ${person + 1} đang có mức riêng.` : `Kéo thanh để đặt mức riêng cho Người ${person + 1}.`}</span>
            {hasOwn && (
              <button type="button" onClick={useShared} className="shrink-0 cursor-pointer font-semibold text-amber-300 hover:text-amber-100">
                Dùng mức chung
              </button>
            )}
          </div>
        )}
        {person === null && customized.length > 0 && (
          <p className="text-[11px] text-slate-400">
            Mức chung áp dụng cho người không có mức riêng ({customized.map((i) => `Người ${i + 1}`).join(', ')} có mức riêng).
          </p>
        )}
        <div className="grid grid-cols-3 gap-1.5">
          {LOOKS.map(([name, look]) => (
            <button key={name} type="button" onClick={() => applyLook(look)}
              aria-pressed={[...BEAUTY_SLIDERS, ...ZONE_SLIDERS].every(({ key }) => (levels[key] ?? 0) === (look[key] ?? 0))}
              className="rounded-md border border-[#404144] bg-[#292a2c] py-2.5 text-xs font-medium hover:border-amber-400 aria-pressed:border-amber-400 aria-pressed:text-amber-300 cursor-pointer">
              {name}
            </button>
          ))}
        </div>
        {(faceStatus === 'found' ? [...BEAUTY_SLIDERS, ...ZONE_SLIDERS] : BEAUTY_SLIDERS).map(({ key, label }) => (
          <SliderRow
            key={key}
            label={label}
            min={0}
            max={100}
            value={levels[key] ?? 0}
            onChange={(v) => setLevel(key, v)}
            onReset={() => setLevel(key, 0)}
            onCommit={onCommitHistory}
          />
        ))}
        <button type="button" onClick={() => onSelectTab('liquify')}
          className="text-xs text-amber-300 hover:text-amber-200 cursor-pointer">Chỉnh mắt, mũi, môi và cằm →</button>
      </div>

      <div className="pt-4 border-t border-[#292a2c] space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">Vùng làm đẹp da</h3>
          <button
            onClick={onResetSkinRegion}
            className="text-[11px] text-slate-400 hover:text-amber-400 cursor-pointer"
            title="Bỏ các chỉnh tay, dùng lại vùng da tự nhận diện"
          >
            Tự động
          </button>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          {[
            { id: 'skin-add', label: 'Thêm vùng da', icon: Plus },
            { id: 'skin-remove', label: 'Bớt vùng da', icon: Minus },
          ].map((tool) => {
            const Icon = tool.icon;
            const active = brushTool === tool.id;
            return (
              <button
                key={tool.id}
                onClick={() => setBrushTool(active ? 'none' : tool.id)}
                aria-pressed={active}
                className={`py-2 px-1.5 rounded-lg border text-[11px] font-medium flex items-center justify-center gap-1.5 transition cursor-pointer ${
                  active
                    ? 'bg-amber-500/15 border-amber-500 text-amber-300'
                    : 'bg-[#212224] border-[#343537] text-slate-300 hover:bg-[#292a2c]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tool.label}</span>
              </button>
            );
          })}
        </div>
        <FaceStatus
          status={faceStatus}
          count={faceCount}
          foundText={(n) => `Màu da lấy theo ${n > 1 ? `${n} khuôn mặt` : 'khuôn mặt'} đã nhận diện.`}
        />
        <p className="text-[11px] text-slate-400 leading-relaxed">
          Vùng được làm mịn, làm sáng và hồng hào hiện màu cam khi bật cọ. Tô thêm chỗ da bị bỏ sót (ảnh cháy sáng,
          da trong bóng tối) hoặc bớt chỗ không phải da (tóc, áo, tường cùng màu).
        </p>
      </div>

      <div className="pt-4 border-t border-[#292a2c] space-y-3.5">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
          Cọ Retouch thủ công
        </h3>
        <div className="grid grid-cols-3 gap-1.5">
          {[
            { id: 'smooth', label: 'Mịn da', icon: Paintbrush },
            { id: 'heal', label: 'Xóa mụn', icon: Sparkles },
            { id: 'restore', label: 'Khôi phục', icon: Eraser },
            { id: 'dodge', label: 'Làm sáng', icon: Sun },
            { id: 'burn', label: 'Làm tối', icon: Moon },
          ].map((tool) => {
            const Icon = tool.icon;
            const active = brushTool === tool.id;
            return (
              <button
                key={tool.id}
                onClick={() => setBrushTool(active ? 'none' : tool.id)}
                className={`py-2 px-1.5 rounded-lg border text-[11px] font-medium flex flex-col items-center gap-1 transition cursor-pointer ${
                  active
                    ? 'bg-amber-500/15 border-amber-500 text-amber-300'
                    : 'bg-[#212224] border-[#343537] text-slate-300 hover:bg-[#292a2c]'
                }`}
              >
                <Icon className="w-4 h-4" />
                <span>{tool.label}</span>
              </button>
            );
          })}
        </div>

        {(brushTool === 'dodge' || brushTool === 'burn') && (
          <label className="flex items-center justify-between gap-2 text-[11px] text-slate-300">
            Tác động vào
            <select value={toneRange} onChange={(e) => setToneRange(e.target.value)}
              className="min-h-9 cursor-pointer rounded-md border border-[#404144] bg-[#292a2c] px-2 text-xs">
              <option value="shadows">Vùng tối</option>
              <option value="midtones">Vùng trung gian</option>
              <option value="highlights">Vùng sáng</option>
            </select>
          </label>
        )}

        <SliderRow
          label="Kích thước cọ ( [ / ] )"
          min={8}
          max={120}
          value={brushSize}
          onChange={setBrushSize}
          onReset={() => setBrushSize(36)}
        />
        <SliderRow
          label="Độ mạnh cọ"
          min={10}
          max={100}
          value={brushStrength}
          onChange={setBrushStrength}
          onReset={() => setBrushStrength(65)}
        />
        <div className="text-[11px] text-slate-400 bg-[#212224] p-2.5 rounded-lg border border-[#343537]">
          {brushTool === 'none'
            ? 'Chọn một loại cọ ở trên rồi tô trực tiếp lên ảnh.'
            : 'Đang bật cọ: kéo trên ảnh để xử lý. Với bút cảm ứng, ấn mạnh hơn thì cọ đậm hơn.'}
        </div>
      </div>
    </>
  );
}
