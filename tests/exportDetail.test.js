import assert from 'node:assert/strict';
import test from 'node:test';
import { resampleEdits } from '../src/engine/exportImage.js';

// A full-size photo of soft blobs plus fine texture that a working copy 4 times smaller cannot hold.
const SCALE = 4;
const SIDE = 96;

function random(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makePhoto() {
  const next = random(7);
  const blobs = Array.from({ length: 70 }, () => ({ x: next() * SIDE * SCALE, y: next() * SIDE * SCALE, s: (3 + next() * 7) * SCALE, a: (next() - 0.5) * 90 }));
  const waves = Array.from({ length: 6 }, () => {
    const period = 5 + next() * 4;
    const angle = next() * Math.PI;
    return { fx: (Math.cos(angle) * 2 * Math.PI) / period, fy: (Math.sin(angle) * 2 * Math.PI) / period, phase: next() * 6.28 };
  });
  const size = SIDE * SCALE;
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let value = 128;
      for (const b of blobs) value += b.a * Math.exp(-((x - b.x) ** 2 + (y - b.y) ** 2) / (2 * b.s * b.s));
      for (const w of waves) value += 10 * Math.sin(w.fx * x + w.fy * y + w.phase);
      data.set([value, value, value, 255], (y * size + x) * 4);
    }
  }
  return { width: size, height: size, data };
}

const full = makePhoto();

/** The working copy: each pixel is the mean of a SCALE × SCALE square. */
function shrunk(photo) {
  const data = new Uint8ClampedArray(SIDE * SIDE * 4);
  for (let y = 0; y < SIDE; y++) {
    for (let x = 0; x < SIDE; x++) {
      let sum = 0;
      for (let j = 0; j < SCALE; j++) for (let i = 0; i < SCALE; i++) sum += photo.data[((y * SCALE + j) * photo.width + x * SCALE + i) * 4];
      data.set([sum / SCALE ** 2, sum / SCALE ** 2, sum / SCALE ** 2, 255], (y * SIDE + x) * 4);
    }
  }
  return { width: SIDE, height: SIDE, data };
}

const working = shrunk(full);
const red = (photo, x, y) => photo.data[(y * photo.width + x) * 4];

/** The working copy at (x, y), as the export upscales it. */
function upscaled(photo, X, Y) {
  const u = Math.min(SIDE - 1, Math.max(0, (X + 0.5) / SCALE - 0.5));
  const v = Math.min(SIDE - 1, Math.max(0, (Y + 0.5) / SCALE - 0.5));
  const x0 = Math.floor(u);
  const y0 = Math.floor(v);
  const x1 = Math.min(SIDE - 1, x0 + 1);
  const y1 = Math.min(SIDE - 1, y0 + 1);
  const top = red(photo, x0, y0) * (1 - (u - x0)) + red(photo, x1, y0) * (u - x0);
  const bottom = red(photo, x0, y1) * (1 - (u - x0)) + red(photo, x1, y1) * (u - x0);
  return top * (1 - (v - y0)) + bottom * (v - y0);
}

/** Exports `edited`, and compares what comes out with what a perfect redo at full size gives. */
function compare(edited, replaceMask, source) {
  const output = { width: full.width, height: full.height, data: new Uint8ClampedArray(full.data) };
  resampleEdits(output, working, edited, null, replaceMask);
  let exported = 0;
  let plain = 0;
  let count = 0;
  for (let Y = 0; Y < full.height; Y++) {
    for (let X = 0; X < full.width; X++) {
      const mx = Math.min(SIDE - 1, Math.floor(X / SCALE));
      const my = Math.min(SIDE - 1, Math.floor(Y / SCALE));
      if (replaceMask[my * SIDE + mx] !== 255) continue;
      const [sx, sy] = source(X, Y, mx, my);
      const ideal = red(full, Math.min(full.width - 1, Math.max(0, Math.round(sx))), Math.min(full.height - 1, Math.max(0, Math.round(sy))));
      exported += Math.abs(red(output, X, Y) - ideal);
      plain += Math.abs(upscaled(edited, X, Y) - ideal);
      count++;
    }
  }
  return { exported: exported / count, plain: plain / count };
}

