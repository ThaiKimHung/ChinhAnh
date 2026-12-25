import React, { useEffect, useId, useRef, useState } from 'react';
import { PROFILE_NAMES, depthNotice } from '../engine/colorProfiles';
import PrintProof from './PrintProof';
import { printChoice } from '../engine/printColor';
import { MiB, PSD_LIMITS } from '../engine/documentLimits';
import { X, Download, Check, Copy, FolderDown, Grid, Images, FileImage, Layers } from 'lucide-react';
import { explainError } from '../engine/errorMessage';
import { ID_DPI, ID_SHEETS, generateIdSheet, idSheetLayout } from '../engine/idPhoto';
import {
  DEFAULT_EXPORT_QUALITY,
  EXPORT_QUALITY_PRESETS,
  downloadBlob,
  encodeCanvas,
  extensionForFormat,
  getTransformedSize,
  enlargedSize,
  originalExportSize,
} from '../engine/exportImage';

const FORMAT_OPTIONS = [
  { value: 'image/jpeg', label: 'JPG', description: 'Nền trắng' },
  { value: 'image/png', label: 'PNG', description: 'Giữ nền trong suốt' },
  { value: 'image/webp', label: 'WebP', description: 'Nhẹ, hỗ trợ trong suốt' },
];
/** Safari can show WebP but not write it. */
function canEncodeWebp() {
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  return canvas.toDataURL('image/webp').startsWith('data:image/webp');
}
const SHEET_FORMAT_OPTIONS = [
  { value: 'image/jpeg', label: 'JPG', description: `Phổ biến, ${ID_DPI} DPI` },
  { value: 'image/png', label: 'PNG', description: `Giữ chi tiết, ${ID_DPI} DPI` },
];
const SCALE_OPTIONS = [2, 1, 0.75, 0.5];
const MODE_OPTIONS = [
  { value: 'single', label: 'Ảnh đơn', icon: FileImage },
  { value: 'psd', label: 'PSD giữ lớp', icon: Layers },
  { value: 'id-sheet', label: 'Tờ ảnh thẻ', icon: Grid },
  { value: 'batch', label: 'Tất cả', icon: Images },
];

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDimensions(size) {
  return size ? `${size.width} × ${size.height} px` : '—';
}

function ExportOption({ selected, onSelect, disabled = false, children, className = '' }) {
  return (
    <button
      type="button"
      onClick={onSelect}
      disabled={disabled}
      aria-pressed={selected}
      className={`min-h-10 rounded-md border px-2 py-2 text-xs font-medium outline-offset-2 focus-visible:outline-2 focus-visible:outline-amber-400 enabled:cursor-pointer disabled:opacity-45 ${
        selected ? 'border-amber-400 bg-amber-400/8 text-amber-300 [&>span]:text-inherit' : 'border-[#404144] bg-[#131416] text-neutral-300 enabled:hover:border-slate-500'
      } ${className}`}
    >
      {children}
    </button>
  );
}

const CREDIT_KEY = 'lkmagic_export_credit_v1';

function savedCredit() {
  try {
    const { author, copyright } = JSON.parse(localStorage.getItem(CREDIT_KEY)) ?? {};
    return { author: String(author ?? ''), copyright: String(copyright ?? '') };
  } catch {
    return { author: '', copyright: '' };
  }
}

