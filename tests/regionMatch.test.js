import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layerCoverage, matchCurves } from '../src/engine/regionMatch.js';
import { adjustWords, curveOutput } from '../src/engine/adjustment.js';
import { createLayer } from '../src/engine/layers.js';
import { useSoftCanvas } from './softCanvas.js';

let seed = 3;
const random = () => (seed = seed * 48271 % 2147483647) / 2147483647;
/** Pixels spread evenly around a color. */
const photo = (color, spread, size = 64) => ({ width: size, height: size, data: Uint8ClampedArray.from({ length: size * size * 4 }, (_, i) => i % 4 === 3 ? 255 : color[i % 4] + (random() * 2 - 1) * spread) });
const statistics = ({ data }, from = 0, to = data.length) => [0, 1, 2].map(c => {
  const values = [];
  for (let i = from + c; i < to; i += 4) values.push(data[i]);
  const mean = values.reduce((a, b) => a + b) / values.length;
  return [mean, Math.sqrt(values.reduce((a, v) => a + (v - mean) ** 2, 0) / values.length)];
});
const applied = (image, adjustment) => {
  const words = Uint16Array.from(image.data, v => v * 257);
  adjustWords(words, adjustment, 1);
  return { ...image, data: Uint8ClampedArray.from(words, v => v / 257) };
};
const close = (a, b, by) => a.forEach((channel, c) => channel.forEach((v, i) => assert.ok(Math.abs(v - b[c][i]) <= by, `${a} is not ${b}`)));

test('the curves give a picture the brightness, contrast and tint of the sample', () => {
  const picture = photo([90, 100, 130], 40), reference = photo([170, 130, 100], 60);
  close(statistics(applied(picture, matchCurves(picture, null, reference))), statistics(reference), 4);
  // The same photo stays as it is.
  close(statistics(applied(picture, matchCurves(picture, null, picture))), statistics(picture), 1);
});

test('only what the mask shows is measured', () => {
  const picture = photo([60, 60, 60], 20), reference = photo([150, 120, 90], 20), half = picture.data.length / 2;
  picture.data.set(photo([220, 200, 200], 20).data.subarray(half), half);
  const coverage = Uint8ClampedArray.from({ length: half / 2 }, (_, p) => p < half / 4 ? 255 : 0);
  close(statistics(applied(picture, matchCurves(picture, coverage, reference)), 0, half), statistics(reference), 4);
  assert.equal(matchCurves(picture, coverage.map(() => 0), reference), null);
  assert.equal(matchCurves(picture, null, { ...reference, data: reference.data.map((v, i) => i % 4 === 3 ? 0 : v) }), null);
});

test('curves always rise, never steeply, and are what a PSD can store', () => {
  for (let run = 0; run < 200; run++) {
    const some = () => photo([0, 1, 2].map(() => random() * 255), random() * 150, 12);
    const { channels } = matchCurves(some(), null, some());
    assert.equal(channels.length, 4);
    for (const points of channels) {
      assert.ok(points.length >= 2 && points.length <= 14);
      assert.deepEqual([points[0].input, points.at(-1).input], [0, 255]);
      points.forEach(({ input, output }, i) => {
        assert.ok(Number.isInteger(input) && Number.isInteger(output) && output >= 0 && output <= 255);
        if (i) assert.ok(input > points[i - 1].input && output >= points[i - 1].output && output - points[i - 1].output <= 3 * (input - points[i - 1].input) + 1, JSON.stringify(points));
      });
      assert.equal(curveOutput(points, 0), points[0].output);
    }
  }
});

