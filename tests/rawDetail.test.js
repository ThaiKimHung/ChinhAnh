import assert from 'node:assert/strict';
import test from 'node:test';
import { readPsd, writePsdBuffer } from 'ag-psd';
import { adjustDetail, cameraRaw } from '../src/engine/cameraRaw.js';
import { createFilter } from '../src/engine/smartFilters.js';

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
