import { useEffect, useRef, useState } from 'react';
import { adjustmentNames, canPreview, colorHex, curveOutput, defaultAdjustment, lutAdjustment, selectiveRanges } from '../../engine/adjustment';
import { explainError } from '../../engine/errorMessage';
import { SliderRow } from './controls';

const ranges = ['shadows', 'midtones', 'highlights'];
const channelNames = ['Tất cả màu', 'Đỏ', 'Xanh lá', 'Xanh dương'];
const rgbKeys = ['red', 'green', 'blue'];
const rangeNames = ['Đỏ', 'Vàng', 'Xanh lá', 'Xanh ngọc', 'Xanh dương', 'Hồng', 'Trắng', 'Trung tính', 'Đen'];
const hexColor = hex => ({ r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5), 16) });

function ColorRow({ label, color, onChange, onCommit }) {
  return <label className="flex items-center justify-between">{label}
    <input type="color" value={colorHex(color)} onChange={e => onChange(hexColor(e.target.value))} onBlur={onCommit} />
  </label>;
}

export default function AdjustmentControls({ layer, patch }) {
  const pending = useRef(null);
  const [channel, setChannel] = useState(0);
  const [tone, setTone] = useState('midtones');
  const [range, setRange] = useState('reds');
  const [stop, setStop] = useState(0);
  const [lutError, setLutError] = useState('');
  const latest = useRef(null);
  const reading = useRef(null);
  useEffect(() => {
    latest.current = { id: layer.id, patch };
    return () => { latest.current = null; };
  });
  const { adjustment: a } = layer;
  const type = a.type;
  const defaults = defaultAdjustment(type);
  const supported = Object.hasOwn(adjustmentNames, type);
  const previewable = canPreview(a);
  const update = adjustment => {
    pending.current = { adjustment };
    patch(pending.current, false);
  };
  async function openLut(event) {
    const [file] = event.target.files;
    event.target.value = ''; // the same file can be chosen again
    if (!file) return;
    reading.current = file;
    const stale = () => reading.current !== file || latest.current?.id !== layer.id; // another file or layer was chosen meanwhile
    try {
      const adjustment = await lutAdjustment(file);
      if (stale()) return;
      setLutError('');
      latest.current.patch({ adjustment });
    } catch (error) {
      if (!stale()) setLutError(explainError(error, 'Không đọc được tệp LUT này.').message);
    }
  }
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

  const checkbox = (key, label) => <label className="flex gap-2 items-center cursor-pointer">
    <input type="checkbox" checked={!!a[key]} onChange={e => patch({ adjustment: { ...a, [key]: e.target.checked } })} />
    {label}
  </label>;

  function gradientControls() {
    const stops = a.colorStops ?? defaults.colorStops;
    const index = Math.min(stop, stops.length - 1);
    const s = stops[index];
    const set = changes => update({ ...a, colorStops: stops.map((old, i) => i === index ? { ...old, ...changes } : old) });
    // A stop stays between its neighbours so the stored order remains the drawn order.
    const move = v => set({ location: Math.max(stops[index - 1]?.location ?? 0, Math.min(stops[index + 1]?.location ?? 1, v)) });
    return <>
      {checkbox('reverse', 'Đảo ngược dải màu')}
      <select className="w-full" aria-label="Điểm màu" value={index} onChange={e => setStop(Number(e.target.value))}>
        {stops.map((_, i) => <option key={i} value={i}>Điểm màu {i + 1}</option>)}
      </select>
      <ColorRow label="Màu của điểm" color={s.color} onChange={color => set({ color })} onCommit={commit} />
      <SliderRow label="Vị trí" min={0} max={100} unit="%" value={Math.round(s.location * 100)}
        onChange={v => move(v / 100)} onReset={() => move(index ? index / (stops.length - 1) : 0)} onCommit={commit} />
      {index < stops.length - 1 && <SliderRow label="Điểm chuyển giữa" min={1} max={99} unit="%"
        value={Math.round((s.midpoint ?? .5) * 100)} onChange={v => set({ midpoint: v / 100 })}
        onReset={() => set({ midpoint: .5 })} onCommit={commit} />}
    </>;
  }

  function fields() {
    if (supported && !previewable) return <p>{type === 'color lookup'
      ? 'Chưa xem trước được bảng màu này (hồ sơ ICC hoặc định dạng LUT không hỗ trợ).'
      : type === 'gradient map' ? 'Chưa xem trước được dải màu này (dải nhiễu hoặc dữ liệu màu không hỗ trợ).'
      : 'Chưa xem trước được hệ màu của bộ lọc này.'} Lớp vẫn được giữ khi xuất PSD.</p>;
    switch (type) {
      case 'photo filter': return <>
        <ColorRow label="Màu bộ lọc" color={a.color ?? defaults.color} onChange={color => update({ ...a, color })} onCommit={commit} />
        {slider('density', 'Độ đậm', 0, 100, null, 100, '%')}
        {checkbox('preserveLuminosity', 'Giữ độ sáng')}
      </>;
      case 'channel mixer': {
        const output = a.monochrome ? 'gray' : rgbKeys[channel] ?? 'red';
        return <>
          {checkbox('monochrome', 'Đơn sắc (đen trắng)')}
          {!a.monochrome && <select className="w-full" aria-label="Kênh đầu ra" value={output}
            onChange={e => setChannel(rgbKeys.indexOf(e.target.value))}>
            {rgbKeys.map((key, i) => <option key={key} value={key}>Kênh ra: {channelNames[i + 1]}</option>)}
          </select>}
          {[...rgbKeys, 'constant'].map((key, i) => slider(key, [...channelNames.slice(1), 'Bù sáng'][i], -200, 200, output, 1, '%'))}
        </>;
      }
      case 'gradient map': return gradientControls();
      case 'selective color': return <>
        <select className="w-full" aria-label="Nhóm màu" value={range} onChange={e => setRange(e.target.value)}>
          {selectiveRanges.map((key, i) => <option key={key} value={key}>{rangeNames[i]}</option>)}
        </select>
        <select className="w-full" aria-label="Cách tính" value={a.mode ?? defaults.mode}
          onChange={e => patch({ adjustment: { ...a, mode: e.target.value } })}>
          <option value="relative">Tương đối</option>
          <option value="absolute">Tuyệt đối</option>
        </select>
        {['c', 'm', 'y', 'k'].map((key, i) => slider(key, ['Xanh ngọc', 'Hồng', 'Vàng', 'Đen'][i], -100, 100, range, 1, '%'))}
      </>;
      case 'color lookup': return <p>Bảng màu: {a.name || a.lut3DFileName || 'không có tên'}. Kéo Độ mạnh để giảm hiệu ứng.</p>;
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
    <p>{layer.clipping ? 'Màu chỉ thay đổi trong phần của lớp hoặc nhóm được cắt theo.' : 'Áp dụng cho các lớp bên dưới. Bấm biểu tượng mắt để xem ảnh trước và sau khi chỉnh.'}</p>
    <select aria-label="Kiểu chỉnh màu" className="w-full" value={type} onChange={e => {
      setChannel(0);
      setStop(0);
      setLutError('');
      const kind = e.target.value;
      patch({ adjustment: defaultAdjustment(kind) });
    }}>
      {!supported && <option value={type}>{type}</option>}
      {/* A color lookup needs a table, so it comes from a PSD or from the button below. */}
      {Object.entries(adjustmentNames).filter(([key]) => key !== 'color lookup' || type === key)
        .map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select>
    {fields()}
    <label className="lut-file">{type === 'color lookup' ? 'Đổi tệp LUT' : 'Dùng tệp LUT (.cube, .3dl)'}
      {/* Without `accept`: phones gray out files whose type they do not know. */}
      <input className="sr-only" type="file" onChange={openLut} />
    </label>
    {lutError && <p role="alert">{lutError}</p>}
    {previewable && type !== 'invert' && type !== 'color lookup' && <button className="w-full" onClick={() => patch({ adjustment: defaults })}>Đặt lại màu của lớp</button>}
  </div>;
}
