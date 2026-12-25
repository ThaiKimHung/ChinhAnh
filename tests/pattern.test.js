import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readPsd } from 'ag-psd';
import { createLayer, prepareLayers, renderLayers } from '../src/engine/layers.js';
import { exportPsd } from '../src/engine/psdExport.js';
import { patternSampler } from '../src/engine/pattern.js';
import { hasStyles, scaleEffects } from '../src/engine/layerEffects.js';
import { importPsd } from '../src/engine/psdImport.js';
import { openDocument } from '../src/engine/imageFiles.js';
import { softCanvas, useSoftCanvas } from './softCanvas.js';
import { build, reopen, save, solid, usePsdCanvas } from './psdCanvas.js';

const SIZE = 16;
// Every pixel has a color of its own, so that a wrong place shows.
const picture = (w, h, alpha = () => 255) => ({ id: `tile-${w}-${h}`, name: 'Ô', x: 0, y: 0, bounds: { x: 0, y: 0, w, h },
  data: Uint8Array.from({ length: w * h * 4 }, (_, i) => i % 4 === 3 ? alpha(i >> 2) : [40 + (i >> 2) % w * 50, 30 + Math.floor((i >> 2) / w) * 60, 120][i % 4]) });
const overlay = (source, more) => ({ patternOverlay: { enabled: true, present: true, blendMode: 'normal', opacity: 1, scale: 1, align: true,
  pattern: { id: source.id, name: source.name, source }, ...more } });
const outline = (source, more) => ({ stroke: [{ enabled: true, present: true, blendMode: 'normal', opacity: 1, size: { units: 'Pixels', value: 3 }, position: 'inside',
  fillType: 'pattern', pattern: { id: source.id, name: source.name, source, scale: 1, linked: true, ...more } }] });
const pixel = ({ data }, x, y) => [...data.slice((y * SIZE + x) * 4, (y * SIZE + x) * 4 + 4)];
const inside = (group, layer) => Object.assign(layer, { nativeProperties: { groups: [group], visible: true, locked: false, opacity: 100, blend: layer.blend,
  original: { hidden: false, opacity: 1, fillOpacity: 1, blendMode: 'normal' } } });

async function both(layers) {
  await prepareLayers(layers);
  const base = softCanvas(SIZE, SIZE, '#c0d0e0'), composite = softCanvas(SIZE, SIZE, '#c0d0e0');
  renderLayers(composite.getContext('2d'), layers);
  const eight = composite.getContext('2d').getImageData(0, 0, SIZE, SIZE), sixteen = await exportPsd({ base, composite, layers, bits: 16, pixelsOnly: true });
  assert.deepEqual(sixteen.warnings, []);
  for (const [i, v] of eight.data.entries()) assert.ok(Math.abs(sixteen.data[i] / 257 - v) <= 2, `${i % 4} at ${(i >> 2) % SIZE}, ${Math.floor((i >> 2) / SIZE)}: ${sixteen.data[i] / 257} is not ${v}`);
  return eight;
}

test('a pattern covers a layer at its real size, on the screen as in the 16-bit merge', async t => {
  useSoftCanvas(t);
  const tile = picture(4, 3), color = (x, y) => [...tile.data.slice((y % 3 * 4 + x % 4) * 4, (y % 3 * 4 + x % 4) * 4 + 4)];
  const square = fields => createLayer('rect', { x: 50, y: 50, width: 75, height: 75, effectWidth: SIZE, ...fields }); // 2 to 14
  let shown = await both([square({ effects: overlay(tile) })]);
  for (const [x, y] of [[2, 2], [5, 7], [13, 13]]) assert.deepEqual(pixel(shown, x, y), color(x, y), 'from the corner of the page');
  shown = await both([square({ effects: overlay(tile, { phase: { x: 1, y: 2 } }) })]);
  assert.deepEqual(pixel(shown, 6, 9), color(5, 7));
  // Linked with a layer that has moved by 2 and 1 pixels, or not.
  const moved = { x: 62.5, y: 56.25, effectOffset: { x: -8, y: -8 } };
  shown = await both([square({ ...moved, effects: overlay(tile) })]);
  assert.deepEqual(pixel(shown, 7, 8), color(5, 7));
  shown = await both([square({ ...moved, effects: overlay(tile, { align: false }) })]);
  assert.deepEqual(pixel(shown, 7, 8), color(7, 8));
  // Twice as large, half as large, and a page shown at half its size.
  shown = await both([square({ effects: overlay(tile, { scale: 2 }) })]);
  assert.ok(pixel(shown, 4, 6)[0] < pixel(shown, 7, 6)[0]);
  assert.deepEqual(pixel(shown, 3, 3), pixel(shown, 11, 9));
  const small = await both([square({ effects: overlay(picture(8, 6), { scale: .5 }) })]);
  assert.deepEqual(pixel(small, 3, 4), pixel(small, 7, 7));
  assert.deepEqual((await both([square({ effectWidth: 32, effects: overlay(picture(8, 6)) })])).data, small.data);
});