test('the coverage of a layer follows its mask, unless that is switched off', t => {
  useSoftCanvas(t);
  const layer = createLayer('adjustment'), mask = { ...layer.mask, shape: 'rect' };
  const at = (layers, index = layers.length - 1) => { const shown = layerCoverage(layers, index, 10, 10); return [shown.length, shown[0], shown[55]]; };
  assert.deepEqual(at([layer]), [100, 255, 255]);
  assert.deepEqual(at([{ ...layer, mask: { ...mask, disabled: true } }]), [100, 255, 255]);
  assert.deepEqual(at([{ ...layer, mask, visible: false, blend: 'multiply' }]), [100, 0, 255]);
  // Clipped to a small layer, below another one, and in a group with a mask of its own.
  const small = createLayer('rect', { width: 40, height: 40, color: '#203040' });
  assert.deepEqual(at([small, { ...layer, clipping: true }, createLayer('rect', { width: 100, height: 100 })], 1), [100, 0, 255]);
  const knot = (x, y) => ({ linked: false, points: [x, y, x, y, x, y] }), square = { paths: [{ open: false, operation: 'combine', fillRule: 'non-zero', knots: [knot(3, 3), knot(7, 3), knot(7, 7), knot(3, 7)] }] };
  const group = { key: 1, blendMode: 'pass through', opacity: 1, fillOpacity: 1, frame: { width: 10, height: 10 }, vectorMask: square };
  assert.deepEqual(at([{ ...layer, nativeProperties: { groups: [group], visible: true } }]), [100, 0, 255]);
  assert.deepEqual(at([{ ...layer, mask, opacity: 3 }]), [100, 0, 255]);
  // Blend If hides the bright half of the layer below, whatever the adjustment makes of it.
  const all = [0, 0, 255, 255], blendIf = { compositeGrayBlendSource: [0, 0, 128, 128], compositeGraphBlendDestinationRange: all, ranges: [] };
  const half = (x, color) => createLayer('rect', { x, width: 50, height: 100, color, blendIf });
  const clip = { ...layer, clipping: true };
  for (const [color, shows] of [['#3c3c3c', 255], ['#c8c8c8', 0]]) {
    const shown = layerCoverage([half(25, color), clip], 1, 10, 10);
    assert.ok(Math.abs(shown[0] - shows) <= 11 && shown[9] === 0, color + ': ' + shown[0]);
  }
  // Blend If of the adjustment itself looks at the photo: here only its dark left half shows it.
  const ground = { width: 10, height: 10, data: Uint8ClampedArray.from({ length: 400 }, (_, i) => i % 4 === 3 ? 255 : (i >> 2) % 10 < 5 ? 40 : 200) };
  const limited = layerCoverage([{ ...layer, blendIf: { compositeGrayBlendSource: all, compositeGraphBlendDestinationRange: [0, 0, 100, 100], ranges: [] } }], 0, 10, 10, ground);
  assert.ok(limited[0] >= 244 && limited[9] === 0, `${limited[0]}, ${limited[9]}`);
  // By its own colors, or those of the layer it is clipped to: what is just beyond the limit does not count.
  const close = { ...ground, data: ground.data.map((v, i) => i % 4 === 3 ? 255 : v === 40 ? 85 : 110) }, all8 = [0, 0, 255, 255];
  for (const [range, expected] of [[[0, 0, 100, 100], [255, 0]], [[100, 100, 255, 255], [0, 255]]]) {
    const blendIf = { compositeGrayBlendSource: range, compositeGraphBlendDestinationRange: all8, ranges: [] };
    const seen = layerCoverage([{ ...layer, blendIf }], 0, 10, 10, close);
    assert.deepEqual([seen[0], seen[9]], expected);
    const clipped = [createLayer('rect', { width: 100, height: 100, color: '#555555', blendIf }), { ...layer, clipping: true }];
    assert.equal(layerCoverage(clipped, 1, 10, 10, close)[0], expected[0]);
    // Also when that layer is faded, or blended with the photo.
    for (const own of [{ opacity: 50 }, { blend: 'multiply' }, { blend: 'screen' }]) {
      const faded = layerCoverage([{ ...clipped[0], ...own }, clipped[1]], 1, 10, 10, close);
      assert.ok(expected[0] ? Math.max(faded[0], faded[9]) === 255 && Math.min(faded[0], faded[9]) > 80 : !faded[0] && !faded[9], JSON.stringify(own) + faded[0] + ', ' + faded[9]);
    }
  }
  const faint = { ...group, opacity: .05, vectorMask: undefined };
  assert.ok(at([{ ...layer, mask, nativeProperties: { groups: [faint], visible: true } }])[2] === 255);
  // In a group of its own, only what the group holds is changed.
  const own = { groups: [{ key: 2, blendMode: 'normal', opacity: 1, fillOpacity: 1, frame: { width: 10, height: 10 } }], visible: true };
  assert.deepEqual(at([createLayer('rect', { width: 100, height: 100 }), { ...small, nativeProperties: own }, { ...layer, nativeProperties: own }]), [100, 0, 255]);
});
