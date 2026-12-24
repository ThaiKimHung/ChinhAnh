import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLayer, prepareLayers, placedVectorMask, renderLayers } from '../src/engine/layers.js';
import { defaultEffect } from '../src/engine/layerEffects.js';
import { exportPsd } from '../src/engine/psdExport.js';
import { softCanvas, useSoftCanvas } from './softCanvas.js';

const rgba = canvas => canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
const full = { x: 50, y: 50, width: 100, height: 100 };
function preview(base, layers) {
  const canvas = softCanvas(base.width, base.height);
  canvas.getContext('2d').drawImage(base, 0, 0);
  renderLayers(canvas.getContext('2d'), layers);
  return canvas;
}
// The preview and the 16-bit composite of the same document.
async function both(base, layers) {
  await prepareLayers(layers);
  const composite = preview(base, layers);
  const precise = await exportPsd({ base, composite, layers, bits: 16, pixelsOnly: true });
  return [rgba(composite), precise.data];
}
function agree(eight, sixteen, limit = 1.5) {
  for (const [i, v] of eight.entries()) assert.ok(Math.abs(sixteen[i] / 257 - v) <= limit, `${i}: ${sixteen[i] / 257} is not ${v}`);
}

test('a clipped shape is drawn only on its base, with the opacity of the base', async t => {
  useSoftCanvas(t);
  const base = createLayer('rect', { x: 50, y: 50, width: 50, height: 50, color: '#204060', opacity: 50 });
  const clipped = createLayer('rect', { ...full, color: '#ff0000', clipping: true });
  const [eight, sixteen] = await both(softCanvas(8, 8, '#ffffff'), [base, clipped]);
  assert.deepEqual([...eight.slice(0, 4)], [255, 255, 255, 255]);
  const middle = (4 * 8 + 4) * 4;
  assert.deepEqual([...eight.slice(middle, middle + 4)], [255, 128, 128, 255]);
  agree(eight, sixteen);
});

test('blend, translucent bases, rotation and masks agree between preview and 16-bit composite', async t => {
  useSoftCanvas(t);
  const layers = [
    createLayer('ellipse', { x: 45, y: 55, width: 60, height: 60, color: '#6080a0', rotation: 30, blend: 'multiply', opacity: 80 }),
    createLayer('rect', { x: 60, y: 50, width: 60, height: 100, color: '#c0d020', clipping: true, blend: 'screen', opacity: 70 }),
    createLayer('adjustment', { adjustment: { type: 'invert' }, clipping: true, opacity: 40 }),
    createLayer('rect', { x: 50, y: 25, width: 100, height: 50, color: '#ffffff', clipping: true, blend: 'difference', visible: false }),
  ];
  const [eight, sixteen] = await both(softCanvas(20, 16, '#e0c0a0'), layers);
  agree(eight, sixteen, 2.5);
  const without = rgba(preview(softCanvas(20, 16, '#e0c0a0'), layers.slice(0, 1)));
  assert.notDeepEqual(eight, without);
  // Nothing leaks outside the base.
  assert.deepEqual([...eight.slice(0, 4)], [224, 192, 160, 255]);
});

test('hidden bases hide clipped layers, and clipping without a base follows the background', async t => {
  useSoftCanvas(t);
  const clipped = createLayer('rect', { ...full, color: '#ff0000', clipping: true });
  const [hidden, precise] = await both(softCanvas(2, 2, '#336699'), [createLayer('rect', { ...full, visible: false }), clipped]);
  assert.deepEqual([...hidden.slice(0, 4)], [51, 102, 153, 255]);
  agree(hidden, precise);
  const background = softCanvas(2, 1);
  background.getContext('2d').fillRect(0, 0, 1, 1);
  const [eight, sixteen] = await both(background, [clipped]);
  assert.deepEqual([...eight], [255, 0, 0, 255, 0, 0, 0, 0]);
  agree(eight, sixteen);
});

