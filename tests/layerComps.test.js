import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readPsd } from 'ag-psd';
import { applyComp, captureComp, isApplied, listComps, removeComp, renameComp } from '../src/engine/layerComps.js';
import { createLayer } from '../src/engine/layers.js';
import { duplicateLayer } from '../src/engine/smartContent.js';
import { importPsd } from '../src/engine/psdImport.js';
import { build, reopen, save, solid, usePsdCanvas } from './psdCanvas.js';

const view = layers => layers.map(({ name, visible, x, y }) => [name, visible, Math.round(x * 100) / 100, Math.round(y * 100) / 100]);
const small = (name, properties) => ({ name, left: 10, top: 6, imageData: solid(8, 6), ...properties });
const ground = { name: 'Nền', imageData: solid(40, 30, [255, 255, 255, 255]) };
const comps = (...settings) => ({ settings, originalEffectsReferencePoint: { x: 0, y: 0 } });
const list = (...captured) => ({ layerComps: { list: captured.map((capturedInfo, i) => ({ id: 11 + i, name: 'C' + (i + 1), capturedInfo })) } });
const written = async (doc, layers, options) => readPsd(await (await save(doc, layers, options)).blob.arrayBuffer(), { useImageData: true });
const throughAll = layers => listComps(layers).map(comp => view(applyComp(layers, comp)));

test('a comp brings back which layers show and where, and later layers are hidden in it', () => {
  const [a, b] = ['A', 'B'].map(name => createLayer('rect', { name }));
  let layers = captureComp([a, b], { name: 'Một' });
  layers = layers.map(layer => layer.name === 'A' ? { ...layer, visible: false } : { ...layer, x: 20, y: 30 });
  layers = captureComp(layers, { name: 'Hai' });
  layers = [createLayer('rect', { name: 'C' }), ...layers]; // below the others, and in no comp
  const [one, two] = listComps(layers);
  assert.deepEqual([one.name, two.name], ['Một', 'Hai']);
  assert.ok(!isApplied(layers, one) && !isApplied(layers, two)); // C shows
  const first = applyComp(layers, one);
  assert.deepEqual(view(first), [['C', false, 50, 50], ['A', true, 50, 50], ['B', true, 50, 50]]);
  assert.ok(isApplied(first, one) && !isApplied(first, two));
  assert.deepEqual(view(applyComp(first, two)), [['C', false, 50, 50], ['A', false, 50, 50], ['B', true, 20, 30]]);

  // Recorded again, a comp has the new layer too, and keeps its place in the list.
  layers = captureComp(layers, { id: one.id });
  assert.deepEqual(listComps(layers).map(comp => comp.name), ['Một', 'Hai']);
  assert.ok(isApplied(layers, listComps(layers)[0]));
  layers = renameComp(layers, two.id, 'Mới');
  assert.deepEqual(listComps(layers).map(comp => comp.name), ['Một', 'Mới']);
  layers = removeComp(removeComp(layers, one.id), two.id);
  assert.ok(layers.every(layer => layer.comps === undefined));
});

test('a copy of a layer is in none of the comps, and the order survives layers that lack some', () => {
  let layers = captureComp([createLayer('rect', { name: 'A' })], { name: '1' });
  layers = duplicateLayer(layers, layers[0], 'copy');
  assert.equal(layers[1].comps, undefined);
  layers = captureComp(captureComp(layers, { name: '2' }), { name: '3' });
  assert.deepEqual(listComps([...layers].reverse()).map(comp => comp.name), ['1', '2', '3']);
});

