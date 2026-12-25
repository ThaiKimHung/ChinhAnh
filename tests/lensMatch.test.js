import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lensNames, lensOfShot, lensStrength, readShot } from '../src/engine/lensMatch.js';
import { perspectiveMaps } from '../src/engine/perspective.js';
import { jpeg, tiff } from './exifFixture.js';

const main = { 0x010f: 'FUJIFILM', 0x0110: 'X-S10' }, exif = { 0x920a: [698, 10], 0xa405: 105, 0xa434: 'XF16-80mmF4 R OIS WR' };
const shot = { make: 'FUJIFILM', model: 'X-S10', focal: 69.8, focal35: 105, lens: 'XF16-80mmF4 R OIS WR' };

test('the lens and focal length are read from JPEG, TIFF-like, Fujifilm and Canon CR3 files', async () => {
  const raf = new Uint8Array(100), cr3 = new Uint8Array(40);
  raf.set(new TextEncoder().encode('FUJIFILMCCD-RAW'));
  new DataView(raf.buffer).setUint32(84, 100);
  cr3.set(new TextEncoder().encode('....ftypcrx ....CMT1'), 0);
  for (const little of [true, false]) {
    const data = tiff(little, main, exif);
    for (const parts of [[data], jpeg(data), [raf, ...jpeg(data)], [cr3.subarray(0, 20), data]]) assert.deepEqual(await readShot(new Blob(parts)), shot);
  }
});

test('files without metadata, or cut off in the middle of it, give what they have', async () => {
  const data = tiff(true, main, exif);
  for (const parts of [[], ['x'], [new Uint8Array([0xff, 0xd8])], ['GIF89a'], [new Uint8Array(200)]]) assert.deepEqual(await readShot(new Blob(parts)), {});
  assert.deepEqual(await readShot(new Blob([data.subarray(0, 160)])), {}); // the texts come later
  for (let length = 0; length < data.length; length += 7) await readShot(new Blob(jpeg(data.subarray(0, length))));
});

test('metadata made to take forever is read at once', async () => {
  // 40 directories, each with two pointers to the next one, 60000 empty texts, and 60000 pointers to the directory they are in.
  const nested = new DataView(new ArrayBuffer(8 + 41 * 30)), texts = new DataView(new ArrayBuffer(10 + 60000 * 12)), pointers = new DataView(new ArrayBuffer(10 + 60000 * 12));
  for (const [view, count] of [[nested, 2], [texts, 60000], [pointers, 60000]]) { view.setUint16(0, 0x4949); view.setUint32(4, 8, true); view.setUint16(8, count, true); }
  for (let level = 0; level < 40; level++) {
    const at = 8 + level * 30;
    nested.setUint16(at, 2, true);
    for (const entry of [at + 2, at + 14]) { nested.setUint16(entry, 0x8769, true); nested.setUint32(entry + 8, at + 30, true); }
  }
  for (let i = 0; i < 60000; i++) { texts.setUint16(10 + i * 12, 0x010f, true); texts.setUint32(14 + i * 12, 700000, true); texts.setUint32(18 + i * 12, 2, true); }
  for (let i = 0; i < 60000; i++) { pointers.setUint16(10 + i * 12, 0x8769, true); pointers.setUint32(18 + i * 12, 8, true); }
  const started = performance.now();
  for (const view of [nested, texts, pointers]) await readShot(new Blob([view]));
  await readShot(new Blob(['....ftypcrx ', 'CMT1'.repeat(16000)]));
  // One directory with a camera name that fills the rest of the file.
  const long = new Uint8Array(900000).fill(46), view = new DataView(long.buffer);
  view.setUint16(0, 0x4949); view.setUint32(4, 8, true); view.setUint16(8, 1, true);
  view.setUint16(10, 0x0110, true); view.setUint32(14, 800000, true); view.setUint32(18, 100, true);
  await lensOfShot(await readShot(new Blob([long])));
  assert.ok(performance.now() - started < 1000);
});

