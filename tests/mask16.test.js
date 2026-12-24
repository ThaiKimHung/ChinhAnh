import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initializeCanvas, readPsd } from 'ag-psd';
import { createLayer, paintMask, prepareLayers } from '../src/engine/layers.js';
import { exportPsd } from '../src/engine/psdExport.js';
import { layerMask16, paintMask16 } from '../src/engine/mask16.js';
import { softCanvas, useSoftCanvas } from './softCanvas.js';

const mask = properties => ({ shape: 'none', invert: false, feather: 0, strokes: [], ...properties });
const strokes = [
  { size: 25, points: [[20, 20], [50, 35], [80, 30]], restore: false },
  { size: 12, points: [[50, 10], [50, 90], [52, 40]], restore: true },
  { size: 30, points: [[75, 75], [75, 75]], restore: false },
  { size: 9, points: [[-10, 60], [110, 66]], restore: false },
];

test('shapes, brush strokes and inversion match the 8-bit canvas away from edges', t => {
  useSoftCanvas(t);
  for (const shape of ['none', 'rect', 'ellipse']) for (const invert of [false, true]) {
    const canvas = softCanvas(64, 48);
    paintMask(canvas.getContext('2d'), mask({ shape, invert, strokes }), 64, 48);
    const { data } = canvas.getContext('2d').getImageData(0, 0, 64, 48);
    const precise = paintMask16(mask({ shape, invert, strokes }), 64, 48);
    let edges = 0;
    for (let i = 0; i < precise.length; i++) {
      const v = data[i * 4 + 3];
      if (v === 0 || v === 255) assert.ok(Math.abs(precise[i] / 257 - v) <= 12, `${shape} ${invert} ${i}: ${precise[i] / 257} is not ${v}`);
      else {
        edges++;
        assert.ok(Math.abs(precise[i] / 257 - v) <= 40, `${shape} ${invert} edge ${i}: ${precise[i] / 257} is not ${v}`);
      }
    }
    assert.ok(edges > 20 && edges < 700);
    const exact = precise.filter((v, i) => v === data[i * 4 + 3] * 257).length;
    assert.ok(exact > precise.length * .75, `${exact}`);
  }
});

test('feather follows a Gaussian edge with more than 8-bit resolution', () => {
  const size = 1000, feather = 40;
  const row = paintMask16(mask({ shape: 'rect', feather }), size, size).subarray(500 * size, 501 * size);
  // Integral of the normal distribution, from a numeric sum.
  const edge = x => {
    let sum = 0;
    for (let v = -300; v < x; v += .05) sum += Math.exp(-(v * v) / (2 * feather * feather)) * .05;
    return sum / (feather * Math.sqrt(2 * Math.PI));
  };
  for (const x of [20, 60, 80, 100, 120, 150, 200]) {
    assert.ok(Math.abs(row[x] / 257 - 255 * edge(x + .5 - 100)) < 2, `${x}: ${row[x] / 257}`);
  }
  assert.equal(row[500], 65535);
  assert.ok(new Set(row.subarray(0, 400)).size > 200);
  const steps = [...row.subarray(60, 140)].map((v, i) => row[61 + i] - v);
  assert.ok(steps.some(step => step % 257), 'values between 8-bit levels');
});

// Coverage of an imported 16-bit mask over a 40 x 40 document.
function imported(properties = {}) {
  const samples = new Uint16Array(20 * 20 * 4).map((_, i) => i % 4 === 3 ? 65535 : 20000 + (i >> 2));
  const initial = mask({ source: 'data:image/png;base64,NATIVE=' });
  return createLayer('photo', { x: 50, y: 50, width: 50, height: 50, mask: initial,
    nativeMask: { mask: { imageData: { width: 20, height: 20, data: samples }, left: 10, top: 10, defaultColor: 0 },
      width: 40, height: 40, x: 50, y: 50, w: 50, h: 50, rotation: 0, initial }, ...properties });
}
const geometry = (properties = {}) =>
  ({ w: 20, h: 20, x: 20, y: 20, c: 1, s: 0, left: 10, top: 10, rw: 20, rh: 20, ...properties });
const erase = { size: 20, points: [[25, 25]], restore: false };

test('strokes on a native 16-bit mask keep every untouched sample', () => {
  const layer = imported();
  layer.mask = { ...layer.mask, strokes: [erase] };
  const { data, width } = layerMask16(layer, geometry());
  assert.equal(width, 20);
  assert.equal(data[(5 * 20 + 5) * 4], 0);
  for (let i = 200; i < 400; i++) assert.deepEqual([...data.slice(i * 4, i * 4 + 4)], [20000 + i, 20000 + i, 20000 + i, 65535]);
  assert.equal(layer.nativeMask.mask.imageData.data[0], 20000);
});

