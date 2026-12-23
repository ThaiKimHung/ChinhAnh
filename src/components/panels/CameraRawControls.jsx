import { useRef, useState } from 'react';
import { SliderRow } from './controls';
import RawPointCurve from './RawPointCurve';

const bands = { red: 'Đỏ', orange: 'Cam', yellow: 'Vàng', green: 'Xanh lá', aqua: 'Xanh ngọc', blue: 'Xanh dương', purple: 'Tím', magenta: 'Hồng' };

function setField(values, [key, ...rest], value) {
  return { ...values, [key]: rest.length ? setField(values?.[key], rest, value) : value };
}

export default function CameraRawControls({ filter, change }) {
  const [band, setBand] = useState('orange');
  const [zone, setZone] = useState('midtones');
  const pending = useRef(null);
  const slider = (key, label, min = -100, max = 100, scale = 1, initial = 0) => {
    const path = key.split('.');
    const current = path.reduce((a, b) => a?.[b], filter) ?? initial;
    const update = value => {
      const next = setField(filter, path, value / scale);
      if (key === 'temperature' || key === 'tint') next.whiteBalance = 'Cst ';
      pending.current = { filter: next };
      change(pending.current, false);
    };
    return <SliderRow label={label} min={min} max={max} value={Math.round(current * scale)}
      displayValue={scale === 100 ? Number(current).toFixed(2) + ' EV' : scale === 10 ? Number(current).toFixed(1) + ' px' : undefined}
      onChange={update} onReset={() => update(initial * scale)} onCommit={() => {
        if (pending.current) change(pending.current);
        pending.current = null;
      }} />;
  };
  return <div className="space-y-2">
    <p>Chọn một gợi ý rồi kéo thanh trượt để chỉnh theo ý bạn.</p>
    <div className="design-row">
      <button onClick={() => change({ filter: { ...filter, exposure: 0.35, shadows: 30, highlights: -20 } })}>Nâng sáng</button>
      <button onClick={() => change({ filter: { ...filter, whiteBalance: 'Cst ', temperature: 12, vibrance: 16 } })}>Ấm áp</button>
      <button onClick={() => change({ filter: { ...filter, clarity: 18, dehaze: 10, texture: 10 } })}>Trong trẻo</button>
    </div>
    {slider('exposure', 'Phơi sáng', -500, 500, 100)}
    {slider('temperature', 'Nhiệt độ màu')}
    {slider('saturation', 'Độ đậm màu')}
    <details className="space-y-2">
      <summary>Ánh sáng và màu sắc</summary>
      {slider('contrast', 'Tương phản')}
      {slider('highlights', 'Vùng sáng')}
      {slider('shadows', 'Vùng tối')}
      {slider('whites', 'Điểm trắng')}
      {slider('blacks', 'Điểm đen')}
      {slider('tint', 'Xanh lá – hồng')}
      {slider('vibrance', 'Làm rực màu nhạt')}
    </details>
    <details className="space-y-2">
      <summary>Chỉnh từng màu</summary>
      <select aria-label="Dải màu" value={band} onChange={e => setBand(e.target.value)}>
        {Object.entries(bands).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </select>
      {slider('hsl.hue.' + band, 'Đổi sắc')}
      {slider('hsl.saturation.' + band, 'Độ đậm riêng')}
      {slider('hsl.luminance.' + band, 'Độ sáng riêng')}
    </details>
    <details className="space-y-2">
      <summary>Đường cong sáng</summary>
      {slider('parametricCurve.shadows', 'Tối nhất')}
      {slider('parametricCurve.darks', 'Sắc tối')}
      {slider('parametricCurve.lights', 'Sắc sáng')}
      {slider('parametricCurve.highlights', 'Sáng nhất')}
      <RawPointCurve filter={filter} change={change} />
    </details>
    <details className="space-y-2">
      <summary>Phối màu theo ánh sáng</summary>
      <select aria-label="Vùng ánh sáng" value={zone} onChange={e => setZone(e.target.value)}>
        <option value="shadows">Vùng tối</option>
        <option value="midtones">Vùng trung gian</option>
        <option value="highlights">Vùng sáng</option>
        <option value="global">Toàn ảnh</option>
      </select>
      <p>Chọn màu rồi tăng Độ đậm của màu để thấy thay đổi.</p>
      <div className="h-2 rounded-full" style={{ background: 'linear-gradient(to right,red,yellow,lime,cyan,blue,magenta,red)' }} />
      {slider('colorGrading.' + zone + '.hue', 'Màu phối', 0, 360)}
      {slider('colorGrading.' + zone + '.saturation', 'Độ đậm của màu', 0)}
      {slider('colorGrading.' + zone + '.luminance', 'Sáng tối của vùng')}
      {zone !== 'global' && <>
        {slider('colorGrading.blending', 'Độ chuyển vùng', 0, 100, 1, 50)}
        {slider('colorGrading.balance', 'Cân bằng sáng tối')}
      </>}
    </details>
    <details className="space-y-2">
      <summary>Chi tiết và hiệu ứng</summary>
      {slider('texture', 'Vân bề mặt')}
      {slider('clarity', 'Độ rõ')}
      {slider('dehaze', 'Khử sương')}
      {slider('sharpening.amount', 'Độ nét', 0, 150)}
      <details className="space-y-2">
        <summary>Giới hạn vùng làm nét</summary>
        <p>Tăng Độ nét trước. Tăng Bảo vệ vùng mịn để giữ da và bầu trời tự nhiên.</p>
        {slider('sharpening.radius', 'Bán kính làm nét', 5, 30, 10, 1)}
        {slider('sharpening.detail', 'Nét chi tiết nhỏ', 0, 100, 1, 25)}
        {slider('sharpening.masking', 'Bảo vệ vùng mịn', 0)}
      </details>
      {slider('noiseReduction.luminance', 'Giảm nhiễu', 0)}
      {slider('noiseReduction.color', 'Giảm đốm màu', 0)}
      <details className="space-y-2">
        <summary>Tinh chỉnh giảm nhiễu</summary>
        <p>Tăng Giảm nhiễu hoặc Giảm đốm màu trước rồi chỉnh để giữ lại chi tiết.</p>
        {slider('noiseReduction.luminanceDetail', 'Giữ chi tiết sáng', 0, 100, 1, 50)}
        {slider('noiseReduction.luminanceContrast', 'Giữ tương phản', 0)}
        {slider('noiseReduction.colorDetail', 'Giữ viền màu', 0, 100, 1, 50)}
        {slider('noiseReduction.colorSmoothness', 'Độ mịn màu', 0, 100, 1, 50)}
      </details>
      {slider('grain.amount', 'Hạt phim', 0)}
      {!!filter.grain?.amount && <>
        {slider('grain.size', 'Cỡ hạt', 0, 100, 1, 25)}
        {slider('grain.roughness', 'Độ thô của hạt', 0, 100, 1, 50)}
      </>}
      {slider('postCropVignette.amount', 'Sáng tối viền')}
      {!!filter.postCropVignette?.amount && <>
        {slider('postCropVignette.midpoint', 'Vị trí viền', 0, 100, 1, 50)}
        {slider('postCropVignette.feather', 'Độ mềm viền', 0, 100, 1, 50)}
        {slider('postCropVignette.roundness', 'Độ tròn viền')}
      </>}
    </details>
    <button className="w-full" onClick={() => change({ filter: {
      saturation: 0, ...(filter._rawPsdEntries && { _rawPsdEntries: filter._rawPsdEntries }),
    } })}>Đặt lại Camera Raw</button>
    <p>Bản xem trước gần đúng. Tùy chỉnh Camera Raw ngoài các mục trên có thể thay đổi hoặc mất khi xuất PSD.</p>
  </div>;
}