test('a photo finds its lens by name, or by a camera with a fixed lens', async () => {
  const names = await lensNames();
  for (const [info, name] of [[shot, 'Fujifilm XF 16-80mm f/4 R OIS WR'], [{ lens: 'EF-S17-85mm f/4-5.6 IS USM' }, 'Canon EF-S 17-85mm f/4-5.6 IS USM'],
    [{ model: 'DMC-LX7' }, 'Leica DMC-LX7 & compatibles (Standard)'], [{ lens: '----' }, undefined], [{ lens: 'Ống kính lạ' }, undefined], [{}, undefined]]) {
    assert.equal(await lensOfShot(info) || undefined, name);
    if (name) assert.ok(names.includes(name));
  }
});

test('the strength undoes the bend that Lensfun measured, also between two focal lengths and on a smaller sensor', async () => {
  const name = 'Canon EF-S 17-85mm f/4-5.6 IS USM', at17 = await lensStrength(name, 17, {});
  // Lensfun: at 17 mm on a sensor with crop 1.611, lengths in halves of the short side.
  const [a, b, c] = [0.021181, -0.055581, 0], width = 3000, height = 2000, short = height / 2;
  const curve = r => a * r ** 4 + b * r ** 3 + c * r * r + (1 - a - b - c) * r;
  for (const crop of [1, 1.3]) {
    const lens = crop === 1 ? at17 : await lensStrength(name, 17, { focal: 10, focal35: 16.11 * crop });
    const reach = Math.hypot(width, height) / 2, steps = Array.from({ length: 10 }, (_, i) => (i + 1) / 10);
    /** The largest distance from where the lens put a point, but for the size of the picture, in shares of the corner. */
    const error = strength => {
      const { source } = perspectiveMaps({ lens: strength }, width, height);
      const pairs = steps.map(r => [source(width / 2 + r * reach, height / 2)[0] - width / 2, curve(r * reach / short / crop) * short * crop]);
      const size = pairs.reduce((sum, [x, y]) => sum + x * y, 0) / pairs.reduce((sum, [, y]) => sum + y * y, 0);
      return Math.max(...pairs.map(([x, y]) => Math.abs(x - y * size))) / reach;
    };
    assert.ok(error(lens) < .006 && error(lens) < error(0) / 2, `crop ${crop}: ${error(lens)} of ${error(0)}`);
    if (crop === 1) assert.ok(lens > 10);
  }
  const at20 = await lensStrength(name, 20, {}), between = await lensStrength(name, 18.5, {});
  assert.ok(between < at17 && between > at20);
});

test('a lens that was not measured for the photo gives nothing', async () => {
  const name = 'Canon EF-S 17-85mm f/4-5.6 IS USM';
  assert.equal(await lensStrength(name, 200, {}), null);
  assert.equal(await lensStrength(name, NaN, {}), null);
  assert.equal(await lensStrength(name, 17, { model: 'Canon EOS R6' }), null); // a larger sensor than measured
  assert.equal(await lensStrength('Ống kính lạ', 17, {}), null);
});

test('when a photo was taken is read from a camera file and from an iPhone HEIC', async () => {
  const data = tiff(false, main, { ...exif, 0x9003: '2023:04:05 06:07:08', 0x9011: '+07:00' });
  const heic = [new Uint8Array(4), 'ftypheic', new Uint8Array(3e6), 'Exif\0\0', data]; // some keep it behind the picture
  for (const parts of [[data], jpeg(data), heic]) assert.deepEqual(await readShot(new Blob(parts)), { ...shot, taken: '2023:04:05 06:07:08', zone: '+07:00' });
  assert.deepEqual(await readShot(new Blob([new Uint8Array(4), 'ftypheic', new Uint8Array(3000)])), {});
});

test('the camera data of a photo counts before XMP, and one damaged entry does not hide the others', async () => {
  const data = tiff(true, main, { ...exif, 0x9003: '2023:04:05 06:07:08' }), xmp = ' exif:DateTimeOriginal="2024-01-01T00:00:00" tiff:Make="Other"';
  const taken = { ...shot, taken: '2023:04:05 06:07:08' };
  assert.deepEqual(await readShot(new Blob([...jpeg(data), xmp])), taken);
  const view = new DataView(data.buffer), entry = [...Array(4).keys()].map(i => 152 + i * 12).find(at => view.getUint16(at, true) === 0x9003);
  view.setUint32(entry + 8, 1 << 30, true);
  assert.deepEqual(await readShot(new Blob([data])), shot);
});
