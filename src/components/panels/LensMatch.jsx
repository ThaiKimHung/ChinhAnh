import { useEffect, useId, useRef, useState } from 'react';
import { explainError } from '../../engine/errorMessage';
import { lensNames, lensOfShot, lensStrength, readShot } from '../../engine/lensMatch';

/** Sets the lens slider from the measurements of the lens that the photo names, or that is chosen here. */
export default function LensMatch({ file, shot: known, reshaped, onStrength }) {
  const [names, setNames] = useState(null);
  const [name, setName] = useState('');
  const [focal, setFocal] = useState('');
  const [message, setMessage] = useState('');
  const shot = useRef({}), open = useRef(true), list = useId();
  useEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);

  async function start() {
    setMessage('Đang đọc thông tin ảnh…');
    try {
      const [all, info] = await Promise.all([lensNames(), known ?? (file ? readShot(file) : {})]);
      const found = await lensOfShot(info);
      if (!open.current) return;
      shot.current = info;
      setNames(all);
      setName(found ?? '');
      setFocal(info.focal ? String(Math.round(info.focal * 10) / 10) : '');
      setMessage(found ? info.focal ? 'Đã nhận ra ống kính. Nhấn Tính mức sửa.'
        // As in every file that this app has saved.
        : 'Đã nhận ra ống kính, nhưng ảnh không ghi tiêu cự nên có thể đã được chỉnh. Nếu ảnh chưa cắt và chưa sửa méo, nhập tiêu cự (mm) rồi nhấn Tính mức sửa.'
        : info.lens ? `Chưa có số đo cho ống kính “${info.lens}”. Bạn có thể chọn ống kính gần giống.`
          : 'Ảnh không ghi tên ống kính. Hãy chọn trong danh sách.');
    } catch (error) {
      if (open.current) setMessage(explainError(error, 'Không mở được danh sách ống kính. Hãy thử lại.').message);
    }
  }

  async function use() {
    const strength = await lensStrength(name, Number(focal.replace(',', '.')), shot.current);
    if (!open.current) return;
    if (strength === null) setMessage('Không có số đo cho ống kính, tiêu cự và cỡ cảm biến này. Hãy kiểm tra lại hoặc kéo thanh Méo ống kính.');
    else {
      onStrength(strength);
      setMessage(strength ? 'Đã đặt thanh Méo ống kính. Xem ảnh rồi nhấn Áp dụng phối cảnh.' : 'Ống kính này gần như không méo ở tiêu cự này, không cần sửa.');
    }
  }

  const field = 'min-w-0 rounded-lg bg-[#212224] border border-[#343537] px-2 py-2 text-xs text-slate-200';
  const action = 'w-full py-2 rounded-lg bg-[#292a2c] hover:bg-[#404144] disabled:opacity-40 text-xs font-medium text-slate-200 cursor-pointer';
  return (
    <div className="space-y-2">
      {!names ? <button type="button" className={action} disabled={reshaped} onClick={start}>Sửa méo theo ống kính</button> : <>
        <div className="flex gap-2">
          <input aria-label="Ống kính" placeholder="Tên ống kính" list={list} className={field + ' flex-1'} value={name} onChange={e => setName(e.target.value)} />
          <input aria-label="Tiêu cự (mm)" placeholder="mm" inputMode="decimal" className={field + ' w-16'} value={focal} onChange={e => setFocal(e.target.value)} />
        </div>
        <datalist id={list}>{names.map(item => <option key={item} value={item} />)}</datalist>
        <button type="button" className={action} disabled={reshaped || !names.includes(name) || !focal} onClick={use}>Tính mức sửa</button>
      </>}
      {reshaped
        ? <p className="text-[11px] text-amber-200">Ảnh đã được cắt hoặc nắn nên không còn khớp số đo của ống kính. Hãy sửa méo trước khi cắt hoặc nắn.</p>
        : message && <p role="status" className="text-[11px] text-slate-300">{message}</p>}
      {names && <p className="text-[11px] text-slate-500">Nhiều máy ảnh và điện thoại đã tự sửa méo trong ảnh JPG. Nếu đường thẳng trong ảnh vốn đã thẳng thì đừng áp dụng. Số đo của <a className="underline" href="https://lensfun.github.io" target="_blank" rel="noreferrer">Lensfun</a>, CC BY-SA 3.0.</p>}
    </div>
  );
}
