import assert from 'node:assert/strict';
import test from 'node:test';
import { MODEL_SIZE, addGrain, applyOutput, fillPlain, maskAreas, matchTone, mirrored, modelInput, splitThinAreas, spread, squareAround } from '../src/engine/eraseAi.js';

const maskOf = (width, height, rects) => {
  const mask = new Uint8Array(width * height);
  for (const [x0, y0, x1, y1] of rects) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) mask[y * width + x] = 1;
  return mask;
};

test('things painted far apart are erased one by one, close ones together', () => {
  const areas = maskAreas(maskOf(400, 300, [[10, 10, 30, 20], [40, 12, 60, 30], [300, 200, 390, 299]]), 400, 300);
  assert.deepEqual(areas.map(({ x0, y0, x1, y1 }) => [x0, y0, x1, y1]), [[10, 10, 60, 30], [300, 200, 390, 299]]);
  assert.ok(areas[0].owns(15, 15) && !areas[0].owns(350, 250) && areas[1].owns(350, 250));
  assert.deepEqual(maskAreas(new Uint8Array(100), 10, 10), []);
  // Specks all over the photo are not worth a run of the model each.
  const specks = Array.from({ length: 20 }, (_, i) => [i * 100, 5, i * 100 + 3, 8]);
  const all = maskAreas(maskOf(2000, 20, specks), 2000, 20);
  assert.equal(all.length, 1);
  assert.deepEqual([all[0].x0, all[0].x1], [0, 1903]);
});

test('the model sees the surroundings of what it fills, undistorted', () => {
  assert.deepEqual(squareAround({ x0: 700, y0: 500, x1: 739, y1: 539 }, 1600, 1200), { x: 464, y: 264, side: 512 });
  // In a corner: some of it outside the photo.
  assert.deepEqual(squareAround({ x0: 0, y0: 0, x1: 40, y1: 40 }, 1600, 1200), { x: -64, y: -64, side: 512 });
  // Never much more than the photo, which is kept in the middle.
  const wide = squareAround({ x0: 0, y0: 100, x1: 1599, y1: 160 }, 1600, 400);
  assert.deepEqual(wide, { x: -200, y: -800, side: 2000 });
});

test('outside the photo it is mirrored', () => {
  assert.deepEqual(Array.from({ length: 12 }, (_, p) => mirrored(p, 4, 3) - 4), [2, 2, 1, 0, 0, 1, 2, 2, 1, 0, 0, 1]);
  assert.equal(mirrored(5, 5, 1), 5);
  assert.equal(mirrored(100, 5, 1), 5);
});

test('gaps are filled smoothly from what surrounds them', () => {
  const size = 32;
  const values = new Float32Array(size * size * 3);
  const weights = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (const [x, v] of [[0, 10], [size - 1, 50]]) {
      weights[y * size + x] = 1;
      values.fill(v, (y * size + x) * 3, (y * size + x) * 3 + 3);
    }
  }
  spread(values, weights, size);
  const row = Array.from({ length: size }, (_, x) => values[(16 * size + x) * 3]);
  assert.equal(row[0], 10);
  assert.equal(row[size - 1], 50);
  assert.ok(Math.abs(row[16] - 30) < 6, `${row[16]}`);
  row.forEach((v) => assert.ok(v >= 10 && v <= 50));
});

const N = MODEL_SIZE * MODEL_SIZE;
const square = () => Uint8Array.from({ length: N }, (_, p) => {
  const x = p % MODEL_SIZE, y = (p - x) / MODEL_SIZE;
  return x >= 200 && x < 300 && y >= 200 && y < 300 ? 1 : 0;
});

test('the model gets black holes and a mask, and only the holes are replaced', () => {
  const hole = square();
  const pixels = new Uint8ClampedArray(N * 4).fill(102);
  const input = modelInput(pixels, hole);
  const inside = 250 * MODEL_SIZE + 250, outside = 10;
  assert.deepEqual([input[inside], input[N * 3 + inside]], [0, 1]);
  assert.ok(Math.abs(input[outside] - 0.4) < 1e-6 && input[N * 3 + outside] === 0);

  // The model's tone is 10 too dark everywhere: the fill must not show as a darker square.
  const output = new Float32Array(N * 3).fill(92 / 255);
  const before = pixels.slice();
  applyOutput(pixels, hole, output);
  assert.ok(Math.abs(pixels[inside * 4] - 102) <= 1, `${pixels[inside * 4]}`);
  for (let p = 0; p < N; p += 7) if (!hole[p]) assert.equal(pixels[p * 4], before[p * 4]);
});

