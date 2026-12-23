import { detectFacesHere } from './faces.js';

const IDLE_MS = 120_000; // then the memory of the models is given back
// The worker says something whenever it gets further (a chunk of a download, a
// finished step). One that has been silent this long is stuck; a slow download or
// a long queue ahead of a job is not.
const SILENCE_MS = 60_000;
const GIVE_UP_AFTER = 3; // photos in a row that the worker failed on before the page takes over for good

let worker = null;
let unavailable = typeof Worker !== 'function' || typeof OffscreenCanvas !== 'function';
let failedPhotos = 0;
let nextId = 0;
let idleTimer, watchdog;
const pending = new Map(); // id → { resolve, reject }

function watch() {
  clearTimeout(watchdog);
  if (pending.size) watchdog = setTimeout(() => stop(new Error('face worker timed out')), SILENCE_MS);
}

function stop(error) {
  clearTimeout(idleTimer);
  clearTimeout(watchdog);
  worker?.terminate();
  worker = null;
  const jobs = [...pending.values()];
  pending.clear();
  for (const { reject } of jobs) reject(error);
}

/** Ends the worker now (and with it any job it still has); the next photo gets a new one. */
export function stopFaceWorker() {
  stop(new Error('face worker stopped'));
}

function start() {
  worker = new Worker(new URL('./faces.worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data: { id, faces, error, load } }) => {
    const job = pending.get(id);
    if (!job) return;
    watch();
    if (faces === undefined && error === undefined) return; // progress
    pending.delete(id);
    if (!pending.size) {
      clearTimeout(watchdog);
      idleTimer = setTimeout(stop, IDLE_MS);
    }
    if (error === undefined) job.resolve(faces);
    else job.reject(Object.assign(new Error(error), { load }));
  };
  // A failure is no reason to give up on workers: the next photo gets a new one.
  worker.onerror = (event) => stop(new Error(event.message || 'face worker failed'));
}

function detectInWorker({ data, width, height }) {
  return new Promise((resolve, reject) => {
    clearTimeout(idleTimer);
    if (!worker) start();
    const id = nextId++;
    pending.set(id, { resolve, reject });
    watch();
    worker.postMessage({ id, data, width, height });
  });
}

/**
 * Faces in ImageData or a canvas (see `detectFacesHere`), found in a worker where the browser can.
 * A worker that fails is replaced and tried once more, then the page does the job itself.
 */
export async function detectFaces(source) {
  if (unavailable || !(source instanceof ImageData)) return detectFacesHere(source);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const faces = await detectInWorker(source);
      failedPhotos = 0;
      return faces;
    } catch (error) {
      // The page has the same connection as the worker, so it would only wait again.
      if (error.load) throw error;
    }
  }
  if (++failedPhotos >= GIVE_UP_AFTER) unavailable = true;
  return detectFacesHere(source);
}
