import { useRef, useState } from 'react';
import { adjustmentNames, curveOutput, defaultAdjustment } from '../../engine/adjustment';
import { SliderRow } from './controls';

const ranges = ['shadows', 'midtones', 'highlights'];
const channelNames = ['Tất cả màu', 'Đỏ', 'Xanh lá', 'Xanh dương'];

export default function AdjustmentControls({ layer, patch }) {
  const pending = useRef(null);
  const [channel, setChannel] = useState(0);
  const [tone, setTone] = useState('midtones');
  const { adjustment: a } = layer;
  const type = a.type;
  const defaults = defaultAdjustment(type);
  const supported = Object.hasOwn(adjustmentNames, type);
  const update = adjustment => {
    pending.current = { adjustment };
    patch(pending.current, false);
  };
  const commit = () => {
    if (pending.current) patch(pending.current, true);
    pending.current = null;
  };
  function slider(key, label, min = -100, max = 100, group, scale = 1, unit = '') {
    const base = group ? defaults[group] : defaults;
    const current = group ? a[group] : a;
    const initial = base?.[key] ?? 0;
    const change = v => update(group ? { ...a, [group]: { ...base, ...current, [key]: v } } : { ...a, [key]: v });
    return <SliderRow key={key} label={label} value={Math.round((current?.[key] ?? initial) * scale)}
      {...{ min, max, unit }} onChange={v => change(v / scale)} onReset={() => change(initial)} onCommit={commit} />;
  }

  function channelControls() {
    if (a.values) return <p>Đường cong vẽ tay được giữ trong PSD. Dùng Photoshop để sửa từng điểm.</p>;
    const channels = [...(a.channels ?? [])];
    const replace = value => {
      while (channels.length <= channel) channels.push(type === 'curves' ? [] : defaults.channels[0]);
      channels[channel] = value;
      update({ ...a, channels: [...channels] });
    };
    const c = channels[channel] ?? defaults.channels[0];
    const level = (key, label, min, max, scale = 1) => {
      const set = v => replace({ ...c, [key]: v });
      return <SliderRow label={label} value={Math.round(c[key] * scale)} min={min} max={max}
        unit={scale === 100 ? '%' : ''} onChange={v => set(v / scale)}
        onReset={() => set(defaults.channels[0][key])} onCommit={commit} />;
    };
    const points = type === 'curves' && c.length ? c : defaults.channels[0];
    return <>
      <select className="w-full" aria-label="Kênh màu" value={channel} onChange={e => setChannel(Number(e.target.value))}>
        {channelNames.map((name, i) => <option key={name} value={i}>{name}</option>)}
      </select>
      {type === 'levels' ? <>
        {level('shadowInput', 'Điểm đen', 0, c.highlightInput - 1)}
        {level('midtoneInput', 'Sáng vùng giữa', 10, 999, 100)}
        {level('highlightInput', 'Điểm trắng', c.shadowInput + 1, 255)}
      </> : <>
        <svg className="w-full rounded-lg bg-neutral-950" viewBox="0 0 255 100" aria-label="Đường cong hiện tại">
          <path d="M0 100 L255 0" stroke="#626262" strokeDasharray="4 4" />
          <polyline points={points.map(p => [p.input, 100 - p.output / 2.55].join(',')).join(' ')}
            stroke="#fbbf24" strokeWidth="2" fill="none" />
        </svg>
        <div className="max-h-56 space-y-2 overflow-y-auto">
          {[...new Set([...points.map(p => p.input), 64, 128, 192])].sort((x, y) => x - y).map(input => {
            const set = output => replace([...points.filter(p => p.input !== input), { input, output }].sort((x, y) => x.input - y.input));
            const name = { 0: 'Đen', 64: 'Vùng tối', 128: 'Vùng giữa', 192: 'Vùng sáng', 255: 'Trắng' }[input];
            return <SliderRow key={input} label={name || 'Điểm ' + input}
              min={0} max={255} value={Math.round(curveOutput(points, input))}
              onChange={set} onReset={() => set(input)} onCommit={commit} />;
          })}
        </div>
      </>}
    </>;
  }

  function fields() {
    switch (type) {
      case 'brightness/contrast': return <>
        {slider('brightness', 'Độ sáng', -150, 150)}
        {slider('contrast', 'Tương phản', -50, 100)}
      </>;
      case 'vibrance': return <>
        {slider('vibrance', 'Làm tươi màu nhạt')}
        {slider('saturation', 'Độ đậm màu')}
      </>;
      case 'hue/saturation': {
        const group = a.colorize ? 'colorization' : 'master';
        return <>
          {slider('hue', 'Sắc màu', a.colorize ? 0 : -180, a.colorize ? 360 : 180, group, 1, '°')}
          {slider('saturation', 'Độ đậm màu', a.colorize ? 0 : -100, 100, group)}
          {slider('lightness', 'Độ sáng màu', -100, 100, group)}
        </>;
      }
      case 'color balance': return <>
        <select value={tone} onChange={e => setTone(e.target.value)} className="w-full" aria-label="Vùng sáng tối">
          {ranges.map((v, i) => <option key={v} value={v}>{['Vùng tối', 'Vùng giữa', 'Vùng sáng'][i]}</option>)}
        </select>
        {slider('cyanRed', 'Xanh ngọc ↔ Đỏ', -100, 100, tone)}
        {slider('magentaGreen', 'Hồng ↔ Xanh lá', -100, 100, tone)}
        {slider('yellowBlue', 'Vàng ↔ Xanh dương', -100, 100, tone)}
      </>;
      case 'exposure': return <>
        {slider('exposure', 'Phơi sáng', -200, 200, null, 10, ' × 0,1 EV')}
        {slider('offset', 'Nâng vùng tối', -50, 50, null, 100, '%')}
        {slider('gamma', 'Sáng vùng giữa', 1, 999, null, 100, '%')}
      </>;
      case 'curves':
      case 'levels': return channelControls();
      case 'black & white': return <>
        <p>Kéo sang phải để làm sáng vùng có màu tương ứng.</p>
        {Object.keys(defaults).slice(1).map((key, i) => slider(key,
          ['Đỏ', 'Vàng', 'Xanh lá', 'Xanh ngọc', 'Xanh dương', 'Hồng'][i], -200, 300))}
      </>;
      case 'threshold': return slider('level', 'Ngưỡng chuyển đen', 1, 255);
      case 'posterize': return slider('levels', 'Số mức mỗi màu', 2, 255);
      case 'invert': return <p>Đã đảo màu. Kéo Độ mạnh sang trái để giảm hiệu ứng.</p>;
      default: return <p>Lớp này được giữ khi xuất PSD. Hãy mở trong Photoshop để xem và sửa.</p>;
    }
  }
  return <div className="space-y-3">
    <p>{layer.clipping ? 'Màu chỉ thay đổi trên lớp ngay dưới.' : 'Áp dụng cho các lớp bên dưới. Bấm biểu tượng mắt để xem ảnh trước và sau khi chỉnh.'}</p>
    <select aria-label="Kiểu chỉnh màu" className="w-full" value={type} onChange={e => {
      setChannel(0);
      const kind = e.target.value;
      patch({ adjustment: defaultAdjustment(kind) });
    }}>
      {!supported && <option value={type}>{type}</option>}
      {Object.entries(adjustmentNames).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select>
    {fields()}
    {supported && type !== 'invert' && <button className="w-full" onClick={() => patch({ adjustment: defaults })}>Đặt lại màu của lớp</button>}
  </div>;
}
