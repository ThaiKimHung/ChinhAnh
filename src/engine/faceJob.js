import { detectFacesHere } from './faces.js';

const IDLE_MS = 120_000; // then the memory of the models is given back
const TIMEOUT_MS = 60_000; // downloading the models included

let worker = null;
let unavailable = typeof Worker !== 'function' || typeof OffscreenCanvas !== 'function';
let nextId = 0;
let idleTimer;
const pending = new Map(); // id → { resolve, reject, timer }

function stop(error) {
  clearTimeout(idleTimer);
  worker?.terminate();
  worker = null;
  for (const { reject, timer } of pending.values()) {
    clearTimeout(timer);
    reject(error);
  }
  pending.clear();
}

function start() {
  worker = new Worker(new URL('./faces.worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data: { id, faces, error } }) => {
    const job = pending.get(id);
    if (!job) return;
    pending.delete(id);
    clearTimeout(job.timer);
    if (!pending.size) idleTimer = setTimeout(stop, IDLE_MS);
    if (error) job.reject(new Error(error));
    else job.resolve(faces);
  };
  worker.onerror = (event) => {
    unavailable = true;
    stop(new Error(event.message || 'face worker failed'));
  };
}

function detectInWorker({ data, width, height }) {
  return new Promise((resolve, reject) => {
    clearTimeout(idleTimer);
    if (!worker) start();
    const id = nextId++;
    pending.set(id, { resolve, reject, timer: setTimeout(() => stop(new Error('face worker timed out')), TIMEOUT_MS) });
    worker.postMessage({ id, data, width, height });
  });
}

/** Faces in ImageData or a canvas (see `detectFacesHere`), found in a worker where the browser can. */
export async function detectFaces(source) {
  if (unavailable || !(source instanceof ImageData)) return detectFacesHere(source);
  // The worker uses another build of the detector, so the page may still manage.
  return detectInWorker(source).catch(() => detectFacesHere(source));
}
