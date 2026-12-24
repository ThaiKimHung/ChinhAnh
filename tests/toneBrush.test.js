import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advanceBrushStroke, createBrushStroke, penStrength } from '../src/engine/brushStroke.js';
import { TONE_RANGES, createToneStroke, toneBrushDab } from '../src/engine/toneBrush.js';

const W = 120, H = 60;
function photo(color) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data.set(color(x, y), (y * W + x) * 4);
  return { width: W, height: H, data };
}
const at = ({ data }, x, y) => [...data.subarray((y * W + x) * 4, (y * W + x) * 4 + 4)];
function paint(image, points, { mode = 'dodge', range = 'midtones', strength = 1, stroke = createToneStroke(image) } = {}) {
  const brush = createBrushStroke(...points[0], 20);
  const dab = (...a) => toneBrushDab(image, stroke, ...a, 20, strength, mode, range);
  dab(...points[0], ...points[0]);
  for (const point of points.slice(1)) advanceBrushStroke(brush, ...point, dab);
  return image;
}

test('one stroke is even, and crossing itself adds nothing', () => {
  const line = paint(photo(() => [120, 90, 60, 255]), [[20, 30], [100, 30]]);
  const row = Array.from({ length: 61 }, (_, i) => at(line, 30 + i, 30)[0]);
  assert.ok(row[0] > 140);
  assert.equal(Math.max(...row), Math.min(...row));
  const back = paint(photo(() => [120, 90, 60, 255]), [[20, 30], [100, 30], [20, 30], [100, 30]]);
  assert.deepEqual(back.data.slice(30 * W * 4 + 120, 30 * W * 4 + 360), line.data.slice(30 * W * 4 + 120, 30 * W * 4 + 360));
  const [before] = at(line, 60, 30);
  assert.ok(at(paint(line, [[20, 30], [100, 30]]), 60, 30)[0] > before, 'a new stroke builds up');
});

test('dodge lightens, burn darkens, and both keep the hue', () => {
  for (const [mode, sign] of [['dodge', 1], ['burn', -1]]) {
    const [r, g, b, a] = at(paint(photo(() => [180, 120, 60, 255]), [[60, 30]], { mode }), 60, 30);
    assert.ok(sign * (r - 180) > 15, `${mode} ${r}`);
    assert.ok(Math.abs(g / r - 120 / 180) < 0.02 && Math.abs(b / r - 60 / 180) < 0.02);
    assert.equal(a, 255);
  }
});

test('the range decides which tones change', () => {
  const change = (v, range) => at(paint(photo(() => [v, v, v, 255]), [[60, 30]], { mode: 'burn', range }), 60, 30)[0] / v;
  assert.ok(change(40, 'shadows') < 0.65 && change(220, 'shadows') === 1);
  assert.ok(change(230, 'highlights') < 0.65 && change(80, 'highlights') === 1);
  assert.ok(change(128, 'midtones') < 0.65 && change(250, 'midtones') > 0.95);
  // A tone scale keeps its order: no range may turn a darker tone into a lighter one.
  for (const range of Object.keys(TONE_RANGES)) for (const mode of ['dodge', 'burn']) for (const strength of [0.5, 1]) {
    let last = -1;
    for (let v = 0; v < 256; v++) {
      const now = at(paint(photo(() => [v, v, v, 255]), [[60, 30]], { mode, range, strength }), 60, 30)[0];
      assert.ok(now >= last, `${mode} ${range} ${strength} at ${v}: ${now} after ${last}`);
      last = now;
    }
  }
});

test('transparent pixels and pixels outside the brush stay as they are', () => {
  const image = photo(x => x < 60 ? [90, 90, 90, 0] : [90, 90, 90, 255]);
  const before = image.data.slice();
  paint(image, [[60, 30]]);
  assert.deepEqual(at(image, 55, 30), [90, 90, 90, 0]);
  assert.ok(at(image, 65, 30)[0] > 90);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (Math.hypot(x - 60, y - 30) >= 20) assert.deepEqual(at(image, x, y), [...before.subarray((y * W + x) * 4, (y * W + x) * 4 + 4)]);
  }
  paint(image, [[-50, -50]]);
});

test('only a pen changes the strength of the brush', () => {
  assert.equal(penStrength({ pointerType: 'mouse', pressure: 0.5 }), 1);
  assert.equal(penStrength({ pointerType: 'touch', pressure: 0.1 }), 1);
  assert.equal(penStrength({ pointerType: 'pen', pressure: 0.5 }), 1); // also a pen without a sensor
  assert.equal(penStrength({ pointerType: 'pen', pressure: 0.2 }), 0.4);
  assert.equal(penStrength({ pointerType: 'pen', pressure: 1 }), 1);
});