test('layers clipped to an adjustment stay when it is hidden or fully transparent', async t => {
  useSoftCanvas(t);
  const invert = { adjustment: { type: 'invert' } };
  for (const off of [{ visible: false }, { opacity: 0 }]) {
    const layers = [createLayer('rect', { ...full, width: 50, x: 25, color: '#336699' }), createLayer('adjustment', { ...invert, ...off }),
      createLayer('adjustment', { ...invert, clipping: true }), createLayer('rect', { ...full, height: 50, y: 25, color: '#ff0000', opacity: 50, clipping: true })];
    const [eight, sixteen] = await both(softCanvas(2, 2, '#ffffff'), layers);
    assert.deepEqual([...eight.slice(8)], [204, 153, 102, 255, 0, 0, 0, 255]);
    assert.deepEqual([...eight.slice(0, 3)].map(v => Math.round(v)), [230, 76, 51]);
    agree(eight, sixteen);
  }
});

test('interior effects of the base cover clipped shapes, also where the base leaves the canvas', async t => {
  useSoftCanvas(t);
  const fill = { ...defaultEffect('solidFill'), opacity: .5, color: { r: 0, g: 0, b: 255 } };
  const layers = [
    createLayer('rect', { x: 0, y: 50, width: 100, height: 50, color: '#00ff00', effects: { solidFill: [fill] } }),
    createLayer('rect', { ...full, color: '#ff0000', clipping: true }),
  ];
  const [eight, sixteen] = await both(softCanvas(8, 8, '#ffffff'), layers);
  assert.deepEqual([...eight.slice(4 * 8 * 4, 4 * 8 * 4 + 4)], [128, 0, 128, 255]);
  assert.deepEqual([...eight.slice(4 * 8 * 4 + 28, 4 * 8 * 4 + 32)], [255, 255, 255, 255]);
  agree(eight, sixteen);
});

const knots = (...points) => points.map(([x, y]) => ({ linked: false, points: [x, y, x, y, x, y] }));
const square = (l, t, r, b, operation = 'combine') =>
  ({ open: false, operation, fillRule: 'non-zero', knots: knots([l, t], [r, t], [r, b], [l, b]) });
const photoUrl = 'data:image/png;base64,AA==';
const frame = { width: 10, height: 10, x: 50, y: 50, w: 100, h: 100, rotation: 0 };

test('a vector mask hides photo pixels in both renderers and multiplies with the layer mask', async t => {
  useSoftCanvas(t, { [photoUrl]: softCanvas(10, 10, '#ff0000') });
  const photo = createLayer('photo', { ...full, source: photoUrl, fit: 'contain', vectorFrame: frame,
    vectorMask: { paths: [square(2, 2, 8, 7.5), square(4, 4, 12, 6, 'subtract')] } });
  const [eight, sixteen] = await both(softCanvas(10, 10, '#ffffff'), [photo]);
  const green = (x, y) => eight[(y * 10 + x) * 4 + 1];
  assert.deepEqual([green(1, 3), green(2, 2), green(5, 5), green(9, 5), green(3, 5), green(3, 7)], [255, 0, 255, 255, 0, 128]);
  agree(eight, sixteen);
  const both2 = await both(softCanvas(10, 10, '#ffffff'), [{ ...photo, mask: { ...photo.mask, shape: 'rect',
    strokes: [{ size: 30, points: [[25, 25]], restore: false }] } }]);
  assert.equal(both2[0][(2 * 10 + 2) * 4 + 1], 255);
  agree(...both2, 25); // the antialiased edge of a 1.5 px brush differs slightly
});

test('inverted, all-pixel and disabled vector masks', async t => {
  const black = 'data:image/png;base64,AAA=';
  useSoftCanvas(t, { [black]: softCanvas(10, 10, '#000000') });
  const at = async mask => {
    const [eight, sixteen] = await both(softCanvas(10, 10, '#ffffff'),
      [createLayer('photo', { ...full, source: black, vectorFrame: frame, vectorMask: mask })]);
    agree(eight, sixteen);
    return [eight[(1 * 10 + 1) * 4], eight[(5 * 10 + 5) * 4]];
  };
  const paths = [square(3, 3, 7, 7)];
  assert.deepEqual(await at({ paths }), [255, 0]);
  assert.deepEqual(await at({ paths, invert: true }), [0, 255]);
  assert.deepEqual(await at({ paths: [square(3, 3, 7, 7, 'subtract')], fillStartsWithAllPixels: true }), [0, 255]);
  assert.deepEqual(await at({ paths, disable: true }), [0, 0]);
});

