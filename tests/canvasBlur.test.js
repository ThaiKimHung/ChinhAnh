import assert from 'node:assert/strict';
import test from 'node:test';
import { gaussianBlur } from '../src/engine/canvasBlur.js';

const W = 41, H = 31;
const image = (colour) => {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data.set(colour(x, y), (y * W + x) * 4);
  return data;
};
const at = (data, x, y) => [...data.subarray((y * W + x) * 4, (y * W + x) * 4 + 4)];

test('a flat colour keeps its colour, also where it fades out at the border', () => {
  const data = gaussianBlur(image(() => [200, 100, 50, 255]), W, H, 3);
  assert.deepEqual(at(data, 20, 15), [200, 100, 50, 255]);
  const corner = at(data, 0, 0);
  assert.ok(corner[3] < 120 && corner[3] > 30, `alpha ${corner[3]}`);
  [200, 100, 50].forEach((v, c) => assert.ok(Math.abs(corner[c] - v) <= 2));
});

test('an edge spreads like a Gaussian of the given size', () => {
  const sigma = 3;
  const data = gaussianBlur(image((x) => (x < 20 ? [0, 0, 0, 255] : [255, 255, 255, 255])), W, H, sigma);
  const row = Array.from({ length: W }, (_, x) => at(data, x, 15)[0]);
  // One sigma either side of an edge, a Gaussian is at 16% and 84%.
  assert.ok(Math.abs(row[19 - sigma] / 255 - 0.16) < 0.06, `${row[19 - sigma]}`);
  assert.ok(Math.abs(row[20 + sigma] / 255 - 0.84) < 0.06, `${row[20 + sigma]}`);
  for (let x = 8; x < 32; x++) assert.ok(row[x] >= row[x - 1]);
});

test('transparent pixels do not add their hidden colour', () => {
  const data = gaussianBlur(image((x) => (x < 20 ? [0, 255, 0, 0] : [180, 40, 40, 255])), W, H, 2);
  const [r, g, , a] = at(data, 20, 15);
  assert.ok(a > 60 && a < 200);
  assert.ok(Math.abs(r - 180) <= 2 && Math.abs(g - 40) <= 2);
});