test('patterns agree with other styles, blend modes, translucent pictures, turned layers and masks', async t => {
  useSoftCanvas(t);
  const tile = picture(5, 4), sheer = picture(5, 4, p => p * 12);
  const square = fields => createLayer('rect', { x: 50, y: 50, width: 75, height: 75, effectWidth: SIZE, color: '#b06040', ...fields });
  for (const blendMode of ['multiply', 'screen', 'difference', 'darken']) await both([square({ effects: overlay(tile, { blendMode, opacity: .6 }) })]);
  await both([square({ effects: overlay(sheer) })]);
  await both([square({ effects: overlay(tile, { angle: 30, scale: 1.3 }) })]);
  await both([square({ effects: outline(tile) })]);
  await both([square({ effects: { ...overlay(tile), solidFill: [{ enabled: true, present: true, opacity: .5, blendMode: 'multiply', color: { r: 200, g: 90, b: 30 } }] } })]);
  // Translucent artwork keeps its opacity under a blend mode.
  await both([square({ opacity: 50, effects: overlay(tile, { blendMode: 'multiply' }) })]);
  await both([square({ width: 62.5, height: 62.5, effects: overlay(tile), mask: { shape: 'rect' } })]);
  // A turned layer does not turn its pattern.
  const shown = await both([square({ rotation: 90, effects: overlay(tile), effectOffset: { x: -8, y: -8 } })]);
  assert.deepEqual(pixel(shown, 6, 5), [90, 90, 120, 255]);
});

test('groups and clipped layers show patterns too', async t => {
  useSoftCanvas(t);
  const tile = picture(5, 4), group = { key: 1, name: 'Nhóm', blendMode: 'normal', opacity: 1, fillOpacity: 1, frame: { width: SIZE, height: SIZE }, referencePoint: { x: 3, y: 1 } };
  const two = effects => [inside({ ...group, effects }, createLayer('rect', { x: 25, width: 50, height: 100, color: '#b06040' })),
    inside({ ...group, effects }, createLayer('rect', { x: 75, width: 25, height: 50, color: '#40a060' }))];
  let shown = await both(two(overlay(tile)));
  assert.deepEqual(pixel(shown, 4, 2), [90, 90, 120, 255]);
  await both(two(outline(tile)));
  const base = createLayer('rect', { width: 75, height: 75, effectWidth: SIZE, effects: overlay(tile) });
  shown = await both([base, createLayer('adjustment', { clipping: true, adjustment: { type: 'invert' } })]);
  assert.deepEqual(pixel(shown, 6, 5), [255 - 90, 255 - 90, 255 - 120, 255]);
  await both([base, createLayer('rect', { width: 30, height: 100, color: '#101010', clipping: true })]);
});

test('a large pattern is averaged when it is shown much smaller', () => {
  const checks = { ...picture(64, 64), data: Uint8Array.from({ length: 64 * 64 * 4 }, (_, i) => i % 4 === 3 ? 255 : ((i >> 2) + (i >> 8)) % 2 * 255) };
  const sample = patternSampler({ source: checks, scale: .1 }, { x: 0, y: 0 }, { x: 0, y: 0 }, 1);
  for (let x = 0; x < 20; x++) assert.ok(Math.abs(sample(x, 3)[0] / 257 - 127.5) < 14, `${sample(x, 3)}`);
  // The repeat keeps its exact length: 6.4 pixels, so 32 for five.
  assert.deepEqual(sample(1, 1).slice(), sample(33, 33).slice());
  assert.equal(hasStyles({ patternOverlay: { enabled: true, pattern: { id: 'x', name: 'x' } } }), false);
  assert.equal(scaleEffects(overlay(checks), .5).patternOverlay.pattern.source, checks);
});