test('comps of a PSD: visibility holds until it changes, offsets count from the saved place', async t => {
  usePsdCanvas(t);
  const doc = await importPsd(build({ imageResources: list(3, 3, 3, 2, 1), children: [ground,
    small('A', { hidden: true, comps: comps({ compList: [11] }, { compList: [12], enabled: false }, { compList: [13, 14] }, { compList: [15], enabled: true }, { compList: [0], enabled: false }) }),
    small('B', { comps: comps({ compList: [11], offset: { x: 8, y: -3 } }, { compList: [12] }, { compList: [13], offset: { x: -4, y: 0 } }, { compList: [14], offset: { x: 4, y: 0 } }, { compList: [15], offset: { x: 9, y: 9 } }, { compList: [0] }) })] }));
  const expected = [[['A', true, 35, 30], ['B', true, 55, 20]], [['A', false, 35, 30], ['B', true, 35, 30]], [['A', false, 35, 30], ['B', true, 25, 30]],
    [['A', false, 35, 30], ['B', true, 45, 30]], // only places
    [['A', true, 35, 30], ['B', true, 35, 30]]]; // only what shows
  assert.deepEqual(throughAll(doc.layers), expected);
  // Saved with any of them applied, the file says the same.
  for (const layers of [doc.layers, ...listComps(doc.layers).map(comp => applyComp(doc.layers, comp))]) {
    const again = await reopen(doc, layers);
    assert.deepEqual(view(again.layers), view(layers));
    assert.deepEqual(throughAll(again.layers).slice(0, 3), expected.slice(0, 3));
    assert.deepEqual(listComps(again.layers), listComps(doc.layers));
  }
  const file = await written(doc, applyComp(doc.layers, listComps(doc.layers)[2]));
  assert.equal(file.imageResources.layerComps.lastApplied, 13);
  assert.deepEqual(file.children.map(child => child.comps.settings.map(({ enabled }) => enabled)),
    [[true, true, true, undefined, true, true], [true, false, false, undefined, true, false], [true, true, true, undefined, true, true]]);
  assert.deepEqual(file.children[2].comps.settings[0].offset, { x: 12, y: -3 });
  // At half the size, so is the way.
  const half = await written({ ...doc, width: 20, height: 15 }, doc.layers);
  assert.deepEqual(half.children[2].comps.settings[0].offset, { x: 4, y: -1 });
});

test('groups take part in comps and stay whole when a comp shows them', async t => {
  usePsdCanvas(t);
  const state = (...enabled) => comps(...enabled.map((on, i) => ({ compList: [i < 2 ? 11 + i : 0], enabled: on })));
  const doc = await importPsd(build({ imageResources: list(1, 1), children: [ground,
    { name: 'Nhóm 1', comps: state(true, false, true), children: [small('A', { comps: state(true, true, true) }), small('B', { hidden: true, comps: state(false, true, false) })] },
    { name: 'Nhóm 2', hidden: true, comps: state(false, true, false), children: [small('C', { comps: state(true, true, true) }), small('D', { comps: state(true, false, true) })] }] }));
  const shows = layers => layers.map(({ visible }) => visible);
  const [one, two] = listComps(doc.layers);
  assert.deepEqual(shows(doc.layers), [true, false, false, false]);
  assert.deepEqual(shows(applyComp(doc.layers, one)), [true, false, false, false]);
  const second = applyComp(doc.layers, two);
  assert.deepEqual(shows(second), [false, false, true, false]);
  for (const layers of [doc.layers, second, applyComp(second, one), applyComp(applyComp(second, one), two)]) {
    const file = await written(doc, layers);
    assert.deepEqual(file.children.map(child => child.children?.map(({ name }) => name)), [undefined, ['A', 'B'], ['C', 'D']]);
    const again = await importPsd(new File([(await save(doc, layers)).blob], 'a.psd'));
    assert.deepEqual(shows(again.layers), shows(layers));
    for (const comp of [one, two]) assert.deepEqual(shows(applyComp(again.layers, comp)), shows(applyComp(doc.layers, comp)), comp.name);
    // What only a group hides is still said of the layer itself.
    assert.deepEqual(file.children[1].children[0].comps.settings.slice(0, 2).map(({ enabled }) => enabled), [true, true]);
  }
  // Without comps, nothing about them is left in the file.
  const bare = await written(doc, removeComp(removeComp(doc.layers, 11), 12));
  assert.equal(bare.imageResources.layerComps, undefined);
  assert.ok([...bare.children, ...bare.children.flatMap(child => child.children ?? [])].every(child => !child.comps));
});

