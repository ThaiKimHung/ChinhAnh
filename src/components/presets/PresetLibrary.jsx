import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Download, Search, Star, Upload, X } from 'lucide-react';
import { explainError } from '../../engine/errorMessage.js';
import { PRESETS } from '../../engine/imagePipeline.js';
import { matchesPresetSearch, MAX_IMPORTED_PRESETS, MAX_PRESET_FILE_BYTES, PRESET_CATEGORIES, presetCategory } from '../../engine/presetLibrary.js';
import { PresetPreviewCanvas } from './PresetPreviews.jsx';
import { usePresetPreviews } from './usePresetPreviews.js';

const EMPTY = [];
const PAGE_SIZE = 60;
const SMALL_BUTTON = 'p-1 rounded text-slate-400 hover:text-amber-300 cursor-pointer focus-visible:outline focus-visible:outline-amber-400';

// App callbacks can capture current editor state. Keep their latest versions
// without repainting a large library during every manual slider update.
export default function PresetLibrary({ onSelectPreset, onDeleteCustomPreset, library, ...props }) {
  const actions = useRef({ onSelectPreset, onDeleteCustomPreset });
  useLayoutEffect(() => { actions.current = { onSelectPreset, onDeleteCustomPreset }; }, [onSelectPreset, onDeleteCustomPreset]);
  const select = useCallback((...args) => actions.current.onSelectPreset(...args), []);
  const remove = useCallback((...args) => actions.current.onDeleteCustomPreset(...args), []);
  const { favorites, toggleFavorite, importPresets, exportPresets } = library ?? {};
  const stableLibrary = useMemo(() => ({ favorites, toggleFavorite, importPresets, exportPresets }), [favorites, toggleFavorite, importPresets, exportPresets]);
  return <PresetLibraryGrid {...props} library={stableLibrary} onSelectPreset={select} onDeleteCustomPreset={remove} />;
}

