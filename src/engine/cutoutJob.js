import { cutoutAlpha } from './cutoutModel.js';

const IDLE_MS = 120_000; // then the model's memory (hundreds of MB) is given back
const GPU_SILENCE_MS = 45_000; // a graphics driver quiet for this long has hung

let worker = null;
let job = null; // the cutout being made: { onProgress, resolve, reject }
let idleTimer;
let gpuTimer;
let cpuOnly = false; // the GPU turned out not to work here

function stopWorker() {
  clearTimeout(idleTimer);
  clearTimeout(gpuTimer);
  worker?.terminate();
  worker = null;
}

function stopWhenIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(stopWorker, IDLE_MS);
}

function startWorker() {
  let ready = false;
  let onGpu = false;
  worker = new Worker(new URL('./cutout.worker.js', import.meta.url), { type: 'module' });
  const fail = (error) => {
    stopWorker();
    job?.reject(error);
    job = null;
  };
  worker.onmessage = ({ data: message }) => {
    if (message.type === 'gpu') onGpu = true;
    clearTimeout(gpuTimer);
    const finished = message.type === 'done' || message.type === 'loaded';
    if (onGpu && !finished) {
      gpuTimer = setTimeout(() => fail(Object.assign(new Error('the GPU stopped responding'), { device: 'gpu' })), GPU_SILENCE_MS);
    }
    if (message.type === 'ready') ready = true;
    else if (message.type === 'progress') job?.onProgress(message.current, message.total);
    else if (message.type === 'error') fail(Object.assign(new Error(message.message), { device: message.device }));
    else if (message.type === 'done') {
      stopWhenIdle();
      job?.resolve(message.alpha);
      job = null;
    } else if (message.type === 'loaded' && !job) stopWhenIdle(); // nobody is waiting for it
  };
  worker.onerror = (event) => fail(Object.assign(new Error(event.message || 'worker failed'), { unavailable: !ready }));
}

function runInWorker({ data, width, height }, onProgress, cpu) {
  return new Promise((resolve, reject) => {
    clearTimeout(idleTimer);
    if (!worker) startWorker();
    job = { onProgress, resolve, reject };
    const pixels = data.slice();
    worker.postMessage({ photo: { data: pixels, width, height }, cpu }, [pixels.buffer]);
  });
}

/** Starts loading the model, for when the user is probably about to need it. */
export function prepareCutoutModel() {
  if (worker || typeof Worker !== 'function') return;
  startWorker();
  worker.postMessage({ cpu: cpuOnly });
}

/** AI cutout of `imageData` without freezing the page. One job at a time. */
export async function detectCutout(imageData, onProgress) {
  try {
    return await runInWorker(imageData, onProgress, cpuOnly);
  } catch (error) {
    // Some browsers cannot start this worker: slower, but it still works here.
    if (error.unavailable) return cutoutAlpha(imageData, onProgress);
    if (error.device !== 'gpu') throw error;
    const alpha = await runInWorker(imageData, onProgress, true);
    cpuOnly = true;
    return alpha;
  }
}
