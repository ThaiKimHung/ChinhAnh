import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blendIfKeys, blendLimit, editBlendIf, losesChannels, moveRange, readBlendIf, writeBlendIf } from '../src/engine/blendIf.js';
import { createLayer, prepareLayers, renderLayers } from '../src/engine/layers.js';
import { exportPsd } from '../src/engine/psdExport.js';
import { defaultEffect } from '../src/engine/layerEffects.js';
import { softCanvas, useSoftCanvas } from './softCanvas.js';
import { build, reopen, solid, usePsdCanvas } from './psdCanvas.js';
import { importPsd } from '../src/engine/psdImport.js';

const { own, below } = blendIfKeys, full = [0, 0, 255, 255];
const only = (key, range) => editBlendIf(undefined, key, range);
const channels = (...ranges) => ({ [own]: full, [below]: full, mode: 3, ranges: ranges.map(([sourceRange = full, destRange = full] = []) => ({ sourceRange, destRange })) });

test('a range hides, fades and shows by brightness', () => {
  const at = (blendIf, layer, under, alpha) => blendLimit(blendIf)(...Array(3).fill(layer), ...Array(3).fill(under), alpha);
  const soft = only(own, [50, 100, 200, 250]);
  assert.deepEqual([0, 50, 75, 100, 200, 225, 250, 255].map(v => Math.round(at(soft, v, 0) * 100) / 100), [0, 0, .5, 1, 1, .5, 0, 0]);
  const hard = only(below, [100, 100, 200, 200]);
  assert.deepEqual([99, 99.6, 100, 200, 200.4, 201].map(v => at(hard, 0, v)), [0, 1, 1, 1, 1, 0]);
  // Nothing is below a transparent pixel, so nothing there can hide the layer.
  assert.equal(at(hard, 0, 0, 0), 1);
  assert.equal(at(hard, 0, 0, .25), .75);
  assert.equal(blendLimit(soft).below, false);
  assert.equal(blendLimit(hard).below, true);
  assert.equal(blendLimit(undefined), null);
  assert.equal(blendLimit(channels()), null);
  const red = blendLimit(channels([[100, 100, 255, 255]]));
  assert.deepEqual([red(99, 255, 255), red(100, 0, 0)], [0, 1]);
  // Channels of a CMYK file are inks, which the preview does not have.
  assert.equal(blendLimit({ ...channels([[100, 100, 255, 255]]), mode: 4 }), null);
});

test('ranges that hide nothing are not kept, and channels only for their own color mode', () => {
  const zeros = { [own]: [0, 0, 0, 0], [below]: [0, 0, 0, 0], ranges: [{ sourceRange: [0, 0, 0, 0], destRange: [0, 0, 0, 0] }] };
  const { mode: _mode, ...plain } = channels([], []);
  for (const ranges of [undefined, plain, zeros]) assert.equal(readBlendIf(ranges, 3), undefined);
  const blendIf = readBlendIf({ ...plain, ranges: [{ sourceRange: [9, 9, 255, 255], destRange: full }] }, 3);
  assert.deepEqual(writeBlendIf(blendIf, 3).ranges, blendIf.ranges);
  assert.deepEqual([losesChannels(blendIf, 3), losesChannels(blendIf, 4), losesChannels(only(own, [9, 9, 255, 255]), 4)], [false, true, false]);
  assert.equal(writeBlendIf(blendIf, 4).ranges.length, 5);
  assert.ok(writeBlendIf(blendIf, 4).ranges.every(({ sourceRange }) => sourceRange[0] === 0));
  assert.equal(editBlendIf(only(own, [9, 9, 255, 255]), own, full), undefined);
});

test('moving an end of a range keeps it in order and its fade where it can', () => {
  assert.deepEqual(moveRange(full, 'dark', 80), [80, 80, 255, 255]);
  assert.deepEqual(moveRange([80, 80, 255, 255], 'soft', 40), [80, 120, 255, 255]);
  assert.deepEqual(moveRange([80, 120, 255, 255], 'light', 200), [80, 120, 160, 200]);
  assert.deepEqual(moveRange([80, 120, 255, 255], 'dark', 0), full);
  for (let i = 0; i < 2000; i++) {
    const n = () => Math.floor(Math.random() * 256), start = [n(), n(), n(), n()].sort((a, b) => a - b);
    for (const part of ['dark', 'light', 'soft']) {
      const value = n(), range = moveRange(start, part, value);
      assert.ok(range.every((v, j) => v >= (range[j - 1] ?? 0) && v <= 255), `${start} ${part} ${value}: ${range}`);
      if (part === 'dark') assert.equal(range[0], Math.min(value, start[3]));
      if (part === 'light') assert.equal(range[3], Math.max(value, start[0]));
    }
  }
});

const W = 6;
async function both(layers) {
  await prepareLayers(layers);
  const base = softCanvas(W, W, '#ffffff'), composite = softCanvas(W, W, '#ffffff');
  renderLayers(composite.getContext('2d'), layers);
  const result = await exportPsd({ base, composite, layers, bits: 16, pixelsOnly: true });
  assert.deepEqual(result.warnings.filter(text => /8 bit/.test(text)), []);
  return [composite.getContext('2d').getImageData(0, 0, W, W).data, result.data];
}