export default function ExportModal({
  isOpen,
  onClose,
  imageSize,
  originalSize,
  geometry,
  psdPixels,
  workingPsdPixels,
  hasRaw = false,
  sourceBits = 8,
  sourceSpace = 'srgb',
  originalCmyk = false,
  originalPrintProfile = null,
  reducedDepthTools = [],
  drawnLayers = false,
  unapplied = '',
  defaultFileName = 'LenMau-Export',
  displayCanvas,
  imageCount = 1,
  onExport,
  onExportBatch,
  onCopyToClipboard,
}) {
  const dialogRef = useRef(null);
  const titleId = useId();
  const fileNameId = useId();
  const qualityId = useId();
  const [formatOptions] = useState(() => FORMAT_OPTIONS.filter(({ value }) => value !== 'image/webp' || canEncodeWebp()));
  const [mode, setMode] = useState('single');
  const [sheetGrid, setSheetGrid] = useState('3x4');
  const [photoFormat, setPhotoFormat] = useState('image/jpeg');
  const [sheetFormat, setSheetFormat] = useState('image/jpeg');
  const [quality, setQuality] = useState(DEFAULT_EXPORT_QUALITY);
  const [scale, setScale] = useState(1);
  const [resolutionChoice, setResolutionChoice] = useState('auto');
  const [depthChoice, setDepthChoice] = useState('auto');
  const [profile, setProfile] = useState('original');
  const [printFile, setPrintFile] = useState(null);
  const [intent, setIntent] = useState('relative');
  const [proofBusy, setProofBusy] = useState(false);
  const print = printChoice({ profile, originalCmyk, originalPrintProfile, printFile });
  const { cmyk } = print;
  const bits = depthChoice === 'auto' ? sourceBits : Number(depthChoice);
  const depthNote = depthNotice(bits, sourceBits, reducedDepthTools, drawnLayers);
  const sourceLabel = originalCmyk ? 'CMYK' : typeof sourceSpace === 'string' ? PROFILE_NAMES[sourceSpace] : 'ICC nhúng';
  const [fileName, setFileName] = useState(null);
  const [archiveName, setArchiveName] = useState(null);
  const [credit, setCredit] = useState(savedCredit);
  const [estimate, setEstimate] = useState(null);
  const [operation, setOperation] = useState(null);
  const reopenRef = useRef(false);
  const [progress, setProgress] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [archive, setArchive] = useState(null);

  const exportMode = mode === 'batch' && (imageCount < 2 || !onExportBatch) ? 'single' : mode;
  const isBatch = exportMode === 'batch';
  const isSheet = exportMode === 'id-sheet';
  const isPsd = exportMode === 'psd';
  const format = isPsd ? 'psd' : isSheet ? sheetFormat : photoFormat;
  const fullSize = getTransformedSize(originalSize, geometry);
  const original = originalSize && originalExportSize(originalSize, geometry, isPsd ? psdPixels : undefined);
  const workingFits = !isPsd || !original || imageSize.width * imageSize.height <= workingPsdPixels;
  const resolution = original && (resolutionChoice !== 'working' || !workingFits) ? 'original' : 'working';
  const baseSize = resolution === 'original' ? original.size : imageSize;
  const sheetLayout = isSheet ? idSheetLayout(sheetGrid) : null;
  const enlarged = baseSize && enlargedSize(baseSize, scale, format);
  const outputDimensions = sheetLayout
    ? formatDimensions({ width: sheetLayout.sheetW, height: sheetLayout.sheetH })
    : formatDimensions(isPsd ? baseSize : enlarged);
  const estimateKey = [exportMode, sheetGrid, format, quality, scale, outputDimensions].join('/');
  const displayedEstimate = resolution === 'working' && estimate?.key === estimateKey && estimate.canvas === displayCanvas
    ? estimate.size : '';
  const selectedFileName = isBatch ? archiveName ?? 'LenMau-Photos' : fileName ?? defaultFileName;
  const outputFormat = isPsd ? 'PSD' : extensionForFormat(format).toUpperCase();
  const archiveKey = JSON.stringify([imageCount, format, quality, scale, resolution, selectedFileName, credit]);
  const preparedArchive = isBatch && archive?.key === archiveKey ? archive : null;
  const displayedFeedback = preparedArchive?.feedback ?? feedback;
  const busy = operation !== null;
  const qualityHint = quality >= 100
    ? (format === 'image/webp' ? 'WebP ở mức tối đa có thể mất nhiều thời gian hơn để xuất.' : 'Chọn mức Cao nếu bạn muốn giảm dung lượng tệp.')
    : quality < 90 ? 'Tệp nhỏ hơn, nhưng có thể thấy vết nén ở vùng nhiều chi tiết.' : '';

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!isOpen || !dialog) return;
    dialog.showModal();
    setFileName(null);
    setDepthChoice('auto');
    setProfile('original');
    setPrintFile(null);
    setIntent('relative');
    setArchiveName(null);
    setFeedback(null);
    return () => dialog.close();
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !displayCanvas || isBatch || format === 'psd' || resolution === 'original') return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      let sheet;
      try {
        if (isSheet) {
          sheet = generateIdSheet(displayCanvas, sheetGrid);
        }
        const blob = await encodeCanvas(sheet || displayCanvas, format, quality / 100, isSheet ? 1 : scale);
        if (!cancelled) setEstimate({ key: estimateKey, canvas: displayCanvas, size: formatBytes(blob.size) });
      } catch {
        if (!cancelled) setEstimate(null);
      } finally {
        if (sheet) {
          sheet.width = 0;
          sheet.height = 0;
        }
      }
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isOpen, displayCanvas, isBatch, isSheet, resolution, sheetGrid, format, quality, scale, estimateKey]);

  if (!isOpen) return null;

  const dismiss = () => {
    setArchive(null);
    dialogRef.current?.close();
    onClose();
  };

  const close = () => {
    if (!busy) dismiss();
  };

  const changeCredit = (part) => {
    const next = { ...credit, ...part };
    setCredit(next);
    try {
      localStorage.setItem(CREDIT_KEY, JSON.stringify(next));
    } catch {
      // Storage full or blocked: it still goes into the files of this visit.
    }
  };

  const handleCopy = async () => {
    if (busy || !onCopyToClipboard) return;
    setOperation('copy');
    setFeedback(null);
    try {
      const copied = await onCopyToClipboard(scale, isSheet ? sheetGrid : null, resolution);
      if (!copied) throw new Error('Không thể sao chép ảnh. Bạn có thể tải ảnh về máy.');
      setFeedback({ type: 'success', message: 'Đã sao chép ảnh PNG.' });
    } catch (error) {
      setFeedback({ type: 'error', message: explainError(error, 'Không thể sao chép ảnh. Hãy thử lại.').message });
    } finally {
      setOperation(null);
    }
  };

  const handleSubmit = (event) => {
    event.preventDefault();
    if (busy || proofBusy) return;
    if (preparedArchive) {
      downloadBlob(preparedArchive.blob, preparedArchive.name);
      dismiss();
      return;
    }
    void save();
  };

  const saveToFolder = async () => {
    setOperation('folder'); // a second picker cannot be opened
    let folder;
    try {
      folder = await window.showDirectoryPicker({ id: 'xuat-anh', mode: 'readwrite', startIn: 'pictures' });
    } catch (error) {
      if (error.name !== 'AbortError') setFeedback({ type: 'error', message: 'Không mở được thư mục này. Hãy chọn thư mục khác.' });
      setOperation(null);
      return;
    }
    void save(folder);
  };

  const save = async (folder) => {
    setArchive(null);
    setOperation(folder ? 'folder' : 'export');
    setFeedback(null);
    setProgress(isBatch ? { completed: 0, total: imageCount } : null);
    try {
      const options = {
        format,
        ...(isPsd && { bits, profile }),
        ...(isPsd && cmyk && { printProfile: print.bytes, intent }),
        quality: quality / 100,
        scale,
        resolution,
        credit,
        fileName: selectedFileName.trim() || (isBatch ? 'LenMau-Photos' : defaultFileName),
      };
      if (isBatch) {
        const result = await onExportBatch({
          ...options,
          folder,
          onProgress: (completed, total) => setProgress({ completed, total }),
        });
        const failures = result?.failed || [];
        const affected = failures.slice(0, 3).join(', ');
        const suffix = failures.length > 3 ? ` và ${failures.length - 3} ảnh khác` : '';
        const done = folder ? `Đã lưu ${result.saved} ảnh vào thư mục “${folder.name}”.` : 'ZIP đã sẵn sàng.';
        const outcome = failures.length
          ? { type: 'warning', message: `${done} Bỏ qua ảnh gặp lỗi: ${affected}${suffix}.` }
          : { type: 'success', message: done };
        if (folder) setFeedback(outcome);
        else setArchive({ key: archiveKey, blob: result.blob, name: result.name, feedback: outcome });
        return;
      } else {
        await onExport({ ...options, idSheetGrid: isSheet ? sheetGrid : null });
      }
      dismiss();
    } catch (error) {
      setFeedback({ type: 'error', message: explainError(error, 'Không thể xuất ảnh. Hãy thử lại.').message });
    } finally {
      setOperation(null);
      setProgress(null);
    }
  };

  const visibleModes = MODE_OPTIONS.filter(({ value }) => value !== 'batch' || (imageCount > 1 && onExportBatch));

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return; // a file picker that was closed says so to everything around it
        event.preventDefault();
        // Chrome closes it all the same when Escape is pressed again and again.
        reopenRef.current = busy && !event.cancelable;
        close();
      }}
      onClose={(event) => {
        if (reopenRef.current) event.currentTarget.showModal();
        reopenRef.current = false;
      }}
      className="m-auto w-[calc(100%-1.5rem)] max-w-lg max-h-[calc(100dvh-1.5rem)] overflow-hidden rounded-xl border border-[#404144] bg-[#191a1c] p-0 text-neutral-100 shadow-2xl backdrop:bg-black/75"
    >
      <form onSubmit={handleSubmit} className="flex max-h-[calc(100dvh-1.5rem-2px)] flex-col">
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[#343537] px-4 py-3 sm:px-5">
          <div>
            <h2 id={titleId} className="text-lg font-semibold">Xuất ảnh</h2>
            <p className="mt-0.5 text-xs tabular-nums text-neutral-300" aria-live="polite">
              {isBatch ? `${imageCount} ảnh ${outputFormat}` : `${outputFormat} · ${outputDimensions}${displayedEstimate ? ` · ~${displayedEstimate}` : ''}`}
            </p>
          </div>
          <button
            type="button"
            onClick={close}
            disabled={busy}
            aria-label="Đóng hộp thoại xuất ảnh"
            className="grid size-10 shrink-0 place-items-center rounded-md text-neutral-300 enabled:cursor-pointer enabled:hover:bg-[#303133] disabled:opacity-40"
          >
            <X className="size-5" />
          </button>
        </header>

        <div className="min-h-0 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5">
          <fieldset disabled={busy} className="min-w-0 space-y-4 disabled:opacity-65">
            <div role="group" aria-label="Chế độ xuất" className={`grid gap-2 ${visibleModes.length === 3 ? 'grid-cols-3' : 'grid-cols-2'}`}>
              {visibleModes.map(({ value, label, icon: Icon }) => (
                <ExportOption key={value} selected={exportMode === value} onSelect={() => { setFeedback(null); setMode(value); }} className="flex items-center justify-center gap-1.5 max-sm:flex-col">
                  <Icon className="size-4 shrink-0" />
                  <span>{value === 'batch' ? `${label} (${imageCount})` : label}</span>
                </ExportOption>
              ))}
            </div>
            {unapplied && <p className="text-xs text-amber-200">{unapplied} chưa được áp dụng nên chưa có trong ảnh xuất ra. Muốn có, hãy đóng cửa sổ này và nhấn Áp dụng trong mục Cắt &amp; Xoay.</p>}

            {isPsd && (
              <div className="space-y-2 rounded-md bg-[#28292b] p-3 text-xs leading-relaxed text-neutral-300">
                <p className="font-semibold text-neutral-100">Để chỉnh tiếp trong Photoshop hoặc Lên Màu</p>
                <label className="block">Độ sâu màu
                  <select aria-label="Độ sâu màu PSD" className="mt-1 w-full rounded border border-neutral-600 bg-neutral-900 p-2"
                    value={depthChoice} onChange={e => setDepthChoice(e.target.value)}>
                    <option value="auto">Tự động · {sourceBits} bit mỗi kênh</option>
                    <option value="16">16 bit · Giữ chuyển sắc mịn</option>
                    <option value="8">8 bit · Tệp nhỏ hơn</option>
                  </select>
                </label>
                <label className="block">Không gian màu
                  <select aria-label="Không gian màu PSD" className="mt-1 w-full rounded border border-neutral-600 bg-neutral-900 p-2"
                    value={profile} onChange={e => setProfile(e.target.value)}>
                    <option value="original">Giữ màu gốc · {sourceLabel}</option>
                    {Object.entries(PROFILE_NAMES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                    <option value="cmyk">CMYK · Xem thử và in</option>
                  </select>
                </label>
                {cmyk ?
                  <PrintProof displayCanvas={displayCanvas} profile={print.bytes} source={print.source} notice={print.notice}
                    hasEmbedded={!!originalPrintProfile} intent={intent} setIntent={setIntent} onBusy={setProofBusy}
                    onPick={(bytes, name) => { setPrintFile({ bytes, name }); setProfile('cmyk'); }}
                    onReset={() => setPrintFile(null)} /> :
                  <p>Giữ màu gốc nếu chưa chắc nên chọn gì. Chọn sRGB để chia sẻ trên web hoặc CMYK để xem thử màu in.</p>}
                {depthNote && <p>{depthNote}</p>}
                {hasRaw && <p className="text-amber-200">PSD nhúng tệp RAW nguyên gốc, kể cả khi chọn Bản đang chỉnh. Tệp có thể chứa vị trí chụp và thông tin máy ảnh. Để tránh, hãy xuất JPG/PNG hoặc dùng “Tạo bản sao để làm đẹp” trước.</p>}
                <div>
                  <p>Chỉnh tiếp được: chữ, vector, hiệu ứng, lớp chỉnh màu, bộ lọc thông minh được hỗ trợ.</p>
                  <p>Có thể khác: phông chữ, hiệu ứng trong Photoshop{bits === 16 && !depthNote && ', phần 8 bit'}. Làm đẹp, chỉnh màu trực tiếp gộp vào nền; khung, logo, chữ lặp thành một lớp ảnh.</p>
                  <p>Lên Màu chỉ mở lại PSD đến {PSD_LIMITS.bytes / MiB} MiB. Giữ bản gốc.</p>
                </div>
                <p className="text-amber-200">PSD có thể chứa ảnh gốc, lớp ẩn và phần bị che. Chọn Ảnh đơn nếu chỉ muốn chia sẻ phần đang thấy.</p>
              </div>
            )}
            {isSheet && (
              <div>
                <p className="mb-1.5 text-xs font-medium text-neutral-300">Bố cục tờ in 4 × 6 inch (khoảng 10 × 15 cm)</p>
                <div role="group" aria-label="Bố cục tờ in" className="grid grid-cols-2 gap-2">
                  {Object.entries(ID_SHEETS).map(([id, spec]) => (
                    <ExportOption key={id} selected={sheetGrid === id} onSelect={() => setSheetGrid(id)}>{spec.label}</ExportOption>
                  ))}
                </div>
              </div>
            )}

            <div>
              <label htmlFor={fileNameId} className="mb-1.5 block text-xs font-medium text-neutral-300">
                {isBatch ? 'Tên tệp ZIP' : 'Tên tệp ảnh'}
              </label>
              <input
                id={fileNameId}
                type="text"
                value={selectedFileName}
                onChange={(event) => (isBatch ? setArchiveName : setFileName)(event.target.value)}
                className="min-h-10 w-full rounded-md border border-[#404144] bg-[#131416] px-3 py-2 text-base focus:border-amber-500 focus:outline-none sm:text-sm"
              />
            </div>

            <details className="text-xs text-neutral-300">
              <summary className="cursor-pointer font-medium">
                Tác giả và bản quyền{(credit.author || credit.copyright).trim() && <span className="font-normal text-neutral-400"> · {(credit.author || credit.copyright).trim()}</span>}
              </summary>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                {[['author', 'Tác giả', 'Tên của bạn'], ['copyright', 'Bản quyền', '© Tên của bạn']].map(([key, label, placeholder]) => (
                  <label key={key} className="block">
                    {label}
                    <input
                      type="text"
                      maxLength={200}
                      placeholder={placeholder}
                      value={credit[key]}
                      onChange={(event) => changeCredit({ [key]: event.target.value })}
                      className="mt-1 min-h-10 w-full rounded-md border border-[#404144] bg-[#131416] px-3 py-2 text-base focus:border-amber-500 focus:outline-none sm:text-sm"
                    />
                  </label>
                ))}
              </div>
              <p className="mt-1.5 text-neutral-400">Ghi vào tệp tải về, ai mở tệp cũng đọc được. Để trống nếu không muốn ghi. Máy này nhớ cho lần sau.</p>
            </details>

            {original && (
              <div>
                <p className="mb-1.5 text-xs font-medium text-neutral-300">Nguồn ảnh xuất</p>
                <div role="group" aria-label="Nguồn ảnh xuất" className="grid grid-cols-2 gap-2">
                  <ExportOption selected={resolution === 'working'} disabled={!workingFits} onSelect={() => setResolutionChoice('working')} className="text-left">
                    <span className="block">Bản đang chỉnh</span>
                    <span className="mt-0.5 block text-neutral-400">{isBatch ? 'Theo từng ảnh' : formatDimensions(imageSize)}{!workingFits && ' · quá lớn cho PSD'}</span>
                  </ExportOption>
                  <ExportOption selected={resolution === 'original'} onSelect={() => setResolutionChoice('original')} className="text-left">
                    <span className="block">Từ ảnh gốc</span>
                    <span className="mt-0.5 block text-neutral-400">{isBatch ? 'Theo từng ảnh' : formatDimensions(original.size)}</span>
                  </ExportOption>
                </div>
                {!isBatch && (originalSize.width !== fullSize.width || originalSize.height !== fullSize.height) && <p className="mt-1.5 text-xs text-neutral-400">Trước khi cắt hoặc xoay · {formatDimensions(originalSize)}</p>}
                {!isBatch && original.source !== originalSize && (
                  <p className="mt-1 text-xs text-amber-200">
                    Ảnh gốc {formatDimensions(fullSize)} vượt giới hạn {isPsd ? 'của PSD nhiều lớp' : 'bộ nhớ'} nên được thu nhỏ vừa đủ.{isPsd && ' Ảnh đơn (JPG hoặc PNG) có thể giữ cỡ lớn hơn.'}
                  </p>
                )}
                {resolution === 'original' && (
                  <p className="mt-1 text-xs text-neutral-400">Nét cọ và mặt nạ sẽ co giãn theo kích thước ảnh gốc.</p>
                )}
              </div>
            )}

            {!isSheet && !isPsd && (
              <div>
                <p className="mb-1.5 text-xs font-medium text-neutral-300">Tỷ lệ kích thước{isBatch ? ' mỗi ảnh' : ''}</p>
                <div role="group" aria-label="Tỷ lệ kích thước" className="grid grid-cols-4 gap-2">
                  {SCALE_OPTIONS.map((option) => (
                    <ExportOption key={option} selected={scale === option} onSelect={() => setScale(option)}>{option * 100}%</ExportOption>
                  ))}
                </div>
                {isBatch ? scale > 1 && <p className="mt-1.5 text-xs text-neutral-400">Ảnh lớn được phóng đến mức bộ nhớ cho phép, có thể chưa tới {scale * 100}%.</p>
                  : enlarged && enlarged.width < Math.round(baseSize.width * scale) && (
                    <p className="mt-1.5 text-xs text-amber-200">Cỡ {scale * 100}% vượt giới hạn bộ nhớ nên ảnh được phóng vừa đủ, còn {formatDimensions(enlarged)}.</p>
                  )}
              </div>
            )}

            {!isPsd && <div>
              <p className="mb-1.5 text-xs font-medium text-neutral-300">Định dạng</p>
              <div role="group" aria-label="Định dạng ảnh" className={`grid gap-2 ${isSheet || formatOptions.length === 2 ? 'grid-cols-2' : 'grid-cols-3'}`}>
                {(isSheet ? SHEET_FORMAT_OPTIONS : formatOptions).map(({ value, label, description }) => (
                  <ExportOption key={value} selected={format === value} onSelect={() => (isSheet ? setSheetFormat : setPhotoFormat)(value)} className="text-left">
                    <span className="block font-semibold">{label}</span>
                    <span className="mt-0.5 block text-xs leading-snug text-neutral-400">{description}</span>
                  </ExportOption>
                ))}
              </div>
            </div>}

            {!isPsd && format !== 'image/png' && (
              <div>
                <div className="mb-1.5 flex justify-between text-xs">
                  <label htmlFor={qualityId} className="font-medium text-neutral-300">Chất lượng nén</label>
                  <span className="font-medium tabular-nums text-amber-400">{quality}%</span>
                </div>
                <div role="group" aria-label="Mức chất lượng" className="mb-2 grid grid-cols-3 gap-2">
                  {EXPORT_QUALITY_PRESETS.map(({ value, label, description }) => (
                    <ExportOption key={value} selected={quality === value} onSelect={() => setQuality(value)} className="text-left">
                      <span className="block font-semibold">{label}</span>
                      <span className="mt-0.5 block text-xs leading-snug text-neutral-400">{description}</span>
                    </ExportOption>
                  ))}
                </div>
                <input
                  id={qualityId}
                  type="range"
                  min={40}
                  max={100}
                  value={quality}
                  onChange={(event) => setQuality(Number(event.target.value))}
                  className="block h-6 w-full cursor-pointer accent-amber-400"
                />
                {qualityHint && <p className="mt-1 text-xs text-neutral-400">{qualityHint}</p>}
              </div>
            )}
          </fieldset>
        </div>

        <footer className="shrink-0 space-y-2 border-t border-[#343537] bg-[#191a1c] px-4 py-3 sm:px-5">
          {progress && (
            <div className="text-xs text-neutral-300" role="status">
              <span>{progress.completed === progress.total && operation === 'export' ? 'Đang đóng gói ZIP…' : `Đã xử lý ${progress.completed}/${progress.total} ảnh`}</span>
              <progress aria-label="Tiến độ xử lý ảnh" value={progress.completed} max={progress.total} className="mt-1 block h-2 w-full accent-amber-400" />
            </div>
          )}
          {displayedFeedback && (
            <p
              role={displayedFeedback.type === 'error' ? 'alert' : 'status'}
              className={`break-words text-xs ${displayedFeedback.type === 'error' ? 'text-rose-300' : displayedFeedback.type === 'warning' ? 'text-amber-300' : 'text-emerald-300'}`}
            >
              {displayedFeedback.message}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2 max-sm:[&>button]:justify-center max-sm:[&>button]:flex-1">
            {!isBatch && !isPsd && onCopyToClipboard && (
              <button
                type="button"
                onClick={handleCopy}
                title="Sao chép ảnh dưới dạng PNG"
                disabled={busy}
                className="mr-auto flex min-h-10 items-center gap-1.5 rounded-md border border-[#404144] bg-[#252628] px-2.5 py-2 text-xs font-medium text-neutral-200 enabled:cursor-pointer enabled:hover:bg-[#303133] disabled:opacity-65"
              >
                {feedback?.type === 'success' ? <Check className="size-3.5 text-emerald-400" /> : <Copy className="size-3.5 text-amber-400" />}
                {operation === 'copy' ? 'Đang sao chép…' : 'Sao chép ảnh'}
              </button>
            )}
            {isBatch && 'showDirectoryPicker' in window && (
              <button
                type="button"
                onClick={saveToFolder}
                disabled={busy}
                className="mr-auto flex min-h-10 items-center gap-1.5 rounded-md border border-[#404144] bg-[#252628] px-2.5 py-2 text-xs font-medium text-neutral-200 enabled:cursor-pointer enabled:hover:bg-[#303133] disabled:opacity-65"
              >
                <FolderDown className="size-3.5 text-amber-400" />
                {operation === 'folder' ? 'Đang lưu…' : 'Lưu vào thư mục…'}
              </button>
            )}
            <button type="button" onClick={close} disabled={busy} className="hidden min-h-10 rounded-md sm:block px-2.5 py-2 text-xs font-medium text-neutral-300 enabled:cursor-pointer enabled:hover:bg-[#303133] disabled:opacity-65">
              Hủy
            </button>
            <button type="submit" disabled={busy || proofBusy} className="flex min-h-10 items-center gap-1.5 rounded-md bg-amber-400 px-3 py-2 text-sm font-semibold text-[#161616] enabled:cursor-pointer enabled:hover:bg-amber-300 disabled:opacity-65 sm:px-4">
              <Download className="size-3.5" />
              {operation === 'export' ? 'Đang xuất…' : preparedArchive ? 'Tải ZIP' : isBatch ? 'Tạo ZIP' : isPsd ? 'Tải PSD về' : 'Tải ảnh về'}
            </button>
          </div>
        </footer>
      </form>
    </dialog>
  );
}
