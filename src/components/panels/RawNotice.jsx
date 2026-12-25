import { useState } from 'react';
import { explainError } from '../../engine/errorMessage';

/** On a RAW the tools for the photo change nothing that can be seen: says so and makes a copy they work on. */
export default function RawNotice({ onCopy, onOpenRaw }) {
  const [state, setState] = useState({ busy: false, error: '' });
  async function copy() {
    setState({ busy: true, error: '' });
    let error = '';
    try {
      await onCopy();
    } catch (failure) {
      error = explainError(failure, 'Không tạo được bản sao. Hãy thử lại.').message;
    }
    setState({ busy: false, error });
  }
  const action = 'w-full cursor-pointer rounded-lg px-3 py-2 text-xs font-medium disabled:opacity-50';
  return (
    <div role="note" className="space-y-2 rounded-lg border border-amber-400/40 bg-amber-400/8 p-3 text-xs text-slate-200">
      <p>Đây là ảnh RAW. Các công cụ ở bảng này chỉ có tác dụng trên bản sao. Ảnh RAW vẫn được giữ trong danh sách ảnh.</p>
      <button type="button" disabled={state.busy} onClick={copy} className={action + ' bg-amber-400 text-black'}>{state.busy ? 'Đang tạo bản sao…' : 'Tạo bản sao để chỉnh'}</button>
      <button type="button" disabled={state.busy} onClick={onOpenRaw} className={action + ' bg-[#292a2c] text-slate-200'}>Chỉnh RAW bằng Camera Raw</button>
      {state.error && <p role="alert" className="text-amber-300">{state.error}</p>}
    </div>
  );
}
