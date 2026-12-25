import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compositeEffects16 } from '../src/engine/effects16.js';
import { preparePixels } from '../src/engine/psdPixels.js';
import { defaultEffect, effectNames, singleEffect } from '../src/engine/layerEffects.js';

function sample(width, height, alpha = 65535) {
  const data = new Uint16Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set([21000, 21001, 21002, alpha], i);
  return { width, height, data };
}

test('full precision overlay retains adjacent samples and mask coverage', () => {
  const imageData = sample(2, 1);
  const out = new Uint16Array(8);
  const solid = { ...defaultEffect('solidFill'), color: { r: 0, g: 0, b: 0 }, opacity: .25 };
  compositeEffects16(out, 2, 1, { imageData, effects: { solidFill: [solid] } }, x => x ? 32768 / 65535 : 1);
  assert.deepEqual([...out], [15750, 15751, 15752, 65535, 15750, 15751, 15752, 32768]);
  assert.equal(imageData.data[0], 21000);
});

test('a wide gradient renders more than 256 distinct channel values', () => {
  const imageData = sample(1024, 1);
  const out = new Uint16Array(imageData.data.length);
  const fill = { ...defaultEffect('gradientOverlay'), angle: 0 };
  compositeEffects16(out, 1024, 1, { imageData, effects: { gradientOverlay: [fill] } });
  assert.equal(new Set(out.filter((_, i) => i % 4 === 1)).size, 1024);
});

test('PSD merge applies gradient to masked vector shape without reading the display canvas', () => {
  const vector = {
    imageData: sample(1025, 1), vectorFill: { type: 'color' }, vectorMask: { paths: [] },
    mask: { imageData: sample(1024, 1), defaultColor: 0 },
    effects: { gradientOverlay: [{ ...defaultEffect('gradientOverlay'), angle: 0 }] },
  };
  vector.mask.imageData.data.fill(65535);
  const warnings = new Set();
  const children = [{ imageData: sample(1025, 1) }, vector];
  const merged = preparePixels(children, { width: 1025, height: 1 }, null, 16, 'srgb', warnings);
  assert.equal(warnings.size, 0);
  assert.equal(new Set(merged.data.subarray(0, 4096).filter((_, i) => i % 4 === 1)).size, 1024);
  assert.deepEqual([...merged.data.slice(-4)], [21000, 21001, 21002, 65535]);
});

test('all nine styles affect the composite but leave source and descriptor unchanged', () => {
  for (const kind of Object.keys(effectNames)) {
    const imageData = sample(35, 27);
    const out = new Uint16Array(72 * 64 * 4);
    const child = { imageData, left: 16, top: 14 };
    const expected = out.slice();
    compositeEffects16(expected, 72, 64, child);
    const effect = defaultEffect(kind);
    child.effects = { [kind]: singleEffect(kind) ? effect : [effect] };
    const copy = structuredClone(child);
    compositeEffects16(out, 72, 64, child);
    assert.ok(out.some((v, i) => v !== expected[i]), kind);
    assert.deepEqual(child, copy);
  }
});

test('disabled effects preserve exact 16-bit alpha, including partially offscreen layers', () => {
  const imageData = sample(4, 4, 39527);
  const out = new Uint16Array(8);
  compositeEffects16(out, 2, 1, { left: -3, top: -1, imageData,
    effects: { disabled: true, stroke: [defaultEffect('stroke')] } });
  assert.deepEqual([...out], [21000, 21001, 21002, 39527, 0, 0, 0, 0]);
});

test('a fill colors translucent artwork and leaves the shadow below it alone', () => {
  const shadow = { ...defaultEffect('dropShadow'), color: { r: 0, g: 0, b: 0 }, opacity: 1, blendMode: 'normal', distance: { value: 0 }, size: { value: 0 } };
  const solid = { ...defaultEffect('solidFill'), color: { r: 255, g: 0, b: 0 }, opacity: 1 };
  const out = new Uint16Array(4);
  compositeEffects16(out, 1, 1, { imageData: sample(1, 1, 32768), effects: { dropShadow: [shadow], solidFill: [solid] } });
  // Half covered by red artwork, and a quarter by the shadow that shows through.
  assert.ok(Math.abs(out[0] / 65535 - 2 / 3) < .001, `${out}`);
  assert.deepEqual([out[1], out[2]], [0, 0]);
  assert.ok(Math.abs(out[3] / 65535 - .75) < .001);
});

test('Fill fades the artwork but not its styles, and no shadow shows through', () => {
  const blue = { ...defaultEffect('solidFill'), color: { r: 0, g: 0, b: 255 }, opacity: 1, blendMode: 'normal' };
  const shadow = { ...defaultEffect('dropShadow'), opacity: 1, blendMode: 'normal', size: { value: 0 }, distance: { value: 0 } };
  const run = (fillOpacity, effects, alpha = 65535) => {
    const out = new Uint16Array(4 * 25).fill(65535);
    compositeEffects16(out, 5, 5, { imageData: sample(5, 5, alpha), fillOpacity, effects });
    return [...out.slice(48, 51)].map(v => Math.round(v / 257));
  };
  for (const fill of [1, .5, 0]) assert.deepEqual(run(fill, { solidFill: [blue], dropShadow: [shadow] }), [0, 0, 255], `${fill}`);
  // Half of the overlay over the artwork, half of it over what is below.
  assert.deepEqual(run(0, { solidFill: [{ ...blue, opacity: .5 }], dropShadow: [shadow] }), [127, 127, 255]);
  assert.deepEqual(run(0, { dropShadow: [shadow] }), [255, 255, 255]);
  assert.deepEqual(run(0, { dropShadow: [{ ...shadow, layerConceals: false }] }), [0, 0, 0]);
  // As without Fill, translucent artwork lets half of the shadow show through half of itself.
  assert.deepEqual(run(.999, { solidFill: [blue], dropShadow: [shadow] }, 32768), run(1, { solidFill: [blue], dropShadow: [shadow] }, 32768));
});
