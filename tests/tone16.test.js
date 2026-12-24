import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_ADJUSTMENTS, DEFAULT_BEAUTY, processImage16, applySkinBrushStroke } from '../src/engine/imagePipeline.js';
import { createSkinOverride } from '../src/engine/skinMask.js';
import { withPersonLevels } from '../src/engine/beautyWeights.js';
import { preparePhoto16, preparePhoto16Async } from '../src/engine/edit16.js';

function portrait(width, height) {
  const data = new Uint16Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set([43691, 31121, 25702, 64789], i);
  return { width, height, data };
}

test('neutral processing keeps all 65536 channel levels and exact alpha', () => {
  const data = Uint16Array.from({ length: 65536 * 4 }, (_, i) => (i >> 2) + (i % 4) * 27);
  const result = processImage16({ width: 256, height: 256, data });
  assert.notEqual(result.data, data);
  assert.deepEqual(result.data, data);
});

test('16-bit HSL and light retain fine differences', () => {
  const image = portrait(100, 1);
  for (let x = 0; x < 100; x++) image.data[4 * x] += x;
  const { data } = processImage16(image, { exposure: 4, hsl: { orange: [12, 15, 8] } });
  assert.ok(new Set(data.filter((_, i) => i % 4 === 0)).size > 50);
  assert.notEqual(data[0], image.data[0]);
  assert.equal(data[3], image.data[3]);
});

test('face-specific blush and under-eye treatment follow painted skin on 16-bit images', () => {
  const image = portrait(400, 200);
  const faces = [0.1, 0.6].map(x => ({
    x, y: 0.2, w: 0.2, h: 0.3, rightEye: { x: x + 0.05, y: 0.3 },
    leftEye: { x: x + 0.15, y: 0.3 }, mouth: { x: x + 0.1, y: 0.47 },
  }));
  const shared = { skinSmooth: 0, skinBrighten: 0, skinRosy: 0 };
  const beauty = withPersonLevels(shared, 0, { ...shared, underEyes: 60, blush: 70 });
  const mask = createSkinOverride(400, 200);
  mask.data.fill(255);
  const { data } = processImage16(image, {}, beauty, mask, faces);
  for (const [x, y] of [[60, 69], [55, 81]]) {
    const i = 4 * (y * 400 + x);
    assert.ok(data[i] > image.data[i]);
    assert.equal(data[i + 800], image.data[i + 800]);
  }
  const excluded = createSkinOverride(400, 200);
  excluded.data.fill(0);
  assert.deepEqual(processImage16(image, {}, beauty, excluded, faces).data, image.data);
});

test('overlapping strips keep the same detail across the 512th row', () => {
  const image = portrait(1024, 548);
  const mask = createSkinOverride(1024, 548);
  mask.data.fill(255);
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) image.data[4 * (1024 * y + x)] += (y % 4) * 67;
  }
  const { data } = processImage16(image, { sharpen: 55, clarity: 17 }, { skinSmooth: 75 }, mask);
  const row = y => data.slice(4096 * y, 4096 * (y + 1));
  for (let y = 507; y < 518; y++) assert.deepEqual(row(y), row(y - 12));
});

test('skin brushes can repair differences smaller than an 8-bit step', () => {
  for (const mode of ['heal', 'smooth']) {
    const image = portrait(32, 32);
    const center = 4 * (16 * 32 + 16);
    image.data[center] += 48;
    applySkinBrushStroke(image, null, 16, 16, 6, 1, mode);
    assert.ok(image.data[center] > image.data[0] && image.data[center] < image.data[0] + 48);
    assert.equal(image.data[center + 3], image.data[3]);
  }
});

test('PSD base follows geometry and uses original words for photo adjustments', () => {
  const base = portrait(3, 2);
  for (let i = 0; i < 6; i++) base.data[i * 4] += i;
  const info = { bits: 16, base, space: 'srgb' };
  const photo = { workData: portrait(2, 3), geometry: [{ type: 'rotate', degrees: 90 }] };
  const rotated = preparePhoto16(info, photo).colorInfo.base;
  assert.deepEqual([...rotated.data.filter((_, i) => i % 4 === 0)], [43694, 43691, 43695, 43692, 43696, 43693]);
  photo.adjustments = { exposure: 5 };
  assert.deepEqual(preparePhoto16(info, photo).colorInfo.base, processImage16(rotated, photo.adjustments));
  assert.equal(base.data[0], 43691);
});

test('retouch preserves native words outside its area and reports precision limits', () => {
  const base = portrait(2, 1);
  const origData = { ...base, data: Uint8ClampedArray.from(base.data, value => value / 257) };
  const workData = { ...origData, data: origData.data.slice() };
  workData.data[0] = 55;
  const { colorInfo, warning } = preparePhoto16({ bits: 16, base }, { workData, retouch: { origData, workData } });
  assert.equal(colorInfo.base.data[0], 55 * 257);
  assert.deepEqual(colorInfo.base.data.slice(4), base.data.slice(4));
  assert.match(warning, /8 bit/);
});

test('the version that lets the page react gives the same values', async () => {
  const width = 900, height = 1400, data = new Uint16Array(width * height * 4);
  for (let i = 0; i < data.length; i++) data[i] = i % 4 === 3 ? 65535 : [45000, 33000, 27000][i % 4] + (i * 7919) % 5000;
  const photo = () => ({ workData: { width, height, data: Uint8ClampedArray.from(data, v => v >> 8) },
    adjustments: { ...DEFAULT_ADJUSTMENTS, exposure: 6, clarity: 20 }, beauty: { ...DEFAULT_BEAUTY, skinSmooth: 40 } });
  const info = () => ({ bits: 16, space: 'srgb', base: { width, height, data: data.slice(), colorSpace: 'srgb' } });
  let turns = 0;
  const timer = setInterval(() => { turns++; });
  const { colorInfo } = await preparePhoto16Async(info(), photo(), 16).finally(() => clearInterval(timer));
  assert.ok(turns > 2, `${turns}`);
  assert.deepEqual(colorInfo.base, preparePhoto16(info(), photo(), 16).colorInfo.base);
});
