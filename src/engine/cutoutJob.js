import { cutoutAlpha } from './cutoutModel.js';

const IDLE_MS = 60_000; // then the model's memory (hundreds of MB) is given back

let worker = null;
let idleTimer;

function stopWorker() {
  worker?.terminate();
  worker = null;
}

function runInWorker({ data, width, height }, onProgress) {
  return new Promise((resolve, reject) => {
    clearTimeout(idleTimer);
    let ready = !!worker;
    worker ??= new Worker(new URL('./cutout.worker.js', import.meta.url), { type: 'module' });
    const fail = (error) => {
      stopWorker();
      reject(error);
    };
    worker.onmessage = ({ data: message }) => {
      if (message.type === 'ready') ready = true;
      else if (message.type === 'progress') onProgress(message.current, message.total);
      else if (message.type === 'error') fail(new Error(message.message));
      else {
        idleTimer = setTimeout(stopWorker, IDLE_MS);
        resolve(message.alpha);
      }
    };
    worker.onerror = (event) => fail(Object.assign(new Error(event.message || 'worker failed'), { unavailable: !ready }));
    const pixels = data.slice();
    worker.postMessage({ data: pixels, width, height }, [pixels.buffer]);
  });
}

/** AI cutout of `imageData` without freezing the page. One job at a time. */
export async function detectCutout(imageData, onProgress) {
  try {
    return await runInWorker(imageData, onProgress);
  } catch (error) {
    // Some browsers cannot start this worker: slower, but it still works here.
    if (error.unavailable) return cutoutAlpha(imageData, onProgress);
    throw error;
  }
}
