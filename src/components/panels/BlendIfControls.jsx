import { useRef, useState } from 'react';
import { blendIfKeys, editBlendIf, limitsChannels, moveRange, rangeOf } from '../../engine/blendIf';
import { SliderRow } from './controls';

const sides = [[blendIfKeys.own, 'Độ sáng của lớp này', 'lớp này'], [blendIfKeys.below, 'Độ sáng của ảnh bên dưới', 'ảnh dưới']];
const parts = [['dark', 'Ẩn chỗ tối hơn', 0], ['light', 'Ẩn chỗ sáng hơn', 255], ['soft', 'Chuyển mềm', 0]];

/** Photoshop's Blend If for the brightness of a layer and of what is below it. */
export default function BlendIfControls({ layer, patch }) {
  const { blendIf } = layer, pending = useRef(null);
  const [open] = useState(!!blendIf); // must not close while a slider is dragged to where nothing is hidden
  const change = (key, part, value) => {
    pending.current = { blendIf: editBlendIf(blendIf, key, moveRange(rangeOf(blendIf, key), part, value)) };
    patch(pending.current, false);
  };
  const commit = () => {
    if (pending.current) patch(pending.current);
    pending.current = null;
  };
  const single = limitsChannels(blendIf);
  return (
    <details open={open}>
      <summary className="cursor-pointer font-medium text-neutral-300">Ẩn theo độ sáng (Blend If)</summary>
      <div className="space-y-2 pt-2">
        {sides.map(([key, title, short]) => {
          const [a, b, c, d] = rangeOf(blendIf, key), values = { dark: a, light: d, soft: Math.max(b - a, d - c) };
          return <div key={key} className="space-y-2">
            <h3>{title}</h3>
            {parts.map(([part, label, reset]) => <SliderRow key={part} label={label + ' · ' + short} min={0} max={255} value={values[part]}
              onChange={value => change(key, part, value)} onReset={() => change(key, part, reset)} onCommit={commit} />)}
          </div>;
        })}
        {single && <p>PSD này còn giới hạn theo từng kênh màu. Phần đó được giữ nguyên.</p>}
        {blendIf && <button className="w-full" onClick={() => patch({ blendIf: undefined })}>Bỏ Blend If</button>}
      </div>
    </details>
  );
}
