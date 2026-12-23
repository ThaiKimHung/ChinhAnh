import { useEffect, useRef } from 'react';
import { Brush, Eraser } from 'lucide-react';
import { paintMask } from '../../engine/layers';
import { SliderRow } from './controls';

function MaskPreview({ mask, ratio }) {
  const ref = useRef(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.save();
    ctx.fillStyle = '#fff';
    paintMask(ctx, mask, canvas.width, canvas.height);
    ctx.restore();
  }, [mask, ratio]);
  return <canvas ref={ref} className="bg-black rounded border border-neutral-500 shrink-0 max-w-14 max-h-14"
    aria-label="Vùng trắng có bộ lọc, vùng đen giữ ảnh gốc"
    width={Math.max(1, Math.round(Math.min(112, 112 * ratio)))}
    height={Math.max(1, Math.round(Math.min(112, 112 / ratio)))} />;
}

export default function FilterMaskControls({ layer, patch, tool, setTool, ratio }) {
  const mask = layer.filterMask;
  const active = tool.mode.startsWith('filter-');
  const stack = layer.smartFilters;
  const pending = useRef(null);
  const mode = value => setTool({ ...tool, mode: value });
  const change = (changes, commit = true) => {
    const next = { ...mask, ...changes };
    pending.current = commit ? null : next;
    patch({ filterMask: next }, commit);
  };
  if (layer.previewOnly || !stack?.list.length || !stack.enabled) return null;
  if (mask === undefined && layer.filterMaskUnreadable) {
    return <p>Mặt nạ này cần được chỉnh trong Photoshop. Bản xuất PSD vẫn giữ dữ liệu gốc.</p>;
  }
  return <section className="space-y-2 border-t border-neutral-700 pt-3" aria-label="Mặt nạ bộ lọc">
    <div className="flex items-center gap-3">
      {mask && <MaskPreview mask={mask} ratio={ratio} />}
      <div>
        <h3>Mặt nạ bộ lọc</h3>
        <p>{mask ? 'Trắng áp dụng bộ lọc. Đen giữ màu gốc.' : 'Chọn vùng áp dụng cho tất cả bộ lọc của ảnh này.'}</p>
      </div>
    </div>
    {!mask ? <div className="design-row">
      {[false, true].map(invert => <button key={String(invert)} onClick={() => {
        change({ invert, shape: 'none', strokes: [], feather: 0, disabled: false });
        mode(invert ? 'filter-restore' : 'filter-erase');
      }}>{invert ? 'Chỉ vùng tô' : 'Trừ vùng tô'}</button>)}
    </div> : <>
      <label className="flex gap-2 items-center cursor-pointer">
        <input type="checkbox" checked={!mask.disabled} onChange={e => {
          if (active) mode('move');
          change({ disabled: !e.target.checked });
        }} />Áp dụng mặt nạ bộ lọc
      </label>
      {!mask.disabled && <>
        <div className="design-row">
          <button aria-pressed={tool.mode === 'filter-erase'} onClick={() => mode('filter-erase')}>
            <Eraser size={14} />Ẩn bộ lọc
          </button>
          <button aria-pressed={tool.mode === 'filter-restore'} onClick={() => mode('filter-restore')}>
            <Brush size={14} />Hiện bộ lọc
          </button>
        </div>
        {active && <>
          <p>{tool.mode === 'filter-erase' ? 'Quét trên ảnh để bỏ hiệu ứng ở vùng đó.' : 'Quét trên ảnh để thêm hiệu ứng ở vùng đó.'}</p>
          <SliderRow label="Cỡ cọ bộ lọc" min={1} max={100} unit="%" value={tool.size}
            onChange={size => setTool({ ...tool, size })} onReset={() => setTool({ ...tool, size: 15 })} />
        </>}
        <SliderRow label="Mềm mép vùng tô" min={0} max={100} unit="%" value={mask.feather ?? 0}
          onChange={feather => change({ feather }, false)} onReset={() => change({ feather: 0 }, false)}
          onCommit={() => { if (pending.current) change(pending.current); }} />
      </>}
      <div className="design-row">
        <button onClick={() => { patch({ filterMask: null }); mode('move'); }}>Bỏ mặt nạ bộ lọc</button>
        {active && <button onClick={() => mode('move')}>Tô xong</button>}
      </div>
    </>}
  </section>;
}
