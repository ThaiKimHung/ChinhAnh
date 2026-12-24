import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { readInks, writeInks } from '../src/engine/psdInks.js';
import { cmykProfile } from './cmykProfile.js';

const profileFile = process.env.PRINT_ICC ?? '/System/Library/ColorSync/Profiles/Generic CMYK Profile.icc';
const noProfile = !existsSync(profileFile) && 'needs a CMYK profile (PRINT_ICC)';

// A black separation that converting the preview RGB again would never reproduce.
const pixel = [40000, 1000, 0, 12000];

async function document(bits, { alpha = 1, profile } = {}) {
  const Type = bits === 16 ? Uint16Array : Uint8ClampedArray;
  const max = bits === 16 ? 65535 : 255;
  const inkData = Type.from({ length: 8 }, (_, i) => Math.round(pixel[i % 4] * max / 65535));
  const data = new Type(8).fill(Math.round(alpha * max));
  const image = { width: 2, height: 1, data, inkData };
  const psd = { bitsPerChannel: bits, imageData: image };
  await readInks(psd, profile, new Set());
  return { image, info: { ...psd.colorInfo, base: image }, max };
}

async function write(image, source, { info, layer, profile = info?.printProfile, intent, bits } = {}) {
  const copy = () => ({ width: image.width, height: image.height,
    data: bits === 16 ? Uint16Array.from(image.data, v => v * 257) : image.data.slice() });
  const children = [{ imageData: copy() }];
  if (layer) children.push({ id: 2, imageData: copy() });
  const merged = copy();
  const warnings = new Set();
  await writeInks(children, merged, layer ? [layer] : [], info ?? { base: source }, profile, intent, warnings);
  return { children, merged, warnings };
}

for (const bits of [8, 16]) {
  test(`unedited ${bits}-bit background and raster layer keep their exact ink words`, async () => {
    const { image, info } = await document(bits);
    const { children, merged } = await write(image, image, { info, layer: { nativeInks: image } });
    assert.deepEqual(children[0].imageData.inkData, image.inkData);
    assert.deepEqual(children[1].imageData.inkData, image.inkData);
    assert.deepEqual(merged.inkData, image.inkData);
  });

  test(`edited ${bits}-bit pixels never get the old ink back`, async () => {
    const { image, info, max } = await document(bits);
    const nativeInks = { width: 2, height: 1, inkData: image.inkData };
    image.data.set([0, max, 0], 4);
    const { children, merged } = await write(image, image, { info, layer: { nativeInks } });
    for (const { inkData } of [children[0].imageData, children[1].imageData]) {
      assert.deepEqual([...inkData], [...image.inkData.slice(0, 4), max, 0, max, 0]);
    }
    assert.deepEqual([...merged.inkData.slice(4)], [max, 0, max, 0]);
  });

  test(`an erased ${bits}-bit pixel takes its ink out of the file`, async () => {
    const { image, info } = await document(bits);
    const erased = { width: 2, height: 1, data: image.data.slice(), inkData: image.inkData };
    erased.data.fill(0, 4);
    for (const depth of [bits, 16]) {
      const { children, merged } = await write(erased, erased, { info: { ...info, base: erased }, bits: depth === bits ? undefined : 16 });
      assert.deepEqual([...children[0].imageData.inkData.slice(4)], [0, 0, 0, 0]);
      assert.notDeepEqual([...merged.inkData.slice(0, 4)], [0, 0, 0, 0]);
    }
    assert.deepEqual(image.inkData.slice(4), image.inkData.slice(0, 4), 'the source ink is not written to');
  });

  test(`one dab on a ${bits}-bit background leaves every other pixel its exact ink`, async () => {
    const { image, info, max } = await document(bits);
    const edited = { width: 2, height: 1, data: image.data.slice(), inkData: image.inkData };
    edited.data.set([0, max, 0], 4);
    const { children, merged, warnings } = await write(edited, edited, { info: { ...info, base: edited } });
    assert.deepEqual([...children[0].imageData.inkData], [...image.inkData.slice(0, 4), max, 0, max, 0]);
    assert.equal(merged.inkData, children[0].imageData.inkData);
    assert.deepEqual(image.inkData.slice(4), image.inkData.slice(0, 4), 'the source ink is not written to');
    assert.equal(warnings.size, 1); // only the missing-ICC one
  });
}

