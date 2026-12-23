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
