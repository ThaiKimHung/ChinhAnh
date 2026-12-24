import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addMask, colorAlpha, subjectMaskPixels } from '../src/engine/subjectMask.js';
import { useSoftCanvas } from './softCanvas.js';

test('a subject mask keeps soft edges, and the background mask is its complement', () => {
  const alpha = new Uint8ClampedArray([0, 90, 255]);
  const coverage = data => [3, 7, 11].map(i => data[i]);
  assert.deepEqual(coverage(subjectMaskPixels(alpha, false)), [0, 90, 255]);
  assert.deepEqual(coverage(subjectMaskPixels(alpha, true)), [255, 165, 0]);
});

test('a colour mask takes in shadows of the colour, fades out and leaves other colours alone', async () => {
  const colors = [[200, 40, 40], [130, 20, 20], [205, 90, 60], [40, 90, 200], [128, 128, 128], [255, 255, 255]];
  const width = colors.length * 6, height = 6, data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let p = 0; p < width * height; p++) data.set(colors[Math.floor(p % width / 6)], p * 4);
  const pick = async (index, range) => {
    const alpha = await colorAlpha({ data, width, height }, index * 6 + 2, 2, range);
    assert.equal(alpha.length, width * height);
    return colors.map((_, i) => alpha[i * 6 + 2]);
  };
  const [red, dark, orange, ...rest] = await pick(0, 30);
  assert.equal(red, 255);
  assert.ok(dark > 100 && dark < 255 && orange > 100 && orange < 255, `${dark} ${orange}`);
  assert.deepEqual(rest, [0, 0, 0]);
  assert.deepEqual(await pick(0, 5), [255, 0, 0, 0, 0, 0]);
  assert.deepEqual(await pick(5, 30), [0, 0, 0, 0, 0, 255]);
  // At the very edge of the picture.
  assert.equal((await colorAlpha({ data, width, height }, 0, 0, 30))[0], 255);
});

test('a colour is taken from what can be seen, and there is none where the picture is transparent', async () => {
  const width = 12, height = 6, data = new Uint8ClampedArray(width * height * 4);
  for (let p = 0; p < width * height; p++) data.set(p % width < 4 ? [0, 0, 0, 0] : p % width < 8 ? [224, 64, 64, 255] : [17, 17, 17, 255], p * 4);
  const image = { data, width, height };
  assert.equal(await colorAlpha(image, 1, 3, 30), null);
  assert.deepEqual([...(await colorAlpha(image, 4, 3, 30)).slice(0, width)].map(v => v > 0), [...Array(4).fill(false), ...Array(4).fill(true), ...Array(4).fill(false)]);
  assert.equal((await colorAlpha(image, 4, 3, 30))[4], 255);
});

test('adding to a mask that hides nothing or is switched off gives the new colour alone', t => {
  useSoftCanvas(t);
  const mask = { shape: 'rect', feather: 0, invert: false, strokes: [], source: null };
  // Seen at a corner, which the rectangle hides, in the middle, and where the new colour is.
  const add = changes => {
    const alpha = new Uint8ClampedArray(100);
    alpha[99] = 255;
    addMask(alpha, { ...mask, ...changes }, 10, 10);
    return [alpha[0], alpha[55], alpha[99]];
  };
  assert.deepEqual(add({}), [0, 255, 255]);
  assert.deepEqual(add({ disabled: true }), [0, 0, 255]);
  assert.deepEqual(add({ shape: 'none' }), [0, 0, 255]);
  assert.deepEqual(add({ shape: 'none', strokes: [{ points: [[50, 50]], size: 20, restore: true }] }), [0, 0, 255]);
});
