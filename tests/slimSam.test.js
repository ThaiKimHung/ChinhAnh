import assert from 'node:assert/strict';
import test from 'node:test';
import { SAM_SIZE, chooseMask, samInputSize, samMask, samTensor } from '../src/engine/slimSam.js';

const SIDE = 256;
/** Three 256 × 256 masks of logits; `value(mask, x, y)` fills them. */
function logitsOf(value) {
  const logits = new Float32Array(3 * SIDE * SIDE);
  for (let m = 0, p = 0; m < 3; m++) {
    for (let y = 0; y < SIDE; y++) for (let x = 0; x < SIDE; x++) logits[p++] = value(m, x, y);
  }
  return logits;
}
/** Mask `m` covers the top-left `sizes[m]` × `sizes[m]` cells. */
const squares = (sizes) => logitsOf((m, x, y) => (x < sizes[m] && y < sizes[m] ? 5 : -5));

const PHOTOS = { portrait: [1200, 1600], landscape: [1600, 1066] };

test('the photo fits the model square by its longest side', () => {
  assert.deepEqual(samInputSize(1122, 1402), { width: 819, height: 1024 });
  assert.deepEqual(samInputSize(1600, 1200), { width: 1024, height: 768 });
  assert.deepEqual(samInputSize(320, 200), { width: 1024, height: 640 });
  assert.deepEqual(samInputSize(1, 5000), { width: 1, height: 1024 });
});

test('the input is planar, normalised RGB with zeros to the right and below', () => {
  const rgba = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 9, 0, 0, 255, 255, 51, 51, 51, 255]);
  const tensor = samTensor(rgba, 2, 2);
  assert.equal(tensor.length, 3 * SAM_SIZE * SAM_SIZE);
  const at = (c, x, y) => tensor[(c * SAM_SIZE + y) * SAM_SIZE + x];
  const near = (actual, byte, mean, std) => assert.ok(Math.abs(actual - (byte / 255 - mean) / std) < 1e-6, `${actual}`);
  near(at(0, 0, 0), 255, 0.485, 0.229);
  near(at(1, 0, 0), 0, 0.456, 0.224);
  near(at(1, 1, 0), 255, 0.456, 0.224);
  near(at(2, 0, 1), 255, 0.406, 0.225);
  near(at(2, 1, 1), 51, 0.406, 0.225);
  for (const c of [0, 1, 2]) {
    assert.equal(at(c, 2, 0), 0);
    assert.equal(at(c, 0, 2), 0);
    assert.equal(at(c, SAM_SIZE - 1, SAM_SIZE - 1), 0);
  }
});

test('the whole object wins over a part that scores slightly higher, not over a clearly better mask', () => {
  const input = samInputSize(1024, 1024);
  const logits = squares([200, 40, 90]); // whole, part, middle
  assert.equal(chooseMask(logits, new Float32Array([0.92, 0.96, 0.9]), input), 0);
  assert.equal(chooseMask(logits, new Float32Array([0.9, 0.96, 0.93]), input), 2, 'the whole is scored too low');
  assert.equal(chooseMask(logits, new Float32Array([0.5, 0.96, 0.6]), input), 1);
  assert.equal(chooseMask(logits, [0.91, 0.96, 0.2], input), 0, 'exactly at the margin still counts');
});

test('masks of equal size are told apart by their score', () => {
  const input = samInputSize(1024, 1024);
  const logits = squares([50, 50, 50]);
  assert.equal(chooseMask(logits, [0.93, 0.95, 0.94], input), 1);
  assert.equal(chooseMask(logits, [0.95, 0.95, 0.95], input), 0);
});

test('only the unpadded part of a mask counts towards its size', () => {
  for (const [width, height] of Object.values(PHOTOS)) {
    const input = samInputSize(width, height);
    const columns = Math.ceil(input.width / 4), rows = Math.ceil(input.height / 4);
    const inside = (x, y) => x < columns && y < rows;
    // Mask 0 is huge, but in the padding only.
    const logits = logitsOf((m, x, y) => ((m === 0 ? !inside(x, y) : m === 1 && x < 20 && y < 20) ? 5 : -5));
    assert.equal(chooseMask(logits, [0.9, 0.9, 0.9], input), 1);
  }
});

test('a result of the wrong shape or with NaN in it is refused', () => {
  const input = samInputSize(1024, 1024);
  assert.throws(() => chooseMask(squares([1, 1, 1]), [0.9, NaN, 0.9], input));
  assert.throws(() => chooseMask(squares([1, 1, 1]), [0.9, 0.9], input));
  assert.throws(() => chooseMask(new Float32Array(SIDE * SIDE), [0.9, 0.9, 0.9], input));
  assert.throws(() => chooseMask(logitsOf(() => NaN), [0.9, 0.9, 0.9], input));
});

test('masks are scaled to the photo in portrait and landscape', () => {
  for (const [name, [width, height]] of Object.entries(PHOTOS)) {
    const input = samInputSize(width, height);
    // Cells 40..100 × 30..80 of mask 1 are model pixels 160..400 × 120..320.
    const logits = logitsOf((m, x, y) => (m === 1 && x >= 40 && x < 100 && y >= 30 && y < 80 ? 5 : -5));
    const mask = samMask(logits, 1, width, height, input);
    assert.equal(mask.length, width * height);
    const sx = width / input.width, sy = height / input.height;
    const at = (modelX, modelY) => mask[Math.floor(modelY * sy) * width + Math.floor(modelX * sx)];
    for (const [x, y] of [[164, 124], [396, 316], [280, 220]]) assert.equal(at(x, y), 255, `${name} inside ${x},${y}`);
    for (const [x, y] of [[156, 220], [404, 220], [280, 116], [280, 324], [0, 0]]) assert.equal(at(x, y), 0, `${name} outside ${x},${y}`);
    let area = 0;
    for (const value of mask) if (value) area++;
    const expected = 240 * sx * 200 * sy;
    assert.ok(Math.abs(area - expected) < expected * 0.02, `${name}: ${area} vs ${expected}`);
    assert.equal(samMask(logits, 0, width, height, input).includes(255), false);
  }
});

test('the padding is never read, up to the last row and column of the photo', () => {
  for (const [width, height] of [...Object.values(PHOTOS), [320, 200], [1023, 1021]]) {
    const input = samInputSize(width, height);
    const inside = (x, y) => x < Math.ceil(input.width / 4) && y < Math.ceil(input.height / 4);
    for (const [own, padding] of [[1, -1e9], [-1, 1e9]]) {
      const mask = samMask(logitsOf((m, x, y) => (inside(x, y) ? own : padding)), 2, width, height, input);
      assert.equal(mask.every((value) => value === (own > 0 ? 255 : 0)), true, `${width}×${height}, inside ${own}`);
    }
  }
});
