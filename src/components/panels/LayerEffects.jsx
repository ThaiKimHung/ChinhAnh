import { useEffect, useRef, useState } from 'react';
import { contours, defaultEffect, editEffect, effectNames, hexColor, makeContour, pixels, singleEffect } from '../../engine/layerEffects';
import { explainError } from '../../engine/errorMessage';
import { IMAGE_FILE_ACCEPT } from '../../engine/imageFiles';
import { patternFromFile } from '../../engine/pattern';
import { SliderRow } from './controls';

function EffectRow({ layer, patch, kind, effect, index }) {
  const pending = useRef(null);
  const pattern = kind === 'patternOverlay';
  const name = (effectNames[kind] ?? 'Phủ họa tiết') + (index ? ' ' + (index + 1) : '');
  const checked = !!effect?.enabled && effect.present !== false;
  const change = (changes, commit = true) => {
    const next = { effects: editEffect(layer.effects, kind, changes, index) };
    pending.current = commit ? null : next;
    patch(next, commit);
  };
  const commit = () => {
    if (pending.current) patch(pending.current, true);
    pending.current = null;
  };
  function slider(key, label, unit = 'px', max = 100) {
    const encode = value => unit === 'px' ? pixels(value) : unit === '%' ? value / 100 : value;
    const defaults = defaultEffect(kind);
    const current = effect[key] ?? defaults[key];
    const value = unit === 'px' ? current.value : unit === '%' ? current * 100 : current;
    const fields = value => ['angle', 'altitude'].includes(key) && !['gradientOverlay', 'satin'].includes(kind)
      ? { [key]: value, useGlobalLight: false } : { [key]: value };
    return <SliderRow label={label + ' · ' + name} value={Math.round(value)} unit={unit}
      min={key === 'angle' ? -180 : ['scale', 'strength'].includes(key) ? 1 : 0}
      max={key === 'angle' ? 180 : Math.max(max, Math.ceil(value))}
      onChange={v => change(fields(encode(v)), false)}
      onReset={() => change(fields(defaults[key]), false)} onCommit={commit} />;
  }
  function colorPicker(label, color, update) {
    return <input type="color" aria-label={label + ' · ' + name} className="cursor-pointer"
      value={hexColor(color)} onBlur={commit} onChange={event => {
        const rgb = parseInt(event.target.value.slice(1), 16);
        change(update({ r: rgb >> 16, g: (rgb >> 8) & 255, b: rgb & 255 }), false);
      }} />;
  }
  const gradient = kind === 'gradientOverlay';
  const bevel = kind === 'bevel';
  const satin = kind === 'satin';
  const contour = effect?.contour?.name ?? 'Linear';
  const contourControl = <label className="block">Dáng vệt sáng
    <select aria-label={'Dáng vệt sáng · ' + name} value={contour} onChange={e => change({ contour: makeContour(e.target.value) })}>
      {!Object.hasOwn(contours, contour) && <option value={contour}>Kiểu gốc từ PSD</option>}
      {Object.entries(contours).map(([id, item]) => <option key={id} value={id}>{item.label}</option>)}
    </select>
  </label>;
  return (
    <div className="space-y-2 py-2">
      <div className="flex min-h-8 items-center justify-between">
        <label className="flex cursor-pointer items-center gap-2 text-xs text-neutral-200">
          <input type="checkbox" className="size-4 accent-amber-400" checked={checked}
            onChange={e => change({ enabled: e.target.checked, present: true })} />
          {name}
        </label>
        {checked && !gradient && !bevel && !effect.gradient && !effect.pattern &&
          colorPicker('Màu', effect.color, color => ({ color }))}
      </div>
      {checked && <>
        {kind === 'stroke' && <select aria-label="Vị trí viền" value={effect.position ?? 'outside'} onChange={e => change({ position: e.target.value })}>
          <option value="outside">Phía ngoài</option>
          <option value="center">Giữa mép</option>
          <option value="inside">Phía trong</option>
        </select>}
        {gradient && <>
          <div className="flex flex-wrap items-center gap-2">
            {effect.gradient?.colorStops?.map((stop, i, stops) =>
              <label key={i}>Màu {i + 1}
                {colorPicker('Màu ' + (i + 1), stop.color, color => ({
                  gradient: { ...effect.gradient, colorStops: stops.map((s, j) =>
                    i === j ? { location: s.location, midpoint: s.midpoint, color } : s) },
                }))}
              </label>)}
            <button type="button" onClick={() => change({ reverse: !effect.reverse })}>Đảo màu</button>
          </div>
          <select aria-label="Kiểu chuyển sắc" value={effect.type ?? 'linear'} onChange={e => change({ type: e.target.value })}>
            <option value="linear">Theo một hướng</option>
            <option value="radial">Tỏa tròn</option>
            <option value="reflected">Đối xứng hai phía</option>
            <option value="angle">Xoay quanh tâm</option>
            {effect.type && !['linear', 'radial', 'reflected', 'angle'].includes(effect.type) && <option value={effect.type}>Kiểu gốc từ PSD</option>}
          </select>
          {effect.type !== 'radial' && slider('angle', 'Góc', '°')}
          {effect.type !== 'angle' && slider('scale', 'Độ trải', '%', 150)}
        </>}
        {pattern && (effect.pattern?.source ? slider('scale', 'Cỡ họa tiết', '%', 200)
          : <p>Tệp không có ảnh của họa tiết này nên ứng dụng không hiện được.</p>)}
        {satin && <>
          <p>Tạo vệt sáng tối như nếp lụa. Thử trên chữ lớn hoặc hình có màu sáng.</p>
          {contourControl}
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={!!effect.invert} onChange={e => change({ invert: e.target.checked })} />
            Đảo vùng bóng
          </label>
        </>}
        {bevel && <>
          <select aria-label="Kiểu dập nổi" value={effect.style ?? 'inner bevel'} onChange={e => change({ style: e.target.value })}>
            <option value="inner bevel">Mép trong</option><option value="outer bevel">Mép ngoài</option>
            <option value="emboss">Cả hai mép</option><option value="pillow emboss">Nổi trên nền lõm</option>
            {effect.style === 'stroke emboss' && <option value="stroke emboss">Dập viền gốc từ PSD</option>}
          </select>
          <select aria-label="Hướng dập" value={effect.direction ?? 'up'} onChange={e => change({ direction: e.target.value })}>
            <option value="up">Nổi lên</option><option value="down">Lõm xuống</option>
          </select>
          {slider('size', 'Độ rộng mép')}
          {slider('strength', 'Độ sâu', '%', 200)}
          {slider('angle', 'Góc chiếu', '°')}
          <details><summary className="cursor-pointer">Ánh sáng và bóng</summary>
            <select aria-label="Kiểu mép" value={effect.technique ?? 'smooth'} onChange={e => change({ technique: e.target.value })}>
              <option value="smooth">Tròn mịn</option><option value="chisel soft">Vát nhẹ</option><option value="chisel hard">Vát sắc</option>
            </select>
            {effect.style !== 'outer bevel' && contourControl}
            {slider('altitude', 'Độ cao đèn', '°', 90)}
            {slider('soften', 'Làm mềm')}
            {colorPicker('Màu sáng', effect.highlightColor, highlightColor => ({ highlightColor }))}
            {slider('highlightOpacity', 'Độ sáng', '%')}
            {colorPicker('Màu bóng', effect.shadowColor, shadowColor => ({ shadowColor }))}
            {slider('shadowOpacity', 'Độ tối', '%')}
          </details>
        </>}
        {!bevel && slider('opacity', 'Độ đậm', '%')}
        {!bevel && !gradient && !pattern && kind !== 'solidFill' && slider('size', kind === 'stroke' ? 'Độ dày' : 'Độ tỏa')}
        {(kind === 'dropShadow' || kind === 'innerShadow' || satin) && <>
          {slider('distance', 'Khoảng cách')}
          {slider('angle', 'Góc chiếu', '°')}
        </>}
        {kind === 'innerGlow' && <select aria-label="Hướng phát sáng" value={effect.source ?? 'edge'}
          onChange={e => change({ source: e.target.value })}>
          <option value="edge">Từ mép vào trong</option><option value="center">Từ giữa ra ngoài</option>
        </select>}
        {(kind === 'innerGlow' || kind === 'innerShadow') && contourControl}
      </>}
    </div>
  );
}

