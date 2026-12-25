import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { createBlankCanvas, readImage } from '../engine/canvasUtils';
import { explainError } from '../engine/errorMessage';
import { forgetStyles, prepareLayers, renderLayers, retainLayers } from '../engine/layers';
import { useFontsLoaded } from '../hooks/useFontsLoaded';
import LayerHandles from './LayerHandles';

async function loadContent(layer) {
  let layers = [], warnings = [], url = layer.source;
  let colorInfo = layer.highDepth && { base: layer.highDepth, space: layer.highDepth.colorSpace, bits: 16 };
  if (layer.embeddedPsd) {
    const { importPsd } = await import('../engine/psdImport');
    const doc = await importPsd(layer.embeddedPsd);
    layers = doc.layers;
    colorInfo = doc.colorInfo;
    warnings = doc.warnings;
    url = URL.createObjectURL(doc.base);
  }
  try {
    const image = await readImage(url);
    const { naturalWidth: width, naturalHeight: height } = image;
    if (width * height > 24_000_000) throw new Error('Ảnh quá lớn để sửa nội dung. Vui lòng dùng ảnh dưới 24 triệu điểm ảnh.');
    const base = createBlankCanvas(width, height);
    base.getContext('2d').drawImage(image, 0, 0);
    return { base, layers, warnings, colorInfo };
  } finally {
    if (layer.embeddedPsd) URL.revokeObjectURL(url);
  }
}

function draw(base, layers, canvas) {
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(base, 0, 0);
  renderLayers(ctx, layers, { keep: true });
}

export default function SmartEditor({ layer, count, Panel, onApply, onCancel }) {
  const modal = useRef(null);
  const preview = useRef(null);
  const [base, setBase] = useState(null);
  const colorInfo = useRef();
  const [layers, setLayers] = useState([]);
  const [tool, setTool] = useState({ id: null, mode: 'move', size: 15 });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [history, setHistory] = useState([]);
  const [opened, setOpened] = useState(layers);
  const [leaving, setLeaving] = useState(false);
  const fontsLoaded = useFontsLoaded();
  const selected = layers.find(item => item.id === tool.id) ?? layers.at(-1);
  const current = tool.id === selected?.id ? tool : { ...tool, mode: 'move', id: selected?.id };

  useEffect(() => {
    const dialog = modal.current;
    dialog.showModal();
    let cancelled = false;
    loadContent(layer).then(doc => {
      if (cancelled) return;
      setBase(doc.base);
      colorInfo.current = doc.colorInfo;
      setLayers(doc.layers);
      setOpened(doc.layers);
      setHistory([doc.layers]);
      setMessage(doc.warnings.join(' '));
    }).catch(error => { if (!cancelled) setMessage(explainError(error, 'Không mở được nội dung của lớp này.').message); });
    return () => { cancelled = true; dialog.close(); forgetStyles(); };
  }, [layer]);

  useEffect(() => {
    if (base) draw(base, layers, preview.current);
  }, [base, layers, fontsLoaded]);

  function change(next, commit = true) {
    if (typeof next === 'function') next = next(layers);
    retainLayers(next);
    setLayers(next);
    if (next !== layers) setLeaving(false); // a text box that is left commits what it already showed
    if (commit) setHistory(previous => (next === previous.at(-1) ? previous : [...previous.slice(-19), next]));
  }

  // Not from the history: it lacks what is being typed or dragged, and forgets its oldest steps.
  const edited = layers !== opened;
  useEffect(() => {
    if (!edited) return;
    const ask = event => event.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [edited]);

  async function apply() {
    setBusy(true);
    try {
      const { exportPsd } = await import('../engine/psdExport');
      const composite = preview.current;
      draw(base, layers, composite);
      const { blob, highDepth, warnings } = await exportPsd({ base, composite, layers, colorInfo: colorInfo.current, returnPixels: true });
      const next = { ...layer, embeddedPsd: blob, source: composite.toDataURL() };
      await prepareLayers([next]);
      // Keep the placement and Smart Filter mask of each linked instance.
      onApply({ source: next.source, embeddedPsd: blob, smartFile: null, nativeInks: undefined, highDepth }, warnings);
    } catch (error) {
      setMessage(explainError(error, 'Không lưu được nội dung này. Hãy thử lại.').message);
      setBusy(false);
    }
  }

  return createPortal(
    <dialog ref={modal} aria-label="Nội dung Smart Object"
      className="m-auto w-[96vw] max-w-6xl h-[92dvh] max-h-none bg-[#191a1c] text-neutral-100 rounded-xl backdrop:bg-black/80"
      onCancel={e => {
        if (e.target !== e.currentTarget) return; // a file picker that was closed says so to everything around it
        e.preventDefault();
        if (busy) return;
        if (edited) setLeaving(true);
        else onCancel();
      }}
      // Chrome closes it whatever `cancel` says when Escape is pressed again and again.
      onClose={e => { if (!e.currentTarget.open) e.currentTarget.showModal(); }}>
      <div className="flex flex-col h-full">
        <div className="px-4 py-3 border-b border-neutral-700">
          <h2 className="font-semibold">Sửa nội dung ảnh</h2>
          <p className="text-neutral-300 text-xs mt-1">Thêm ảnh, chữ hoặc hình vào bên trong. Khi áp dụng, {count} lớp sẽ được cập nhật và giữ nguyên khung.</p>
          {message && <p role="status" className="text-amber-300 text-xs mt-1 max-h-16 overflow-auto">{message}</p>}
        </div>
        {base ? <div className="flex min-h-0 flex-1 flex-col md:flex-row" inert={busy}>
          <div className="flex-1 min-h-0 min-w-0 bg-[#101113] grid place-items-center p-3 [container-type:size]">
            <div className="relative checkerboard-bg" style={{
              width: 'min(100cqw, ' + (100 * base.width / base.height) + 'cqh)', aspectRatio: base.width / base.height,
            }}>
              <canvas className="block w-full" ref={preview} width={base.width} height={base.height} />
              {selected && <LayerHandles layers={layers} tool={current} setTool={setTool} onChange={change} />}
            </div>
          </div>
          <div className="editor-controls h-[39dvh] md:h-auto md:w-[320px] overflow-y-auto p-3">
            <Panel layers={layers} layerTool={current} setLayerTool={setTool} onLayersChange={change}
              canvasWidth={base.width} canvasHeight={base.height} />
          </div>
        </div> : <div className="m-auto text-sm">{!message && 'Đang mở nội dung…'}</div>}
        <div className="border-t border-neutral-700 p-3 flex flex-wrap items-center gap-3 justify-end text-sm">
          <button disabled={busy || history.length < 2} className="mr-auto disabled:opacity-40 cursor-pointer"
            onClick={() => { setLayers(history.at(-2)); setHistory(history.slice(0, -1)); setLeaving(false); }}>Hoàn tác</button>
          {leaving && <p role="status" className="text-amber-300 max-md:order-first max-md:w-full">Nội dung vừa sửa chưa được áp dụng.</p>}
          <button disabled={busy} onClick={() => { if (edited && !leaving) setLeaving(true); else onCancel(); }} className="cursor-pointer">{leaving ? 'Bỏ chỉnh sửa' : 'Hủy'}</button>
          <button disabled={busy || !base} onClick={apply} className="cursor-pointer bg-amber-400 px-3 py-2 rounded-md text-black font-semibold disabled:opacity-50">
            {busy ? 'Đang lưu…' : 'Áp dụng nội dung'}
          </button>
        </div>
      </div>
    </dialog>, document.body);
}
