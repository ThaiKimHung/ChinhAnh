import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLayer, prepareLayers, renderLayers } from '../src/engine/layers.js';
import { hasMask, maskFrom } from '../src/engine/subjectMask.js';
import { softCanvas } from './softCanvas.js';
import { usePsdCanvas } from './psdCanvas.js';

const W = 40, H = 30;
const addFileReader = t => {
  globalThis.FileReader = class { readAsDataURL(blob) { blob.text().then(text => { this.result = text; this.onload(); }); } };
  t.after(() => { delete globalThis.FileReader; });
};
/** How much of each pixel of the page a black layer covers. */
async function covered(layer) {
  await prepareLayers([layer]);
  const canvas = softCanvas(W, H, '#ffffff');
  renderLayers(canvas.getContext('2d'), [layer]);
  return Array.from({ length: W * H }, (_, p) => 1 - canvas.pixels[p * 4]);
}
const black = properties => createLayer('rect', { color: '#000000', ...properties });

test('a copied mask hides the same part of the page on a layer with another frame, and its inverse the rest', async t => {
  usePsdCanvas(t);
  addFileReader(t);
  const strokes = [{ points: [[20, 50], [60, 50]], size: 30, restore: false }];
  const from = black({ x: 45, y: 50, width: 60, height: 70, rotation: 20, mask: { shape: 'ellipse', strokes } });
  const shape = await covered(from);
  for (const frame of [{ x: 60, y: 45, width: 80, height: 60 }, { x: 50, y: 50, width: 100, height: 100, rotation: 90 }, { x: 45, y: 50, width: 60, height: 70 }]) {
    const to = black(frame), bare = await covered(to);
    for (const invert of [false, true]) {
      const result = await covered({ ...to, mask: await maskFrom(from, to, W, H, invert) });
      let error = 0, seen = 0;
      for (const [p, v] of result.entries()) {
        const expected = bare[p] * (invert ? 1 - shape[p] : shape[p]);
        error += Math.abs(v - expected);
        seen += expected;
        // Soft edges are sampled twice.
        assert.ok(Math.abs(v - expected) < .5, `${JSON.stringify(frame)} ${invert}: ${v} is not ${expected} at ${p % W}, ${Math.floor(p / W)}`);
      }
      assert.ok(seen > 100 && error / seen < .1, `${error} of ${seen}`);
    }
  }
});

test('the mask of an adjustment is that of the page, wherever the layer says it is', async t => {
  usePsdCanvas(t);
  addFileReader(t);
  const mask = { shape: 'rect', feather: 20, strokes: [], invert: false };
  const from = createLayer('adjustment', { x: 58, mask }), to = createLayer('adjustment');
  const copy = await maskFrom(from, to, W, H, false);
  assert.deepEqual(copy, { ...from.mask, disabled: false }); // still a shape with a soft edge
  assert.notEqual(copy, from.mask);
  const layer = black({ width: 50, height: 100, x: 25 });
  const result = await covered({ ...layer, mask: await maskFrom(from, layer, W, H, false) });
  assert.ok(result[15 * W + 1] < .1 && result[15 * W + 15] > .9 && result[15 * W + 25] === 0);
});

test('only a layer that hides something has a mask to copy', () => {
  const layer = createLayer('rect');
  assert.equal(hasMask(layer), false);
  assert.equal(hasMask({ ...layer, mask: { ...layer.mask, feather: 5 } }), false);
  assert.equal(hasMask({ ...layer, mask: { ...layer.mask, shape: 'rect' } }), true);
  assert.equal(hasMask({ ...layer, mask: { ...layer.mask, strokes: [{ points: [[1, 1]], size: 2 }] } }), true);
});

test('a mask that is switched off is copied switched on, whatever the frame', async t => {
  usePsdCanvas(t);
  addFileReader(t);
  const from = black({ mask: { shape: 'rect', disabled: true } });
  for (const to of [black(), black({ width: 60 })]) {
    const mask = await maskFrom(from, to, W, H, false);
    assert.ok(!mask.disabled);
    assert.equal((await covered({ ...to, mask }))[15 * W + 20], 1);
  }
});
