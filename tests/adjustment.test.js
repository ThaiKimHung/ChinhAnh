import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initializeCanvas, readPsd, writePsdUint8Array } from 'ag-psd';
import { adjustmentNames, applyAdjustment, defaultAdjustment } from '../src/engine/adjustment.js';

function render(adjustment, rgb, opacity, mask) {
  const data = new Uint8ClampedArray(rgb);
  const ctx = {
    canvas: { width: data.length / 4, height: 1 },
    getImageData: () => ({ data }),
    putImageData: () => {},
  };
  applyAdjustment(ctx, adjustment, opacity, mask && { getContext: () => ({ getImageData: () => ({ data: mask }) }) });
  return [...data];
}

test('an adjustment changes visible color only and honors mask and opacity', () => {
  assert.deepEqual(render({ type: 'invert' }, [0, 10, 20, 40, 1, 2, 3, 255], .5, [0, 0, 0, 255, 0, 0, 0, 0]),
    [128, 128, 128, 40, 1, 2, 3, 255]);
  const sample = [60, 121, 210, 127];
  for (const type of ['brightness/contrast', 'curves', 'levels', 'hue/saturation', 'color balance', 'exposure', 'vibrance', 'color lookup']) {
    assert.deepEqual(render(defaultAdjustment(type), sample), sample, type);
  }
});

test('color controls affect the intended ranges and channels', () => {
  const pixel = [255, 0, 0, 255];
  assert.deepEqual(render({ type: 'hue/saturation', master: { hue: 120, saturation: 0, lightness: 0 } }, pixel), [0, 255, 0, 255]);
  assert.deepEqual(render(defaultAdjustment('black & white'), pixel), [102, 102, 102, 255]);
  const levels = defaultAdjustment('levels');
  levels.channels.push({ ...levels.channels[0], highlightOutput: 120 });
  assert.deepEqual(render(levels, [255, 255, 255, 255]), [120, 255, 255, 255]);
  const curves = defaultAdjustment('curves');
  curves.channels[0][2].output = 144;
  assert.deepEqual(render(curves, [64, 96, 128, 100]), [64, 104, 144, 100]);
});

test('all adjustment presets serialize to native PSD layers without raster content', () => {
  const pixels = (width, height) => ({ width, height, data: new Uint8ClampedArray(4 * width * height).fill(255) });
  initializeCanvas(() => { throw new Error('Unexpected canvas'); }, pixels);
  const children = Object.keys(adjustmentNames).map(type => ({ name: type, adjustment: defaultAdjustment(type) }));
  children[0].adjustment.brightness = 34;
  const data = writePsdUint8Array({ width: 2, height: 2, imageData: pixels(2, 2), children }, { noBackground: true });
  const result = readPsd(data, { useImageData: true }).children;
  assert.equal(result.length, children.length);
  for (const [i, layer] of result.entries()) {
    assert.equal(layer.adjustment.type, children[i].name);
    assert.equal(layer.imageData, undefined);
    const sample = [48, 129, 253, 255];
    assert.deepEqual(render(layer.adjustment, sample), render(children[i].adjustment, sample), layer.name);
  }
  assert.equal(result[0].adjustment.brightness, 34);
});