const PresetLibraryGrid = memo(function PresetLibraryGrid({ source, revision, customPresets = EMPTY, library, activePreset, onSelectPreset, onDeleteCustomPreset }) {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [category, setCategory] = useState('all');
  const [message, setMessage] = useState('');
  const [importing, setImporting] = useState(false);
  const [exportPart, setExportPart] = useState(0);
  const exportParts = Math.ceil(customPresets.length / MAX_IMPORTED_PRESETS);
  const currentPart = Math.min(exportPart, Math.max(0, exportParts - 1));
  const inputRef = useRef(null);
  const gridRef = useRef(null);
  const favorites = library?.favorites ?? EMPTY;
  const favoriteIds = useMemo(() => new Set(favorites), [favorites]);
  const allPresets = useMemo(() => [...PRESETS, ...customPresets], [customPresets]);
  const visiblePresets = useMemo(() => allPresets.filter((preset) => (
    matchesPresetSearch(preset, search) &&
    (category === 'all' || (category === 'favorites' ? favoriteIds.has(preset.id) : presetCategory(preset) === category))
  )), [allPresets, search, category, favoriteIds]);
  const pageCount = Math.ceil(visiblePresets.length / PAGE_SIZE);
  const currentPage = Math.max(0, Math.min(page, pageCount - 1));
  const pagePresets = useMemo(() => visiblePresets.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE),
    [visiblePresets, currentPage]);
  useLayoutEffect(() => {
    gridRef.current?.scrollTo(0, 0);
  }, [currentPage, category, search, importing]);
  usePresetPreviews(gridRef, source, revision, pagePresets);

  const importFile = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setImporting(true);
    try {
      if (file.size > MAX_PRESET_FILE_BYTES) throw new Error('Tệp preset tối đa 1 MB.');
      const count = library.importPresets(await file.text());
      setSearch(''); setCategory('personal'); setPage(0);
      setMessage(`Đã nhập ${count} preset cá nhân.`);
    } catch (error) { setMessage(explainError(error, 'Không thể nhập bộ preset.').message); }
    finally { setImporting(false); }
  };
  const exportFile = () => {
    try {
      const url = URL.createObjectURL(new Blob([library.exportPresets(currentPart)], { type: 'application/json' }));
      const anchor = document.createElement('a');
      anchor.href = url; anchor.download = exportParts > 1 ? `len-mau-presets-v1-phan-${currentPart + 1}.json` : 'len-mau-presets-v1.json';
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMessage(exportParts > 1 ? `Đã xuất phần ${currentPart + 1}/${exportParts} (tối đa 200 preset mỗi tệp).` : 'Đã xuất bộ preset cá nhân.');
    } catch (error) { setMessage(explainError(error, 'Không thể xuất bộ preset.').message); }
  };

  return (
    <div className="space-y-2">
      <div className="flex gap-1.5 items-center">
        <label className="relative min-w-0 flex-1">
          <Search aria-hidden="true" className="absolute left-2 top-2 w-3 h-3 text-slate-500" />
          <input aria-label="Tìm preset" placeholder="Tìm preset…" value={search} onChange={(event) => { setPage(0); setSearch(event.target.value); }} className="w-full min-w-0 pl-6 pr-2 py-1.5 rounded-lg bg-[#151618] border border-[#404144] text-[11px] text-slate-200 focus:outline-none focus:border-amber-500" />
        </label>
        <select aria-label="Nhóm preset" value={category} onChange={(event) => { setPage(0); setCategory(event.target.value); }} className="max-w-[112px] py-1.5 px-1 rounded-lg bg-[#151618] border border-[#404144] text-[11px] text-slate-300">
          {PRESET_CATEGORIES.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
        </select>
        {library?.importPresets && <button type="button" title="Nhập bộ preset JSON" aria-label="Nhập bộ preset JSON" className={SMALL_BUTTON} disabled={importing} onClick={() => inputRef.current?.click()}><Upload className="w-3.5 h-3.5" /></button>}
        {library?.exportPresets && <button type="button" title="Xuất preset cá nhân JSON" aria-label="Xuất preset cá nhân JSON" disabled={!customPresets.length} className={`${SMALL_BUTTON} disabled:opacity-30`} onClick={exportFile}><Download className="w-3.5 h-3.5" /></button>}
        <input ref={inputRef} type="file" accept=".json,application/json" aria-label="Tệp preset JSON" className="hidden" onChange={importFile} />
      </div>
      {exportParts > 1 && <label className="flex items-center gap-2 text-[10px] text-slate-400">Phần xuất JSON<select aria-label="Phần preset để xuất" value={currentPart} onChange={(event) => setExportPart(Number(event.target.value))} className="min-w-0 flex-1 bg-[#151618] rounded border border-[#404144] p-1">{Array.from({ length: exportParts }, (_, part) => <option key={part} value={part}>Phần {part + 1}: {part * MAX_IMPORTED_PRESETS + 1}–{Math.min((part + 1) * MAX_IMPORTED_PRESETS, customPresets.length)}</option>)}</select></label>}
      {message && <p role="status" className="text-[10px] text-amber-300 leading-relaxed">{message}</p>}
      {pageCount > 1 && (
        <nav aria-label="Trang preset" className="flex items-center justify-between text-[11px] text-slate-300">
          <button type="button" disabled={!currentPage} onClick={() => setPage(currentPage - 1)} className="px-2 py-1.5 disabled:opacity-40 hover:text-amber-300">‹ Trước</button>
          <span>{currentPage * PAGE_SIZE + 1}–{currentPage * PAGE_SIZE + pagePresets.length} / {visiblePresets.length}</span>
          <button type="button" disabled={currentPage + 1 >= pageCount} onClick={() => setPage(currentPage + 1)} className="px-2 py-1.5 disabled:opacity-40 hover:text-amber-300">Tiếp ›</button>
        </nav>
      )}
      <div ref={gridRef} className="grid grid-flow-col auto-cols-[42%] gap-1.5 overflow-x-auto pb-1 md:grid-flow-row md:grid-cols-2 md:max-h-[202px] md:overflow-y-auto md:pr-1" aria-label="Thư viện preset">
        {pagePresets.map(preset => (
          <PresetCard key={preset.id} preset={preset} selected={activePreset === preset.id}
            favorite={favoriteIds.has(preset.id)} toggleFavorite={library?.toggleFavorite}
            onSelectPreset={onSelectPreset} onDeleteCustomPreset={onDeleteCustomPreset} />
        ))}
        {!visiblePresets.length && <p className="col-span-2 py-3 text-center text-[11px] text-slate-500">Không tìm thấy preset.</p>}
      </div>
    </div>
  );
});

const PresetCard = memo(function PresetCard({ preset, selected, favorite, toggleFavorite, onSelectPreset, onDeleteCustomPreset }) {
  return (
    <div className={`group relative rounded-lg border overflow-hidden ${selected ? 'border-amber-500/70 bg-amber-500/15 text-amber-300' : 'border-[#343537] bg-[#212224] text-slate-300 hover:bg-[#292a2c]'}`}>
      <button type="button" title={preset.name} aria-label={preset.name} aria-pressed={selected} onClick={() => onSelectPreset(preset.id, preset.values)} className="block w-full text-left cursor-pointer focus-visible:outline focus-visible:outline-amber-400">
        <PresetPreviewCanvas id={preset.id} />
        <span id={`preset-name-${preset.id}`} className="block truncate px-1.5 py-1.5 text-[10px] leading-3 font-medium">{preset.name}</span>
      </button>
      <div className="absolute top-0.5 right-0.5 flex rounded bg-[#0b0f18]/75">
        {toggleFavorite && <button type="button" aria-label={favorite ? 'Bỏ yêu thích' : 'Yêu thích'} aria-describedby={`preset-name-${preset.id}`} aria-pressed={favorite} onClick={() => toggleFavorite(preset.id)} className={`${SMALL_BUTTON} ${favorite ? 'text-amber-300' : ''}`}><Star className="w-3 h-3" fill={favorite ? 'currentColor' : 'none'} /></button>}
        {preset.id.startsWith('custom-') && <button type="button" title="Xóa preset" aria-label="Xóa preset" aria-describedby={`preset-name-${preset.id}`} onClick={() => onDeleteCustomPreset(preset.id)} className={`${SMALL_BUTTON} hover:text-rose-400`}><X className="w-3 h-3" /></button>}
      </div>
    </div>
  );
});
