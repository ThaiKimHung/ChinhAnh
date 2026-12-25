import { useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Eye, EyeOff, Trash2 } from 'lucide-react';
import { createFilter, filterBlends, filterTypes } from '../../engine/smartFilters';
import { exportFilters } from '../../engine/psdSmart';
import { SliderRow } from './controls';
import CameraRawControls from './CameraRawControls';

const settings = {
  'brightness/contrast': [['brightness', 'Độ sáng', -100, 100], ['contrast', 'Tương phản', -100, 100]],
  'gaussian blur': [['radius', 'Bán kính', 1, 100, 'px']],
  'motion blur': [['distance', 'Độ dài vệt', 1, 250, 'px'], ['angle', 'Hướng', -90, 90, '°']],
  'unsharp mask': [['amount', 'Độ nét', 0, 300, '%'], ['radius', 'Bán kính', 1, 25, 'px'], ['threshold', 'Ngưỡng', 0, 255]],
  'add noise': [['amount', 'Lượng hạt', 0, 100, '%']],
  mosaic: [['cellSize', 'Cỡ ô', 2, 200, 'px']],
};
const title = item => filterTypes[item.type]?.[0] ?? item.name ?? item.type;

export default function SmartFilters({ layer, patch, shortSide, page, children }) {
  const [index, select] = useState(() => layer.rawName
    ? Math.max(0, layer.smartFilters?.list.findIndex(f => f.type === 'camera raw') ?? 0) : 0);
  const reset = useRef(null);
  const stack = layer.smartFilters ?? exportFilters(layer, shortSide) ?? {
    enabled: true, maskEnabled: false, maskLinked: true, maskExtendWithWhite: true, validAtPosition: true, list: [],
  };
  const { list, enabled } = stack;
  const pos = Math.min(index, list.length - 1);
  const item = list[pos];
  const apply = (items, on = enabled, commit = true) =>
    patch({ filters: {}, filterPage: (list.length && layer.filterPage) || page, ...(!items.length && { filterMask: null }),
      smartFilters: { ...stack, enabled: on, list: items, maskEnabled: !!items.length && stack.maskEnabled } }, commit);
  const add = (type, options) => {
    select(list.length);
    apply([...list, createFilter(type, options)], true);
  };
  const change = (changes, commit = true) => apply(list.map((f, i) => i === pos ? { ...item, ...changes } : f), enabled, commit);
  const move = to => {
    const next = list.slice();
    next.splice(pos, 1);
    next.splice(to, 0, item);
    select(to);
    apply(next);
  };
  const slider = ([key, label, min, max, unit = '']) => {
    const blend = key === 'opacity';
    const value = blend ? item.opacity : item.filter[key];
    const initial = blend ? 1 : filterTypes[item.type][2][key];
    const scale = unit === '%' ? 100 : 1;
    const update = v => blend ? { opacity: v } : { filter: { ...item.filter, [key]: v } };
    return <SliderRow key={key} label={label} value={Math.round((value?.value ?? value ?? 0) * scale)}
      min={min} max={max} unit={unit}
      onChange={v => change(update(unit === 'px' ? { ...value, value: v } : v / scale), false)}
      onReset={() => { reset.current = update(initial); }}
      onCommit={() => {
        if (reset.current) change(reset.current);
        else patch({}, true);
        reset.current = null;
      }} />;
  };

  return <details className="space-y-3" open={!!layer.rawName}>
    <summary>Bộ lọc thông minh</summary>
    <p>{layer.previewOnly ? 'Ảnh xem trước đã có hiệu ứng. Mở PSD trong Photoshop để sửa bộ lọc.' :
      'Thử nhiều bộ lọc trên cùng một ảnh. Tắt từng bộ lọc để so sánh mà vẫn giữ ảnh gốc.'}</p>
    {!layer.previewOnly && <div className="design-row">
      <select aria-label="Thêm bộ lọc" value="" onChange={e => add(e.target.value)}>
        <option value="" disabled>+ Thêm bộ lọc</option>
        {Object.entries(filterTypes).map(([key, [name]]) => <option key={key} value={key}>{name}</option>)}
      </select>
      <button onClick={() => add('camera raw', { saturation: -100 })}>Đen trắng</button>
    </div>}
    {!!list.length && <div className="space-y-1">
      {list.map((f, i) => <div className="design-layer" data-selected={pos === i} key={i}>
        <button onClick={() => select(i)}><span className="truncate">{i + 1}. {title(f)}</span></button>
        <button disabled={layer.previewOnly} aria-label={(f.enabled ? 'Tắt ' : 'Bật ') + title(f)}
          onClick={() => apply(list.map((entry, j) => j === i ? { ...entry, enabled: !f.enabled } : entry))}>
          {f.enabled ? <Eye size={15}/> : <EyeOff size={15}/>}
        </button>
      </div>)}
    </div>}
    {item && !layer.previewOnly && <>
      <div className="design-row">
        <button disabled={!pos} aria-label="Áp dụng sớm hơn" onClick={() => move(pos - 1)}><ArrowUp size={15}/></button>
        <button disabled={pos === list.length - 1} aria-label="Áp dụng muộn hơn" onClick={() => move(pos + 1)}><ArrowDown size={15}/></button>
        <button onClick={() => apply(list.filter((_, i) => i !== pos))}><Trash2 size={14}/> Xóa bộ lọc</button>
      </div>
      {item.type === 'camera raw' ? <CameraRawControls filter={item.filter} change={change} /> :
        !settings[item.type] ? <p>Bộ lọc này được giữ trong PSD. Dùng Photoshop để xem và chỉnh chi tiết.</p> :
        settings[item.type].map(slider)}
      {item.type === 'add noise' && <label className="flex items-center gap-2">
        <input type="checkbox" checked={item.filter.monochromatic} onChange={e => change({ filter: { ...item.filter, monochromatic: e.target.checked } })}/> Hạt đơn sắc
      </label>}
      {slider(['opacity', 'Mức áp dụng', 0, 100, '%'])}
      <label className="block space-y-1">
        <span>Hòa trộn bộ lọc</span>
        <select value={item.blendMode} onChange={e => change({ blendMode: e.target.value })}>
          {!filterBlends[item.blendMode] && <option value={item.blendMode}>{item.blendMode} (PSD)</option>}
          {Object.entries(filterBlends).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select>
      </label>
      {stack.maskEnabled && layer.filterMask === undefined && !layer.nativeSmart?.masks?.length &&
        <p>Mặt nạ bộ lọc này chỉ hiển thị trong Photoshop.</p>}
      {!filterBlends[item.blendMode] && <p>Kiểu hòa trộn này chỉ hiển thị trong Photoshop.</p>}
      <div className="design-row">
        <button onClick={() => apply(list, !enabled)}>{enabled ? 'Tắt tất cả' : 'Bật tất cả'}</button>
        <button onClick={() => apply([])}>Bỏ bộ lọc</button>
      </div>
    </>}
    {children}
  </details>;
}