/** Covers the layer with a picture that repeats, or changes the picture of the pattern it has. */
function PatternFile({ layer, patch }) {
  const [state, setState] = useState({ busy: false, error: '' });
  const latest = useRef(null); // the panel may close, or any layer change, while the file is read
  useEffect(() => {
    latest.current = { layer, patch };
    return () => { latest.current = null; };
  });
  async function choose(event) {
    const [file] = event.target.files;
    event.target.value = ''; // the same file can be chosen again
    if (!file) return;
    setState({ busy: true, error: '' });
    let error = '';
    try {
      const pattern = await patternFromFile(file), now = latest.current;
      if (now) now.patch({ effects: editEffect(now.layer.effects, 'patternOverlay', { enabled: true, present: true, pattern }) });
    } catch (failure) {
      error = explainError(failure, 'Không đọc được ảnh họa tiết. Hãy thử ảnh khác.').message;
    }
    setState({ busy: false, error });
  }
  return <div className="space-y-2 py-2">
    <label className="lut-file" aria-disabled={state.busy}>{state.busy ? 'Đang đọc ảnh…' : layer.effects?.patternOverlay ? 'Đổi ảnh họa tiết' : 'Phủ họa tiết từ ảnh'}
      <input className="sr-only" type="file" accept={IMAGE_FILE_ACCEPT} disabled={state.busy} onChange={choose} />
    </label>
    {state.error && <p role="alert" className="text-amber-300">{state.error}</p>}
  </div>;
}