test('native strokes made by the app are not painted twice, and a moved layer still uses the samples', () => {
  const layer = imported();
  const first = { size: 10, points: [[90, 90]], restore: false };
  layer.nativeMask.initial = { ...layer.mask, strokes: [first] };
  layer.mask = { ...layer.mask, strokes: [first, erase] };
  const { data } = layerMask16(layer, geometry());
  assert.equal(data[(18 * 20 + 18) * 4], 20000 + 18 * 20 + 18);
  assert.equal(data[(5 * 20 + 5) * 4], 0);
  const moved = layerMask16({ ...layer, x: 60 }, geometry({ x: 24, left: 14 }));
  assert.deepEqual(moved.data, data);
});

test('an 8-bit source is expanded and fractional layer edges are antialiased', async t => {
  const url = 'data:image/png;base64,HALF';
  const source = softCanvas(4, 4);
  source.pixels.fill(128 / 255);
  useSoftCanvas(t, { [url]: source });
  const layer = createLayer('rect', { mask: { source: url } });
  await prepareLayers([layer]);
  const g = { w: 4, h: 4, x: 3.5, y: 2, c: 1, s: 0, left: 1, top: 0, rw: 5, rh: 4 };
  const { data } = layerMask16(layer, g);
  const row = [0, 1, 2, 3, 4].map(x => data[(5 + x) * 4]);
  assert.deepEqual(row.slice(1, 4), [128 * 257, 128 * 257, 128 * 257]);
  assert.ok(Math.abs(row[0] - 64 * 257) <= 1 && Math.abs(row[4] - 64 * 257) <= 1);
});

test('rotation turns the mask with its layer', () => {
  const layer = createLayer('rect', { rotation: 90, mask: { strokes: [{ size: 40, points: [[0, 50]], restore: false }] } });
  // 20 x 10 layer turned a quarter: its left edge is now at the top.
  const g = { w: 20, h: 10, x: 5, y: 10, c: 0, s: 1, left: 0, top: 0, rw: 10, rh: 20 };
  const { data, width, height } = layerMask16(layer, g);
  assert.deepEqual([width, height], [10, 20]);
  assert.equal(data[5 * 4], 0);
  assert.equal(data[(19 * 10 + 5) * 4], 65535);
});

test('16-bit export writes the painted mask at full precision and composites with it; 8-bit export does not change', async t => {
  useSoftCanvas(t);
  initializeCanvas((w, h) => softCanvas(w, h), (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));
  const layer = createLayer('rect', { x: 50, y: 50, width: 100, height: 100, color: '#000000', mask: { shape: 'rect', feather: 30 } });
  const run = bits => exportPsd({ base: softCanvas(100, 100, '#ffffff'), composite: softCanvas(100, 100, '#ffffff'), layers: [layer], bits });
  const read = async bits => {
    const { blob, warnings } = await run(bits);
    assert.deepEqual(warnings, []);
    const doc = readPsd(await blob.arrayBuffer(), { useImageData: true });
    return { saved: doc.children[1].mask.imageData.data.filter((_, i) => i % 4 === 0), merged: doc.imageData.data.filter((_, i) => i % 4 === 0) };
  };
  const { saved, merged } = await read(16);
  assert.ok(saved instanceof Uint16Array);
  assert.ok(saved.filter(v => v % 257).length > 500);
  for (const [i, v] of saved.entries()) assert.ok(Math.abs(merged[i] - (65535 - v)) <= 1);
  const eight = (await read(8)).saved;
  assert.ok(eight instanceof Uint8ClampedArray);
  // The 8-bit fallback without a canvas filter uses coarser box passes.
  for (const [i, v] of eight.entries()) assert.ok(Math.abs(saved[i] / 257 - v) <= 4, `${i}: ${saved[i] / 257} is not ${v}`);
});

test('a mask that hides everything is exported', async t => {
  useSoftCanvas(t);
  const layers = [createLayer('rect', { x: 50, y: 50, width: 100, height: 100, color: '#000000', mask: { invert: true } })];
  const { data } = await exportPsd({ base: softCanvas(4, 4, '#ffffff'), composite: softCanvas(4, 4, '#ffffff'), layers, bits: 16, pixelsOnly: true });
  assert.ok(data.every(v => v === 65535));
});
