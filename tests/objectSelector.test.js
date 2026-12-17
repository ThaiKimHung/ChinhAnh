import assert from 'node:assert/strict';
import test from 'node:test';
import { createObjectSelector } from '../src/engine/pointSelection.js';
import { invalidateSkinMask } from '../src/engine/skinMask.js';

const photo = () => ({ width: 4, height: 2, data: new Uint8ClampedArray(32).fill(120) });
const tick = () => new Promise((resolve) => setImmediate(resolve));
const suitableCard = async () => ({ features: new Set(['shader-f16']) });

function harness(options = {}) {
  const workers = [], timers = new Map();
  let timerId = 0;
  const fallback = {
    calls: 0,
    disposed: 0,
    async selectObject(image) {
      this.calls++;
      return new Uint8Array(image.width * image.height).fill(7);
    },
    dispose() { this.disposed++; },
  };
  const selector = createObjectSelector({
    createWorker() {
      const worker = {
        messages: [],
        terminate() { this.terminated = true; },
        postMessage(message, transfer) { this.messages.push(structuredClone(message, { transfer })); },
        emit(message) { this.onmessage?.({ data: message }); },
        ready(index = this.messages.length - 1) { this.emit({ type: 'ready', id: this.messages[index].id }); },
        done(index = this.messages.length - 1, mask = new Uint8Array(8).fill(255)) {
          this.emit({ type: 'done', id: this.messages[index].id, mask });
        },
      };
      workers.push(worker);
      return worker;
    },
    findCard: suitableCard,
    fallback,
    setTimer(callback, delay) { const id = ++timerId; timers.set(id, { callback, delay }); return id; },
    clearTimer(id) { timers.delete(id); },
    silenceMs: 1000,
    idleMs: 5000,
    ...options,
  });
  const fire = (delay) => {
    const entry = [...timers].find(([, timer]) => timer.delay === delay);
    assert.ok(entry, `no timer of ${delay} ms`);
    timers.delete(entry[0]);
    entry[1].callback();
  };
  const pixelsSent = () => workers.flatMap((worker) => worker.messages).filter((message) => message.image).length;
  /** A tap answered by a loaded worker. */
  const tap = async (image, x = 1, y = 1, signal) => {
    const result = selector.selectObject(image, x, y, signal);
    await tick();
    workers.at(-1).done();
    return result;
  };
  return { selector, workers, timers, fallback, fire, pixelsSent, tap };
}

test('without a graphics card for 16-bit floats everything goes to the fallback', async () => {
  for (const findCard of [async () => null, async () => ({ features: new Set() }), async () => { throw new Error('driver'); }]) {
    const h = harness({ findCard });
    await h.selector.prepare(photo());
    assert.equal(h.fallback.calls, 0, 'preparing does nothing there');
    assert.deepEqual(await h.selector.selectObject(photo(), 0, 0), new Uint8Array(8).fill(7));
    assert.equal(h.workers.length, 0);
  }
});

test('the pixels of a picture are sent once, and again after it was edited or replaced', async () => {
  const h = harness(), image = photo();
  assert.deepEqual(await h.tap(image, 3, 1), new Uint8Array(8).fill(255));
  const first = h.workers[0].messages[0];
  assert.deepEqual(first.point, { x: 0.75, y: 0.5 });
  assert.equal(first.image.data.length, 32);
  assert.equal(image.data.length, 32, 'the editor keeps its own buffer');
  await h.tap(image);
  assert.equal(h.workers[0].messages[1].image, undefined);
  assert.equal(h.workers[0].messages[1].key, first.key);
  invalidateSkinMask(image); // what every edit in place calls
  await h.tap(image);
  assert.notEqual(h.workers[0].messages[2].key, first.key);
  assert.equal(h.pixelsSent(), 2);
  await h.tap(photo()); // same content, another picture
  assert.equal(h.pixelsSent(), 3);
  assert.equal(h.workers.length, 1);
});

test('a tap during preparation waits for it instead of starting again', async () => {
  const h = harness(), image = photo();
  const prepared = h.selector.prepare(image);
  const tapped = h.selector.selectObject(image, 1, 1);
  await tick();
  const [worker] = h.workers;
  assert.equal(h.workers.length, 1);
  assert.deepEqual(worker.messages.map((m) => [!!m.image, !!m.point]), [[true, false], [false, true]]);
  worker.emit({ type: 'loaded' });
  worker.ready(0);
  worker.done(1);
  await prepared;
  assert.deepEqual(await tapped, new Uint8Array(8).fill(255));
  assert.equal(h.fallback.calls, 0);
});

test('aborting while the model loads cuts the download off; aborting later keeps the worker', async () => {
  const h = harness(), image = photo(), first = new AbortController();
  const loading = h.selector.selectObject(image, 1, 1, first.signal);
  await tick();
  first.abort();
  await assert.rejects(loading, { name: 'AbortError' });
  assert.equal(h.workers[0].terminated, true);
  assert.equal(h.timers.size, 0);

  const second = new AbortController();
  const running = h.selector.selectObject(image, 1, 1, second.signal);
  await tick();
  assert.equal(h.workers.length, 2);
  assert.equal(h.pixelsSent(), 2, 'the new worker needs the pixels again');
  h.workers[1].emit({ type: 'loaded' });
  second.abort();
  await assert.rejects(running, { name: 'AbortError' });
  assert.equal(h.workers[1].terminated, undefined);
  h.workers[1].done(0); // late: ignored
  assert.deepEqual(await h.tap(image), new Uint8Array(8).fill(255));
  assert.equal(h.pixelsSent(), 2);
  assert.equal(h.fallback.calls, 0, 'an abort is not a failure');

  const gone = new AbortController();
  gone.abort();
  await assert.rejects(h.selector.selectObject(image, 1, 1, gone.signal), { name: 'AbortError' });
});