test('ink array that does not fit the image is not reused', async () => {
  const { image, info } = await document(8);
  const source = { ...image, inkData: image.inkData.slice(0, 4) };
  const { children } = await write(image, source, { info: { ...info, base: source } });
  assert.equal(children[0].imageData.inkData.length, 8);
  assert.notEqual(children[0].imageData.inkData[7], 0);
});

test('canvas rounding of translucent pixels does not throw the ink away', async () => {
  const { image, info } = await document(8, { alpha: 0.25 });
  image.data[0] += 3;
  const { children } = await write(image, image, { info });
  assert.deepEqual(children[0].imageData.inkData, image.inkData);
});

test('8-bit ink stays when the same pixels are exported at 16 bits', async () => {
  const { image, info } = await document(8);
  const { children } = await write(image, image, { info, bits: 16 });
  assert.deepEqual(children[0].imageData.inkData, Uint16Array.from(image.inkData, v => v * 257));
});

test('pixels that were never replaced are not compared; a copy is, without freezing the page', async t => {
  const { image, info } = await document(8);
  let clock = 0;
  t.mock.method(performance, 'now', () => (clock += 100));
  const timers = t.mock.method(globalThis, 'setTimeout');
  const run = data => {
    const layer = { width: 2, height: 1, data };
    return writeInks([{ imageData: layer }], {}, [], info, info.printProfile, undefined, new Set()).then(() => layer.inkData);
  };
  assert.equal(await run(image.data), image.inkData);
  assert.equal(timers.mock.callCount(), 0);
  assert.equal(await run(image.data.slice()), image.inkData);
  assert.ok(timers.mock.callCount() > 0);
});

test('a profile that only reads CMYK keeps untouched ink and profile, and warns for edited pixels', async () => {
  const profile = cmykProfile({ without: ['B2A0'] });
  const { image, info } = await document(8, { profile });
  assert.equal(info.printProfile, profile);
  const untouched = await write(image, image, { info });
  assert.deepEqual(untouched.children[0].imageData.inkData, image.inkData);
  assert.equal(untouched.warnings.size, 0);

  const data = image.data.slice();
  data.set([0, 255, 0], 4);
  const { children, warnings } = await write({ ...image, data }, image, { info });
  assert.deepEqual(children[0].imageData.inkData.slice(0, 4), image.inkData.slice(0, 4));
  assert.notDeepEqual(children[0].imageData.inkData.slice(4), image.inkData.slice(4));
  assert.match([...warnings].join(), /không chuyển được ảnh sang CMYK/);
});

test('CMYK export without ICC warns, and transparency never reaches black ink', async () => {
  const data = Uint16Array.of(9000, 9000, 9000, 65535, 9000, 9000, 9000, 77);
  const image = { width: 2, height: 1, data };
  const { children, warnings } = await write(image, undefined);
  assert.deepEqual([...warnings], ['CMYK chưa gắn ICC. Hãy kiểm tra với nhà in trước khi in.']);
  const ink = children[0].imageData.inkData;
  assert.deepEqual(ink.slice(0, 4), ink.slice(4));
  assert.equal(ink[3], 65535 - 9000);
  assert.deepEqual([children[0].imageData.data[3], children[0].imageData.data[7]], [65535, 77]);
});

for (const [label, load, skip] of [['synthetic', () => cmykProfile()],
  ['system', () => new Uint8Array(readFileSync(profileFile)), noProfile]]) test(`same embedded ${label} profile keeps ink under either intent`, { skip }, async () => {
  const profile = load();
  for (const bits of [8, 16]) {
    const { image, info } = await document(bits, { profile });
    for (const intent of ['relative', 'perceptual']) {
      const { children, warnings } = await write(image, image, { info, intent });
      assert.deepEqual(children[0].imageData.inkData, image.inkData);
      assert.equal(warnings.size, 0);
    }
  }
});