test('styles and opacity in comps are kept, also when a comp before them is removed', async t => {
  usePsdCanvas(t);
  const effects = { solidFill: [{ enabled: true, present: true, showInDialog: true, opacity: 1, blendMode: 'normal', color: { r: 9, g: 8, b: 7 } }] };
  const doc = await importPsd(build({ imageResources: list(7, 7), children: [ground,
    { name: 'Nhóm', comps: comps({ compList: [11], opacity: .5 }, { compList: [12] }, { compList: [0] }), children: [
      small('A', { comps: comps({ compList: [11], effects, opacity: .25 }, { compList: [12] }, { compList: [0] }) })] }] }));
  assert.ok(doc.warnings.some(text => text.includes('Layer Comps')));
  const { children: [, group] } = await written(doc, doc.layers), [{ comps: { settings: [first, second] } }] = group.children;
  assert.equal(group.comps.settings[0].opacity, .5);
  assert.deepEqual([first.opacity, first.effects.solidFill[0].color, second.opacity], [.25, { r: 9, g: 8, b: 7 }, undefined]);
  const without = await written(doc, removeComp(doc.layers, 11));
  assert.deepEqual(without.children[1].children[0].comps.settings.map(({ compList: [id], opacity }) => [id, opacity]), [[12, .25], [0, 1]]);
  assert.deepEqual(without.children[1].comps.settings.map(({ compList: [id], opacity }) => [id, opacity]), [[12, .5], [0, 1]]);
  const recorded = await written(doc, captureComp(doc.layers, { id: 11 }));
  assert.deepEqual([recorded.children[1], recorded.children[1].children[0]].map(({ comps: { settings } }) => settings.map(({ opacity }) => opacity)), [[undefined, .5, 1], [undefined, .25, 1]]);
  const again = captureComp(doc.layers, { id: 11 });
  assert.deepEqual(listComps(again).map(({ captured }) => captured), [3, 7]);
});

test('the bottom layer is the photo, unless a comp hides it or moves it', async t => {
  usePsdCanvas(t);
  for (const [setting, count] of [[{}, 1], [{ enabled: false }, 2], [{ offset: { x: 5, y: 0 } }, 2]]) {
    const doc = await importPsd(build({ imageResources: list(3), children: [{ ...ground, comps: comps({ compList: [11], ...setting }, { compList: [0], enabled: true }) },
      small('A', { comps: comps({ compList: [11] }, { compList: [0] }) })] }));
    assert.equal(doc.layers.length, count, JSON.stringify(setting));
  }
});

test('what only a group hides is still said of a layer when a comp is recorded again', async t => {
  usePsdCanvas(t);
  const doc = await importPsd(build({ imageResources: list(3), children: [ground, { name: 'Nhóm', hidden: true, comps: comps({ compList: [11], enabled: false }), children: [
    small('A', { comps: comps({ compList: [11] }) }), small('B', { hidden: true, comps: comps({ compList: [11], enabled: false }) })] }] }));
  for (const layers of [doc.layers, captureComp(doc.layers, { id: 11 }), applyComp(captureComp(doc.layers, { id: 11 }), listComps(doc.layers)[0])]) {
    const { children: [, group] } = await written(doc, layers);
    assert.deepEqual([group, ...group.children].map(({ hidden, comps: { settings: [{ enabled }] } }) => [!hidden, enabled]), [[false, false], [true, true], [false, false]]);
  }
});

const knot = (x, y) => ({ linked: true, points: [x, y, x, y, x, y] });
const vectorMask = notLink => ({ notLink, paths: [{ open: false, operation: 'combine', fillRule: 'non-zero', knots: [knot(11, 7), knot(17, 7), knot(17, 11), knot(11, 11)] }] });

