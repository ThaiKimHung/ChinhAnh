import { test } from 'node:test';
import assert from 'node:assert/strict';
import { preparePixels } from '../src/engine/psdPixels.js';
import { defaultEffect } from '../src/engine/layerEffects.js';

const image = (width, height, ...pixels) => ({ width, height, data: Uint16Array.from(pixels.flat()) });
const flat = (width, height, value, alpha = 65535) =>
  ({ width, height, data: new Uint16Array(width * height * 4).map((_, i) => i % 4 === 3 ? alpha : value) });
const reds = data => [...data].filter((_, i) => i % 4 === 0);
const invert = { adjustment: { type: 'invert' } };

function merge(children, width, height) {
  const warnings = new Set();
  const { data } = preparePixels(children, { width, height, getContext: () => assert.fail('8-bit preview was read') },
    null, 16, 'srgb', warnings);
  assert.deepEqual([...warnings], []);
  return data;
}

test('a blended adjustment mixes the adjusted color with its backdrop by opacity and mask', () => {
  const base = image(3, 1, [10000, 10000, 10000, 65535], [10001, 10001, 10001, 30000], [9000, 9000, 9000, 0]);
  const mask = { imageData: image(3, 1, [65535, 0, 0, 65535], [65535, 0, 0, 65535], [65535, 0, 0, 65535]) };
  // Multiply by the inverted color, at half strength. Backdrop alpha stays.
  const half = x => Math.round(x + (x * (65535 - x) / 65535 - x) / 2);
  const out = merge([{ imageData: base }, { ...invert, blendMode: 'multiply', opacity: .5, mask }], 3, 1);
  assert.deepEqual([...out], [half(10000), half(10000), half(10000), 65535,
    half(10001), half(10001), half(10001), 30000, 9000, 9000, 9000, 0]);
  mask.imageData.data[0] = 0;
  assert.equal(merge([{ imageData: base }, { ...invert, blendMode: 'multiply', opacity: .5, mask }], 3, 1)[0], 10000);
});

test('an adjustment blend is continuous across tile borders', () => {
  const width = 1200000;
  const out = merge([{ imageData: flat(width, 1, 20000) }, { ...invert, blendMode: 'subtract' }], width, 1);
  assert.deepEqual(new Set(reds(out)), new Set([0]));
  const other = merge([{ imageData: flat(width, 1, 40000) }, { ...invert, blendMode: 'subtract' }], width, 1);
  assert.deepEqual(new Set(reds(other)), new Set([40000 - 25535]));
});

test('clipped layers stay inside their base and use its blend mode and opacity once', () => {
  const children = [
    { imageData: flat(4, 1, 60000) },
    // Covers pixels 1 and 2, the second at half strength.
    { imageData: image(2, 1, [30000, 30000, 30000, 65535], [30000, 30000, 30000, 32768]), left: 1, blendMode: 'multiply', opacity: .5 },
    { imageData: flat(4, 1, 20000), clipping: true },
    { imageData: flat(4, 1, 5000, 32768), clipping: true, blendMode: 'linear dodge', left: 2 },
  ];
  const out = merge(children, 4, 1);
  const place = (color, alpha) => 60000 * (1 - alpha) + alpha * color * 60000 / 65535;
  const expected = [60000, place(20000, .5), place(22500, .25), 60000];
  reds(out).forEach((v, i) => assert.ok(Math.abs(v - expected[i]) <= 1, `${i}: ${v} is not ${expected[i]}`));
  assert.ok([...out].filter((_, i) => i % 4 === 3).every(a => a === 65535));
  assert.equal(children[1].imageData.data[0], 30000, 'the exported base layer keeps its own pixels');
});

test('a base mask limits the whole group and a hidden base hides it', () => {
  const mask = { imageData: image(2, 1, [65535, 0, 0, 65535], [0, 0, 0, 65535]) };
  const group = base => [{ imageData: flat(2, 1, 60000) }, { imageData: flat(2, 1, 100), mask, ...base },
    { imageData: flat(2, 1, 20000), clipping: true }, { ...invert, clipping: true }];
  assert.deepEqual(reds(merge(group({}), 2, 1)), [45535, 60000]);
  assert.deepEqual(reds(merge(group({ hidden: true }), 2, 1)), [60000, 60000]);
  assert.deepEqual(reds(merge(group({ opacity: 0 }), 2, 1)), [60000, 60000]);
});

test('clipped layers without a base layer use the background, and never add coverage', () => {
  const out = merge([{ imageData: image(2, 1, [1000, 1000, 1000, 40000], [0, 0, 0, 0]) },
    { imageData: flat(2, 1, 20000), clipping: true }], 2, 1);
  assert.deepEqual([...out], [20000, 20000, 20000, 40000, 0, 0, 0, 0]);
});

test('base effects surround clipped photos, while clipped adjustments also change the effects', () => {
  const stroke = { ...defaultEffect('stroke'), size: { value: 1 }, color: { r: 0, g: 0, b: 0 }, opacity: 1 };
  const fill = { ...defaultEffect('solidFill'), color: { r: 255, g: 255, b: 255 }, opacity: 1 };
  const base = effects => ({ imageData: flat(1, 1, 30000), left: 2, effects });
  const photo = merge([{ imageData: flat(5, 1, 50000) }, base({ stroke: [stroke] }),
    { imageData: flat(5, 1, 20000), clipping: true }], 5, 1);
  assert.deepEqual(reds(photo), [50000, 0, 20000, 0, 50000]);
  const adjusted = merge([{ imageData: flat(5, 1, 50000) }, base({ stroke: [stroke], solidFill: [fill] }),
    { ...invert, clipping: true }], 5, 1);
  assert.deepEqual(reds(adjusted), [50000, 65535, 0, 65535, 50000]);
});

test('an unsupported layer is named with its reason, and hidden ones are ignored', () => {
  const composite = { width: 1, height: 1, getContext: () => ({ getImageData: () => ({ data: new Uint8ClampedArray([7, 7, 7, 255]) }) }) };
  const run = children => {
    const warnings = new Set();
    const { data } = preparePixels([{ imageData: flat(1, 1, 500) }, ...children], composite, null, 16, 'srgb', warnings);
    return [data[0], [...warnings]];
  };
  const grain = { name: 'Hạt', imageData: flat(1, 1, 9), blendMode: 'dissolve' };
  const [value, warnings] = run([grain, { name: 'Lạ', adjustment: { type: 'mystery' } }]);
  assert.equal(value, 7 * 257);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /“Hạt”.*“dissolve”.*8 bit/);
  assert.match(warnings[1], /“Lạ”.*chỉnh màu.*8 bit/);
  assert.deepEqual(run([{ ...grain, hidden: true }, { ...grain, clipping: true }]), [500, []]);
});
