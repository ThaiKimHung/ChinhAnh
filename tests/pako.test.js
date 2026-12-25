import assert from 'node:assert/strict';
import test from 'node:test';
import * as original from 'pako';
import { deflate, Inflate, inflate } from '../src/engine/pako.js';

const W = 1200, H = 800;

/** The bytes of a 16-bit plane, each value as its difference to the one before, as a PSD stores it. */
function plane(value) {
  let seed = 7;
  const random = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32;
  const bytes = new Uint8Array(W * H * 2);
  for (let y = 0, i = 0; y < H; y++) for (let x = 0, last = 0; x < W; x++, i += 2) {
    const v = Math.round(value(x, y, random)), d = (v - last) & 65535;
    bytes[i] = d >> 8;
    bytes[i + 1] = d;
    last = v;
  }
  return bytes;
}

const smooth = (x, y) => 30000 + 16000 * Math.sin(x / 300) + 12000 * Math.sin(y / 200);
const planes = {
  noise: plane((x, y, random) => smooth(x, y) + (random() + random() - 1) * 1400),
  'from 8 bits': plane((x, y, random) => Math.round((smooth(x, y) + (random() - .5) * 1600) / 257) * 257),
  flat: plane(() => 65535),
  'half flat, half noise': plane((x, y, random) => (y < H / 2 ? 0 : random() * 65535)),
  tiny: new Uint8Array([1, 2, 3]),
  empty: new Uint8Array(0),
};

for (const [name, bytes] of Object.entries(planes)) test(`the faster zlib writes what any zlib reads: ${name}`, () => {
  const packed = deflate(bytes);
  assert.deepEqual(Buffer.from(original.inflate(packed)), Buffer.from(bytes));
  assert.deepEqual(Buffer.from(inflate(packed)), Buffer.from(bytes));
  const usual = original.deflate(bytes).length;
  assert.ok(packed.length <= usual * 1.12 + 2000, `${packed.length} against ${usual}`);
});

test('ag-psd finds all it uses of zlib in the replacement', () => {
  assert.equal(Inflate, original.Inflate);
});
