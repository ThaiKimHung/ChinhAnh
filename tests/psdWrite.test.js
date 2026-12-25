import assert from 'node:assert/strict';
import test from 'node:test';
import { writePsdUint8Array } from 'ag-psd';
import { writePsdFile } from '../src/engine/psdWrite.js';
import { psdFromParts } from '../src/engine/psdWriteParts.js';

const picture = () => ({ width: 3, height: 2, data: Uint16Array.from({ length: 24 }, (_, i) => i * 2700) });
const document = (base = picture(), layer = picture()) =>
  ({ width: 3, height: 2, bitsPerChannel: 16, imageData: base, children: [{ name: 'Ảnh', imageData: layer }] });
const options = { noBackground: true };
const direct = writePsdUint8Array(document(), options);

function writer() {
  const add = psdFromParts();
  return (worker, part) => {
    const bytes = add(part);
    worker.onmessage({ data: bytes ? { bytes } : { ready: true } });
  };
}

function useWorker(t, answer, start = worker => worker.onmessage({ data: { ready: true } })) {
  const seen = { ended: 0 };
  globalThis.Worker = class {
    constructor() { queueMicrotask(() => start(this)); }
    postMessage(message, transfer) {
      const copy = structuredClone(message, { transfer });
      queueMicrotask(() => answer(this, copy));
    }
    terminate() { seen.ended++; }
  };
  t.after(() => { delete globalThis.Worker; });
  return seen;
}

test('a worker writes the PSD, takes only the buffers it is given and is stopped afterwards', async t => {
  const seen = useWorker(t, writer());
  const mine = picture(), given = picture();
  assert.deepEqual(await writePsdFile(document(mine, given), options, [given.data.buffer]), direct);
  assert.deepEqual([mine.data.length, given.data.length], [24, 0]);
  assert.equal(seen.ended, 1);
});

test('in parts, groups, masks, clipped layers, shared and 8-bit pictures give the same file as at once', async t => {
  const plane = (bits, seed) => ({ width: 3, height: 2, data: (bits === 16 ? Uint16Array : Uint8ClampedArray).from({ length: 24 }, (_, i) => (i * 37 + seed) % (bits === 16 ? 65536 : 256)) });
  for (const bits of [16, 8]) for (const firstIsGroup of [false, true]) {
    const shared = plane(bits, 5), both = plane(bits, 9);
    const group = { name: 'Nhóm', opened: true, mask: { left: 0, top: 0, right: 3, bottom: 2, defaultColor: 255, imageData: plane(bits, 3) }, children: [
      { name: 'Trong', left: 1, top: 1, imageData: shared, mask: { left: 0, top: 0, right: 3, bottom: 2, defaultColor: 0, imageData: plane(bits, 11) } },
      { name: 'Cắt', left: 0, top: 0, clipping: true, imageData: both, mask: { left: 0, top: 0, right: 3, bottom: 2, imageData: both } },
      { name: 'Chỉnh', adjustment: { type: 'invert' } },
    ] };
    const base = { name: 'Nền', imageData: shared };
    const psd = { width: 3, height: 2, bitsPerChannel: bits, imageData: shared, children: firstIsGroup ? [group, base] : [base, group] };
    for (const settings of [options, {}]) {
      const whole = writePsdUint8Array(psd, settings);
      useWorker(t, writer());
      assert.deepEqual(await writePsdFile(psd, settings), whole);
    }
    useWorker(t, writer());
    const whole = writePsdUint8Array(psd, options);
    assert.deepEqual(await writePsdFile(psd, options, [shared.data.buffer, both.data.buffer]), whole);
    assert.deepEqual([shared.data.length, both.data.length], [0, 0]);
  }
});

test('without a worker to give the pixels to, the same PSD is written on the page', async t => {
  assert.deepEqual(await writePsdFile(document(), options), direct);
  const failed = useWorker(t, null, worker => worker.onerror());
  assert.deepEqual(await writePsdFile(document(), options), direct);
  assert.equal(failed.ended, 1);
  // Something that cannot be copied, as when there is no memory for the copies.
  const psd = document();
  useWorker(t, null);
  assert.deepEqual(await writePsdFile({ ...psd, extra() {} }, options, [psd.imageData.data.buffer]), direct);
});

test('a worker that fails while it writes reports why, and running out of memory as such', async t => {
  useWorker(t, worker => worker.onmessage({ data: { error: { name: 'Error', message: 'Invalid layer' } } }));
  await assert.rejects(writePsdFile(document(), options), error => !(error instanceof RangeError) && error.message === 'Invalid layer');
  useWorker(t, worker => worker.onmessage({ data: { error: { name: 'RangeError', message: 'Array buffer allocation failed' } } }));
  await assert.rejects(writePsdFile(document(), options), RangeError);
  useWorker(t, worker => worker.onerror());
  await assert.rejects(writePsdFile(document(), options), RangeError);
});

test('a worker that falls silent is given up: before the pixels are sent the page writes, afterwards it is an error', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const silent = useWorker(t, null, () => {});
  const written = writePsdFile(document(), options);
  t.mock.timers.tick(15_000);
  assert.deepEqual(await written, direct);
  assert.equal(silent.ended, 1);
  useWorker(t, () => {});
  const lost = writePsdFile(document(), options);
  await Promise.resolve();
  await Promise.resolve();
  t.mock.timers.tick(179_000);
  t.mock.timers.tick(1_000);
  await assert.rejects(lost, RangeError);
});

test('without memory for a later layer, the page writes the file if it still has every picture, or says that memory ran out', async t => {
  for (const given of [false, true]) {
    let parts = 0;
    useWorker(t, writer());
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (...message) {
      if (++parts === 3) throw new DOMException('Data cannot be cloned, out of memory.', 'DataCloneError');
      post.apply(this, message);
    };
    const psd = document(), written = writePsdFile(psd, options, given ? [psd.children[0].imageData.data.buffer] : []);
    if (given) await assert.rejects(written, RangeError);
    else assert.deepEqual(await written, direct);
  }
});