test('a vector mask goes along with its layer in every comp, or stays where the file has it', async t => {
  usePsdCanvas(t);
  const offsets = ({ children }) => children[1].comps.settings.slice(0, 2).map(({ offset, vectorMaskOffset }) => [offset.x, offset.y, vectorMaskOffset.x, vectorMaskOffset.y]);
  const open = (notLink, offset, vectorMaskOffset) => importPsd(build({ imageResources: list(3, 3), children: [ground,
    small('A', { vectorMask: vectorMask(notLink), comps: comps({ compList: [11] }, { compList: [12], offset, vectorMaskOffset }) })] }));
  const linked = await open(false, { x: 8, y: 3 }, { x: 8, y: 3 }), [one, two] = listComps(linked.layers);
  assert.ok(!linked.warnings.some(text => text.includes('Layer Comps')));
  assert.deepEqual(offsets(await written(linked, linked.layers)), [[0, 0, 0, 0], [8, 3, 8, 3]]);
  assert.deepEqual(offsets(await written(linked, applyComp(linked.layers, two))), [[-8, -3, -8, -3], [0, 0, 0, 0]]);
  assert.deepEqual(offsets(await written(linked, applyComp(applyComp(linked.layers, two), one))), [[0, 0, 0, 0], [8, 3, 8, 3]]);
  // Not linked: the mask stays on the page when the layer moves, and has a way of its own in the second comp.
  const free = await open(true, { x: 8, y: 3 }, { x: 2, y: 0 });
  assert.deepEqual(offsets(await written(free, free.layers)), [[0, 0, 0, 0], [8, 3, 2, 0]]);
  assert.deepEqual(offsets(await written(free, applyComp(free.layers, listComps(free.layers)[1]))), [[-8, -3, 0, 0], [0, 0, 2, 0]]);
});

test('what is clipped to an empty layer stays hidden in all comps', async t => {
  usePsdCanvas(t);
  const inside = [small('A', { comps: comps({ compList: [11], enabled: true }) })];
  for (const clipped of [{ ...inside[0], clipping: true }, { name: 'Nhóm', clipping: true, children: inside, comps: comps({ compList: [11], enabled: true }) }]) {
    const { layers } = await importPsd(build({ imageResources: list(3), children: [ground, { name: 'Trống', comps: comps({ compList: [11] }) }, clipped] }));
    assert.deepEqual(applyComp(layers, listComps(layers)[0]).map(({ name, visible }) => [name, visible]), [['A', false]]);
  }
});

test('odd records of comps do not get in the way', async t => {
  usePsdCanvas(t);
  const { layerComps } = list(3);
  const doc = await importPsd(build({ imageResources: { layerComps: { list: [...layerComps.list, { ...layerComps.list[0], name: 'Lặp' }] } }, children: [ground,
    small('A', { comps: comps({ compList: [] }, { compList: [99], enabled: false }, { compList: [11], enabled: true }) }), small('B')] }));
  assert.deepEqual(listComps(doc.layers).map(({ name }) => name), ['C1']);
  assert.deepEqual(applyComp(doc.layers, listComps(doc.layers)[0]).map(({ visible }) => visible), [true, false]);
});

test('kept values pass a comp that has none, and the mask of an adjustment stays in place', async t => {
  usePsdCanvas(t);
  const doc = await importPsd(build({ imageResources: list(7, 3, 7), children: [ground, small('A', { comps: comps({ compList: [11], opacity: .25 }, { compList: [12] }, { compList: [13] }) }),
    { name: 'Đảo', adjustment: { type: 'invert' }, comps: comps({ compList: [11] }, { compList: [12], offset: { x: 5, y: 0 } }, { compList: [13] }) }] }));
  for (const change of [removeComp, (layers, id) => captureComp(layers, { id })]) {
    const { children: [, { comps: { settings } }] } = await written(doc, change(doc.layers, 11));
    assert.equal(settings.find(({ compList: [id] }) => id === 13).opacity, .25);
  }
  const moved = applyComp(doc.layers, listComps(doc.layers)[1]);
  assert.ok(moved[1].x === doc.layers[1].x && isApplied(moved, listComps(moved)[1]));
  assert.equal((await written(doc, moved)).children[2].comps.settings[1].offset.x, 5);
});

test('opening says that the place of a vector mask alone is only kept', async t => {
  usePsdCanvas(t);
  for (const [vectorMaskOffset, says] of [[{ x: 5, y: 0 }, false], [{ x: 9, y: 0 }, true]]) {
    const { warnings } = await importPsd(build({ imageResources: list(3, 3), children: [ground,
      small('A', { vectorMask: vectorMask(false), comps: comps({ compList: [11] }, { compList: [12], offset: { x: 5, y: 0 }, vectorMaskOffset }) })] }));
    assert.equal(/vị trí mặt nạ riêng/.test(warnings.join(' ')), says);
  }
});