test('a linked vector mask follows the layer and the document size; an untouched one stays identical', () => {
  const vectorMask = { paths: [square(2, 2, 4, 4)] };
  const layer = createLayer('photo', { x: 30, y: 30, width: 20, height: 20, vectorMask,
    vectorFrame: { width: 10, height: 10, x: 30, y: 30, w: 20, h: 20, rotation: 0 } });
  assert.equal(placedVectorMask(layer, 10, 10), vectorMask);
  const corner = (l, w, h, i = 0) => placedVectorMask(l, w, h).paths[0].knots[i].points.slice(2, 4).map(v => Math.round(v * 1e6) / 1e6);
  assert.deepEqual(corner(layer, 20, 40), [4, 8]);
  assert.deepEqual(corner({ ...layer, x: 60, width: 40 }, 10, 10), [4, 2]);
  assert.deepEqual(corner({ ...layer, rotation: 90 }, 10, 10), [4, 2]);
  assert.deepEqual(corner({ ...layer, x: 60, vectorMask: { ...vectorMask, notLink: true } }, 20, 20), [4, 4]);
  assert.equal(vectorMask.paths[0].knots[0].points[0], 2);
});

test('a width with a rounding error adds no pale line along a vector mask', async t => {
  const black = 'data:image/png;base64,AAAA', width = 20 * 100 / 30; // 20.000000000000004 of 30 px
  assert.ok(30 * width / 100 > 20);
  useSoftCanvas(t, { [black]: softCanvas(20, 4, '#000000') });
  const at = async layer => rgba(preview(softCanvas(30, 4, '#ffffff'), [await prepareLayers([layer]) && layer])).filter((_, i) => i % 4 === 0).slice(16, 23);
  const photo = createLayer('photo', { x: width / 2, y: 50, width, height: 100, source: black, fit: 'cover',
    vectorFrame: { ...frame, width: 30, height: 4 }, vectorMask: { paths: [square(-5, -5, 40, 9)] } });
  assert.deepEqual([...await at(photo)], [0, 0, 0, 0, 255, 255, 255]);
  // A real fraction still gets its own pixel.
  const wider = await at({ ...photo, x: 20.5 * 50 / 30, width: 20.5 * 100 / 30 });
  assert.ok(wider[4] > 100 && wider[4] < 150, `${wider}`);
});

test('a clipped adjustment also changes the styles of its base', async t => {
  useSoftCanvas(t);
  const fill = { ...defaultEffect('solidFill'), opacity: 1, color: { r: 0, g: 0, b: 255 } };
  const [eight, sixteen] = await both(softCanvas(4, 4, '#ffffff'), [
    createLayer('rect', { x: 25, y: 50, width: 50, height: 100, color: '#00ff00', effects: { solidFill: [fill] } }),
    createLayer('adjustment', { adjustment: { type: 'invert' }, clipping: true })]);
  assert.deepEqual([...eight.slice(0, 4), ...eight.slice(12, 16)], [255, 255, 0, 255, 255, 255, 255, 255]);
  agree(eight, sixteen);
});

test('a blended adjustment without a mask fades by its opacity', async t => {
  useSoftCanvas(t);
  const at = async opacity => {
    const [eight, sixteen] = await both(softCanvas(2, 2, '#c08040'),
      [createLayer('adjustment', { adjustment: { type: 'invert' }, blend: 'multiply', opacity })]);
    agree(eight, sixteen);
    return [...eight.slice(0, 3)];
  };
  // Multiplied by the inverted color: 192 * 63 / 255 and so on, then a quarter of the way there.
  (await at(100)).forEach((v, i) => assert.ok(Math.abs(v - [47, 64, 48][i]) <= 1));
  (await at(25)).forEach((v, i) => assert.ok(Math.abs(v - [156, 112, 60][i]) <= 1, `${v}`));
});
