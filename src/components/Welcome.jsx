import { useState } from 'react';
import { ChevronsLeftRight, FolderOpen, LockKeyhole, ArrowUpRight, PanelsTopLeft } from 'lucide-react';
import portrait from '../assets/studio-portrait-sample.jpg';
import { MiB, PSD_LIMITS, RAW_LIMITS } from '../engine/documentLimits';
import './welcome.css';

const limitText = ({ bytes, pixels, side }) =>
  `tối đa ${bytes / MiB} MiB, ${pixels / 1e6} triệu điểm ảnh, ${side.toLocaleString('vi-VN')} px mỗi cạnh`;

export default function Welcome({ dragOver, onOpenFile, onLoadSample, onStartDesign }) {
  const [split, setSplit] = useState(38);
  return (
    <section className="welcome">
      <div className="welcome-copy">
        <h1>Mở ảnh để <br />bắt đầu</h1>
        <p className="mt-5 text-base leading-relaxed text-neutral-300">
          <span className="md:hidden">Chọn một hoặc nhiều ảnh từ máy.</span>
          <span className="hidden md:inline">Kéo thả ảnh hoặc cả thư mục ảnh vào đây, hoặc dán ảnh đã sao chép.</span>
        </p>
        <button type="button" onClick={onOpenFile} className="mt-7 inline-flex items-center justify-center gap-3 rounded-lg bg-amber-400 px-6 py-3.5 text-[15px] font-semibold text-neutral-950 hover:bg-amber-300 cursor-pointer max-md:w-full">
          <FolderOpen size={20} /> Chọn ảnh từ máy
        </button>
        <p className="mt-4 text-xs text-neutral-400">JPG, PNG, WebP, HEIC, HEIF, RAW máy ảnh, PSD và PSB nhiều lớp</p>
        <details className="mt-2 text-xs text-neutral-400">
          <summary className="cursor-pointer text-neutral-300 hover:text-neutral-100">Giới hạn tệp</summary>
          <ul className="mt-2 space-y-1">
            <li>PSD, PSB: {limitText(PSD_LIMITS)}, {PSD_LIMITS.layers} lớp. Khi lưu luôn là PSD.</li>
            <li>RAW: {limitText(RAW_LIMITS)}. Mở RAW cần trang HTTPS hoặc localhost.</li>
          </ul>
        </details>
        <details className="mt-6 text-sm">
          <summary className="flex gap-2 items-center max-md:justify-center cursor-pointer text-amber-300 hover:text-amber-200">
            <PanelsTopLeft size={17} /> Tạo thiết kế hoặc ghép ảnh
          </summary>
          <div className="mt-3 flex gap-2">
            {[[1080, 1080, 'Vuông'], [1080, 1350, 'Bài đăng'], [900, 1600, 'Tin dọc']].map(([w, h, label]) =>
              <button key={h} type="button" className="flex-1 rounded-md bg-neutral-800 p-2 text-xs hover:bg-neutral-700 cursor-pointer"
                onClick={() => onStartDesign(w, h)}>
                {label}<span className="block text-neutral-400 mt-1">{w} × {h}</span>
              </button>)}
          </div>
        </details>
        <p className="mt-10 flex items-center gap-2 text-[13px] text-neutral-400 max-md:hidden">
          <LockKeyhole size={15} /> Ảnh được xử lý ngay trên thiết bị của bạn.
        </p>
      </div>
      <figure className="welcome-sample">
        <div className="relative overflow-hidden rounded-sm" style={{ '--split': split + '%' }}>
          <img src={portrait} alt="Chân dung mẫu" className="block w-full" draggable="false" />
          <img src={portrait} alt="" className="absolute inset-0 w-full grayscale" style={{ clipPath: 'inset(0 calc(100% - var(--split)) 0 0)' }} draggable="false" />
          <div className="absolute inset-y-0 left-(--split) w-0.5 -translate-x-1/2 bg-white flex items-center justify-center">
            <span className="shrink-0 rounded-full bg-white p-1.5 text-neutral-900 shadow-md"><ChevronsLeftRight size={20} /></span>
          </div>
          <input type="range" min="0" max="100" value={split} onChange={e => setSplit(Number(e.target.value))}
            aria-label="So sánh ảnh đen trắng và ảnh màu" className="absolute inset-0 w-full h-full opacity-0 cursor-ew-resize" />
        </div>
        <figcaption className="mt-3 flex items-center justify-between text-[13px]">
          <span className="text-neutral-400">Kéo để so sánh</span>
          <button type="button" className="flex items-center gap-1 py-2 font-medium hover:text-amber-400 cursor-pointer" onClick={onLoadSample}>
            Dùng ảnh mẫu <ArrowUpRight size={16} />
          </button>
        </figcaption>
      </figure>
      {dragOver && <div className="absolute inset-3 pointer-events-none grid place-items-center border-2 border-dashed border-amber-400 bg-neutral-900/95 text-xl text-amber-400">Thả ảnh vào đây</div>}
    </section>
  );
}