test('a newer tap supersedes the one before without stopping the worker', async () => {
  const h = harness(), image = photo();
  const first = h.selector.selectObject(image, 0, 0);
  await tick();
  const second = h.selector.selectObject(image, 1, 1);
  await assert.rejects(first, { name: 'AbortError' });
  await tick();
  h.workers[0].done(0);
  h.workers[0].done(1);
  assert.deepEqual(await second, new Uint8Array(8).fill(255));
  assert.equal(h.workers.length, 1);
});

test('when SlimSAM fails the same tap uses the fallback, and so does every later one', async () => {
  for (const fail of [
    (h) => h.workers[0].onerror({ message: 'boot failed' }),
    (h) => h.workers[0].onmessageerror(),
    (h) => h.workers[0].emit({ type: 'error', id: 1, message: 'inference failed' }),
    (h) => h.workers[0].done(0, new Uint8Array(3)),
    (h) => h.workers[0].done(0, null),
    (h) => h.fire(1000), // silence
  ]) {
    const h = harness(), image = photo();
    const result = h.selector.selectObject(image, 1, 1);
    await tick();
    fail(h);
    assert.deepEqual(await result, new Uint8Array(8).fill(7));
    assert.equal(h.workers[0].terminated, true);
    assert.equal(h.timers.size, 0);
    await h.selector.prepare(image);
    await h.selector.selectObject(image, 1, 1);
    assert.equal(h.fallback.calls, 2);
    assert.equal(h.workers.length, 1);
  }
  const h = harness({ createWorker() { throw new Error('no workers'); } });
  assert.deepEqual(await h.selector.selectObject(photo(), 0, 0), new Uint8Array(8).fill(7));
});

test('a failed preparation stays silent', async () => {
  const h = harness();
  const prepared = h.selector.prepare(photo());
  await tick();
  h.workers[0].emit({ type: 'error', id: 1, message: 'no network' });
  await prepared;
  await h.selector.selectObject(photo(), 0, 0);
  assert.equal(h.fallback.calls, 1);
  assert.equal(h.workers.length, 1);
});

test('messages restart the silence timer and report the download', async () => {
  const h = harness();
  const seen = [];
  const unsubscribe = h.selector.subscribe(() => seen.push(h.selector.getProgress()));
  const result = h.selector.selectObject(photo(), 0, 0);
  await tick();
  const [worker] = h.workers;
  const silence = () => [...h.timers.keys()].at(-1);
  for (const message of [{ type: 'progress', part: 0.4 }, { type: 'progress', part: 0.4001 }, { type: 'busy' }, { type: 'loaded' }]) {
    const before = silence();
    worker.emit(message);
    assert.equal(h.timers.size, 1);
    assert.notEqual(silence(), before);
  }
  assert.deepEqual(seen, [0.4, null], 'whole percents only, then done');
  worker.done();
  await result;
  unsubscribe();
});

test('an idle worker is given back and the next tap starts over', async () => {
  const h = harness(), image = photo();
  await h.tap(image);
  assert.equal(h.timers.size, 1);
  h.fire(5000);
  assert.equal(h.workers[0].terminated, true);
  assert.equal(h.timers.size, 0);
  await h.tap(image);
  assert.equal(h.workers.length, 2);
  assert.equal(h.pixelsSent(), 2);
});

test('dispose rejects what is pending, releases both and leaves the selector usable', async () => {
  const h = harness(), image = photo();
  const pending = h.selector.selectObject(image, 0, 0);
  await tick();
  h.selector.dispose();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(h.workers[0].terminated, true);
  assert.equal(h.fallback.disposed, 1);
  assert.equal(h.timers.size, 0);
  const prepared = h.selector.prepare(image);
  h.selector.dispose(); // before the graphics card has answered
  await prepared;
  assert.equal(h.workers.length, 1, 'nothing starts after dispose');
  await h.tap(image);
  assert.equal(h.fallback.calls, 0);
});

test('a failed download uses the fallback for this tap only', async () => {
  const h = harness(), image = photo();
  const prepared = h.selector.prepare(image);
  const tapped = h.selector.selectObject(image, 1, 1);
  await tick();
  h.workers[0].emit({ type: 'error', id: 1, message: 'Failed to fetch', download: true });
  await prepared;
  assert.deepEqual(await tapped, new Uint8Array(8).fill(7));
  assert.equal(h.workers[0].terminated, true);
  assert.equal(h.timers.size, 0);
  assert.deepEqual(await h.tap(image), new Uint8Array(8).fill(255));
  assert.equal(h.fallback.calls, 1);
  assert.equal(h.pixelsSent(), 2);
});
