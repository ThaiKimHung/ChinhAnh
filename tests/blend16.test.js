import { test } from 'node:test';
import assert from 'node:assert/strict';
import { preparePixels } from '../src/engine/psdPixels.js';

const image = (width, height, ...pixels) => ({ width, height, data: Uint16Array.from(pixels.flat()) });
const words = (...values) => values.map(v => Math.round(v * 65535));
function merge(children, width, height) {
  const warnings = new Set();
  const merged = preparePixels(children, { width, height, getContext: () => assert.fail('8-bit preview was read') },
    null, 16, 'srgb', warnings);
  assert.deepEqual([...warnings], []);
  return merged.data;
}
const near = (actual, expected, limit = 1) => {
  assert.equal(actual.length, expected.length);
  for (const [i, v] of expected.entries()) assert.ok(Math.abs(actual[i] - v) <= limit, `${i}: ${actual[i]} is not ${v}`);
};

// Reference values are worked out by hand from the W3C compositing formulas
// (first group) and Photoshop's published arithmetic (second group).
const separable = [
  // mode, backdrop, source, result
  ['soft light', .2, .25, .12], ['soft light', .16, .75, .16 + .5 * (((16 * .16 - 12) * .16 + 4) * .16 - .16)],
  ['soft light', .64, .75, .72],
  // Just below and above the middle, where the two halves of the formula meet.
  ['soft light', .1, .45, .091], ['soft light', .1, .55, .1196],
  ['color burn', .75, .5, .5], ['color burn', .2, .5, 0], ['color burn', 1, 0, 1], ['color burn', .5, 0, 0],
  ['color dodge', .25, .5, .5], ['color dodge', .75, .5, 1], ['color dodge', 0, 1, 0], ['color dodge', .5, 1, 1],
  ['exclusion', .25, .5, .5], ['exclusion', .8, .75, .35],
  ['linear burn', .75, .5, .25], ['linear burn', .25, .5, 0],
  ['vivid light', .75, .25, .5], ['vivid light', .25, .75, .5],
  ['linear light', .5, .375, .25], ['linear light', .5, .875, 1],
  ['pin light', .75, .25, .5], ['pin light', .25, .75, .5], ['pin light', .5, .5, .5],
  ['hard mix', .5, .4, 0], ['hard mix', .5, .6, 1],
  ['subtract', .75, .25, .5], ['subtract', .25, .75, 0],
  ['divide', .25, .5, .5], ['divide', .75, .5, 1], ['divide', .5, 0, 1], ['divide', 0, 0, 0],
];

test('separable blend modes match their formulas at 16 bits', () => {
  for (const [mode, a, b, expected] of separable) {
    const out = merge([{ imageData: image(1, 1, words(a, a, a, 1)) },
      { imageData: image(1, 1, words(b, b, b, 1)), blendMode: mode }], 1, 1);
    // Division by a rounded 16-bit value can amplify its rounding error.
    near([...out], words(expected, expected, expected, 1), 3);
  }
});

test('hue, saturation, color and luminosity keep the stated component of the backdrop', () => {
  const a = [.2, .4, .6], b = [.7, .5, .3];
  const lum = ([r, g, b]) => .3 * r + .59 * g + .11 * b;
  const expected = {
    // Equal saturation (.4), so hue and color coincide: source shifted to backdrop luminosity.
    hue: b.map(v => v + lum(a) - lum(b)), color: b.map(v => v + lum(a) - lum(b)),
    saturation: a, luminosity: a.map(v => v + lum(b) - lum(a)),
  };
  for (const [blendMode, rgb] of Object.entries(expected)) {
    const out = merge([{ imageData: image(1, 1, words(...a, 1)) }, { imageData: image(1, 1, words(...b, 1)), blendMode }], 1, 1);
    near([...out], words(...rgb, 1), 2);
  }
  // Red moved to the luminosity of near white is clipped toward gray: L + (C-L)(1-L)/(max-L).
  const l = .9, clip = c => l + (c + l - .3 - l) * (1 - l) / (1 + l - .3 - l);
  const out = merge([{ imageData: image(1, 1, words(l, l, l, 1)) },
    { imageData: image(1, 1, words(1, 0, 0, 1)), blendMode: 'color' }], 1, 1);
  near([...out], words(1, clip(0), clip(0), 1), 2);
});

test('darker and lighter color choose whole pixels by luminosity', () => {
  const base = words(.9, .1, .1, 1), top = words(.1, .6, .1, 1);
  const run = blendMode => [...merge([{ imageData: image(1, 1, base) }, { imageData: image(1, 1, top), blendMode }], 1, 1)];
  assert.deepEqual(run('darker color'), base);
  assert.deepEqual(run('lighter color'), top);
});

test('new modes honor opacity and partial backdrop coverage, and keep neighboring samples apart', () => {
  // W3C: ((1-ab)*Cs + ab*B)*as + (1-as)*ab*Cb, over the union alpha.
  const out = merge([{ imageData: image(1, 1, words(.75, .75, .75, .5)) },
    { imageData: image(1, 1, words(.25, .25, .25, 1)), blendMode: 'subtract', opacity: .5 }], 1, 1);
  const color = ((.5 * .25 + .5 * .5) * .5 + .5 * .5 * .75) / .75;
  near([...out], words(color, color, color, .75), 1);
  const ramp = Array.from({ length: 1024 }, (_, i) => [50000 + i, 50000 + i, 50000 + i, 65535]);
  const precise = merge([{ imageData: image(1024, 1, ...ramp) },
    { imageData: image(1024, 1, ...ramp.map(() => [20000, 20000, 20000, 65535])), blendMode: 'linear burn' }], 1024, 1);
  assert.equal(new Set(precise.filter((_, i) => i % 4 === 0)).size, 1024);
});
