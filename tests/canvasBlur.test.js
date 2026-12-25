import assert from 'node:assert/strict';
import test from 'node:test';
import { gaussianBlur, slightBlur, softPixels } from '../src/engine/canvasBlur.js';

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

/** The convolution itself, premultiplied, with nothing outside the picture. */
function gaussian(data, sigma) {
  const reach = Math.ceil(sigma * 5), weights = Array.from({ length: 2 * reach + 1 }, (_, i) => Math.exp(-((i - reach) ** 2) / (2 * sigma * sigma)));
  const total = weights.reduce((a, b) => a + b);
  let from = Float64Array.from(data, (v, i) => i % 4 === 3 ? v : v * data[i - i % 4 + 3] / 255);
  for (const [dx, dy] of [[1, 0], [0, 1]]) {
    const to = new Float64Array(from.length);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let k = -reach; k <= reach; k++) {
      const u = x + k * dx, v = y + k * dy;
      if (u < 0 || v < 0 || u >= W || v >= H) continue;
      for (let c = 0; c < 4; c++) to[(y * W + x) * 4 + c] += from[(v * W + u) * 4 + c] * weights[k + reach] / total;
    }
    from = to;
  }
  return from;
}

test('every size stays within 4 of 255 of a true Gaussian', () => {
  let seed = 7;
  const random = Array.from({ length: W * H }, () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) & 255);
  const pictures = [
    image((x) => (x < 20 ? [0, 0, 0, 255] : [255, 255, 255, 255])),
    image((x, y) => [0, 0, 0, Math.hypot(x - 15, y - 12) < 9 ? 255 : 0]),
    image((x, y) => [random[y * W + x], 90, 255 - random[y * W + x], 255]),
  ];
  for (const sigma of [0.3, 0.5, 0.8, 1.2, 1.99, 2, 3, 5.9, 6, 9, 14, 30]) for (const picture of pictures) {
    const exact = gaussian(picture, sigma), data = softPixels(picture.slice(), W, H, sigma);
    let worst = 0;
    for (let i = 0; i < data.length; i++) {
      const value = i % 4 === 3 ? data[i] : data[i] * data[i - i % 4 + 3] / 255;
      worst = Math.max(worst, Math.abs(value - exact[i]));
    }
    assert.ok(worst <= 4, `sigma ${sigma}: ${worst}`);
    const mask = softPixels(picture.slice(), W, H, sigma, true);
    for (let i = 3; i < mask.length; i += 4) assert.ok(Math.abs(mask[i] - data[i]) <= 1, 'a mask has the same alpha');
  }
});

test('floats beyond the range of a byte are not cut off', () => {
  const data = Float32Array.from({ length: W * H * 4 }, (_, i) => [-40, 300, 120, 255][i % 4]);
  for (const sigma of [1, 5]) {
    const blurred = gaussianBlur(data.slice(), W, H, sigma);
    [-40, 300, 120].forEach((v, c) => assert.ok(Math.abs(at(blurred, 20, 15)[c] - v) < 0.01));
  }
});

test('a slight blur is close to a Gaussian, also beside transparent pixels and at the edges', () => {
  const width = 40, height = 30, data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set([128 + 90 * Math.sin(i), 128 + 90 * Math.cos(i / 9), i % 251, i % 28 ? 255 : 60], i);
  const before = data.slice();
  assert.deepEqual(slightBlur(data, width, height, 0), before);
  for (const sigma of [.5, .67, .79]) {
    const mine = slightBlur(data, width, height, sigma), exact = gaussianBlur(data.slice(), width, height, sigma);
    const off = other => Math.sqrt(mine.reduce((sum, v, i) => sum + (v - other[i]) ** 2, 0) / mine.length);
    assert.ok(off(exact) < off(data) * .2, `${sigma}: ${off(exact)} of ${off(data)}`);
  }
  assert.deepEqual(data, before);
  // Stripes one pixel wide fade; they must not turn over.
  const stripes = data.map((_, i) => i % 4 === 3 || i % 8 < 4 ? 255 : 0), at = (15 * width + 20) * 4;
  const contrast = pixels => pixels[at] - pixels[at + 4];
  const [mine, exact] = [slightBlur, gaussianBlur].map(blur => contrast(blur(stripes.slice(), width, height, .79)));
  assert.ok(mine > 0 && Math.abs(mine - exact) < 15, `${mine} ${exact}`);
});