test('the screen and the 16-bit merge agree on what Blend If hides', async t => {
  useSoftCanvas(t);
  let seed = 5;
  const random = () => (seed = seed * 48271 % 2147483647) / 2147483647, n = (from, to) => from + Math.floor(random() * (to - from + 1));
  const pick = list => list[n(0, list.length - 1)];
  const color = () => '#' + Array.from({ length: 3 }, () => n(0, 255).toString(16).padStart(2, '0')).join('');
  // Fades of some width: at a steep one, rounding on the 8-bit screen moves the result by more than the colors differ.
  const range = () => pick([full, [n(0, 60), n(100, 120), n(135, 150), n(200, 255)], [0, 0, n(20, 80), n(160, 255)], [n(0, 80), n(170, 230), 255, 255]]);
  const group = (key, blendMode) => ({ key, name: 'g' + key, blendMode, opacity: 1 });
  let hidden = 0;
  for (let run = 0; run < 150; run++) {
    const groups = pick([[], [], [group(1, 'normal')], [group(1, 'pass through')]]);
    const layers = Array.from({ length: 4 }, (_, i) => {
      const blendIf = { ...channels([range(), range()], [range(), range()]), [own]: range(), [below]: range() };
      const type = i && random() < .25 ? 'adjustment' : 'rect';
      return createLayer(type, { x: 50, y: 50, width: 100, height: 100, color: color(), opacity: pick([100, 100, 60]), blend: pick(['source-over', 'multiply']),
        clipping: type === 'rect' && i > 0 && random() < .2, blendIf: random() < .7 ? blendIf : undefined, ...(type === 'adjustment' && { adjustment: { type: 'invert' } }),
        nativeProperties: { groups: i > 1 ? groups : [], visible: true, opacity: 100, original: {} } });
    });
    // There is no 16-bit merge of a layer clipped to an adjustment with Blend If, or to nothing in its group.
    for (const [i, layer] of layers.entries()) if (layer.clipping && (i === 2 && groups.length) || layers.slice(0, i).findLast(l => !l.clipping)?.type === 'adjustment') layer.clipping = false;
    const [eight, sixteen] = await both(layers), [bare] = await both(layers.map(layer => ({ ...layer, blendIf: undefined })));
    if (bare.some((v, i) => Math.abs(v - eight[i]) > 3)) hidden++;
    for (const [i, v] of eight.entries()) assert.ok(Math.abs(sixteen[i] / 257 - v) <= 5, `run ${run}, ${i}: ${sixteen[i] / 257} is not ${v}`);
  }
  assert.ok(hidden > 50, `${hidden}`);
});

test('Blend If hides a layer with its styles and what is clipped to it, by the picture below', async t => {
  useSoftCanvas(t);
  const half = (x, color) => createLayer('rect', { x, y: 50, width: 50, height: 100, color });
  const under = [half(25, '#202020'), half(75, '#e0e0e0')], bright = only(below, [128, 128, 255, 255]);
  const effects = { solidFill: [{ ...defaultEffect('solidFill'), opacity: 1, color: { r: 200, g: 0, b: 0 } }] };
  const cover = createLayer('rect', { x: 50, y: 50, width: 100, height: 100, color: '#0000ff', blendIf: bright });
  const clip = createLayer('rect', { x: 50, y: 50, width: 100, height: 100, color: '#00ff00', clipping: true });
  for (const [layers, shown] of [[[cover], [0, 0, 255]], [[{ ...cover, effects }], [200, 0, 0]], [[cover, clip], [0, 255, 0]]]) {
    for (const data of (await both([...under, ...layers])).map((data, i) => Array.from(data, v => i ? v / 257 : v))) {
      assert.deepEqual(data.slice(0, 3).map(Math.round), [32, 32, 32]);
      assert.deepEqual(data.slice(20, 23).map(Math.round), shown);
    }
  }
});

test('Blend If of layers and groups survives opening and saving a PSD, and can be removed', async t => {
  usePsdCanvas(t);
  const { mode: _mode, ...ranges } = channels([[10, 20, 200, 255], [0, 0, 90, 120]], [], [], []);
  const values = { ...ranges, [own]: [30, 60, 255, 255] };
  const doc = await importPsd(build({ children: [{ name: 'Nền', imageData: solid(40, 30) }, { name: 'Trên', left: 4, top: 4, imageData: solid(20, 20, [9, 200, 9, 255]), blendingRanges: values },
    { name: 'Nhóm', blendingRanges: values, children: [{ name: 'Trong', left: 4, top: 4, imageData: solid(8, 8) }] }] }));
  assert.ok(doc.warnings.some(text => /Blend If/.test(text)) && doc.warnings.some(text => /Nhóm “Nhóm” có Blend If/.test(text)));
  const again = await reopen(doc);
  for (const { layers } of [doc, again]) {
    assert.deepEqual(layers[0].blendIf, { ...values, mode: 3 });
    assert.deepEqual(layers[1].nativeProperties.groups[0].blendIf, { ...values, mode: 3 });
    assert.equal(layers[1].blendIf, undefined);
  }
  const without = await reopen(doc, doc.layers.map(layer => ({ ...layer, blendIf: undefined })));
  assert.equal(without.layers[0].blendIf, undefined);
  assert.deepEqual(without.layers[1].nativeProperties.groups[0].blendIf, { ...values, mode: 3 });
});
