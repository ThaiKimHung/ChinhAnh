import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { cmykProfile } from './cmykProfile.js';

// LittleCMS whose download can be made to fail.
const real = new URL('../node_modules/lcms-wasm/dist/lcms.js', import.meta.url).href;
const source = `export * from '${real}';
  import { instantiate as load } from '${real}';
  export const instantiate = options => globalThis.lcmsDown ? Promise.reject(new TypeError('Failed to fetch')) : load(options);`;
registerHooks({
  resolve: (specifier, context, next) => specifier === 'lcms-wasm'
    ? { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true } : next(specifier, context),
});

const { createPrintTransform, engineError } = await import('../src/engine/printColor.js');
const { readInks, writeInks } = await import('../src/engine/psdInks.js');

test('a failed engine download keeps the profile and the ink, and is retried', async () => {
  const profile = cmykProfile();
  const inkData = Uint8ClampedArray.of(90, 10, 20, 30);
  const image = { width: 1, height: 1, data: Uint8ClampedArray.of(0, 0, 0, 255), inkData };
  const psd = { bitsPerChannel: 8, imageData: image };
  const warnings = new Set();

  globalThis.lcmsDown = true;
  await readInks(psd, profile, warnings);
  assert.equal(psd.colorInfo.printProfile, profile);
  assert.match([...warnings].join(), /Không tải được bộ xử lý màu.*ước lượng/);
  await assert.rejects(createPrintTransform(profile), { message: engineError });

  globalThis.lcmsDown = false;
  (await createPrintTransform(profile)).close();
  // The pixels on screen are estimates; a canvas copy of them still keeps the original ink.
  const layer = { width: 1, height: 1, data: image.data.slice() };
  const out = new Set();
  await writeInks([{ imageData: layer }], {}, [], { ...psd.colorInfo, base: image }, profile, 'relative', out);
  assert.deepEqual(layer.inkData, inkData);
  assert.equal(out.size, 0);
});
