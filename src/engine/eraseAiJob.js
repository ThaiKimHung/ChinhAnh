import { hasGraphicsCard } from './graphicsCard.js';

const IDLE_MS = 120_000; // then the model's memory is given back
const SILENCE_MS = 20_000; // neither downloading nor answering for this long: hung

let worker = null;
let state = { status: 'idle', progress: 0, step: 0, steps: 0 }; // idle → loading → ready, or failed / unsupported
let waiting = []; // { resolve, reject } for the model to be ready
let jobs = new Map(); // id → { resolve, reject } of the erasures being made
let nextId = 0;
let idleTimer;
let silenceTimer;
const listeners = new Set();

function setState(next) {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener(state));
}

export const getEraseAiState = () => state;

export function subscribeEraseAi(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function stop(status, error = new Error('stopped')) {
  clearTimeout(idleTimer);
  clearTimeout(silenceTimer);
  worker?.terminate();
  worker = null;
  jobs.forEach(({ reject }) => reject(error));
  jobs = new Map();
  waiting.forEach(({ reject }) => reject(error));
  waiting = [];
  setState({ status, progress: 0, step: 0, steps: 0 });
}

function expectAnswer() {
  clearTimeout(silenceTimer);
  silenceTimer = setTimeout(() => stop('failed', new Error('no answer')), SILENCE_MS);
}

function rest() {
  clearTimeout(silenceTimer);
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => stop('idle'), IDLE_MS);
}

function start() {
  worker = new Worker(new URL('./eraseAi.worker.js', import.meta.url), { type: 'module' });
  worker.onerror = () => stop('failed');
  worker.onmessage = ({ data: message }) => {
    if (message.type === 'progress') {
      expectAnswer();
      setState({ progress: message.part });
    } else if (message.type === 'step') {
      expectAnswer(); // a slow graphics card with many parts to fill has not hung
      setState({ step: message.step, steps: message.steps });
    } else if (message.type === 'error') stop('failed', new Error(message.message));
    else {
      if (message.type === 'done') {
        jobs.get(message.id)?.resolve(message.pixels);
        jobs.delete(message.id);
      } else if (message.type === 'refused') {
        jobs.get(message.id)?.reject(new Error('no usable result'));
        jobs.delete(message.id);
      } else {
        setState({ status: 'ready', progress: 1 });
        waiting.forEach(({ resolve }) => resolve());
        waiting = [];
      }
      if (jobs.size) expectAnswer();
      else {
        setState({ step: 0, steps: 0 });
        rest();
      }
    }
  };
  expectAnswer();
  worker.postMessage({});
}

/** Downloads (once) and starts the model. Resolves when it can be used, rejects if it cannot. */
export async function prepareEraseAi() {
  if (state.status === 'ready') return;
  if (state.status === 'unsupported') throw new Error('unsupported');
  if (state.status !== 'loading') {
    setState({ status: 'loading', progress: 0 });
    if (!await hasGraphicsCard()) {
      stop('unsupported');
      throw new Error('unsupported');
    }
    start();
  }
  await new Promise((resolve, reject) => {
    if (state.status === 'ready') resolve();
    else waiting.push({ resolve, reject });
  });
}

/** Settles like `promise`, or fails as soon as `signal` is aborted. */
function unlessAborted(promise, signal) {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

function runJob({ data, width, height }, mask) {
  clearTimeout(idleTimer);
  expectAnswer();
  const pixels = data.slice();
  return new Promise((resolve, reject) => {
    const id = nextId++;
    jobs.set(id, { resolve, reject });
    worker.postMessage({ id, image: { data: pixels, width, height }, mask }, [pixels.buffer]);
  });
}

/** The pixels of `imageData` without what `mask` marks. */
export async function eraseWithAi(imageData, mask, signal) {
  await unlessAborted(prepareEraseAi(), signal);
  return unlessAborted(runJob(imageData, mask), signal);
}
