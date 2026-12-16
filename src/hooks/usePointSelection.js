import { useCallback, useEffect, useRef, useState } from 'react';
import { disposePointSelection, selectObject } from '../engine/pointSelection';

export function usePointSelection(enabled, imageId, workDataRef, imageJobs, merge) {
  const [mode, setMode] = useState('paint');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const request = useRef(null);
  const cancel = useCallback(() => {
    request.current?.abort();
    request.current = null;
    setBusy(false);
    setNotice('');
  }, []);
  const choose = useCallback(next => {
    cancel();
    setMode(next);
  }, [cancel]);

  const scope = enabled ? imageId : null;
  const [previousScope, setPreviousScope] = useState(scope);
  if (scope !== previousScope) {
    setPreviousScope(scope);
    setMode('paint');
    setBusy(false);
    setNotice('');
  }
  useEffect(() => () => {
    request.current?.abort();
    disposePointSelection();
  }, [scope]);

  async function pick(x, y) {
    const source = workDataRef.current;
    if (!source || busy || !enabled || mode !== 'point') return;
    const ticket = new AbortController();
    request.current = ticket;
    const token = imageJobs.start();
    setBusy(true);
    setNotice('');
    try {
      const result = await selectObject(source, x, y, ticket.signal);
      if (ticket.signal.aborted || !imageJobs.isCurrent(token) || source !== workDataRef.current) return;
      if (merge(result)) {
        setMode('paint');
        setNotice('Đã thêm vùng đỏ. Tô thêm hoặc bớt trước khi xóa.');
      } else {
        setNotice('Chưa tách được vật thể. Chấm gần tâm hơn hoặc dùng cọ.');
      }
    } catch {
      if (!ticket.signal.aborted && imageJobs.isCurrent(token)) {
        setNotice('Chưa chọn được vật thể. Kiểm tra kết nối, thử lại hoặc dùng cọ.');
      }
    } finally {
      if (request.current === ticket) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  return { mode, busy, notice, choose, pick, cancel };
}
