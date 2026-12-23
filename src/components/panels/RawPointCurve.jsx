import { useRef, useState } from 'react';
import { SliderRow } from './controls';

const channels = { composite: 'Tất cả màu', red: 'Đỏ', green: 'Xanh lá', blue: 'Xanh dương' };
const straight = [{ input: 0, output: 0 }, { input: 255, output: 255 }];
const contrast = [straight[0], { input: 64, output: 52 }, { input: 128, output: 128 },
  { input: 192, output: 204 }, straight[1]];
const byte = x => Math.max(0, Math.min(255, Math.round(x)));

export default function RawPointCurve({ filter, change }) {
  const [channel, setChannel] = useState('composite');
  const [selected, select] = useState(0);
  const pending = useRef(null);
  const drag = useRef(null);
  const saved = filter.pointCurve?.[channel];
  const points = saved?.length ? saved : straight;
  const point = points.find(p => p.input === selected) ?? points[0];
  function update(next, commit = true) {
    const patch = { filter: { ...filter, pointCurve: { ...filter.pointCurve, [channel]: next } } };
    pending.current = commit ? null : patch;
    change(patch, commit);
  }
  function commit() {
    if (pending.current) change(pending.current);
    pending.current = null;
  }
  function output(value) {
    update(points.map(p => p === point ? { ...p, output: value } : p), false);
  }
  function pointer(event) {
    const rect = event.currentTarget.getBoundingClientRect();
    return { input: byte((event.clientX - rect.left) * 255 / rect.width),
      output: byte((rect.bottom - event.clientY) * 255 / rect.height) };
  }
  function start(event) {
    if (event.button !== 0 || !event.isPrimary) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const pos = pointer(event);
    const nearest = points.reduce((a, b) => Math.abs(a.input - pos.input) <= Math.abs(b.input - pos.input) ? a : b);
    const input = Math.abs(nearest.input - pos.input) < 7 ? nearest.input : pos.input;
    drag.current = { input, before: points };
    select(input);
    if (input !== nearest.input) update([...points, pos].sort((a, b) => a.input - b.input), false);
  }
  function move(event) {
    if (!drag.current || !event.isPrimary) return;
    const { input, before } = drag.current;
    update([...before.filter(p => p.input !== input), { input, output: pointer(event).output }]
      .sort((a, b) => a.input - b.input), false);
  }
  return <div className="space-y-2">
    <select aria-label="Kênh đường cong" value={channel} onChange={e => { setChannel(e.target.value); select(0); }}>
      {Object.entries(channels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select>
    <p>Chạm để thêm điểm. Kéo lên để tăng sáng hoặc kéo xuống để giảm sáng.</p>
    <svg viewBox="0 0 255 150" aria-label="Đường cong Camera Raw" className="w-full overflow-visible rounded bg-neutral-950 touch-none cursor-crosshair"
      onPointerDown={start} onPointerMove={move}
      onPointerUp={event => { if (event.isPrimary) { drag.current = null; commit(); } }}
      onLostPointerCapture={() => {
        if (drag.current) change({ filter: { ...filter, pointCurve: { ...filter.pointCurve, [channel]: drag.current.before } } }, false);
        drag.current = pending.current = null;
      }}>
      <path d="M0 150L255 0 M64 0V150 M128 0V150 M192 0V150 M0 37.5H255 M0 75H255 M0 112.5H255" stroke="#444" strokeDasharray="3 3" />
      <polyline points={points.map(p => p.input + ',' + (150 - p.output / 1.7)).join(' ')}
        stroke={({ composite: '#fbbf24', red: '#ff7878', green: '#6ded92', blue: '#80aaff' })[channel]}
        strokeWidth="2" fill="none" />
      {points.map(p => <circle key={p.input} cx={p.input} cy={150 - p.output / 1.7}
        r={p === point ? 5 : 3} fill={p === point ? '#fff' : '#aaa'} stroke="#222" />)}
    </svg>
    <select aria-label="Chọn điểm" value={point.input} onChange={e => select(Number(e.target.value))}>
      {points.map(p => <option key={p.input} value={p.input}>Điểm {p.input} → {p.output}</option>)}
    </select>
    <SliderRow label="Độ sáng tại điểm" min={0} max={255} value={point.output}
      onChange={output} onReset={() => output(point.input)} onCommit={commit} />
    <div className="design-row flex-wrap">
      <button onClick={() => { update(contrast); select(128); }}>Tăng tương phản nhẹ</button>
      <button disabled={points.length <= 2 || point === points[0] || point === points.at(-1)}
        onClick={() => { update(points.filter(p => p !== point)); select(0); }}>Xóa điểm</button>
      <button onClick={() => { update(straight); select(0); }}>Đặt lại kênh</button>
    </div>
  </div>;
}
