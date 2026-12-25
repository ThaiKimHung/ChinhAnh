import assert from 'node:assert/strict';
import test from 'node:test';
import { readPsd, writePsdBuffer } from 'ag-psd';
import { addGrain, createFilter, filterTypes, filtersForPage, grainForPsd, mixFilter, mosaic, unsharp } from '../src/engine/smartFilters.js';
import { exportFilters, rememberPlacement } from '../src/engine/psdSmart.js';
import { duplicateLayer } from '../src/engine/smartContent.js';

test('PSD preserves an ordered stack with repeated filters, masks, independent toggles and opacity', () => {
  const list = Object.keys(filterTypes).map(type => createFilter(type));
  list.push({ ...createFilter('motion blur', { angle: 44 }), enabled: false, opacity: 0.45, blendMode: 'multiply' });
  const filter = { enabled: true, validAtPosition: true, maskEnabled: true, maskLinked: true, maskExtendWithWhite: true, list };
  const imageData = { width: 4, height: 4, data: new Uint8ClampedArray(64).fill(255) };
  const placedLayer = { id: '8f9d6797-624e-4266-b813-41a431c91f03', type: 'raster', width: 4, height: 4,
    transform: [0, 0, 4, 0, 4, 4, 0, 4], filter };
  const bytes = writePsdBuffer({ width: 4, height: 4, imageData, children: [{ imageData, placedLayer }] });
  const node = readPsd(bytes, { skipLayerImageData: true, skipCompositeImageData: true }).children[0];
  const layer = { x: 50, y: 50, width: 100, height: 100 };
  rememberPlacement(layer, node, {}, 4, 4);
  const result = exportFilters(layer, 4);
  assert.equal(result.maskEnabled, true);
  assert.deepEqual(result.list.map(x => x.type), list.map(x => x.type));
  assert.equal(result.list.at(-1).enabled, false);
  assert.equal(result.list.at(-1).filter.angle, 44);
  assert.equal(result.list.at(-1).opacity, 0.45);
  assert.equal(result.list.at(-1).blendMode, 'multiply');
  for (const item of result.list) {
    const original = list[result.list.indexOf(item)];
    for (const [key, value] of Object.entries(original.filter)) assert.deepEqual(item.filter[key], value, item.type + ' ' + key);
  }
  const disabled = { ...layer, smartFilters: { ...result, enabled: false } };
  assert.equal(exportFilters(disabled, 4).enabled, false);
  assert.equal(exportFilters({ ...layer, smartFilters: { ...result, list: [] } }, 4), undefined);
});

test('filter blends interpolate at the selected strength, leaving equal alpha unchanged', () => {
  const data = new Uint8ClampedArray([255, 0, 128, 100]);
  mixFilter(data, new Uint8ClampedArray([60, 60, 60, 100]), 0.5, 'multiply');
  assert.deepEqual([...data], [60, 30, 45, 100]);
});

test('grain is deterministic and respects opacity and monochrome', () => {
  const data = new Uint8ClampedArray(40).fill(120);
  const copy = data.slice();
  addGrain(data, createFilter('add noise').filter);
  assert.notDeepEqual(data, copy);
  addGrain(copy, createFilter('add noise').filter);
  assert.deepEqual(data, copy);
  for (let i = 0; i < data.length; i += 4) {
    assert.equal(data[i], data[i + 1]);
    assert.equal(data[i + 3], 120);
  }
});

test('mosaic accounts for transparency and unsharp mask thresholds leave alpha intact', () => {
  const data = new Uint8ClampedArray([0, 12, 80, 255, 64, 24, 240, 0]);
  mosaic(data, 2, 1, 2);
  assert.deepEqual([...data], [0, 12, 80, 255, 0, 12, 80, 0]);
  unsharp(data, new Uint8ClampedArray(8).fill(10), { amount: 1, threshold: 4 });
  assert.deepEqual([...data], [0, 12, 150, 255, 0, 12, 150, 0]);
});

test('duplicating a full-page adjustment does not shift its mask', () => {
  const layer = { type: 'adjustment', x: 50 };
  assert.equal(duplicateLayer([layer], layer, 'copy')[1].x, 50);
});

