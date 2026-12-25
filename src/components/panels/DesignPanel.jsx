import { useEffect, useRef, useState } from 'react';
import {
  ArrowDown, ArrowUp, Circle, Columns2, Copy, Eye, EyeOff, Grid2X2, ImagePlus,
  Lock, LockOpen, Move, Rows2, Square, Trash2, Type, Link2, Unlink2, SlidersHorizontal, CornerDownRight,
} from 'lucide-react';
import { CUT_OFF, DOCUMENT_FILE_ACCEPT, IMAGE_FILE_ACCEPT, isCutOff, isImageFile, isPsdFile, isRawFile, toEditableImageFile } from '../../engine/imageFiles';
import SmartEditor from '../SmartEditor';
import AlignLayers from './AlignLayers';
import BlendIfControls from './BlendIfControls';
import LayerComps from './LayerComps';
import LayerEffects from './LayerEffects';
import AdjustmentControls from './AdjustmentControls';
import SavedMasks from './SavedMasks';
import SmartFilters from './SmartFilters';
import FilterMaskControls from './FilterMaskControls';
import { adjustmentNames } from '../../engine/adjustment';
import { createLayer, prepareLayers } from '../../engine/layers';
import { hasMask, maskFrom } from '../../engine/subjectMask';
import { duplicateLayer, editContent, replaceContent, sharesContent } from '../../engine/smartContent';
import { postcardLayers, posterLayers } from '../../engine/designTemplates';
import { explainError } from '../../engine/errorMessage';
import { SliderRow } from './controls';
import './design.css';

const layouts = [
  ['grid', 'Lưới', Grid2X2],
  ['columns', 'Cạnh nhau', Columns2],
  ['rows', 'Trên dưới', Rows2],
];
const shapes = [['text', 'Chữ', Type], ['rect', 'Khối', Square], ['ellipse', 'Tròn', Circle]];
const blends = [
  ['source-over', 'Bình thường'], ['multiply', 'Nhân tối'], ['screen', 'Làm sáng'],
  ['overlay', 'Phủ màu'], ['soft-light', 'Ánh sáng dịu'], ['difference', 'Khác biệt'],
  ['darken', 'Giữ vùng tối'], ['lighten', 'Giữ vùng sáng'], ['hard-light', 'Ánh sáng mạnh'],
  ['color-burn', 'Tăng tối màu'], ['color-dodge', 'Tăng sáng màu'], ['exclusion', 'Loại trừ'],
  ['hue', 'Sắc màu'], ['saturation', 'Độ bão hòa'], ['color', 'Màu sắc'], ['luminosity', 'Độ sáng'],
];

async function readPhoto(file) {
  if (isRawFile(file)) {
    const { rawLayer } = await import('../../engine/rawDocument');
    return rawLayer(file);
  }
  if (isPsdFile(file)) {
    const { psdPreview } = await import('../../engine/psdImport');
    return createLayer('photo', { source: await psdPreview(file), name: file.name, embeddedPsd: file });
  }
  if (!isImageFile(file)) throw new Error('Hãy chọn tệp ảnh.');
  const blob = await toEditableImageFile(file);
  const source = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  const layer = createLayer('photo', { source, name: file.name });
  await prepareLayers([layer]); // fails here for a file that is no picture, so that it can be named
  return layer;
}

// Keep the last row full even when a collage has an odd number of photos.
function cell(layout, i, count) {
  const columns = layout === 'rows' ? 1 : layout === 'columns' ? count : Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / columns);
  const row = Math.floor(i / columns);
  const width = 100 / Math.min(columns, count - row * columns);
  const height = 100 / rows;
  return { x: (i % columns + 0.5) * width, y: (row + 0.5) * height, width, height, fit: 'cover' };
}

function IconButton({ icon: Icon, label, ...props }) {
  return <button type="button" aria-label={label} title={label} {...props}><Icon size={16} /></button>;
}

