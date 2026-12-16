import * as ort from 'onnxruntime-web/webgpu';
import { MODEL_SIZE, WrongResult, eraseWithModel } from './eraseAi.js';

// LaMa ("Resolution-robust Large Mask Inpainting"), 8-bit. Pinned to one version and checked.
const MODEL_URL = 'https://huggingface.co/g-ronimo/lama/resolve/7be723c92809c3b52f1bc11c1c403081b5243656/lama_512_int8.onnx';
const MODEL_SHA256 = 'cab19978adc306622fe37ef60d4a52103b99c98141d499c2a2366a7ed1255dbe';
const MODEL_BYTES = 62_074_990;
const MODEL_CACHE = 'chinhanh-ai-models'; // the same as in sw.js

const progress = (part) => self.postMessage({ type: 'progress', part });

async function download() {
  const response = await fetch(MODEL_URL);
  if (!response.ok) throw new Error(`model download failed (${response.status})`);
  const bytes = new Uint8Array(MODEL_BYTES);
  let size = 0;
  for (const reader = response.body.getReader(); ;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes.set(value, size); // throws if there is more than expected
    size += value.length;
    progress(size / MODEL_BYTES);
  }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
  if (hex !== MODEL_SHA256) throw new Error('the model file is not the expected one');
  return bytes;
}

async function modelBytes() {
  const cache = await caches.open(MODEL_CACHE).catch(() => null);
  const hit = await cache?.match(MODEL_URL);
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const bytes = await download();
  await cache?.put(MODEL_URL, new Response(bytes)).catch(() => {}); // the disk may be full
  return bytes;
}

async function load() {
  ort.env.wasm.numThreads = 1; // the graphics card does the work
  ort.env.logLevel = 'error';
  const model = await ort.InferenceSession.create(await modelBytes(), {
    executionProviders: ['webgpu'],
    extra: { session: { disable_quant_qdq: '1' } }, // without it the result is plain white
  });
  await run(model, new Float32Array(4 * MODEL_SIZE * MODEL_SIZE)); // the first run is slow: get it over with
  return model;
}

async function run(model, input) {
  const { output } = await model.run({ input: new ort.Tensor('float32', input, [1, 4, MODEL_SIZE, MODEL_SIZE]) });
  const result = await output.getData();
  output.dispose();
  return result;
}

let session;

let queue = Promise.resolve(); // the model does one thing at a time

/** { id, image, mask }: erases; without an image only gets the model ready. */
async function handle({ id, image, mask }) {
  try {
    session ??= load();
    const model = await session;
    if (!image) {
      self.postMessage({ type: 'ready' });
      return;
    }
    await eraseWithModel(image, mask, (input) => run(model, input), (step, steps) => self.postMessage({ type: 'step', step, steps }));
    self.postMessage({ type: 'done', id, pixels: image.data }, [image.data.buffer]);
  } catch (error) {
    self.postMessage(error instanceof WrongResult ? { type: 'refused', id } : { type: 'error', message: String(error?.message ?? error) });
  }
}

self.onmessage = ({ data }) => {
  queue = queue.then(() => handle(data));
};
