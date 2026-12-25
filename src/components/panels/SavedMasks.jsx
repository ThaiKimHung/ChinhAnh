import { useState } from 'react';
import { BookmarkPlus, Trash2 } from 'lucide-react';
import { hasMask } from '../../engine/subjectMask';

/** Masks kept under a name, like Photoshop's saved selections, to use again on any layer of this photo. */
export default function SavedMasks({ layer, saved, onChange, onUse, busy }) {
  const [name, setName] = useState('');
  const save = () => {
    const names = new Set(saved.map(item => item.name));
    let free = name.trim(), n = saved.length + 1;
    while (!free || names.has(free)) free = `${name.trim() || 'Vùng chọn'} ${n++}`;
    const { type, x, y, width, height, rotation, mask } = layer;
    onChange([...saved, { id: crypto.randomUUID(), name: free, type, x, y, width, height, rotation, mask }]);
    setName('');
  };
  if (!saved.length && !hasMask(layer)) return null;
  return (
    <div className="space-y-2">
      <h3>Vùng chọn đã lưu</h3>
      {hasMask(layer) && <div className="design-row">
        <input aria-label="Tên vùng chọn" placeholder="Tên, ví dụ: Áo" maxLength={60} className="min-w-0 rounded bg-neutral-800 px-2"
          value={name} onChange={e => setName(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) save(); }} />
        <button type="button" onClick={save}><BookmarkPlus size={14} />Lưu mặt nạ này</button>
      </div>}
      {saved.map(item => <div key={item.id} className="design-row">
        <button type="button" className="comp-name" disabled={busy} title={'Dùng ' + item.name} onClick={() => onUse(item, false)}><span className="truncate">{item.name}</span></button>
        <button type="button" disabled={busy} aria-label={'Dùng đảo ngược: ' + item.name} onClick={() => onUse(item, true)}>Đảo</button>
        <button type="button" className="comp-act" aria-label={'Xóa vùng chọn: ' + item.name} title="Xóa vùng chọn"
          onClick={() => onChange(saved.filter(other => other !== item))}><Trash2 size={14} /></button>
      </div>)}
      <p>Chọn một tên để thay mặt nạ của lớp này. Vùng chọn được giữ trong bản nháp, không nằm trong tệp PSD. Nếu cắt, xoay hoặc nắn ảnh sau đó, hãy lưu lại.</p>
    </div>
  );
}
