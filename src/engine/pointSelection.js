import { pointSelectionInput, validatePointImage } from './pointSelectionPixels.js';

const abortError = () => new DOMException('Đã hủy chọn vật thể.', 'AbortError');

/** A dedicated worker keeps synchronous WASM inference away from pointer events. */
export function createPointSelectionClient({
  createWorker = () => new Worker(new URL('./pointSelection.worker.js', import.meta.url), { type: 'module' }),
  timeoutMs = 60_000,
  idleMs = 60_000,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  let worker = null, pending = null, nextId = 0, idleTimer;
  const stopWorker = () => {
    clearTimer(idleTimer);
    idleTimer = undefined;
    if (worker) {
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      worker.terminate();
      worker = null;
    }
  };
  const settle = (error, mask, stop = false) => {
    const job = pending;
    pending = null;
    if (job) {
      clearTimer(job.timer);
      job.signal?.removeEventListener('abort', job.onAbort);
    }
    if (stop) stopWorker();
    else if (worker) idleTimer = setTimer(stopWorker, idleMs);
    if (job) {
      if (error) job.reject(error);
      else job.resolve(mask);
    }
  };
  const startWorker = () => {
    const current = createWorker();
    worker = current;
    current.onmessage = ({ data: message }) => {
      if (worker !== current || message?.id !== pending?.id) return;
      if (message.type === 'error') settle(new Error(message.message || 'Không thể chọn vật thể.'), null, true);
      else if (message.type === 'done') {
        if (!(message.mask instanceof Uint8Array) || message.mask.length !== pending.size) {
          settle(new Error('Vùng chọn vật thể không khớp kích thước ảnh.'), null, true);
        } else settle(null, message.mask);
      }
    };
    current.onerror = (event) => {
      if (worker === current) settle(new Error(event?.message || 'Không thể khởi động mô hình chọn vật thể.'), null, true);
    };
    current.onmessageerror = () => {
      if (worker === current) settle(new Error('Không thể đọc kết quả chọn vật thể.'), null, true);
    };
  };
  return {
    /** x/y are working-image pixels. A new selection cancels the preceding request. */
    async selectObject(imageData, x, y, signal) {
      if (signal?.aborted) throw abortError();
      validatePointImage(imageData, x, y);
      // Termination also interrupts a pending download or synchronous WASM inference.
      if (pending) settle(abortError(), null, true);
      clearTimer(idleTimer);
      const image = pointSelectionInput(imageData);
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const onAbort = () => {
          if (pending?.id === id) settle(abortError(), null, true);
        };
        pending = { id, resolve, reject, signal, onAbort, size: imageData.width * imageData.height };
        pending.timer = setTimer(() => {
          if (pending?.id === id) settle(new Error('Chọn vật thể quá lâu. Vui lòng thử lại khi mạng ổn định.'), null, true);
        }, timeoutMs);
        signal?.addEventListener('abort', onAbort, { once: true });
        try {
          if (signal?.aborted) { onAbort(); return; }
          if (!worker) startWorker();
          worker.postMessage({
            id, image, width: imageData.width, height: imageData.height,
            point: { x: x / imageData.width, y: y / imageData.height },
          }, [image.data.buffer]);
        } catch (error) {
          settle(error, null, true);
        }
      });
    },
    dispose() {
      settle(abortError(), null, true);
    },
  };
}

const client = createPointSelectionClient();
export const selectObject = (imageData, x, y, signal) => client.selectObject(imageData, x, y, signal);
export const disposePointSelection = () => client.dispose();