test('export brings back the fine detail of pixels that liquify moved', () => {
  const edited = { width: SIDE, height: SIDE, data: new Uint8ClampedArray(working.data) };
  const replaceMask = new Uint8ClampedArray(SIDE * SIDE);
  const field = new Float32Array(SIDE * SIDE * 2);
  for (let y = 0; y < SIDE; y++) {
    for (let x = 0; x < SIDE; x++) {
      const bump = Math.exp(-((x - 48) ** 2 + (y - 48) ** 2) / (2 * 9 * 9));
      const fx = -5 * bump;
      const fy = 3 * bump;
      field.set([fx, fy], (y * SIDE + x) * 2);
      const u = x + fx;
      const v = y + fy;
      const x0 = Math.floor(u);
      const y0 = Math.floor(v);
      const tx = u - x0;
      const ty = v - y0;
      const value = (red(working, x0, y0) * (1 - tx) + red(working, x0 + 1, y0) * tx) * (1 - ty)
        + (red(working, x0, y0 + 1) * (1 - tx) + red(working, x0 + 1, y0 + 1) * tx) * ty;
      edited.data.set([value, value, value, 255], (y * SIDE + x) * 4);
      if (Math.abs(fx) + Math.abs(fy) > 0.5) replaceMask[y * SIDE + x] = 255;
    }
  }
  const { exported, plain } = compare(edited, replaceMask, (X, Y, mx, my) => [X + field[(my * SIDE + mx) * 2] * SCALE, Y + field[(my * SIDE + mx) * 2 + 1] * SCALE]);
  assert.ok(exported < plain * 0.6, `exported ${exported.toFixed(2)}, upscaled edit ${plain.toFixed(2)}`);
});

test('export brings back the fine detail of pixels that were copied from far away', () => {
  const edited = { width: SIDE, height: SIDE, data: new Uint8ClampedArray(working.data) };
  const replaceMask = new Uint8ClampedArray(SIDE * SIDE);
  for (let y = 30; y < 54; y++) {
    for (let x = 10; x < 34; x++) {
      edited.data.set(working.data.subarray((y * SIDE + x + 25) * 4, (y * SIDE + x + 25) * 4 + 4), (y * SIDE + x) * 4);
      replaceMask[y * SIDE + x] = 255;
    }
  }
  const { exported, plain } = compare(edited, replaceMask, (X, Y) => [X + 25 * SCALE, Y]);
  assert.ok(exported < plain * 0.35, `exported ${exported.toFixed(2)}, upscaled edit ${plain.toFixed(2)}`);
});

test('a line that the edit removed does not come back, however sharp it is at full size', () => {
  const lines = (width) => {
    const photo = { width: SIDE * SCALE, height: SIDE * SCALE, data: new Uint8ClampedArray(SIDE * SCALE * SIDE * SCALE * 4) };
    for (let y = 0; y < photo.height; y++) {
      for (let x = 0; x < photo.width; x++) {
        const value = x >= 130 && x < 130 + width ? 200 : 100;
        photo.data.set([value, value, value, 255], (y * photo.width + x) * 4);
      }
    }
    return photo;
  };
  for (const width of [2, 6]) {
    const photo = lines(width);
    const before = shrunk(photo);
    const edited = { width: SIDE, height: SIDE, data: new Uint8ClampedArray(before.data) };
    const replaceMask = new Uint8ClampedArray(SIDE * SIDE);
    for (let y = 10; y < 54; y++) {
      for (let x = 28; x < 38; x++) {
        edited.data.set([100, 100, 100, 255], (y * SIDE + x) * 4);
        replaceMask[y * SIDE + x] = 255;
      }
    }
    const output = { width: photo.width, height: photo.height, data: new Uint8ClampedArray(photo.data) };
    resampleEdits(output, before, edited, null, replaceMask);
    let worst = 0;
    for (let Y = 20 * SCALE; Y < 44 * SCALE; Y++) {
      for (let X = 29 * SCALE; X < 37 * SCALE; X++) worst = Math.max(worst, red(output, X, Y) - 100);
    }
    assert.ok(worst <= 2, `a ${width} px line came back at ${worst}`);
  }
});

// A full-size photo of blobs and a fine crossed mesh (like lace or a veil) that the working copy only shows as a faint beat.
function makeMesh(periodA, periodB, amplitude) {
  const next = random(11);
  const size = SIDE * SCALE;
  const blobs = Array.from({ length: 60 }, () => ({ x: next() * size, y: next() * size, s: (3 + next() * 7) * SCALE, a: (next() - 0.5) * 70 }));
  const plane = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let value = 128;
      for (const b of blobs) value += b.a * Math.exp(-((x - b.x) ** 2 + (y - b.y) ** 2) / (2 * b.s * b.s));
      value += amplitude * Math.sin((2 * Math.PI * (0.8 * x + 0.6 * y)) / periodA) * Math.sin((2 * Math.PI * (-0.6 * x + 0.8 * y)) / periodB);
      plane[y * size + x] = value;
    }
  }
  return plane;
}