function SmartPhoto({ selected, layers, onLayersChange, patch, duplicate, replace, busy, canvasWidth, canvasHeight, allowEdit, layerTool, setLayerTool, onNotice }) {
  const [editing, setEditing] = useState(false);
  const count = layers.filter(layer => sharesContent(layer, selected)).length;
  const resetFrame = async () => {
    const [size] = await prepareLayers([selected]);
    const ratio = size.width * canvasHeight / (size.height * canvasWidth);
    patch({
      x: 50, y: 50, width: Math.min(100, 100 * ratio), height: Math.min(100, 100 / ratio),
      rotation: 0, fit: 'contain', flipX: false, flipY: false,
    });
  };
  return (
    <div className="smart-photo space-y-2">
      <h3>{selected.rawName ? 'RAW máy ảnh · Camera Raw' : 'Ảnh thông minh · Smart Object'}{selected.highDepth && ' · 16 bit'}</h3>
      {selected.rawName && <p>Chỉnh ảnh trong Bộ lọc thông minh bên dưới. Xuất PSD để giữ cả tệp RAW gốc và các thông số.</p>}
      {selected.missingSource && <p role="status" className="text-amber-300">{selected.placeholder
        ? 'Chưa có ảnh cho lớp này. Ô gạch chéo chỉ đánh dấu vị trí. Chọn Thay ảnh để đặt ảnh mới.'
        : 'Thiếu tệp nguồn. Đang dùng ảnh xem trước. Chọn Thay ảnh để đặt ảnh mới.'}</p>}
      {selected.previewOnly && !selected.missingSource && <p>Đang xem bản dựng. Khi xuất PSD, lớp vẫn giữ nguồn gốc. Chọn Thay ảnh để dùng nguồn mới.</p>}
      {allowEdit && !selected.previewOnly && !selected.rawName && <button type="button" className="w-full" disabled={busy} onClick={() => setEditing(true)}>Mở nội dung</button>}
      {editing && <SmartEditor layer={selected} count={count} Panel={DesignPanel}
        onCancel={() => setEditing(false)}
        onApply={(changes, warnings) => {
          onLayersChange(editContent(layers, selected, changes));
          onNotice(warnings.join(' '));
          setEditing(false);
        }} />}
      <p>{count > 1
        ? `Thay ảnh hoặc sửa nội dung sẽ cập nhật cả ${count} lớp liên kết. Mỗi lớp vẫn có khung và mặt nạ riêng.`
        : 'Bạn có thể thay ảnh mà vẫn giữ khung và mặt nạ. Tệp gốc luôn được giữ lại.'}</p>
      <div className="design-row">
        <button disabled={busy} onClick={replace}>Thay ảnh</button>
        <select aria-label="Cách đặt ảnh" value={selected.fit} onChange={e => patch({ fit: e.target.value })}>
          <option value="cover">Lấp đầy khung</option>
          <option value="contain">Vừa khung</option>
        </select>
      </div>
      <SmartFilters layer={selected} patch={patch} page={{ width: canvasWidth, height: canvasHeight }} shortSide={Math.min(canvasWidth * selected.width, canvasHeight * selected.height) / 100}>
        <FilterMaskControls layer={selected} patch={patch} tool={layerTool} setTool={setLayerTool}
          ratio={canvasWidth * selected.width / (canvasHeight * selected.height)} />
      </SmartFilters>
      <div className="design-row">
        <button aria-pressed={!!selected.flipX} onClick={() => patch({ flipX: !selected.flipX })}>Lật ngang</button>
        <button aria-pressed={!!selected.flipY} onClick={() => patch({ flipY: !selected.flipY })}>Lật dọc</button>
        <button onClick={resetFrame} title="Căn giữa và khôi phục tỉ lệ ảnh gốc">Đặt lại khung</button>
      </div>
      <div className="design-row">
        <button onClick={() => duplicate(true)}><Link2 size={14} />Tạo bản liên kết</button>
        {count > 1 && <button onClick={() => patch({ smartId: null })}><Unlink2 size={14} />Tách liên kết</button>}
      </div>
      {count === 1 && <p>Bản liên kết tự cập nhật theo ảnh này. Chọn biểu tượng nhân đôi để có bản riêng.</p>}
    </div>
  );
}

