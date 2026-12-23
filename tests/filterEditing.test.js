import test from 'node:test';
import assert from 'node:assert/strict';
import { cameraRaw } from '../src/engine/cameraRaw.js';
import { exportFilterMask, importFilterMask } from '../src/engine/filterMask.js';
import { contourTable, makeContour } from '../src/engine/layerEffects.js';

test('neutral Camera Raw is lossless and grading respects transparency and tonal ranges', () => {
  const pixels = new Uint8ClampedArray([25, 25, 25, 128, 225, 225, 225, 255, 67, 89, 90, 0]);
  const original = pixels.slice();
  cameraRaw(pixels, 3, 1, {});
  assert.deepEqual(pixels, original);
  cameraRaw(pixels, 3, 1, { colorGrading: { shadows: { hue: 0, saturation: 50 } } });
  assert.ok(pixels[0] > pixels[1]);
  assert.equal(pixels[3], 128);
  assert.deepEqual(pixels.slice(4), original.slice(4));
});

test('point curves, channel mix and parametric light adjustments have distinct effects', () => {
  const data = new Uint8ClampedArray([128, 128, 128, 255, 255, 0, 0, 255]);
  cameraRaw(data, 2, 1, { hsl: { saturation: { red: -100 } } });
  assert.equal(data[4], data[5]);
  cameraRaw(data, 2, 1, { pointCurve: { red: [{ input: 0, output: 0 }, { input: 255, output: 128 }] },
    parametricCurve: { lights: 40 } });
  assert.ok(data[0] < 100 && data[1] > 128);
});

test('disabled filter mask retains its bytes and removal does not mutate another linked instance', () => {
  const masks = [{ id: 'mask', extra: { data: new Uint8Array([0, 255]) } }];
  const filter = { maskEnabled: true };
  const layer = { x: 50, y: 50, width: 100, height: 100, rotation: 0,
    filterMask: { imported: true, disabled: true, strokes: [], shape: 'none' },
    nativeSmart: { origin: { cx: 1, cy: .5, w: 2, h: 1, rotation: 0 }, masks } };
  const child = { placedLayer: { filter } };
  exportFilterMask(layer, child, 2, 1);
  assert.equal(child.filterEffectsMasks, masks);
  assert.equal(child.placedLayer.filter.maskEnabled, false);
  assert.equal(filter.maskEnabled, true);
  const other = { placedLayer: { filter } };
  exportFilterMask({ ...layer, filterMask: null }, other, 2, 1);
  assert.equal(other.filterEffectsMasks, undefined);
  assert.equal(other.placedLayer.filter.maskEnabled, false);
});

test('invalid native filter mask bounds skip pixel decoding', () => {
  const node = { placedLayer: { filter: {} }, filterEffectsMasks: [
    { depth: 8, extra: { left: 0, top: 0, right: 20000, bottom: 20000 } },
  ] };
  assert.equal(importFilterMask({}, node, 10, 10, () => assert.fail('unexpected decode')), false);
});

test('Satin ring contour alternates peaks and supports inversion', () => {
  const contour = makeContour('Ring');
  const curve = contourTable(contour);
  assert.deepEqual([curve[0], curve[64], curve[128], curve[191], curve[255]], [0, 255, 0, 255, 0]);
  assert.equal(contourTable(contour, true)[128], 255);
});