test('filters of Photoshop that have a scale of their own go back into a PSD unchanged', () => {
  const list = [
    { ...createFilter('gaussian blur'), type: 'wave', name: 'Wave', filter: { numberOfGenerators: 5, type: 'sine', wavelength: { min: 10, max: 120 }, amplitude: { min: 5, max: 35 }, scale: { x: 100, y: 90 }, randomSeed: 3, undefinedAreas: 'wrap around' } },
    { ...createFilter('gaussian blur'), type: 'custom', name: 'Custom', filter: { scale: 2, offset: 1, matrix: Array(25).fill(1) } },
  ];
  const raw = createFilter('camera raw', { grain: { amount: 9, size: 16 }, scale: 2 });
  const result = exportFilters({ smartFilters: { enabled: true, list: [...list, raw] } }, 4);
  assert.deepEqual(result.list.slice(0, 2), list);
  assert.deepEqual(result.list[2].filter, { saturation: 0, grain: { amount: 9, size: 48 } });
  const imageData = { width: 4, height: 4, data: new Uint8ClampedArray(64).fill(255) };
  const placedLayer = { id: '8f9d6797-624e-4266-b813-41a431c91f03', type: 'raster', width: 4, height: 4, transform: [0, 0, 4, 0, 4, 4, 0, 4],
    filter: { enabled: true, validAtPosition: true, maskEnabled: false, maskLinked: true, maskExtendWithWhite: true, list: result.list } };
  const saved = readPsd(writePsdBuffer({ width: 4, height: 4, imageData, children: [{ imageData, placedLayer }] }), { skipLayerImageData: true, skipCompositeImageData: true });
  const back = saved.children[0].placedLayer.filter.list;
  assert.deepEqual(back[0].filter.scale, { x: 100, y: 90 });
  assert.equal(back[1].filter.scale, 2);
});

test('grain is as strong on a larger page, seen at the same size, and in the PSD of that page', () => {
  const W = 120, H = 80;
  const strength = (settings, times, scale) => {
    const w = W * times, data = new Float32Array(w * H * times * 4).fill(128);
    addGrain(data, { ...settings, scale }, w);
    const sums = new Float64Array(W * H * 3);
    for (let i = 0; i < data.length; i++) if ((i & 3) < 3) {
      const p = i >> 2;
      sums[(Math.floor(p / w / times) * W + Math.floor(p % w / times)) * 3 + (i & 3)] += (data[i] - 128) / times ** 2;
    }
    if (settings.monochromatic) assert.ok(sums.every((v, i) => v === sums[i - i % 3]));
    else assert.ok(sums.some((v, i) => Math.abs(v - sums[i - i % 3]) > 1));
    return Math.sqrt(sums.reduce((all, v) => all + v * v, 0) / sums.length);
  };
  for (const distribution of ['uniform', 'gaussian']) for (const monochromatic of [true, false]) {
    const { filter } = createFilter('add noise', { distribution, monochromatic }), set = strength(filter, 1);
    for (const times of [2, 3]) {
      const share = strength(filter, times, times) / set;
      assert.ok(share > .85 && share < 1.15, `${distribution} ${monochromatic} x${times}: ${share}`);
      const layer = { type: 'photo', width: 100, height: 100, filterPage: { width: W, height: H }, smartFilters: { enabled: true, list: [createFilter('add noise', { distribution, monochromatic })] } };
      const [saved] = exportFilters(filtersForPage(layer, W * times, H * times, { width: W, height: H }), H * times).list;
      assert.deepEqual(saved.filter, { ...filter, amount: .06 * times });
      const reopened = strength(saved.filter, times) / set;
      assert.ok(reopened > .85 && reopened < 1.15, `PSD x${times}: ${reopened}`);
      // The app opens that PSD on a smaller page again.
      const opened = { ...layer, filterPage: { width: W * times, height: H * times }, smartFilters: { enabled: true, list: [saved] } };
      const [shown] = filtersForPage(opened, W, H, { width: W, height: H }).smartFilters.list;
      const screen = strength(shown.filter, 1, shown.filter.scale) / set;
      assert.ok(screen > .95 && screen < 1.05, `PSD x${times} on the screen: ${screen}`);
    }
  }
  const { filter } = createFilter('add noise');
  assert.notEqual(strength({ ...filter, randomSeed: 5 }, 2, 2), strength(filter, 2, 2));
  // No stripes, and no colour that follows another: two grains apart in any direction, and the channels, have nothing in common.
  const w = 400, field = new Float32Array(w * w * 4).fill(128);
  addGrain(field, { ...filter, monochromatic: false, scale: 2 }, w);
  for (const [name, step] of Object.entries({ across: 16, down: 16 * w, channel: 1, 'channel and grain': 1 + 8 })) {
    let both = 0, own = 0;
    for (let i = 0; i + step < field.length; i += 4) {
      both += (field[i] - 128) * (field[i + step] - 128);
      own += (field[i] - 128) ** 2;
    }
    assert.ok(Math.abs(both / own) < .05, `${name}: ${both / own}`);
  }
});

test('grain for a PSD grows with the page, up to the 400% Photoshop allows', () => {
  assert.deepEqual(grainForPsd({ scale: 2, amount: 0.3, randomSeed: 7 }), { amount: 0.6, randomSeed: 7 });
  assert.equal(grainForPsd({ scale: 5, amount: 1 }).amount, 4);
});