export default function DesignPanel({
  layers, onLayersChange, layerTool, setLayerTool, canvasWidth, canvasHeight, onStartDesign, onRetouchCopy,
  onMaskSubject, onMatchLayer, bgProcessing, bgProgress, savedMasks, onSavedMasksChange,
}) {
  const [layout, setLayout] = useState('grid');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [maskSource, setMaskSource] = useState(null);
  const input = useRef(null);
  const request = useRef(null);
  const sliderReset = useRef(null);
  const latest = useRef(layers);
  useEffect(() => { latest.current = layers; }, [layers]);
  // Work that was still going on when the panel closed must not change anything, since `latest` stands still from then on.
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => {
      request.current = null;
      closed.current = true;
    };
  }, []);

  const index = layers.findIndex(l => l.id === layerTool.id);
  const selected = layers[index];
  const rawPanel = useRef(null);
  useEffect(() => {
    if (selected?.rawName) rawPanel.current?.querySelector('.smart-photo > details')?.scrollIntoView({ block: 'start' });
  }, [selected?.id, selected?.rawName]);
  const adjusting = selected?.type === 'adjustment';
  const filterBrush = layerTool.mode.startsWith('filter-');
  useEffect(() => {
    if (filterBrush && (!selected?.smartFilters?.enabled || !selected.smartFilters.list.length || !selected.filterMask || selected.filterMask.disabled)) {
      setLayerTool({ ...layerTool, mode: 'move' });
    }
  }, [filterBrush, selected, layerTool, setLayerTool]);
  const select = id => setLayerTool({ ...layerTool, id, mode: 'move' });
  const update = (layer, changes, commit = true) => {
    onLayersChange(layers.map(l => l.id === layer.id ? { ...l, ...changes } : l), commit);
  };
  const patch = (changes, commit) => update(selected, changes, commit);
  const patchMask = changes => patch({ mask: { ...selected.mask, ...changes } });
  const duplicate = linked => {
    const next = duplicateLayer(layers, selected, createLayer(selected.type).id, linked);
    onLayersChange(next);
    select(next.at(-1).id);
  };
  const append = additions => {
    onLayersChange([...layers, ...additions]);
    select(additions.at(-1).id);
  };
  const reorder = direction => {
    const next = [...layers];
    next.splice(index, 1);
    next.splice(index + direction, 0, selected);
    onLayersChange(next);
  };

  function choosePhotos(replace = false) {
    request.current = { replace };
    input.current.multiple = !replace;
    input.current.click();
  }

  async function insertPhotos(event) {
    const files = Array.from(event.target.files);
    event.target.value = '';
    if (!files.length) return;
    const job = request.current;
    setBusy(true);
    setError('');
    try {
      const read = await Promise.allSettled(files.map(readPhoto));
      const cutOff = await Promise.all(files.map(file => isCutOff(file).catch(() => false))); // one that cannot be read is named anyway
      const photos = read.flatMap(({ value }) => value ?? []);
      const notes = read.flatMap(({ reason }, i) => reason ? files[i].name + ' — ' + explainError(reason, 'Không mở được ảnh. Hãy thử tệp khác.').message
        : cutOff[i] ? files[i].name + ' — ' + CUT_OFF : []);
      if (!photos.length) {
        setError(notes.join(' '));
        return;
      }
      let additions;
      if (job.replace) {
        additions = [{ ...selected, source: photos[0].source, name: photos[0].name, embeddedPsd: photos[0].embeddedPsd }];
      } else if (photos.length === 1) {
        const [size] = await prepareLayers(photos);
        const ratio = size.width * canvasHeight / (size.height * canvasWidth);
        additions = [{ ...photos[0], width: Math.min(60, 60 * ratio), height: Math.min(60, 60 / ratio), fit: 'contain' }];
      } else {
        additions = photos.map((photo, i) => ({ ...photo, ...cell(layout, i, photos.length) }));
      }
      await prepareLayers(additions);
      if (!job || request.current !== job) return;
      if (latest.current !== layers) {
        setError('Các lớp đã thay đổi. Hãy chọn lại ảnh.');
        return;
      }
      if (job.replace) {
        onLayersChange(replaceContent(layers, selected, photos[0]));
      } else {
        append(additions);
      }
      setError(notes.join(' '));
    } catch (error) {
      setError(explainError(error, 'Không mở được ảnh. Hãy thử tệp khác.').message);
    } finally {
      setBusy(false);
    }
  }

  const maskLayers = layers.filter(layer => layer !== selected && hasMask(layer));
  const maskLayer = maskLayers.find(layer => layer.id === maskSource) ?? maskLayers.at(-1);
  async function copyMask(from, invert) {
    setBusy(true);
    setError('');
    try {
      await prepareLayers([{ mask: from.mask }]); // one that was saved may not be loaded
      const mask = await maskFrom(from, selected, canvasWidth, canvasHeight, invert);
      await prepareLayers([{ mask }]);
      if (closed.current) return;
      if (latest.current !== layers) setError('Các lớp đã thay đổi. Hãy chép lại mặt nạ.');
      else patch({ mask });
    } catch (error) {
      setError(explainError(error, 'Không chép được mặt nạ. Hãy thử lại.').message);
    } finally {
      setBusy(false);
    }
  }

  async function matchSample(event) {
    const [file] = event.target.files;
    event.target.value = ''; // the same file can be chosen again
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      await onMatchLayer(selected.id, file);
    } catch (error) {
      setError(explainError(error, 'Không đọc được ảnh mẫu. Hãy thử ảnh khác.').message);
    } finally {
      setBusy(false);
    }
  }

  function slider(key, label, min, max, reset, unit = '%') {
    const change = value => key === 'feather'
      ? { mask: { ...selected.mask, feather: value } }
      : { [key]: value };
    const current = key === 'feather' ? selected.mask.feather : selected[key];
    return <SliderRow label={label} min={min} max={max} unit={unit} value={Math.round(current)}
      onChange={value => patch(change(value), false)}
      onReset={() => { sliderReset.current = change(reset); }}
      onCommit={() => {
        if (sliderReset.current) patch(sliderReset.current);
        else onLayersChange(layers);
        sliderReset.current = null;
      }} />;
  }

  return (
    <section className="design-panel space-y-3 text-xs">
      <input ref={input} type="file" accept={onStartDesign ? DOCUMENT_FILE_ACCEPT : IMAGE_FILE_ACCEPT} hidden onChange={insertPhotos} />
      <div className="flex items-center justify-between gap-2">
        <h3>{onStartDesign ? 'Ghép ảnh & thiết kế' : 'Lớp bên trong'}</h3>
        {onStartDesign && <button onClick={() => onStartDesign(1080, 1080)}>+ Trang vuông</button>}
      </div>
      <div className="design-row">
        {layouts.map(([id, label, Icon]) => (
          <button key={id} aria-pressed={layout === id} onClick={() => setLayout(id)}>
            <Icon size={15} />{label}
          </button>
        ))}
      </div>
      <button className="design-import" disabled={busy} onClick={() => choosePhotos()}>
        <ImagePlus size={17} />{busy ? 'Đang mở ảnh…' : 'Thêm ảnh vào thiết kế'}
      </button>
      <p>Chọn một ảnh để đặt lên ảnh gốc hoặc chọn nhiều ảnh để ghép theo bố cục trên.</p>
      {error && <div role="alert" className="text-amber-300">{error}</div>}
      <div className="design-row">
        {shapes.map(([type, label, Icon]) => (
          <button key={type} onClick={() => append([createLayer(type, type === 'ellipse'
            ? { width: Math.min(35, 35 * canvasHeight / canvasWidth), height: Math.min(35, 35 * canvasWidth / canvasHeight) }
            : {})])}><Icon size={15} />{label}</button>
        ))}
      </div>

      <button className="w-full" onClick={() => append([createLayer('adjustment')])}>
        <SlidersHorizontal size={16} />Chỉnh màu theo lớp
      </button>
      <details open={!layers.length}>
        <summary className="mb-2 cursor-pointer font-medium text-neutral-300">Thêm mẫu có thể sửa</summary>
        <div className="design-row">
          <button onClick={() => append(postcardLayers())}><span className="size-4 bg-[#fff5df] rounded-sm" />Bưu thiếp</button>
          <button onClick={() => append(posterLayers())}><span className="size-4 bg-[#fb663b] rounded-full" />Áp phích</button>
        </div>
      </details>
      <h3>Các lớp</h3>
      <div className="max-h-44 overflow-y-auto">
        {[...layers].reverse().map(layer => (
          <div className="design-layer" data-selected={layer.id === selected?.id} key={layer.id}>
            <button aria-pressed={layer.id === selected?.id} onClick={() => select(layer.id)}>
              {layer.clipping && <CornerDownRight size={13} className="shrink-0 text-amber-300" />}
              {layer.type === 'photo' ? <img src={layer.source} alt="" className="size-6 shrink-0 rounded object-cover" />
                : layer.type === 'adjustment' ? <SlidersHorizontal size={16} className="shrink-0 text-amber-300" />
                : layer.type === 'text' ? <Type size={16} className="shrink-0" />
                : <span className="size-4 shrink-0" style={{ background: layer.color, borderRadius: layer.type === 'ellipse' ? '50%' : 0 }} />}
              <span className="truncate">{layer.type === 'text' ? layer.text || 'Chữ' : layer.name}</span>
            </button>
            <IconButton icon={layer.visible ? Eye : EyeOff} label={layer.visible ? 'Ẩn lớp' : 'Hiện lớp'}
              onClick={() => update(layer, { visible: !layer.visible })} />
            <IconButton icon={layer.locked ? Lock : LockOpen} label={layer.locked ? 'Mở khóa lớp' : 'Khóa lớp'}
              onClick={() => update(layer, { locked: !layer.locked })} />
          </div>
        ))}
      </div>
      <p>Ảnh gốc nằm dưới cùng. Dùng các công cụ khác để sửa ảnh gốc.</p>
      <AlignLayers {...{ layers, onLayersChange, canvasWidth, canvasHeight }} />
      <LayerComps layers={layers} onLayersChange={onLayersChange} />

      {selected && (selected.locked ? <p>Mở khóa lớp này để chỉnh sửa.</p> : (
        <div key={selected.id} ref={rawPanel} className="space-y-3">
          <div className="design-row">
            <IconButton icon={ArrowUp} label="Đưa lớp lên" disabled={index === layers.length - 1} onClick={() => reorder(1)} />
            <IconButton icon={ArrowDown} label="Đưa lớp xuống" disabled={!index} onClick={() => reorder(-1)} />
            <IconButton icon={Copy} label="Nhân đôi lớp" onClick={() => duplicate(false)} />
            <IconButton icon={Trash2} label="Xóa lớp" onClick={() => {
              const next = layers.filter(l => l.id !== selected.id);
              onLayersChange(next);
              select(next[Math.max(0, index - 1)]?.id ?? null);
            }} />
          </div>
          {!selected.visible && <p>Lớp này đang ẩn. Nhấn biểu tượng mắt để hiện lại.</p>}
          {adjusting ? <>
            <AdjustmentControls layer={selected} patch={(changes, commit) => {
              const type = changes.adjustment?.type;
              if (type && type !== selected.adjustment.type && selected.name === adjustmentNames[selected.adjustment.type]) {
                patch({ ...changes, name: adjustmentNames[type] }, commit);
              } else patch(changes, commit);
            }} />
            {onMatchLayer && <>
              <label className="lut-file" aria-disabled={busy}>Lấy màu theo ảnh mẫu
                <input className="sr-only" type="file" accept={IMAGE_FILE_ACCEPT} disabled={busy} onChange={matchSample} />
              </label>
              <p>Cân phần mặt nạ đang hiện theo sáng tối và tông màu của ảnh mẫu. Muốn đổi riêng nền hoặc áo thì tạo mặt nạ trước.</p>
            </>}
            {(selected.clipping || (index > 0 && layers[index - 1].type !== 'adjustment')) &&
              <label className="flex gap-2 items-center cursor-pointer">
                <input type="checkbox" checked={!!selected.clipping}
                  onChange={e => patch({ clipping: e.target.checked })} />
                Cắt theo lớp hoặc nhóm bên dưới
              </label>}
            {slider('opacity', 'Độ mạnh', 0, 100, 100)}
          </> : selected.type === 'photo' ? (
            <SmartPhoto selected={selected} layers={layers} onLayersChange={onLayersChange} allowEdit={!!onStartDesign}
              layerTool={layerTool} setLayerTool={setLayerTool} onNotice={setError}
              patch={patch} duplicate={duplicate} replace={() => choosePhotos(true)}
              busy={busy} canvasWidth={canvasWidth} canvasHeight={canvasHeight} />
          ) : (
            <label className="flex items-center justify-between">Màu {selected.type === 'text' ? 'chữ' : 'hình'}
              <input type="color" value={selected.color} onChange={e => patch({ color: e.target.value }, false)} onBlur={() => onLayersChange(layers)} />
            </label>
          )}
          {selected.rawName && onRetouchCopy && <>
            <button className="w-full" disabled={busy} onClick={async () => {
              setBusy(true);
              try { await onRetouchCopy(); }
              catch (err) { setError(explainError(err, 'Không tạo được bản sao. Hãy thử lại.').message); }
              finally { setBusy(false); }
            }}>Tạo bản sao để làm đẹp</button>
            <p>Bản sao gộp các lớp theo kích thước đang chỉnh để dùng công cụ làm da, chỉnh mặt và cắt ảnh. Bản RAW vẫn ở trong album.</p>
          </>}
          {selected.type === 'text' && <>
            <textarea aria-label="Nội dung chữ" rows={2} value={selected.text}
              onChange={e => patch({ text: e.target.value }, false)} onBlur={() => onLayersChange(layers)} />
            <div className="design-row">
              <select aria-label="Phông chữ" value={selected.fontFamily} onChange={e => patch({ fontFamily: e.target.value })}>
                {!['Inter Variable', 'Times New Roman', 'monospace', 'cursive'].includes(selected.fontFamily) &&
                  <option value={selected.fontFamily}>{selected.fontFamily}</option>}
                <option value="Inter Variable">Hiện đại</option>
                <option value="Times New Roman">Cổ điển</option>
                <option value="monospace">Máy chữ</option>
                <option value="cursive">Chữ ký</option>
              </select>
              <button aria-label="Chữ đậm" aria-pressed={selected.bold} onClick={() => patch({ bold: !selected.bold })}><b>B</b></button>
              <button aria-label="Chữ nghiêng" aria-pressed={!!selected.italic} onClick={() => patch({ italic: !selected.italic })}><i>I</i></button>
            </div>
            {selected.missingFonts && selected.fontFamily === selected.nativeTypeOrigin?.fontFamily &&
              <p role="status" className="text-amber-300">Máy này thiếu phông {selected.missingFonts.join(', ')}. Đang xem bằng phông khác. PSD vẫn giữ tên phông gốc nếu bạn không đổi phông.</p>}
            <div className="design-row">
              {[['left', 'Trái'], ['center', 'Giữa'], ['right', 'Phải']].map(([align, label]) =>
                <button key={align} aria-pressed={selected.align === align} onClick={() => patch({ align })}>{label}</button>)}
            </div>
            {slider('fontSize', 'Cỡ chữ', 1, 35, 6)}
          </>}

          {['rect', 'ellipse'].includes(selected.type) && (!selected.nativeVector || selected.nativeVector.mask?.paths?.length > 0) && <>
            <button className="w-full" aria-pressed={layerTool.mode === 'path'}
              onClick={() => setLayerTool({ ...layerTool, mode: layerTool.mode === 'path' ? 'move' : 'path' })}>
              {layerTool.mode === 'path' ? 'Xong' : 'Sửa điểm vector'}
            </button>
            {layerTool.mode === 'path' && <p>Kéo các điểm vàng để đổi hình. Nhấn Xong khi vừa ý.</p>}
          </>}
          {!adjusting && <LayerEffects layer={selected} patch={patch} canvasWidth={canvasWidth} />}
          <h3>Mặt nạ lớp</h3>
          {adjusting && onMaskSubject && <>
            <div className="design-row">
              <button disabled={bgProcessing} onClick={() => onMaskSubject(selected.id, false)}>Chỉ chủ thể</button>
              <button disabled={bgProcessing} onClick={() => onMaskSubject(selected.id, true)}>Chỉ nền</button>
              <button aria-pressed={layerTool.mode === 'color'} onClick={() => setLayerTool({ ...layerTool, mode: layerTool.mode === 'color' ? 'move' : 'color' })}>Chỉ một màu</button>
            </div>
            {layerTool.mode === 'color' && <>
              <p>Chạm vào màu cần chỉnh trên ảnh. Đổi độ rộng rồi chạm lại nếu vùng chọn chưa vừa.</p>
              <SliderRow label="Độ rộng màu" min={5} max={100} value={layerTool.colorRange}
                onChange={colorRange => setLayerTool({ ...layerTool, colorRange })}
                onReset={() => setLayerTool({ ...layerTool, colorRange: 30 })} />
              <label className="flex gap-2 items-center cursor-pointer">
                <input type="checkbox" checked={layerTool.addColor} onChange={e => setLayerTool({ ...layerTool, addColor: e.target.checked })} />
                Cộng thêm vào vùng đang có
              </label>
            </>}
            <p role="status">{bgProcessing ? `Đang tìm chủ thể… ${bgProgress}`
              : 'AI trên máy tạo mặt nạ từ phần ảnh bên dưới. Sửa thêm bằng Tô ẩn, Tô hiện. Nếu cắt, xoay hoặc nắn ảnh sau đó, hãy tạo lại.'}</p>
          </>}
          {(selected.mask.source || selected.mask.strokes.length > 0 || selected.mask.shape !== 'none') &&
            <label className="flex gap-2 items-center cursor-pointer">
              <input type="checkbox" checked={!selected.mask.disabled}
                onChange={e => patchMask({ disabled: !e.target.checked })} />
              Áp dụng mặt nạ
            </label>}
          <div className="design-row">
            {[['move', 'Di chuyển'], ['erase', 'Tô ẩn'], ['restore', 'Tô hiện']].map(([mode, label]) =>
              <button key={mode} aria-pressed={layerTool.mode === mode} onClick={() => setLayerTool({ ...layerTool, mode })}>
                {mode === 'move' && !adjusting && <Move size={14} />}{mode === 'move' && adjusting ? 'Chọn lớp' : label}
              </button>)}
          </div>
          {filterBrush ? <p>Đang tô mặt nạ bộ lọc. Chọn Di chuyển để ngừng tô.</p> :
          ['move', 'path', 'color'].includes(layerTool.mode) ? layerTool.mode !== 'color' && <p>{adjusting
            ? 'Chọn Tô ẩn rồi quét lên vùng muốn giữ màu gốc.' : 'Kéo trên ảnh để di chuyển lớp đã chọn. Lớp tự dừng ở giữa và ở mép trang, giữ Alt để đặt tự do.'}</p> : <>
            <p>Tô trên ảnh để ẩn hoặc hiện lại từng vùng mà vẫn giữ nguyên ảnh.</p>
            <SliderRow label="Cỡ cọ mặt nạ" min={1} max={100} unit="%" value={layerTool.size}
              onChange={size => setLayerTool({ ...layerTool, size })}
              onReset={() => setLayerTool({ ...layerTool, size: 15 })} />
          </>}
          <div className="design-row">
            <select aria-label="Hình mặt nạ" value={selected.mask.shape} onChange={e => patchMask({ shape: e.target.value, invert: false })}>
              <option value="none">Không cắt</option>
              <option value="ellipse">Hình bầu dục</option>
              <option value="rect">Hình chữ nhật</option>
            </select>
            {selected.mask.shape !== 'none' && <button aria-pressed={selected.mask.invert} onClick={() => patchMask({ invert: !selected.mask.invert })}>Đảo</button>}
            <button onClick={() => patch({ mask: createLayer(selected.type).mask })}>Bỏ mặt nạ</button>
          </div>
          {slider('feather', 'Mềm viền', 0, 100, 0)}
          {maskLayer && <>
            <label className="block space-y-1">
              <span>Dùng mặt nạ của lớp khác</span>
              <select value={maskLayer.id} onChange={e => setMaskSource(e.target.value)}>
                {[...maskLayers].reverse().map(layer => <option key={layer.id} value={layer.id}>{layer.type === 'text' ? layer.text || 'Chữ' : layer.name}</option>)}
              </select>
            </label>
            <div className="design-row">
              <button disabled={busy} onClick={() => copyMask(maskLayer, false)}>Chép mặt nạ</button>
              <button disabled={busy} onClick={() => copyMask(maskLayer, true)}>Chép đảo ngược</button>
            </div>
            <p>Lớp này nhận một bản riêng, thay cho mặt nạ đang có. Sửa bên này không đổi bên kia.</p>
          </>}
          {onSavedMasksChange && <SavedMasks layer={selected} saved={savedMasks} onChange={onSavedMasksChange} onUse={copyMask} busy={busy} />}

          {adjusting ? <h3>Hòa trộn</h3> : <>
          <h3>Kích thước & hòa trộn</h3>
          {slider('width', 'Chiều rộng', 1, 200, 50)}
          {slider('height', 'Chiều cao', 1, 200, 50)}
          {slider('rotation', 'Xoay lớp', -180, 180, 0, '°')}
          {slider('opacity', 'Độ hiện của lớp', 0, 100, 100)}
          </>}
          <select aria-label="Chế độ hòa trộn" value={selected.blend} onChange={e => patch({ blend: e.target.value })}>
            {blends.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <BlendIfControls layer={selected} patch={patch} />
          {!adjusting && <button className="w-full" onClick={() => patch({ x: 50, y: 50 })}>Đưa về giữa ảnh</button>}
        </div>
      ))}
    </section>
  );
}
