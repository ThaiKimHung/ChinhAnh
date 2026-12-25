import assert from 'node:assert/strict';
import test from 'node:test';
import { readPsd, writePsdBuffer } from 'ag-psd';
import { adjustDetail, cameraRaw, cameraRawForPsd } from '../src/engine/cameraRaw.js';
import { createFilter, filtersForPage } from '../src/engine/smartFilters.js';
import { exportFilters } from '../src/engine/psdSmart.js';

test('Camera Raw preserves independent point curves, detail and finishing settings in PSD', () => {
  const settings = {
    pointCurve: {
      red: [{ input: 0, output: 7 }, { input: 250, output: 255 }],
      composite: [{ input: 0, output: 0 }, { input: 64, output: 52 }, { input: 255, output: 255 }],
    },
    sharpening: { amount: 76, radius: 1.7, detail: 42, masking: 65 },
    noiseReduction: { luminance: 16, luminanceDetail: 54, luminanceContrast: 22,
      color: 25, colorDetail: 34, colorSmoothness: 70 },
    grain: { amount: 30, size: 34, roughness: 85 },
    postCropVignette: { amount: -23, midpoint: 65, roundness: -19, feather: 70 },
  };
  const item = createFilter('camera raw', settings);
  const filter = { enabled: true, validAtPosition: true, maskEnabled: false, maskLinked: true,
    maskExtendWithWhite: true, list: [item] };
  const placedLayer = { id: '8f9d6797-624e-4266-b813-41a431c91f03', type: 'raster', width: 4, height: 4,
    transform: [0, 0, 4, 0, 4, 4, 0, 4], filter };
  const imageData = { width: 4, height: 4, data: new Uint8ClampedArray(64).fill(255) };
  const bytes = writePsdBuffer({ width: 4, height: 4, imageData, children: [{ imageData, placedLayer }] });
  const result = readPsd(bytes, { skipLayerImageData: true, skipCompositeImageData: true }).children[0];
  assert.deepEqual(result.placedLayer.filter.list[0].filter, item.filter);
});

test('sharpening mask protects flat areas and chroma reduction removes color speckles', () => {
  const source = new Uint8ClampedArray([135, 135, 135, 255, 150, 128, 105, 200, 11, 22, 33, 0]);
  const blurred = new Uint8ClampedArray(12).fill(128);
  const output = source.slice();
  adjustDetail(output, blurred, { amount: 100, masking: 100 }, { color: 100, colorDetail: 0 });
  assert.equal(output[0], 135);
  assert.equal(output[4], output[6]);
  assert.deepEqual(output.slice(7), source.slice(7));
  adjustDetail(output, blurred, { amount: 100 });
  assert.ok(output[0] > 135);
});

test('grain is deterministic, vignette darkens corners and both preserve alpha', () => {
  const draw = settings => {
    const data = new Uint8ClampedArray(13 * 13 * 4).fill(128);
    cameraRaw(data, 13, 13, settings);
    return data;
  };
  const a = draw({ grain: { amount: 30, size: 20 } });
  assert.deepEqual(a, draw({ grain: { amount: 30, size: 20 } }));
  assert.notDeepEqual(a, draw({ grain: { amount: 30, size: 80 } }));
  const b = draw({ postCropVignette: { amount: -50, feather: 80 } });
  assert.ok(b[0] < 128);
  assert.equal(b[84 * 4], 128);
  for (let i = 3; i < b.length; i += 4) assert.equal(a[i] + b[i], 256);
});

test('Camera Raw detail and grain are as strong on a larger page as on the page where they were set', () => {
  const W = 80, H = 60;
  const blurOf = (data, w, h) => (base, scale = 1) => {
    const radius = base * scale;
    const reach = Math.ceil(radius * 3), weights = Array.from({ length: 2 * reach + 1 }, (_, i) => Math.exp(-((i - reach) ** 2) / (2 * radius ** 2)));
    const total = weights.reduce((a, b) => a + b);
    let from = data;
    for (const step of [1, w]) {
      const to = new Float32Array(from.length), last = (step === 1 ? w : h) - 1;
      for (let p = 0; p < w * h; p++) for (let c = 0; c < 4; c++) {
        const at = step === 1 ? p % w : Math.floor(p / w);
        for (let d = -reach; d <= reach; d++) to[p * 4 + c] += weights[d + reach] / total * from[(p + (Math.max(0, Math.min(last, at + d)) - at) * step) * 4 + c];
      }
      from = to;
    }
    return from;
  };
  const strength = (settings, times) => {
    const w = W * times, h = H * times, data = new Float32Array(w * h * 4).fill(255);
    for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += 4) {
      data.fill(settings.grain ? 120 : 120 + 30 * Math.sin((x + .5) / times / 2) * Math.cos((y + .5) / times / 3), i, i + 3);
    }
    const changed = data.slice();
    cameraRaw(changed, w, h, { ...settings, scale: times }, null, blurOf(data, w, h));
    let squares = 0;
    for (let y = 6; y < H - 6; y++) for (let x = 6; x < W - 6; x++) {
      let sum = 0;
      for (let v = 0; v < times; v++) for (let u = 0; u < times; u++) {
        const i = ((y * times + v) * w + x * times + u) * 4;
        sum += changed[i] - data[i];
      }
      squares += (sum / times ** 2) ** 2;
    }
    return Math.sqrt(squares);
  };
  for (const settings of [{ sharpening: { amount: 80, radius: 1 } }, { texture: 60 }, { noiseReduction: { luminance: 60 } },
    { grain: { amount: 50 } }, { grain: { amount: 50, size: 0, roughness: 0 } }, { grain: { amount: 50, size: 8, roughness: 0 } }, { grain: { amount: 50, roughness: 100 } }]) {
    const set = strength(settings, 1);
    for (const times of [2, 3]) {
      const share = strength(settings, times) / set;
      assert.ok(share > .8 && share < 1.2, JSON.stringify(settings) + ' x' + times + ': ' + share);
    }
  }
});

test('a PSD of a larger page gets the radius and grain size that belong to it, and no value of our own', () => {
  const item = createFilter('camera raw', { exposure: 4, sharpening: { amount: 50, radius: 1.2 }, grain: { amount: 30, size: 16 } });
  const layer = { type: 'photo', width: 100, height: 100, filterPage: { width: 600, height: 300 }, smartFilters: { enabled: true, list: [item] } };
  const photo = { width: 600, height: 300 };
  const [larger] = exportFilters(filtersForPage(layer, 1200, 600, photo), 600).list;
  assert.deepEqual(larger.filter, { saturation: 0, exposure: 4, sharpening: { amount: 50, radius: 2.4 }, grain: { amount: 30, size: 48 } });
  assert.equal(exportFilters(filtersForPage(layer, 600, 300, photo), 300), layer.smartFilters);
  // Photoshop's limits, and detail that has no radius of its own.
  assert.deepEqual(cameraRawForPsd({ scale: 5, texture: 20, grain: { amount: 9, size: 90 } }), { texture: 20, sharpening: { radius: 3 }, grain: { amount: 9, size: 100 } });
  assert.deepEqual(cameraRawForPsd({ scale: 5, exposure: 4 }), { exposure: 4 });
});
