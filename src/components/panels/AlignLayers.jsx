import { useState } from 'react';
import {
  AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignStartHorizontal, AlignStartVertical,
} from 'lucide-react';
import { alignLayers } from '../../engine/layers';

const ways = [
  [0, -1, 'Căn mép trái', AlignStartVertical], [0, 0, 'Căn giữa theo chiều ngang', AlignCenterVertical], [0, 1, 'Căn mép phải', AlignEndVertical],
  [1, -1, 'Căn mép trên', AlignStartHorizontal], [1, 0, 'Căn giữa theo chiều dọc', AlignCenterHorizontal], [1, 1, 'Căn mép dưới', AlignEndHorizontal],
];

/** Lines several layers up with each other in one step. */
export default function AlignLayers({ layers, onLayersChange, canvasWidth, canvasHeight }) {
  const [picked, setPicked] = useState([]);
  const movable = layers.filter(layer => layer.visible && !layer.locked && layer.type !== 'adjustment');
  const ids = movable.map(layer => layer.id).filter(id => picked.includes(id));
  if (movable.length < 2) return null;
  return (
    <details>
      <summary className="mb-2 cursor-pointer font-medium text-neutral-300">Căn nhiều lớp</summary>
      <div className="space-y-2">
        <p>Chọn từ hai lớp trở lên. Các lớp được căn theo khung bao quanh chúng, không theo trang.</p>
        <div className="max-h-44 overflow-y-auto">
          {[...movable].reverse().map(layer => (
            <label key={layer.id} className="flex min-h-8 cursor-pointer items-center gap-2">
              <input type="checkbox" checked={ids.includes(layer.id)}
                onChange={e => setPicked(e.target.checked ? [...ids, layer.id] : ids.filter(id => id !== layer.id))} />
              <span className="truncate">{layer.type === 'text' ? layer.text || 'Chữ' : layer.name}</span>
            </label>
          ))}
        </div>
        <div className="design-row">
          {ways.map(([axis, side, label, Icon]) => (
            <button key={label} type="button" aria-label={label} title={label} disabled={ids.length < 2}
              onClick={() => onLayersChange(alignLayers(layers, ids, axis, side, canvasWidth, canvasHeight))}><Icon size={16} /></button>
          ))}
        </div>
      </div>
    </details>
  );
}
