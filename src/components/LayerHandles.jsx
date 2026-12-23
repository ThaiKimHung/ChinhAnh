import { useRef } from 'react';
import { layerPoint } from '../engine/layers';
import { editablePath, moveAnchor } from '../engine/psdVector';

const inside = point => point.every(value => value >= 0 && value <= 100);
const clamp = value => Math.max(0, Math.min(100, value));
const position = (event, rect) => [
  100 * (event.clientX - rect.left) / rect.width,
  100 * (event.clientY - rect.top) / rect.height,
];

export default function LayerHandles({ layers, tool, setTool, onChange }) {
  const gesture = useRef(null);
  const ring = useRef(null);
  const selected = layers.find(layer => layer.id === tool.id);
  const filterBrush = tool.mode === 'filter-erase' || tool.mode === 'filter-restore';
  const painting = tool.mode === 'erase' || tool.mode === 'restore' || filterBrush;
  const vector = tool.mode === 'path' && ['rect', 'ellipse'].includes(selected?.type) ? editablePath(selected) : null;

  function update(event, commit) {
    const drag = gesture.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    const { layer, rect, start, stroke } = drag;
    const [x, y] = position(event, rect);
    let next;
    if (drag.anchor) {
      const [sx, sy] = layerPoint(layer, ...start, rect.width, rect.height);
      const [px, py] = layerPoint(layer, x, y, rect.width, rect.height);
      next = moveAnchor(layer, ...drag.anchor, px - sx, py - sy);
    } else if (stroke) {
      const point = layerPoint(layer, x, y, rect.width, rect.height);
      stroke.points = [...stroke.points, point];
      const key = drag.maskKey;
      const mask = layer[key] ?? { shape: 'none', invert: false, feather: 0, strokes: [] };
      next = { ...layer, [key]: { ...mask, disabled: false, strokes: [...mask.strokes, { ...stroke }] } };
    } else {
      next = { ...layer, x: clamp(layer.x + x - start[0]), y: clamp(layer.y + y - start[1]) };
    }
    onChange(drag.before.map(item => item.id === layer.id ? next : item), commit);
    if (commit) gesture.current = null;
  }

  function begin(event) {
    if (!event.isPrimary || event.button !== 0) return;
    if (filterBrush && (!selected?.smartFilters?.enabled || !selected.smartFilters.list.length || selected.previewOnly)) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const start = position(event, rect);
    const hit = layer => layer?.visible && !layer.locked && (painting || layer.type !== 'adjustment') &&
      inside(layerPoint(layer, ...start, rect.width, rect.height));
    const anchor = event.target.dataset.anchor?.split(',').map(Number);
    const layer = anchor || painting || hit(selected) ? selected : layers.findLast(hit);
    if (!anchor && !hit(layer)) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    if (layer.id !== tool.id) setTool({ ...tool, id: layer.id });
    gesture.current = {
      pointer: event.pointerId, layer, rect, start, before: layers, anchor,
      maskKey: filterBrush ? 'filterMask' : 'mask',
      stroke: painting ? { points: [], size: tool.size, restore: tool.mode.endsWith('restore') } : null,
    };
    if (painting) update(event, false);
  }

  function move(event) {
    if (ring.current) {
      const rect = event.currentTarget.getBoundingClientRect();
      const diameter = tool.size * Math.min(selected.width * rect.width, selected.height * rect.height) / 10000;
      Object.assign(ring.current.style, {
        left: event.clientX - rect.left + 'px', top: event.clientY - rect.top + 'px',
        width: diameter + 'px', height: diameter + 'px',
      });
    }
    update(event, false);
  }

  return (
    <div className={'group absolute inset-0 touch-none ' + (painting ? 'cursor-crosshair' : 'cursor-move')}
      onPointerDown={begin} onPointerMove={move}
      onPointerUp={event => update(event, true)}
      onLostPointerCapture={event => {
        if (gesture.current?.pointer !== event.pointerId) return;
        onChange(gesture.current.before, false);
        gesture.current = null;
      }}>
      {selected?.visible && !selected.locked && (painting || selected.type !== 'adjustment') && <>
        <div className="pointer-events-none absolute border border-dashed border-white outline outline-black/40"
          style={{ left: selected.x + '%', top: selected.y + '%', width: selected.width + '%', height: selected.height + '%',
            transform: 'translate(-50%, -50%) rotate(' + selected.rotation + 'deg)' }}>
          {vector?.mask?.paths.map((path, i) => path.knots.map(({ points }, j) => (
            <span key={i + ',' + j} data-anchor={i + ',' + j}
              className="absolute pointer-events-auto size-3 -translate-1/2 rounded-full border border-black bg-amber-300 ring-1 ring-white cursor-grab active:cursor-grabbing after:absolute after:-inset-1.5"
              style={{ left: (points[2] - vector.left) * 100 / vector.w + '%',
                top: (points[3] - vector.top) * 100 / vector.h + '%' }} />
          )))}
        </div>
        {painting && <div ref={ring} className="pointer-events-none absolute -translate-1/2 hidden group-hover:block rounded-full border border-white outline outline-black/60" />}
      </>}
    </div>
  );
}
