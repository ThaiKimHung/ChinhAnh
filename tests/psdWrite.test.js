import assert from 'node:assert/strict';
import test from 'node:test';
import { writePsdUint8Array } from 'ag-psd';
import { writePsdFile } from '../src/engine/psdWrite.js';

const picture = () => ({ width: 3, height: 2, data: Uint16Array.from({ length: 24 }, (_, i) => i * 2700) });
const document = (base = picture(), layer = picture()) =>
  ({ width: 3, height: 2, bitsPerChannel: 16, imageData: base, children: [{ name: 'Ảnh', imageData: layer }] });
const options = { noBackground: true };
const direct = writePsdUint8Array(document(), options);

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
  const seen = useWorker(t, (worker, copy) => worker.onmessage({ data: { bytes: writePsdUint8Array(copy.psd, copy.options) } }));
  const mine = picture(), given = picture();
  assert.deepEqual(await writePsdFile(document(mine, given), options, [given.data.buffer]), direct);
  assert.deepEqual([mine.data.length, given.data.length], [24, 0]);
  assert.equal(seen.ended, 1);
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
