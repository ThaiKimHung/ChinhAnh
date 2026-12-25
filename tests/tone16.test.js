import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_ADJUSTMENTS, DEFAULT_BEAUTY, processImage16, processImagePipeline, applySkinBrushStroke } from '../src/engine/imagePipeline.js';
import { createSkinOverride } from '../src/engine/skinMask.js';
import { withPersonLevels } from '../src/engine/beautyWeights.js';
import { preparePhoto16, preparePhoto16Async } from '../src/engine/edit16.js';

globalThis.ImageData ??= class ImageData {
  constructor(data, width, height) {
    Object.assign(this, { data, width, height });
  }
};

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
  Object.assign(photo, { adjustments: { grain: 60 }, resolutionScale: 2 });
  assert.deepEqual(preparePhoto16(info, photo).colorInfo.base, processImage16(rotated, photo.adjustments, {}, null, null, 2));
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

test('grain and sharpening are as strong on a larger photo as on the working copy, in 8 and 16 bits', () => {
  const W = 90, H = 60;
  // The export with one setting, reduced to the working copy again, against the working copy with that setting.
  const strength = (scale, setting) => {
    const width = Math.round(W * scale), height = Math.round(H * scale), bytes = new Uint8ClampedArray(width * height * 4);
    for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i += 4) {
      const v = setting.grain ? 120 : 120 + 40 * Math.sign(Math.sin((x + 2 * y) / scale / 4)) + 15 * Math.sin((3 * x - y) / scale / 2);
      bytes.set([v, v, v, 255], i);
    }
    // Each pixel counts for as much of it as lies in the larger one.
    const reduce = (data, white) => Float64Array.from({ length: W * H }, (_, p) => {
      const left = p % W * scale, top = Math.floor(p / W) * scale;
      let sum = 0, area = 0;
      for (let y = Math.floor(top); y < Math.min(height, top + scale); y++) for (let x = Math.floor(left); x < Math.min(width, left + scale); x++) {
        const part = (Math.min(x + 1, left + scale) - Math.max(x, left)) * (Math.min(y + 1, top + scale) - Math.max(y, top));
        sum += data[(y * width + x) * 4] / white * 255 * part;
        area += part;
      }
      return sum / area;
    });
    const change = (a, b) => {
      let sum = 0;
      for (let y = 5; y < H - 5; y++) for (let x = 5; x < W - 5; x++) sum += (a[y * W + x] - b[y * W + x]) ** 2;
      return Math.sqrt(sum);
    };
    const adjustments = { ...DEFAULT_ADJUSTMENTS, ...setting }, small = reduce(bytes, 255);
    const working = new ImageData(new Uint8ClampedArray(W * H * 4).map((_, i) => i % 4 === 3 ? 255 : small[i >> 2]), W, H);
    const shown = change(processImagePipeline(working, adjustments, DEFAULT_BEAUTY).data.filter((_, i) => i % 4 === 0), working.data.filter((_, i) => i % 4 === 0));
    const eight = processImagePipeline(new ImageData(bytes, width, height), adjustments, DEFAULT_BEAUTY, null, null, scale);
    const sixteen = processImage16({ width, height, data: Uint16Array.from(bytes, v => v * 257) }, adjustments, {}, null, null, scale);
    return [change(reduce(eight.data, 255), small) / shown, change(reduce(sixteen.data, 65535), small) / shown];
  };
  for (const setting of [{ grain: 60 }, { sharpen: 60 }]) for (const scale of [1, 1.5, 2, 2.5, 3, 4]) {
    for (const share of strength(scale, setting)) assert.ok(share > .8 && share < 1.15, JSON.stringify(setting) + ' x' + scale + ': ' + share);
  }
});

test('sharpening and grain on a large 16-bit photo leave no seams between the bands it is made in', () => {
  const width = 1100, height = 1000, data = new Uint16Array(width * height * 4);
  for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i += 4) data.set([20000 + (y % 7) * 3000 + (x % 5) * 1000, 0, 0, 65535], i);
  const out = processImage16({ width, height, data }, { sharpen: 60 }, {}, null, null, 4).data;
  for (let y = 8; y < height - 11; y++) assert.equal(out[(y * width + 50) * 4], out[((y % 7 + 7) * width + 50) * 4], 'row ' + y);
  const flat = new Uint8ClampedArray(width * height * 4).fill(120), grain = { ...DEFAULT_ADJUSTMENTS, grain: 60 };
  const whole = processImagePipeline(new ImageData(flat, width, height), grain, DEFAULT_BEAUTY, null, null, 4).data;
  const bands = processImage16({ width, height, data: Uint16Array.from(flat, v => v * 257) }, grain, {}, null, null, 4).data;
  assert.ok(whole.every((v, i) => Math.abs(v - bands[i] / 257) <= 1));
});

test('sharpening a larger photo leaves no second outline beside a thin line', () => {
  const size = 41, line = 20, image = new ImageData(new Uint8ClampedArray(size * size * 4).fill(255), size, size);
  for (let p = 0; p < size * size; p++) image.data.fill(p % size === line ? 60 : 180, p * 4, p * 4 + 3);
  for (const scale of [1, 2, 3, 4]) {
    const out = processImagePipeline(image, { ...DEFAULT_ADJUSTMENTS, sharpen: 60 }, DEFAULT_BEAUTY, null, null, scale).data;
    const beside = Array.from({ length: 8 }, (_, i) => out[(20 * size + line + 1 + i) * 4]);
    assert.ok(beside[0] > 180);
    // Brightest right beside the line, and never brighter again further away.
    for (let i = 1; i < beside.length; i++) assert.ok(beside[i] <= beside[i - 1], 'x' + scale + ': ' + beside);
  }
});
