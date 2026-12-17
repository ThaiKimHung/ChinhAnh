import { graphicsCard } from './graphicsCard.js';
import { pointSelectionInput, validatePointImage } from './pointSelectionPixels.js';
import { getImageRevision } from './skinMask.js';

const abortError = () => new DOMException('Đã hủy chọn vật thể.', 'AbortError');

/**
 * MediaPipe on the processor, for machines that cannot run SlimSAM.
 * A dedicated worker keeps synchronous WASM inference away from pointer events.
 */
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

const SILENCE_MS = 60_000; // onnxruntime's WASM arrives during session creation, without progress
const IDLE_MS = 60_000; // then the model's memory is given back

/** Settles like `promise`, or rejects as soon as `signal` is aborted. */
function unlessAborted(promise, signal) {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError());
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/**
 * Tap to select: SlimSAM on the graphics card, and `fallback` for machines that
 * cannot run it or once it has failed. The worker keeps what the encoder made of
 * the last photo, so further taps on it only run the small decoder.
 */
export function createObjectSelector({
  createWorker = () => new Worker(new URL('./slimSam.worker.js', import.meta.url), { type: 'module' }),
  findCard = graphicsCard,
  fallback = createPointSelectionClient(),
  silenceMs = SILENCE_MS,
  idleMs = IDLE_MS,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  let worker = null, loaded = false;
  let held = null; // { picture, revision, key }: what the worker has, without keeping it in memory
  let suitable; // the promise of whether this machine can run SlimSAM
  let broken = false; // it failed here: the fallback from now on
  let latest, generation = 0, nextId = 0, silenceTimer, idleTimer;
  let progress = null; // 0..1 while the model downloads
  const jobs = new Map(); // id → what the worker has yet to answer
  const listeners = new Set();

  const report = (part) => {
    const next = part === null ? null : Math.round(part * 100) / 100;
    if (next === progress) return;
    progress = next;
    listeners.forEach((listener) => listener());
  };
  const stop = (error) => {
    clearTimer(silenceTimer);
    clearTimer(idleTimer);
    if (worker) {
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      worker.terminate();
      worker = null;
    }
    loaded = false;
    held = null;
    const due = [...jobs.values()];
    jobs.clear();
    report(null);
    due.forEach(({ reject }) => reject(error));
  };
  const fail = (error) => {
    broken = true;
    stop(error);
  };
  /** Silence while an answer is due means a hang; with nothing due, the worker only rests. */
  const watch = () => {
    clearTimer(silenceTimer);
    clearTimer(idleTimer);
    if (jobs.size) silenceTimer = setTimer(() => fail(new Error('SlimSAM stopped answering')), silenceMs);
    else idleTimer = setTimer(() => stop(abortError()), idleMs);
  };
  const startWorker = () => {
    const current = createWorker();
    worker = current;
    current.onmessage = ({ data: message }) => {
      if (worker !== current) return;
      if (message.type === 'error') {
        const error = new Error(message.message);
        // Without a network this is no verdict on the machine: try again next time.
        if (message.download) stop(Object.assign(error, { download: true }));
        else fail(error);
        return;
      }
      if (message.type === 'progress') report(message.part);
      else if (message.type === 'busy' || message.type === 'loaded') {
        loaded ||= message.type === 'loaded';
        report(null);
      } else {
        const job = jobs.get(message.id);
        if (!job) return;
        if (job.size && !(message.mask instanceof Uint8Array && message.mask.length === job.size)) {
          fail(new Error('SlimSAM returned a mask of the wrong size'));
          return;
        }
        jobs.delete(message.id);
        job.resolve(message.mask);
      }
      watch();
    };
    current.onerror = current.onmessageerror = (event) => {
      if (worker === current) fail(new Error(event?.message || 'SlimSAM worker failed'));
    };
  };
  /** Asks the worker. The pixels go along only if it does not have this picture as it is now. */
  const ask = (imageData, point) => {
    const { width, height } = imageData;
    const revision = getImageRevision(imageData);
    if (!worker) startWorker();
    const same = held?.picture.deref() === imageData && held.revision === revision;
    const id = ++nextId;
    const key = same ? held.key : id;
    const image = same ? undefined : { data: imageData.data.slice(), width, height };
    worker.postMessage({ id, key, image, point }, image ? [image.data.buffer] : []);
    held = { picture: new WeakRef(imageData), revision, key };
    return new Promise((resolve, reject) => {
      jobs.set(id, { resolve, reject, size: point ? width * height : 0 });
      watch();
    });
  };
  const usesSlimSam = async () => {
    suitable ??= Promise.resolve(findCard()).then((card) => !!card?.features.has('shader-f16'), () => false);
    return await suitable && !broken;
  };

  return {
    /** x/y are working-image pixels. A new selection cancels the preceding request. */
    async selectObject(imageData, x, y, signal) {
      if (signal?.aborted) throw abortError();
      validatePointImage(imageData, x, y);
      latest?.abort();
      latest = new AbortController();
      const cancelled = signal ? AbortSignal.any([signal, latest.signal]) : latest.signal;
      if (await unlessAborted(usesSlimSam(), cancelled)) {
        // A download nobody waits for is cut off; a loaded worker stays for the next tap.
        const onAbort = () => {
          if (!loaded) stop(abortError());
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        try {
          const point = { x: x / imageData.width, y: y / imageData.height };
          return await unlessAborted(ask(imageData, point), cancelled);
        } catch (error) {
          if (error.name === 'AbortError') throw error;
          // This same tap goes to the fallback, and after a real failure so does every later one.
          if (!error.download) fail(error);
        } finally {
          signal?.removeEventListener('abort', onAbort);
        }
      }
      return fallback.selectObject(imageData, x, y, signal);
    },
    /** Loads the model and encodes the picture before the first tap. Failures are silent. */
    async prepare(imageData) {
      const started = generation;
      if (!await usesSlimSam() || started !== generation) return;
      try {
        await ask(imageData);
      } catch (error) {
        if (error.name !== 'AbortError' && !error.download) fail(error);
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getProgress: () => progress,
    dispose() {
      generation++;
      latest?.abort();
      stop(abortError());
      fallback.dispose();
    },
  };
}

const selector = createObjectSelector();
export const selectObject = (imageData, x, y, signal) => selector.selectObject(imageData, x, y, signal);
export const preparePointSelection = (imageData) => selector.prepare(imageData);
export const disposePointSelection = () => selector.dispose();
export const subscribePointSelection = (listener) => selector.subscribe(listener);
export const getPointSelectionProgress = () => selector.getProgress();
