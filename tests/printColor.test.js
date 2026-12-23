import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createPrintTransform, isCmykProfile } from '../src/engine/printColor.js';
import { iccProfile } from '../src/engine/colorProfiles.js';

test('untagged mode has explicit positive ink conventions and keeps 16-bit precision', async () => {
  const t = await createPrintTransform();
  const rgb = Uint16Array.of(65535, 65535, 65535, 123, 0, 0, 0, 65534, 0, 65535, 65535, 1);
  assert.equal(t.approximate, true);
  const inks = t.toCMYK(rgb);
  assert.deepEqual([...inks], [0, 0, 0, 0, 123, 0, 0, 0, 65535, 65534, 65535, 0, 0, 0, 1]);
  assert.deepEqual(t.toRGB(inks), rgb);
  assert.ok(t.proof(rgb)[0] < 65535);
  assert.equal(t.proof(rgb)[3], 123);
  assert.throws(() => t.toCMYK(Uint16Array.of(1)));
});

test('wrong profile type or truncated profile does not silently switch to generic ink', async () => {
  const rgb = iccProfile('srgb');
  assert.equal(isCmykProfile(rgb), false);
  await assert.rejects(createPrintTransform(rgb), /CMYK/);
  assert.equal(isCmykProfile(rgb.slice(0, 32)), false);
});

const file = process.env.CMYK_PROFILE ?? 'C:/Windows/System32/spool/drivers/color/RSWOP.icm';
test('LittleCMS proof and CMYK conversion preserve alpha across chunks at both depths', { skip: !existsSync(file) }, async () => {
  const bytes = readFileSync(file);
  const t = await createPrintTransform(bytes);
  try {
    assert.equal(t.approximate, false);
    for (const Type of [Uint16Array, Uint8ClampedArray]) {
      const max = Type === Uint16Array ? 65535 : 255;
      const image = new Type(65537 * 4).fill(max);
      image.set([max, 0, 0, max - 1], image.length - 4);
      const ink = t.toCMYK(image);
      assert.equal(ink.length, 65537 * 5);
      assert.ok(ink[ink.length - 4] > ink[ink.length - 5]);
      assert.equal(ink.at(-1), max - 1);
      assert.equal(t.toRGB(ink).at(-1), max - 1);
      const proof = t.proof(image);
      assert.equal(proof.at(-1), max - 1);
      assert.notDeepEqual(proof.slice(-4), image.slice(-4));
    }
  } finally {
    t.close();
  }
  assert.throws(() => t.proof(new Uint8Array(4)), /đóng/);
});