export default function LayerEffects({ layer, patch: change, canvasWidth }) {
  // Sizes in pixels belong to a page of this width, so that an export at another size looks the same.
  const patch = (changes, commit) => change(changes.effects && !layer.effectWidth ? { ...changes, effectWidth: canvasWidth } : changes, commit);
  const effects = layer.effects, fill = layer.fill ?? 100, pending = useRef(null);
  const changeFill = value => {
    pending.current = { fill: value };
    patch(pending.current, false);
  };
  const commitFill = () => {
    if (pending.current) patch(pending.current, true);
    pending.current = null;
  };
  return (
    <details className="border-y border-neutral-700 py-1">
      <summary className="cursor-pointer py-2.5 font-medium text-amber-300">Hiệu ứng lớp</summary>
      <p>Bật hiệu ứng để chỉnh màu và độ đậm. Khi lưu PSD, bạn có thể chỉnh tiếp trong Photoshop.</p>
      {effects && <button className="w-full mt-2" onClick={() => patch({ effects: { ...effects, disabled: !effects.disabled } })}>
        {effects.disabled ? 'Hiện lại hiệu ứng' : 'Ẩn tất cả hiệu ứng'}
      </button>}
      {(effects || fill < 100) && <>
        <SliderRow label="Độ hiện nội dung" value={fill} unit="%" min={0} max={100} onChange={changeFill} onReset={() => changeFill(100)} onCommit={commitFill} />
        <p>Giảm về 0 để chỉ còn hiệu ứng, ví dụ chữ chỉ có viền. Đây là Fill trong Photoshop.</p>
      </>}
      <div className="divide-y divide-neutral-800">
        {Object.keys(effectNames).map(kind => {
          const entries = singleEffect(kind) ? [effects?.[kind]] : effects?.[kind];
          return (entries?.length ? entries : [null]).map((effect, index) =>
            <EffectRow key={kind + index} {...{ layer, patch, kind, effect, index }} />);
        })}
        {effects?.patternOverlay && <EffectRow {...{ layer, patch }} kind="patternOverlay" effect={effects.patternOverlay} />}
        <PatternFile {...{ layer, patch }} />
      </div>
      <p>Xem trước gần đúng. Một số hiệu ứng nâng cao chỉ hiển thị trong Photoshop.</p>
    </details>
  );
}
