import assert from 'node:assert/strict';
import test from 'node:test';
import { developDepth, projectDepth, sampleDepth } from '../src/engine/depth.js';
import { createFilter } from '../src/engine/smartFilters.js';
import { adjustWords } from '../src/engine/adjustment.js';

const image = {
  width: 3, height: 1, colorSpace: 'srgb',
  data: new Uint16Array([9500, 9501, 9502, 65535, 9503, 9504, 9505, 65535, 9506, 9507, 9508, 65535]),
};
const layer = (...list) => ({ highDepth: image, smartFilters: { enabled: true, list } });

test('native adjustment retains neighboring samples and respects the coverage plane', () => {
  const data = image.data.slice();
  adjustWords(data, { type: 'brightness/contrast', brightness: 1 }, 1, i => i === 0 ? 1 : 0);
  assert.deepEqual([...data.slice(0, 4)], [9757, 9758, 9759, 65535]);
  assert.deepEqual(data.slice(4), image.data.slice(4));
  adjustWords(data, { type: 'invert' }, 1);
  assert.equal(data[1], 65535 - 9758);
});

test('Camera Raw keeps sub-byte differences after exposure and point curves', () => {
  const filter = createFilter('camera raw', { exposure: 2.2,
    pointCurve: { composite: [{ input: 0, output: 0 }, { input: 255, output: 255 }] } });
  const pixels = developDepth(layer(filter), 3, 1).data;
  assert.deepEqual([...pixels.slice(0, 4)], [19000, 19002, 19004, 65535]);
  const mask = Uint8Array.from({ length: 12 }, (_, i) => i < 4 ? 0 : 255);
  const masked = developDepth(layer(filter), 3, 1, mask).data;
  assert.deepEqual(masked.slice(0, 4), image.data.slice(0, 4));
  assert.deepEqual(masked.slice(4), pixels.slice(4));
});

test('motion blur and detail controls avoid the display canvas', () => {
  const motion = createFilter('motion blur', { distance: { value: 2, units: 'Pixels' }, angle: 0 });
  const result = developDepth(layer(motion), 3, 1);
  assert.deepEqual([...result.data.slice(4, 8)], [9503, 9504, 9505, 65535]);
  const detail = developDepth(layer(createFilter('camera raw', { clarity: 25, texture: 10 })), 3, 1);
  assert.equal(detail.data[5], 9504);
});

test('a reflected or rotated frame preserves individual 16-bit samples', () => {
  const reflected = sampleDepth(image, 3, 1, true);
  assert.deepEqual(reflected.data.slice(0, 4), image.data.slice(8));
  const rotated = projectDepth(image, { rw: 1, rh: 3, w: 3, h: 1, left: 0, top: 0, x: .5, y: 1.5, c: 0, s: 1 });
  assert.deepEqual(rotated.data, image.data);
  const contained = sampleDepth(image, 3, 3, false, false, 'contain');
  assert.equal(contained.data[3], 0);
  assert.deepEqual(contained.data.slice(12, 24), image.data);
});
