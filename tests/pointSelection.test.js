import assert from 'node:assert/strict';
import test from 'node:test';
import { createPointSelectionClient } from '../src/engine/pointSelection.js';
import { POINT_SELECTION_MAX_INPUT, pointSelectionInput, pointSelectionMask, validatePointImage } from '../src/engine/pointSelectionPixels.js';

const photo = (width = 4, height = 2) => ({ width, height, data: new Uint8ClampedArray(width * height * 4).fill(120) });

function harness(options = {}) {
  const workers = [], timers = new Map();
  let timerId = 0;
  const client = createPointSelectionClient({
    createWorker() {
      const worker = {
        terminate() { this.terminated = true; },
        postMessage(message, transfer) { this.message = structuredClone(message, { transfer }); },
        emit(message) { this.onmessage?.({ data: message }); },
        done(mask = new Uint8Array(this.message.width * this.message.height).fill(255)) {
          this.emit({ type: 'done', id: this.message.id, mask });
        },
      };
      workers.push(worker);
      return worker;
    },
    setTimer(callback, delay) { const id = ++timerId; timers.set(id, { callback, delay }); return id; },
    clearTimer(id) { timers.delete(id); },
    ...options,
  });
  return { client, workers, timers, fire() { const [id, timer] = timers.entries().next().value; timers.delete(id); timer.callback(); } };
}

test('point input bounds transfer size and preserves editor pixels and aspect', () => {
  const src = photo(2400, 1200);
  const input = pointSelectionInput(src);
  assert.deepEqual([input.width, input.height], [POINT_SELECTION_MAX_INPUT, POINT_SELECTION_MAX_INPUT / 2]);
  assert.equal(input.data.length, input.width * input.height * 4);
  assert.notEqual(input.data.buffer, src.data.buffer);
  structuredClone(input, { transfer: [input.data.buffer] });
  assert.equal(src.data.length, 2400 * 1200 * 4);
  const tiny = photo();
  assert.deepEqual(pointSelectionInput(tiny), tiny);
  assert.notEqual(pointSelectionInput(tiny).data.buffer, tiny.data.buffer);
  assert.deepEqual([pointSelectionInput(photo(1, 5000)).width, pointSelectionInput(photo(1, 5000)).height], [1, 1024]);
});

test('invalid image and out-of-image points fail before model initialization', () => {
  assert.throws(() => validatePointImage(photo(), 4, 0));
  assert.throws(() => validatePointImage(photo(), -1, 0));
  assert.throws(() => validatePointImage(photo(), NaN, 0));
  assert.throws(() => validatePointImage({ ...photo(), width: 1.5 }, 0, 0));
  assert.throws(() => validatePointImage({ ...photo(), data: new Uint8ClampedArray(1) }, 0, 0));
  validatePointImage(photo(), 3.99, 1.99);
});

test('foreground confidence maps to source-size binary mask without inverting foreground', () => {
  assert.deepEqual([...pointSelectionMask(new Float32Array([0, 0.8, 0.5, 0.49]), 2, 2, 4, 2)], [0, 0, 255, 255, 255, 255, 0, 0]);
  assert.throws(() => pointSelectionMask(new Float32Array([NaN]), 1, 1, 1, 1));
  assert.throws(() => pointSelectionMask(new Float32Array([1.1]), 1, 1, 1, 1));
  assert.throws(() => pointSelectionMask(new Float32Array(1), 2, 2, 4, 4));
});

test('lazy worker transfers a copy, maps pixel coordinates, ignores stale replies and releases on idle', async () => {
  const h = harness();
  assert.equal(h.workers.length, 0);
  const src = photo();
  const selection = h.client.selectObject(src, 3, 1);
  const worker = h.workers[0];
  assert.deepEqual(worker.message.point, { x: 0.75, y: 0.5 });
  assert.equal(src.data.length, 32);
  worker.emit({ type: 'done', id: worker.message.id + 1, mask: new Uint8Array(8) });
  worker.done();
  assert.deepEqual(await selection, new Uint8Array(8).fill(255));
  assert.equal(h.timers.size, 1);
  assert.equal(worker.terminated, undefined);
  h.fire();
  assert.equal(worker.terminated, true);
  assert.equal(h.timers.size, 0);
});

test('abort interrupts model loading/inference, cleans timers, and permits a clean retry', async () => {
  const h = harness(), controller = new AbortController();
  const selection = h.client.selectObject(photo(), 0, 0, controller.signal);
  controller.abort('photo changed');
  await assert.rejects(selection, { name: 'AbortError' });
  assert.equal(h.workers[0].terminated, true);
  assert.equal(h.timers.size, 0);
  const retry = h.client.selectObject(photo(), 0, 0);
  h.workers[1].done();
  await retry;
  h.client.dispose();
  assert.equal(h.timers.size, 0);
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(h.client.selectObject(photo(), 0, 0, aborted.signal), { name: 'AbortError' });
  assert.equal(h.workers.length, 2);
});

test('a newer click supersedes the old request without accepting late results', async () => {
  const h = harness();
  const first = h.client.selectObject(photo(), 0, 0);
  const lateReply = h.workers[0].onmessage;
  const second = h.client.selectObject(photo(), 1, 1);
  await assert.rejects(first, { name: 'AbortError' });
  lateReply({ data: { type: 'done', id: 1, mask: new Uint8Array(8) } });
  h.workers[1].done();
  assert.deepEqual(await second, new Uint8Array(8).fill(255));
  h.client.dispose();
});

test('timeouts and explicit teardown reject all pending work and release worker memory', async () => {
  const h = harness();
  const hung = h.client.selectObject(photo(), 0, 0);
  h.fire();
  await assert.rejects(hung, /quá lâu/);
  assert.equal(h.workers[0].terminated, true);
  const pending = h.client.selectObject(photo(), 0, 0);
  h.client.dispose();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(h.workers[1].terminated, true);
  assert.equal(h.timers.size, 0);
});

test('worker boot, inference, deserialization and malformed result errors are recoverable', async () => {
  for (const fail of [
    (worker) => worker.onerror({ message: 'boot failed' }),
    (worker) => worker.emit({ type: 'error', id: worker.message.id, message: 'model unavailable' }),
    (worker) => worker.onmessageerror(),
    (worker) => worker.done(new Uint8Array(2)),
  ]) {
    const h = harness();
    const pending = h.client.selectObject(photo(), 0, 0);
    fail(h.workers[0]);
    await assert.rejects(pending);
    assert.equal(h.workers[0].terminated, true);
    assert.equal(h.timers.size, 0);
    const retry = h.client.selectObject(photo(), 0, 0);
    h.workers[1].done();
    await retry;
    h.client.dispose();
  }
  const h = harness({ createWorker() { throw new Error('unsupported'); } });
  await assert.rejects(h.client.selectObject(photo(), 0, 0), /unsupported/);
  assert.equal(h.timers.size, 0);
});

test('scaled point input copies pixel centres including alpha for aligned and offset views', () => {
  for (const offset of [0, 1, 4]) {
    const data = new Uint8ClampedArray(new ArrayBuffer(32 + offset), offset, 32);
    for (let i = 0; i < data.length; i++) data[i] = i;
    const image = pointSelectionInput({width: 4, height: 2, data}, 2);
    assert.deepEqual([...image.data], [20, 21, 22, 23, 28, 29, 30, 31]);
  }
});