const image = (plane, side) => {
  const data = new Uint8ClampedArray(side * side * 4);
  plane.forEach((v, i) => data.set([v, v, v, 255], i * 4));
  return { width: side, height: side, data };
};

/** A clone stamp of `strength` over a round spot of `radius` (working pixels), copying from (dx, dy) away, made at both sizes. */
function cloneMesh(periodA, periodB, amplitude, strength, dx, dy, radius) {
  const size = SIDE * SCALE;
  const photo = makeMesh(periodA, periodB, amplitude);
  const before = new Float32Array(SIDE * SIDE);
  for (let y = 0; y < SIDE; y++) {
    for (let x = 0; x < SIDE; x++) {
      let sum = 0;
      for (let j = 0; j < SCALE; j++) for (let i = 0; i < SCALE; i++) sum += photo[(y * SCALE + j) * size + x * SCALE + i];
      before[y * SIDE + x] = sum / SCALE ** 2;
    }
  }
  const soft = (x, y) => {
    const t = Math.min(1, Math.hypot(x - 48, y - 48) / radius);
    return strength * (1 - t * t * (3 - 2 * t));
  };
  const edited = Float32Array.from(before);
  const truth = Float32Array.from(photo);
  const replaceMask = new Uint8ClampedArray(SIDE * SIDE);
  for (let y = 0; y < SIDE; y++) {
    for (let x = 0; x < SIDE; x++) {
      const k = soft(x, y);
      if (k <= 0) continue;
      edited[y * SIDE + x] = before[y * SIDE + x] * (1 - k) + before[(y + dy) * SIDE + x + dx] * k;
      replaceMask[y * SIDE + x] = 255;
    }
  }
  for (let Y = 0; Y < size; Y++) {
    for (let X = 0; X < size; X++) {
      const k = soft(X / SCALE, Y / SCALE);
      if (k > 0) truth[Y * size + X] = photo[Y * size + X] * (1 - k) + photo[(Y + dy * SCALE) * size + X + dx * SCALE] * k;
    }
  }
  const editedImage = image(edited, SIDE);
  const output = image(photo, size);
  resampleEdits(output, image(before, SIDE), editedImage, null, replaceMask);
  const sums = { out: 0, plain: 0, fineOut: 0, fineTruth: 0, count: 0 };
  const fine = (get, X, Y) => Math.abs(4 * get(X, Y) - get(X - 1, Y) - get(X + 1, Y) - get(X, Y - 1) - get(X, Y + 1));
  for (let Y = 2; Y < size - 2; Y++) {
    for (let X = 2; X < size - 2; X++) {
      if (!(replaceMask[Math.floor(Y / SCALE) * SIDE + Math.floor(X / SCALE)] > 0)) continue;
      sums.out += (red(output, X, Y) - truth[Y * size + X]) ** 2;
      sums.plain += (upscaled(editedImage, X, Y) - truth[Y * size + X]) ** 2;
      sums.fineOut += fine((a, b) => red(output, a, b), X, Y);
      sums.fineTruth += fine((a, b) => truth[b * size + a], X, Y);
      sums.count++;
    }
  }
  return { out: Math.sqrt(sums.out / sums.count), plain: Math.sqrt(sums.plain / sums.count), fineOut: sums.fineOut / sums.count, fineTruth: sums.fineTruth / sums.count };
}

test('a clone of a fine mesh never gets more detail or more error than the plain export', () => {
  // Partial strengths, near and far sources, small and large spots: whatever cannot be told for sure stays as the upscaled edit.
  for (const args of [[11, 12.7, 30, 0.7, -23, 12, 7], [8, 9, 30, 0.85, 30, -8, 9], [9, 10.3, 25, 0.5, 24, -13, 14], [11, 12.7, 20, 0.5, -23, 12, 12]]) {
    const { out, plain, fineOut, fineTruth } = cloneMesh(...args);
    assert.ok(out <= plain * 1.02, `${args}: error ${out.toFixed(2)}, upscaled edit ${plain.toFixed(2)}`);
    assert.ok(fineOut <= fineTruth * 1.05, `${args}: fine detail ${fineOut.toFixed(2)}, true edit ${fineTruth.toFixed(2)}`);
  }
});

test('a clone that is found for sure still gets its detail back, at any strength', () => {
  const { out, plain } = cloneMesh(7, 8.5, 25, 0.6, 18, 10, 8);
  assert.ok(out < plain * 0.5, `error ${out.toFixed(2)}, upscaled edit ${plain.toFixed(2)}`);
});