test('the picture of a pattern is saved with the PSD, once, also after a draft', async t => {
  usePsdCanvas(t);
  const tile = picture(5, 4), other = picture(3, 3);
  const plain = effects => JSON.parse(JSON.stringify(effects, (key, value) => key === 'source' ? undefined : value));
  const bytes = build({ patterns: [tile, other], children: [{ name: 'Nền', imageData: solid(40, 30, [255, 255, 255, 255]) },
    { name: 'Một', left: 4, top: 6, imageData: solid(10, 8), effects: plain(overlay(tile, { phase: { x: 1, y: 1 } })), referencePoint: { x: 4, y: 6 } },
    { name: 'Hai', left: 20, top: 6, imageData: solid(10, 8), effects: plain(outline(tile)) },
    { name: 'Nhóm', referencePoint: { x: 2, y: 3 }, effects: plain(overlay(other)), children: [{ name: 'Ba', left: 4, top: 18, imageData: solid(9, 9) }] }] });
  const doc = await importPsd(bytes);
  assert.ok(!doc.warnings.some(text => /họa tiết/.test(text)));
  const [one, two, three] = doc.layers;
  assert.deepEqual([...one.effects.patternOverlay.pattern.source.data], [...tile.data]);
  assert.equal(one.effects.patternOverlay.pattern.source, two.effects.stroke[0].pattern.source);
  assert.deepEqual([...three.nativeProperties.groups[0].effects.patternOverlay.pattern.source.data], [...other.data]);

  // A draft keeps the layers as text, without their pictures.
  const draft = await openDocument(bytes), stored = JSON.parse(await draft.psdStack.text());
  assert.ok(stored.every(layer => !layer.effects));
  assert.ok(draft.psdSmart[0].effects.patternOverlay.pattern.source.data instanceof Uint8Array);

  for (const bits of [8, 16]) {
    const moved = doc.layers.map(layer => layer === one ? { ...layer, x: layer.x + 25 } : layer);
    const psd = readPsd(await (await save(doc, moved, { bits })).blob.arrayBuffer(), { useImageData: true });
    assert.deepEqual(psd.patterns.map(({ id }) => id).sort(), [other.id, tile.id].sort());
    assert.deepEqual([...psd.patterns.find(({ id }) => id === tile.id).data], [...tile.data]);
    const saved = psd.children.find(({ name }) => name === 'Một');
    assert.deepEqual([Math.round(saved.referencePoint.x * 1e6) / 1e6, Math.round(saved.referencePoint.y * 1e6) / 1e6], [14, 6]);
    assert.deepEqual(saved.effects.patternOverlay.phase, { x: 1, y: 1 });
    assert.deepEqual(psd.children.find(({ name }) => name === 'Nhóm').referencePoint, { x: 2, y: 3 });
  }
  assert.deepEqual([...(await reopen(doc)).layers[0].effects.patternOverlay.pattern.source.data], [...tile.data]);
});

test('a pattern that the file does not contain is reported and does not count as a style', async t => {
  usePsdCanvas(t);
  const effects = { patternOverlay: { enabled: true, present: true, showInDialog: true, blendMode: 'normal', opacity: 1, scale: 1, align: true, pattern: { id: 'none', name: 'Vải' } } };
  const doc = await importPsd(build({ children: [{ name: 'Nền', imageData: solid(40, 30) }, { name: 'Áo', imageData: solid(10, 10), effects }] }));
  assert.match(doc.warnings.join('\n'), /họa tiết “Vải” của “Áo”/);
  assert.equal(hasStyles(doc.layers[0].effects), false);
  const psd = readPsd(await (await save(doc)).blob.arrayBuffer(), { useImageData: true });
  assert.equal(psd.children.find(({ name }) => name === 'Áo').effects.patternOverlay.pattern.id, 'none');
});
