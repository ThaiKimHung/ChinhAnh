// Runs slow pixel work in a worker so that the page stays responsive.

const IDLE_MS = 60_000; // then the worker's memory is given back
const TIMEOUT_MS = 45_000; // a worker silent for this long has died

let worker = null;
let unavailable = typeof Worker !== 'function' || typeof OffscreenCanvas !== 'function';
let idleTimer;
let nextId = 0;
const pending = new Map(); // job id → { resolve, reject }

/** Whether `runPixelJob` can work in this browser. */
export function hasPixelWorker() {
  return !unavailable;
}

function stopWorker(error) {
  worker?.terminate();
  worker = null;
  for (const { reject } of pending.values()) reject(error);
  pending.clear();
}

function startWorker() {
  let ready = false;
  worker = new Worker(new URL('./pixels.worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data: { id, result, error } }) => {
    ready = true;
    const job = pending.get(id);
    if (!job) return;
    pending.delete(id);
    if (!pending.size) idleTimer = setTimeout(stopWorker, IDLE_MS);
    if (error) job.reject(new Error(error));
    else job.resolve(result);
  };
  worker.onerror = (event) => {
    if (!ready) unavailable = true;
    stopWorker(new Error(event.message || 'pixel worker failed'));
  };
}

/** Runs a job of pixels.worker.js. Buffers in `transfer` are handed over, not copied. */
export function runPixelJob(type, payload, transfer = []) {
  if (unavailable) return Promise.reject(new Error('pixel worker unavailable'));
  return new Promise((resolve, reject) => {
    clearTimeout(idleTimer);
    if (!worker) startWorker();
    const id = nextId++;
    const timer = setTimeout(() => stopWorker(new Error('pixel worker timed out')), TIMEOUT_MS);
    const settle = (callback) => (value) => {
      clearTimeout(timer);
      callback(value);
    };
    pending.set(id, { resolve: settle(resolve), reject: settle(reject) });
    worker.postMessage({ id, type, payload }, transfer);
  });
}
