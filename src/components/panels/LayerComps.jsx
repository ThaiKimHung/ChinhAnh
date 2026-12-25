import { useState } from 'react';
import { BookmarkPlus, Pencil, RefreshCw, Trash2 } from 'lucide-react';
import { applyComp, captureComp, isApplied, listComps, removeComp, renameComp } from '../../engine/layerComps';

/** Photoshop's Layer Comps: named states of which layers show and where they are. */
export default function LayerComps({ layers, onLayersChange }) {
  const [renaming, setRenaming] = useState(null);
  const comps = listComps(layers);
  const finish = (comp, name) => {
    setRenaming(null);
    if (name.trim() && name.trim() !== comp.name) onLayersChange(renameComp(layers, comp.id, name.trim()));
  };
  return (
    <details open={comps.length > 0}>
      <summary className="mb-2 cursor-pointer font-medium text-neutral-300">Phương án thiết kế (Layer Comps)</summary>
      <div className="space-y-2">
        <p>Mỗi phương án nhớ lớp nào hiện, lớp nào ẩn và vị trí từng lớp. Kích thước, màu và hiệu ứng dùng chung.</p>
        {comps.map(comp => <div key={comp.id} className="design-row">
          {renaming === comp.id
            ? <input autoFocus aria-label="Tên phương án" className="min-w-0 rounded bg-neutral-800 px-2" defaultValue={comp.name} onBlur={e => finish(comp, e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur();
                if (e.key === 'Escape') setRenaming(null);
              }} />
            : <button type="button" className="comp-name" aria-pressed={isApplied(layers, comp)} title={comp.comment ?? comp.name}
              onClick={() => onLayersChange(applyComp(layers, comp))}><span className="truncate">{comp.name || 'Không tên'}</span></button>}
          {[[Pencil, 'Đổi tên', () => setRenaming(comp.id)], [RefreshCw, 'Ghi lại theo hiện tại', () => onLayersChange(captureComp(layers, { id: comp.id }))],
            [Trash2, 'Xóa phương án', () => onLayersChange(removeComp(layers, comp.id))]].map(([Icon, label, act]) =>
            <button key={label} type="button" className="comp-act" aria-label={`${label}: ${comp.name}`} title={label} onClick={act}><Icon size={14} /></button>)}
        </div>)}
        <button type="button" className="w-full" disabled={!layers.length} onClick={() => {
          const names = new Set(comps.map(comp => comp.name));
          let n = comps.length + 1;
          while (names.has('Phương án ' + n)) n++;
          onLayersChange(captureComp(layers, { name: 'Phương án ' + n }));
        }}><BookmarkPlus size={16} />Lưu thành phương án mới</button>
      </div>
    </details>
  );
}
