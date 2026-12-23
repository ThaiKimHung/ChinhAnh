import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { fetchBlob, ModelLoadError } from '../src/engine/faces.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A Response that hands out `count` one-byte chunks `gap` ms apart, then ends (or never does when `hang`). */
function slowResponse(count, gap, { hang = false, signal } = {}) {
  let sent = 0;
  return new Response(new ReadableStream({
    async pull(controller) {
      await Promise.race([sleep(gap), new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))]);
      if (sent < count) controller.enqueue(new Uint8Array([sent++]));
      else if (!hang) controller.close();
      else await new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    },
  }));
}

async function withFetch(replacement, run) {
  const original = globalThis.fetch;
  globalThis.fetch = replacement;
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
}

test('a download that keeps moving is never cut off, however long it takes in total', () => withFetch(
  async (url, { signal }) => slowResponse(8, 30, { signal }),
  async () => {
    const blob = await fetchBlob('https://example.test/m', 'application/octet-stream', 100); // 240 ms in total, gaps of 30 ms
    assert.equal(blob.size, 8);
  },
));

test('a download that stops moving fails as a model load error', () => withFetch(
  async (url, { signal }) => slowResponse(2, 10, { hang: true, signal }),
  async () => {
    await assert.rejects(fetchBlob('https://example.test/m', '', 80), (error) => error instanceof ModelLoadError && /quá lâu/.test(error.message));
  },
));

test('an HTTP error is a model load error too', () => withFetch(
  async () => new Response('no', { status: 404 }),
  () => assert.rejects(fetchBlob('https://example.test/m', ''), ModelLoadError),
));

// --- faceJob: the worker is replaced after a failure --------------------------------

class FakeWorker {
  static all = [];
  static script = () => {};
  constructor() {
    this.terminated = false;
    FakeWorker.all.push(this);
  }
  postMessage(message) { FakeWorker.script(this, message); }
  terminate() { this.terminated = true; }
  reply(data) { queueMicrotask(() => this.onmessage?.({ data })); }
  crash(message = 'boom') { queueMicrotask(() => this.onerror?.({ message })); }
}

globalThis.Worker = FakeWorker;
globalThis.OffscreenCanvas = class {};
globalThis.ImageData = globalThis.ImageData ?? class { constructor(data, width, height) { Object.assign(this, { data, width, height }); } };
const { detectFaces, stopFaceWorker } = await import('../src/engine/faceJob.js');
const photo = new ImageData(new Uint8ClampedArray(16), 2, 2);
afterEach(() => stopFaceWorker());

test('a worker that crashes is replaced and the photo is tried again in the new one', async () => {
  FakeWorker.all.length = 0;
  FakeWorker.script = (worker, { id }) => {
    if (FakeWorker.all.indexOf(worker) === 0) worker.crash('ModuleFactory not set.');
    else worker.reply({ id, faces: [{ x: 0.1 }] });
  };
  assert.deepEqual(await detectFaces(photo), [{ x: 0.1 }]);
  assert.equal(FakeWorker.all.length, 2);
  assert.ok(FakeWorker.all[0].terminated);
  // Workers are still in use for the next photo.
  assert.deepEqual(await detectFaces(photo), [{ x: 0.1 }]);
  assert.equal(FakeWorker.all.length, 2);
});

test('progress messages keep a job alive; a network failure is reported, not retried on the page', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  FakeWorker.all.length = 0;
  FakeWorker.script = (worker, { id }) => {
    worker.reply({ id, progress: true });
    worker.reply({ id, error: 'Tải mô hình nhận diện khuôn mặt quá lâu.', load: true });
  };
  await assert.rejects(detectFaces(photo), (error) => error.load === true && /quá lâu/.test(error.message));
  assert.equal(FakeWorker.all.length, 1);
});

test('a worker that stays silent is replaced', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  FakeWorker.all.length = 0;
  FakeWorker.script = (worker, { id }) => {
    if (FakeWorker.all.indexOf(worker) === 0) return; // never answers
    worker.reply({ id, faces: [] });
  };
  const result = detectFaces(photo);
  await new Promise((r) => setImmediate(r));
  t.mock.timers.tick(61_000);
  assert.deepEqual(await result, []);
  assert.equal(FakeWorker.all.length, 2);
});
