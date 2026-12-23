import assert from 'node:assert/strict';
import test from 'node:test';
import { applySkinBrushStroke } from '../src/engine/imagePipeline.js';
import { resampleEdits } from '../src/engine/exportImage.js';

// Skin-like full-size photo: smooth tone, fine pores that the working copy cannot hold, and one small dark blemish.
const SCALE = 4;
const SIDE = 64;
const FULL = SIDE * SCALE;
const SPOT = { x: 32 * SCALE + 1, y: 32 * SCALE + 2 };

function makeSkin(blemish) {
  let state = 5;
  const next = () => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
  const data = new Uint8ClampedArray(FULL * FULL * 4);
  for (let y = 0; y < FULL; y++) {
    for (let x = 0; x < FULL; x++) {
      const spot = blemish ? 45 * Math.exp(-((x - SPOT.x) ** 2 + (y - SPOT.y) ** 2) / (2 * 2.2 * 2.2)) : 0;
      const value = 170 + x * 0.05 + (next() - 0.5) * 14 - spot;
      data.set([value, value * 0.8, value * 0.7, 255], (y * FULL + x) * 4);
    }
  }
  return { width: FULL, height: FULL, data };
}

function shrink(photo) {
  const data = new Uint8ClampedArray(SIDE * SIDE * 4);
  for (let y = 0; y < SIDE; y++) {
    for (let x = 0; x < SIDE; x++) {
      for (let c = 0; c < 4; c++) {
        let sum = 0;
        for (let j = 0; j < SCALE; j++) for (let i = 0; i < SCALE; i++) sum += photo.data[((y * SCALE + j) * FULL + x * SCALE + i) * 4 + c];
        data[(y * SIDE + x) * 4 + c] = sum / SCALE ** 2;
      }
    }
  }
  return { width: SIDE, height: SIDE, data };
}

/** Heals with a stroke through (cx, cy), then exports at full size. */
function heal(strength, passes, wholeDab = false) {
  const full = makeSkin(true);
  const before = shrink(full);
  const edited = { width: SIDE, height: SIDE, data: new Uint8ClampedArray(before.data) };
  const mask = new Uint8ClampedArray(SIDE * SIDE);
  for (let pass = 0; pass < passes; pass++) {
    for (let x = 28; x <= 36; x += 2) applySkinBrushStroke(edited, before, x, 32, 9, strength, 'heal', null, mask);
  }
  if (wholeDab) mask.forEach((v, i) => { if (v) mask[i] = 255; }); // what the export did before
  const output = { width: FULL, height: FULL, data: new Uint8ClampedArray(full.data) };
  resampleEdits(output, before, edited, null, mask);
  return { output, full, mask };
}

const red = (photo, x, y) => photo.data[(y * photo.width + x) * 4];

/** Mean red inside a ring of the full-size photo around the blemish (not including it). */
function around(photo) {
  let sum = 0;
  let count = 0;
  for (let y = SPOT.y - 10; y <= SPOT.y + 10; y++) {
    for (let x = SPOT.x - 10; x <= SPOT.x + 10; x++) {
      const d = Math.hypot(x - SPOT.x, y - SPOT.y);
      if (d > 7) {
        sum += red(photo, x, y);
        count++;
      }
    }
  }
  return sum / count;
}

/** Mean absolute difference between neighbouring pixels over the dab (pore detail), away from the blemish. */
function pores(photo) {
  let sum = 0;
  let count = 0;
  for (let y = 26 * SCALE; y < 38 * SCALE; y++) {
    for (let x = 26 * SCALE; x < 38 * SCALE; x++) {
      if (Math.hypot(x - SPOT.x, y - SPOT.y) < 9) continue;
      sum += Math.abs(red(photo, x, y) - red(photo, x + 1, y));
      count++;
    }
  }
  return sum / count;
}

test('a blemish that was healed away does not come back in the full-size export', () => {
  const { output, full } = heal(1, 3);
  const depth = around(full) - red(full, SPOT.x, SPOT.y);
  const left = around(output) - red(output, SPOT.x, SPOT.y);
  assert.ok(depth > 30, `the blemish is ${depth.toFixed(1)} deep`);
  assert.ok(left < depth * 0.25, `${left.toFixed(1)} of ${depth.toFixed(1)} is left`);
});

test('a light touch of the heal brush keeps the pores of the full-size photo', () => {
  const { output, full } = heal(0.5, 1);
  const whole = heal(0.5, 1, true).output;
  assert.ok(pores(output) > pores(whole) * 1.3, `pores ${pores(output).toFixed(2)}, whole dab replaced ${pores(whole).toFixed(2)}, photo ${pores(full).toFixed(2)}`);
});

test('the heal brush marks a pixel as replaced as much as it changed it', () => {
  const edited = { width: 40, height: 40, data: new Uint8ClampedArray(40 * 40 * 4).fill(200) };
  const mask = new Uint8ClampedArray(40 * 40);
  applySkinBrushStroke(edited, null, 20, 20, 10, 0.5, 'heal', null, mask);
  const center = mask[20 * 40 + 20];
  assert.ok(center > 0 && center < 255, `middle ${center}`);
  assert.ok(mask[20 * 40 + 27] < center, 'less towards the rim');
  assert.equal(mask[20 * 40 + 35], 0);
});