test('holes in a plain surface are filled without the model', () => {
  const hole = square();
  const at = (x, y) => 60 + x / 8 + y / 16;
  const gradient = () => Uint8ClampedArray.from({ length: N * 4 }, (_, i) => {
    const p = i >> 2, x = p % MODEL_SIZE;
    return hole[p] ? 250 : at(x, (p - x) / MODEL_SIZE);
  });
  const pixels = gradient();
  assert.ok(fillPlain(pixels, hole));
  for (let p = 0; p < N; p++) {
    const x = p % MODEL_SIZE;
    assert.ok(Math.abs(pixels[p * 4] - at(x, (p - x) / MODEL_SIZE)) < 2, `${p}: ${pixels[p * 4]}`);
  }
  // Not with the edge of something next to the hole.
  const edged = gradient();
  for (let p = 0; p < N; p++) if (p % MODEL_SIZE > 250 && !hole[p]) edged[p * 4] += 60;
  const before = edged.slice();
  assert.ok(!fillPlain(edged, hole));
  assert.deepEqual(edged, before);
});

test('a broken result of the model is refused', () => {
  const pixels = new Uint8ClampedArray(N * 4).fill(90);
  assert.throws(() => applyOutput(pixels, square(), new Float32Array(N * 3).fill(1)), /wrong result/);
  assert.throws(() => applyOutput(pixels, square(), new Float32Array(N * 3).fill(NaN)), /wrong result/);
});

test('a fill gets the grain of a grainy photo and none on a clean one', () => {
  const size = 80;
  const filled = Uint8Array.from({ length: size * size }, (_, p) => (p % size > 40 ? 1 : 0));
  const variance = (data) => {
    let sum = 0, n = 0;
    for (let p = 0; p < filled.length; p++) if (filled[p]) { sum += (data[p * 4] - 120) ** 2; n++; }
    return sum / n;
  };
  let seed = 3;
  const photo = (noise) => {
    const data = new Uint8ClampedArray(size * size * 4).fill(120);
    for (let p = 0; p < filled.length; p++) {
      if (filled[p]) continue;
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const d = (((seed >> 8) % 1000) / 1000 - 0.5) * noise;
      for (let c = 0; c < 3; c++) data[p * 4 + c] = 120 + d;
    }
    return { data, width: size, height: size };
  };
  const clean = photo(0);
  addGrain(clean, filled);
  assert.equal(variance(clean.data), 0);
  const grainy = photo(12); // standard deviation 3.5
  addGrain(grainy, filled);
  assert.ok(Math.sqrt(variance(grainy.data)) > 2 && Math.sqrt(variance(grainy.data)) < 5, `${Math.sqrt(variance(grainy.data))}`);
});

test('a wire across the photo is filled piece by piece, a big thing at once', () => {
  const pieces = (rects, width, height) => {
    const mask = maskOf(width, height, rects);
    const areas = maskAreas(mask, width, height);
    const parts = splitThinAreas(areas, mask, width);
    // Every painted pixel belongs to exactly one part.
    for (let p = 0; p < mask.length; p++) {
      if (mask[p]) assert.equal(parts.filter((part) => part.owns(p % width, Math.floor(p / width))).length, 1);
    }
    return parts.map(({ x0, y0, x1, y1 }) => [x0, y0, x1, y1]);
  };
  assert.deepEqual(pieces([[0, 50, 1499, 60]], 1500, 200), [[0, 50, 499, 60], [500, 50, 999, 60], [1000, 50, 1499, 60]]);
  assert.deepEqual(pieces([[50, 0, 60, 1199]], 200, 1200), [[50, 0, 60, 599], [50, 600, 60, 1199]]);
  assert.deepEqual(pieces([[100, 50, 899, 449]], 1000, 500), [[100, 50, 899, 449]]);
  assert.deepEqual(pieces([[100, 50, 400, 60]], 1000, 200), [[100, 50, 400, 60]]);
});

test('a tinted fill takes the tone of the photo around it and keeps its detail', () => {
  const pixels = new Uint8ClampedArray(N * 4);
  const hole = Uint8Array.from({ length: N }, (_, p) => (Math.abs(Math.floor(p / MODEL_SIZE) - 256) < 6 ? 1 : 0));
  for (let p = 0; p < N; p++) {
    const stripe = p % 4 < 2 ? 5 : -5;
    pixels.set(hole[p] ? [114 + stripe, 120 + stripe, 126 + stripe, 255] : [120 + stripe, 120 + stripe, 120 + stripe, 255], p * 4);
  }
  const before = pixels.slice();
  matchTone(pixels, hole);
  const p = 256 * MODEL_SIZE + 256;
  for (let c = 0; c < 3; c++) {
    assert.ok(Math.abs((pixels[p * 4 + c] + pixels[(p + 2) * 4 + c]) / 2 - 120) <= 1.5, `${c}: ${pixels[p * 4 + c]}`);
    assert.ok(Math.abs(pixels[p * 4 + c] - pixels[(p + 2) * 4 + c]) >= 9);
  }
  for (let q = 0; q < N; q += 5) if (!hole[q]) assert.equal(pixels[q * 4], before[q * 4]);
});
