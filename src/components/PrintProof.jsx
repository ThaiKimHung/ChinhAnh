import { useEffect, useMemo, useRef, useState } from 'react';
import { createPrintTransform, isCmykProfile } from '../engine/printColor';

export default function PrintProof({ displayCanvas, profile, intent, setIntent, fileName, onPick, onReset, onBusy }) {
  const screen = useRef(null);
  const proof = useRef(null);
  const [paper, setPaper] = useState(true);
  const [error, setError] = useState('');
  const task = useMemo(() => ({ displayCanvas, profile, intent, paper }), [displayCanvas, profile, intent, paper]);
  const [completed, setCompleted] = useState(null);
  const loading = completed !== task;
  const [reading, setReading] = useState(false);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; onBusy(false); };
  }, [onBusy]);

  useEffect(() => {
    if (!displayCanvas?.width || !displayCanvas.height) return;
    let cancelled = false;
    const a = screen.current, b = proof.current;
    const scale = Math.min(1, 480 / Math.max(displayCanvas.width, displayCanvas.height));
    a.width = b.width = Math.max(1, Math.round(displayCanvas.width * scale));
    a.height = b.height = Math.max(1, Math.round(displayCanvas.height * scale));
    const ctx = a.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, a.width, a.height);
    ctx.drawImage(displayCanvas, 0, 0, a.width, a.height);
    onBusy(true);
    createPrintTransform(profile, { intent, paper }).then(transform => {
      try {
        if (cancelled) return;
        const image = ctx.getImageData(0, 0, a.width, a.height);
        image.data.set(transform.proof(image.data));
        b.getContext('2d').putImageData(image, 0, 0);
        setError('');
      } finally {
        transform.close();
      }
    }).catch(() => {
      if (!cancelled) setError('Không thể mô phỏng với hồ sơ này. Hãy thử hồ sơ CMYK khác.');
    }).finally(() => {
      if (!cancelled) { setCompleted(task); onBusy(false); }
    });
    return () => { cancelled = true; };
  }, [displayCanvas, profile, intent, paper, onBusy, task]);

  async function readProfile(event) {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    setReading(true);
    onBusy(true);
    try {
      if (file.size > 32 * 1024 * 1024) throw new Error();
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!isCmykProfile(bytes)) throw new Error();
      if (alive.current) onPick(bytes, file.name);
    } catch {
      if (alive.current) setError('Hãy chọn hồ sơ CMYK .icc hoặc .icm tối đa 32 MiB. Lựa chọn trước vẫn được giữ.');
    } finally {
      if (alive.current) { setReading(false); onBusy(false); }
    }
  }

  return <section aria-label="Xem thử màu in" className="space-y-2 border-y border-neutral-600 py-3">
    <div className="grid grid-cols-2 gap-2 text-center">
      {[[screen, 'Màu màn hình'], [proof, 'Mô phỏng bản in']].map(([ref, title]) =>
        <figure key={title}>
          <div className="relative flex h-32 items-center justify-center overflow-hidden rounded bg-neutral-950">
            <canvas ref={ref} aria-label={title} className="h-full w-full object-contain" />
            {ref === proof && loading && <span className="absolute">Đang mô phỏng…</span>}
          </div>
          <figcaption className="mt-1">{title}</figcaption>
        </figure>)}
    </div>
    <p className="break-words">{profile ? fileName || 'Dùng hồ sơ CMYK nhúng trong ảnh.' :
      'Màu in ước tính. Thêm hồ sơ ICC của nhà in để mô phỏng đúng loại giấy và mực hơn.'}</p>
    <div className="flex flex-wrap items-center gap-2">
      <label className="cursor-pointer rounded border border-neutral-500 px-2 py-1.5 focus-within:outline">
        {reading ? 'Đang đọc…' : profile ? 'Đổi hồ sơ ICC' : 'Chọn hồ sơ ICC'}
        <input className="sr-only" type="file" aria-label="Hồ sơ ICC của nhà in" accept=".icc,.icm" disabled={reading || loading} onChange={readProfile} />
      </label>
      {fileName && <button className="underline" type="button" onClick={onReset}>Bỏ hồ sơ đã chọn</button>}
    </div>
    {error && <p role="alert" className="text-rose-300">{error}</p>}
    <label className="flex items-center gap-2">
      <input type="checkbox" checked={paper} disabled={reading} className="accent-amber-400" onChange={e => setPaper(e.target.checked)} />
      Mô phỏng màu giấy
    </label>
    {profile && <label className="block">Cách chuyển màu
      <select aria-label="Cách chuyển màu" className="mt-1 w-full rounded border border-neutral-600 bg-neutral-900 p-2"
        value={intent} disabled={reading} onChange={e => setIntent(e.target.value)}>
        <option value="relative">Ưu tiên màu gốc · Tương đối</option>
        <option value="perceptual">Ưu tiên chuyển sắc · Cảm nhận</option>
      </select>
    </label>}
    <p>Màu giấy chỉ dùng để xem thử. Hãy kiểm tra bản in mẫu trước khi in số lượng lớn.</p>
  </section>;
}
