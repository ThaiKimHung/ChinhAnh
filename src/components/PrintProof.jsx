import { useEffect, useMemo, useRef, useState } from 'react';
import { createPrintTransform, engineError, profileReadError, proofPending, unprintable } from '../engine/printColor';

export default function PrintProof({ displayCanvas, profile, intent, setIntent, source, notice, hasEmbedded, onPick, onReset, onBusy }) {
  const screen = useRef(null);
  const proof = useRef(null);
  const [paper, setPaper] = useState(true);
  const [warn, setWarn] = useState(false);
  const [share, setShare] = useState(0); // of the picture that cannot be printed as it is
  const [error, setError] = useState('');
  const marking = warn && !!profile; // without a profile nothing is known about the inks
  const task = useMemo(() => ({ displayCanvas, profile, intent, paper, marking }), [displayCanvas, profile, intent, paper, marking]);
  const [completed, setCompleted] = useState(null);
  const loading = proofPending(displayCanvas, completed, task);
  const [reading, setReading] = useState(false);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; onBusy(false); };
  }, [onBusy]);

  useEffect(() => {
    // A cancelled run never reports back, so release the export button here.
    if (!displayCanvas?.width || !displayCanvas.height) return onBusy(false);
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
    createPrintTransform(profile, { intent, paper }).then(async transform => {
      try {
        if (cancelled) return;
        const image = ctx.getImageData(0, 0, a.width, a.height);
        let marks;
        if (marking) {
          const relative = await createPrintTransform(profile, { intent: 'relative' });
          try {
            marks = unprintable(image.data, relative);
          } finally {
            relative.close();
          }
          if (cancelled) return;
        }
        image.data.set(transform.proof(image.data));
        if (marks) {
          let count = 0;
          marks.forEach((mark, p) => { if (mark) { image.data.set([255, 0, 200, 255], p * 4); count++; } });
          setShare(count / marks.length);
        }
        b.getContext('2d').putImageData(image, 0, 0);
        setError('');
      } finally {
        transform.close();
      }
    }).catch(e => {
      if (!cancelled) setError(e.message === engineError ? engineError : 'Không thể mô phỏng với hồ sơ này. Hãy thử hồ sơ CMYK khác.');
    }).finally(() => {
      if (!cancelled) { setCompleted(task); onBusy(false); }
    });
    return () => { cancelled = true; };
  }, [displayCanvas, profile, intent, paper, marking, onBusy, task]);

  async function readProfile(event) {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    setReading(true);
    onBusy(true);
    try {
      if (file.size > 32 * 1024 * 1024) throw new Error();
      const bytes = new Uint8Array(await file.arrayBuffer());
      // Also rejects a profile LittleCMS cannot build a conversion from.
      (await createPrintTransform(bytes, { both: true })).close();
      if (alive.current) onPick(bytes, file.name);
    } catch (e) {
      if (alive.current) setError(profileReadError(e));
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
          <figcaption className="mt-1">{title}{ref === proof && !profile && ' · ước lượng'}</figcaption>
        </figure>)}
    </div>
    <p role="status" className="break-words">{notice}</p>
    <p>Hồ sơ ICC của nhà in mô tả giấy và mực họ dùng; hồ sơ nhúng là hồ sơ đi kèm ảnh.</p>
    <div className="flex flex-wrap items-center gap-2">
      <label className="cursor-pointer rounded border border-neutral-500 px-2 py-1.5 focus-within:outline">
        {reading ? 'Đang đọc…' : profile ? 'Đổi hồ sơ ICC' : 'Chọn hồ sơ ICC'}
        <input className="sr-only" type="file" aria-label="Hồ sơ ICC của nhà in" accept=".icc,.icm" disabled={reading || loading} onChange={readProfile} />
      </label>
      {source === 'chosen' && <button className="underline" type="button" onClick={onReset}>
        {hasEmbedded ? 'Dùng lại hồ sơ nhúng' : 'Bỏ hồ sơ đã chọn'}
      </button>}
    </div>
    {error && <p role="alert" className="text-rose-300">{error}</p>}
    <label className="flex items-center gap-2">
      <input type="checkbox" checked={paper} disabled={reading} className="accent-amber-400" onChange={e => setPaper(e.target.checked)} />
      Mô phỏng màu giấy
    </label>
    <p>Màu giấy chỉ đổi bản xem thử, không đổi tệp xuất. Hãy in mẫu trước khi in số lượng lớn.</p>
    {profile && <label className="flex items-center gap-2">
      <input type="checkbox" checked={warn} disabled={reading} className="accent-amber-400" onChange={e => setWarn(e.target.checked)} />
      Tô hồng vùng màu mực in không tái tạo được
    </label>}
    {marking && !loading && !error && <p role="status">{share
      ? `${share < 0.01 ? 'Dưới 1' : 'Khoảng ' + Math.round(share * 100)}% ảnh có màu sẽ khác rõ khi in. Giảm độ đậm màu ở vùng đó nếu cần giữ chi tiết.`
      : 'Hồ sơ này in được mọi màu trong ảnh.'}</p>}
    {profile && <label className="block">Cách chuyển màu
      <select aria-label="Cách chuyển màu" className="mt-1 w-full rounded border border-neutral-600 bg-neutral-900 p-2"
        value={intent} disabled={reading} onChange={e => setIntent(e.target.value)}>
        <option value="relative">Ưu tiên màu gốc · Tương đối</option>
        <option value="perceptual">Ưu tiên chuyển sắc · Cảm nhận</option>
      </select>
    </label>}
  </section>;
}
