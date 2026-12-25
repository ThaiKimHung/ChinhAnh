import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initializeCanvas, readPsd } from 'ag-psd';
import { createLayer, groupsWithoutStyles, prepareLayers, renderLayers } from '../src/engine/layers.js';
import { exportPsd } from '../src/engine/psdExport.js';
import { preparePixels } from '../src/engine/psdPixels.js';
import { defaultEffect } from '../src/engine/layerEffects.js';
import { importPsd } from '../src/engine/psdImport.js';
import { softCanvas, useSoftCanvas } from './softCanvas.js';
import { build, file, solid, usePsdCanvas } from './psdCanvas.js';

const full = { x: 50, y: 50, width: 100, height: 100 };
const group = (key, properties) => ({ key, name: 'Nhóm ' + key, blendMode: 'pass through', opacity: 1, fillOpacity: 1, ...properties });

// A layer as psdImport creates it: visibility and opacity include its groups.
function inside(groups, properties = {}, original = {}, edits = {}) {
  const layer = createLayer('rect', { ...full, color: '#000000', ...properties });
  const own = { hidden: false, opacity: 1, fillOpacity: 1, blendMode: 'normal', ...original };
  layer.visible = !own.hidden && groups.every(g => !g.hidden);
  layer.opacity = Math.round([...groups, own].reduce((a, g) => a * g.opacity * g.fillOpacity, 100));
  layer.nativeProperties = { groups, visible: layer.visible, locked: false, opacity: layer.opacity, blend: layer.blend, original: own };
  return Object.assign(layer, edits);
}

async function both(layers) {
  await prepareLayers(layers);
  const base = softCanvas(6, 6, '#ffffff'), composite = softCanvas(6, 6, '#ffffff');
  renderLayers(composite.getContext('2d'), layers);
  const { data } = await exportPsd({ base, composite, layers, bits: 16, pixelsOnly: true });
  return [composite.getContext('2d').getImageData(0, 0, 6, 6).data, data];
}
const agree = ([eight, sixteen]) => {
  for (const [i, v] of eight.entries()) assert.ok(Math.abs(sixteen[i] / 257 - v) <= 2, `${i}: ${sixteen[i] / 257} is not ${v}`);
};

test('group visibility and opacity match the preview, with and without layer edits', async t => {
  useSoftCanvas(t);
  const half = group(1, { opacity: .5 }), inner = group(2, { opacity: .8, fillOpacity: .5 }), hidden = group(3, { hidden: true });
  const cases = {
    hidden: [[inside([hidden])], 255],
    'hidden outer group': [[inside([hidden, half])], 255],
    'shown inside a hidden group': [[inside([hidden], {}, {}, { visible: true })], 0],
    'shown inside a hidden translucent group': [[inside([group(4, { hidden: true, opacity: .5 })], {}, {}, { visible: true })], 128],
    'group opacity': [[inside([half])], 128],
    'nested groups and layer fill': [[inside([half, inner], {}, { fillOpacity: .5 })], 230],
    'edited opacity': [[inside([half], {}, {}, { opacity: 25 })], 191],
    'hidden by the user': [[inside([half], {}, {}, { visible: false })], 255],
  };
  for (const [name, [layers, expected]] of Object.entries(cases)) {
    const result = await both(layers);
    assert.ok(Math.abs(result[0][0] - expected) <= 1, `${name}: preview ${result[0][0]}`);
    assert.ok(Math.abs(result[1][0] / 257 - expected) <= 1, `${name}: composite ${result[1][0] / 257}`);
    agree(result);
  }
});

test('clipping and blend modes inside translucent groups match the preview', async t => {
  useSoftCanvas(t);
  const outer = group(1, { opacity: .8 }), inner = group(2, { opacity: .5 });
  const layers = [
    inside([outer], { x: 25, width: 50, color: '#4080c0', blend: 'multiply' }, { blendMode: 'multiply' }),
    inside([outer, inner], { x: 75, width: 50, color: '#204060' }),
    inside([outer, inner], { height: 50, color: '#ff8000', clipping: true }, { opacity: .5 }),
    createLayer('rect', { ...full, height: 20, color: '#00ff00' }),
  ];
  agree(await both(layers));
});

const flat = (value, alpha = 65535, width = 2) =>
  ({ width, height: 1, data: new Uint16Array(width * 4).map((_, i) => i % 4 === 3 ? alpha : value) });
function merge(entries, limit) {
  const warnings = new Set(), paths = new Map();
  const children = [{ imageData: flat(60000) }, ...entries.map(({ groups, ...child }) => {
    paths.set(child, groups ?? []);
    return child;
  })];
  const composite = { width: 2, height: 1, getContext: () => ({ getImageData: () => ({ data: new Uint8ClampedArray(8).fill(7) }) }) };
  const { data } = preparePixels(children, composite, null, 16, 'srgb', warnings, paths);
  if (!limit) assert.deepEqual([...warnings], []);
  return limit ? [data[0], [...warnings]] : [data[0], data[4]];
}
const near = (actual, expected) => actual.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) <= 2, `${i}: ${v} is not ${expected[i]}`));

test('overlapping layers fade as one group instead of showing through each other', () => {
  for (const blendMode of ['pass through', 'normal']) {
    const groups = [group(1, { opacity: .5, blendMode })];
    near(merge([{ imageData: flat(0), groups }, { imageData: flat(20000), groups }]), [40000, 40000]);
  }
});

test('normal groups isolate blend modes and adjustments, pass through groups do not', () => {
  const layer = { imageData: flat(30000), blendMode: 'multiply' }, invert = { adjustment: { type: 'invert' } };
  const product = 60000 * 30000 / 65535;
  const run = (blendMode, child) => merge([{ ...child, groups: [group(1, { blendMode })] }]);
  near(run('pass through', layer), [product, product]);
  near(run('normal', layer), [30000, 30000]);
  near(run('pass through', invert), [5535, 5535]);
  near(run('normal', invert), [60000, 60000]);
});

test('group masks, blend modes and effects apply to the combined layers', () => {
  const imageData = flat(65535);
  imageData.data.fill(0, 4, 7);
  const mask = { imageData, left: 0, top: 0, defaultColor: 0 };
  for (const blendMode of ['pass through', 'normal']) {
    const groups = [group(1, { mask, blendMode, opacity: .5 })];
    near(merge([{ imageData: flat(0), groups }, { imageData: flat(20000), groups }]), [40000, 60000]);
    const off = [group(1, { mask: { ...mask, disabled: true }, blendMode })];
    near(merge([{ imageData: flat(20000), groups: off }]), [20000, 20000]);
  }
  near(merge([{ imageData: flat(30000), groups: [group(1, { blendMode: 'multiply' })] }]), Array(2).fill(60000 * 30000 / 65535));
  const solidFill = [{ ...defaultEffect('solidFill'), opacity: 1, color: { r: 0, g: 0, b: 0 } }];
  near(merge([{ imageData: flat(30000, 65535, 1), groups: [group(1, { effects: { solidFill } })] }]), [0, 60000]);
});

test('a layer clipped to a group covers all layers of the group', () => {
  const groups = [group(1)];
  near(merge([{ imageData: flat(1000, 65535, 1), groups }, { imageData: flat(2000, 65535, 1), left: 1, groups },
    { imageData: flat(20000), clipping: true }]), [20000, 20000]);
});

test('a clipped group is combined first, then clipped like one layer', () => {
  const groups = [group(1, { clipping: true, opacity: .5 })];
  const over = [{ imageData: flat(0), groups }, { imageData: flat(20000), groups }];
  near(merge([{ imageData: flat(40000, 65535, 1), left: 1 }, ...over]), [60000, 30000]);
  near(merge([{ adjustment: { type: 'invert' } }, ...over]), [12768, 12768]);
  near(merge(over), [40000, 40000]);
  const [, warnings] = merge([{ imageData: flat(0) }, { imageData: flat(0), blendMode: 'multiply', groups }], true);
  assert.match(warnings.join(), /Nhóm “Nhóm 1”/);
  assert.match(merge([{ imageData: flat(0) }, { name: 'Lạ', imageData: flat(0), blendMode: 'dissolve', groups }], true)[1].join(), /Lớp “Lạ”/);
});

test('combinations without a reliable result fall back and name the layer or group', () => {
  const mask = { imageData: flat(0), left: 0, top: 0 };
  const top = { name: 'Trên', imageData: flat(20000), clipping: true };
  const cases = [
    [[{ name: 'Đảo', adjustment: { type: 'invert' }, mask }, top], /“Đảo”.*mặt nạ/],
    [[{ name: 'Đảo', adjustment: { type: 'invert' }, opacity: .5 }, top], /“Đảo”/],
    [[{ imageData: flat(0) }, { ...top, groups: [group(1)] }], /“Trên”.*nhóm/],
    [[{ imageData: flat(0), groups: [group(1, { blendMode: 'dissolve' })] }], /Nhóm “Nhóm 1”.*“dissolve”/],
    [[{ imageData: flat(0), groups: [group(1, { mask: { source: 'data:,' } })] }], /Nhóm “Nhóm 1”.*mặt nạ/],
    [[{ imageData: flat(0), blendMode: 'multiply', groups: [group(1, { effects: { solidFill: [defaultEffect('solidFill')] } })] }], /Nhóm “Nhóm 1”.*hiệu ứng/],
  ];
  for (const [entries, message] of cases) {
    const [value, warnings] = merge(entries, true);
    assert.equal(value, 7 * 257);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], message);
  }
  // An unlimited adjustment covers everything, so clipping to it changes nothing.
  near(merge([{ adjustment: { type: 'invert' } }, top]), [20000, 20000]);
});

// Red of the left, middle and right pixels. The backdrop is white and the
// clipped layer blue, so every pixel it covers loses its red.
const third = (x, properties) => ({ x: 100 * (x + .5) / 3, width: 100 / 3, color: '#ff8000', ...properties });
const top = (groups = [], properties, original, edits) =>
  inside(groups, { color: '#0000ff', clipping: true, name: 'Trên', ...properties }, original, edits);
const columns = data => [0, 2, 4].map(x => data[x * 4]);

test('a layer clipped to a group covers every visible layer of the group in the preview too', async t => {
  useSoftCanvas(t);
  const g = group(1), half = group(1, { opacity: .5 }), outer = group(1, { opacity: .8 }), inner = group(2, { opacity: .5 }), g3 = group(3);
  const cases = {
    'two layers': [[inside([g], third(0)), inside([g], third(1)), top()], [0, 0, 255]],
    'hidden last layer': [[inside([g], third(0)), inside([g], third(1), { hidden: true }), top()], [0, 255, 255]],
    'transparent last layer': [[inside([g], third(0)), inside([g], third(1), {}, { opacity: 0 }), top()], [0, 255, 255]],
    'hidden group': [[inside([group(1, { hidden: true })], third(0)), top()], [255, 255, 255]],
    'overlapping layers of a translucent group': [[inside([half], third(0)), inside([half], third(0)), inside([half], third(1)), top()], [128, 128, 255]],
    'translucent clipped layer': [[inside([half], third(0)), inside([half], third(1)), top([], {}, { opacity: .5 })], [191, 191, 255]],
    'nested groups': [[inside([outer], third(0)), inside([outer, inner], third(1)), top()], [51, 153, 255]],
    'clipped inside the outer group': [[inside([outer], third(2)), inside([outer, inner], third(0)), inside([outer, inner], third(1)), top([outer])], [153, 153, 255]],
    'clipped to both groups': [[inside([outer], third(2)), inside([outer, inner], third(0)), inside([outer, inner], third(1), { hidden: true }),
      top([outer], { color: '#00ff00' }), top([], { x: 200 / 3, width: 200 / 3 })], [153, 255, 51]],
    'a clipped pair inside the group': [[inside([half], third(0)), inside([half], third(1)), top([half], { color: '#00ff00' }), top()], [128, 128, 255]],
    'overlapping layers of a nested translucent group': [[inside([g, inner], third(0)), inside([g, inner], third(0)), inside([g], third(1)), top()], [128, 0, 255]],
    'overlapping layers two groups deeper': [[inside([outer, g3, inner], third(0)), inside([outer, g3, inner], third(0)), inside([outer], third(1)), top()], [153, 51, 255]],
    'overlapping layers below a half-covering clipped layer': [[inside([g, inner], third(0, { color: '#ff0000' })), inside([g, inner], third(0, { color: '#00ff00' })),
      top([], {}, { opacity: .5 })], [128, 255, 255]],
    'a layer added above the group': [[inside([g], third(0)), inside([g], third(1)), createLayer('rect', { ...full, color: '#0000ff', clipping: true })], [0, 0, 255]],
    'a layer raised above the group': [[inside([half], third(0), {}, { opacity: 100 }), inside([half], third(1)), top()], [0, 128, 255]],
    'a layer raised above both groups': [[inside([outer, inner], third(0), {}, { opacity: 100 }), inside([outer, inner], third(1)), top([outer], {}, { opacity: .5 })], [128, 204, 255]],
  };
  for (const [name, [layers, expected]] of Object.entries(cases)) {
    const frozen = structuredClone(layers), result = await both(layers);
    assert.deepEqual(layers, frozen, name);
    columns(result[0]).forEach((v, i) => assert.ok(Math.abs(v - expected[i]) <= 2, `${name}: ${columns(result[0])} is not ${expected}`));
    try { agree(result); } catch (error) { error.message = `${name}, ${error.message}`; throw error; }
  }
});

test('an adjustment clipped to a group changes the whole group only, and a hidden clipped layer nothing', async t => {
  useSoftCanvas(t);
  const g = group(1);
  const members = [inside([g], third(0, { color: '#ffffff' })), inside([g], third(1, { color: '#ffffff' }))];
  const invert = createLayer('adjustment', { adjustment: { type: 'invert' }, clipping: true });
  const result = await both([...members, invert]);
  assert.deepEqual(columns(result[0]), [0, 0, 255]);
  agree(result);
  const blended = [inside([g], third(0, { color: '#808080', blend: 'multiply' }), { blendMode: 'multiply' })];
  const without = await both([createLayer('rect', { ...full, color: '#808080' }), ...blended]);
  assert.deepEqual(await both([createLayer('rect', { ...full, color: '#808080' }), ...blended, top([], {}, {}, { visible: false })]), without);
});

test('clipping to a pass-through group keeps how its layers change the backdrop', async t => {
  useSoftCanvas(t);
  const g = group(1);
  const layers = [inside([g], third(0, { color: '#808080', blend: 'multiply' }), { blendMode: 'multiply' }),
    inside([g], third(1, { color: '#808080' })), Object.assign(inside([g]), { type: 'adjustment', adjustment: { type: 'invert' } }),
    top([], { height: 50 })];
  await prepareLayers(layers);
  const canvas = softCanvas(6, 6, '#ffffff');
  renderLayers(canvas.getContext('2d'), layers);
  const { data } = canvas.getContext('2d').getImageData(0, 0, 6, 6);
  assert.deepEqual(columns(data), [127, 127, 0]);
  assert.deepEqual([0, 2, 4].map(x => [...data.slice((2 * 6 + x) * 4, (2 * 6 + x) * 4 + 3)]), [[0, 0, 255], [0, 0, 255], [0, 0, 0]]);
});

const knot = (x, y) => ({ linked: false, points: [x, y, x, y, x, y] });
// Nested groups, masks, paths, blends and clipped layers on a document of several memory strips.
function tall(width, height) {
  const image = (w, h, seed, alpha = 65535) => ({ width: w, height: h, data: new Uint16Array(w * h * 4)
    .map((_, i) => i % 4 === 3 ? alpha : ((i >> 2) * seed) % 65536) });
  const mask = { left: 3, top: 700, defaultColor: 90, imageData: image(width - 9, 900, 77) };
  const vectorMask = { paths: [{ open: false, operation: 'combine', fillRule: 'non-zero', knots: [knot(-5, 100), knot(width, 1500), knot(4, height - 40)] }] };
  const levels = [1, 2, 3].map(key => group(key, { opacity: .7, blendMode: key === 2 ? 'normal' : 'pass through', ...(key === 1 && { mask, vectorMask }) }));
  return [
    { imageData: image(width, 1400, 31), top: 300, vectorMask, groups: levels },
    { imageData: image(width - 5, 1200, 41, 40000), left: 5, top: 900, blendMode: 'multiply', groups: levels.slice(0, 1) },
    { imageData: image(width, 1300, 13, 50000), top: -200, clipping: true, groups: levels.slice(0, 1) },
    { adjustment: { type: 'invert' }, blendMode: 'screen', opacity: .4, vectorMask, groups: levels },
    { imageData: image(4, 1100, 99), top: 1000, left: 2 },
    { imageData: image(width, 900, 57, 30000), top: 1500, clipping: true, blendMode: 'difference' },
  ];
}
function mergeAll(entries, width, height, warnings = new Set()) {
  const paths = new Map(), background = { width, height, data: new Uint16Array(width * height * 4).fill(65535) };
  const children = [{ imageData: background }, ...entries.map(({ groups, ...child }) => {
    paths.set(child, groups ?? []);
    return child;
  })];
  const composite = { width, height, getContext: () => ({ getImageData: () => ({ data: new Uint8ClampedArray(width * height * 4).fill(7) }) }) };
  return preparePixels(children, composite, null, 16, 'srgb', warnings, paths).data;
}

test('merging strip by strip equals merging the whole document at once', t => {
  useSoftCanvas(t);
  // The software canvas is too slow here. Draw a pattern in place of the path.
  document.createElement = () => ({ getContext() {
    let left = 0, top = 0;
    return { translate(x, y) { left -= x; top -= y; }, save() {}, restore() {}, beginPath() {}, fill() {}, stroke() {}, scale() {},
      getImageData: (x, y, w, h) => ({ data: Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) =>
        ((x + left + (i >> 2) % w) * 7 + (y + top + Math.floor((i >> 2) / w)) * 3) % 256) }) };
  } });
  const [width, height] = [600, 2600], layers = tall(width, height), sizes = [];
  const { slice } = Uint16Array.prototype;
  t.after(() => { Uint16Array.prototype.slice = slice; });
  Uint16Array.prototype.slice = function (...range) {
    const copy = slice.apply(this, range);
    sizes.push(copy.length);
    return copy;
  };
  const warnings = new Set(), strips = mergeAll(layers, width, height, warnings);
  assert.deepEqual([...warnings], []);
  // Only the result itself is as large as the document.
  assert.equal(sizes.filter(n => n > width * height * 4 * .7).length, 1);
  assert.ok(sizes.length > 4);
  // A layer with styles, even without any switched on, needs all rows together.
  const whole = mergeAll([...layers, { imageData: flat(0, 0), effects: {} }], width, height);
  assert.ok(Buffer.from(strips.buffer).equals(Buffer.from(whole.buffer)));
});

test('a merge without enough memory falls back to 8 bit with a warning', () => {
  const run = change => {
    const warnings = new Set(), entries = [{ imageData: flat(0, 65535, 2), groups: [group(1, { opacity: .5 }), group(2, { opacity: .5 })] },
      { imageData: flat(9, 65535, 2), groups: [group(1, { opacity: .5 }), group(2, { opacity: .5 })] }];
    return [change(entries, warnings), [...warnings].join()];
  };
  const { slice } = Uint16Array.prototype;
  const [data, message] = run((entries, warnings) => {
    Uint16Array.prototype.slice = () => { throw new RangeError('Array buffer allocation failed'); };
    try { return mergeAll(entries, 2, 1, warnings); } finally { Uint16Array.prototype.slice = slice; }
  });
  assert.equal(data[0], 7 * 257);
  assert.match(message, /bộ nhớ.*8 bit/);
});

test('an export without enough memory says so in Vietnamese', async t => {
  useSoftCanvas(t);
  const base = softCanvas(2, 2, '#ffffff');
  const composite = { width: 2, height: 2, getContext: () => ({ getImageData() { throw new RangeError('Array buffer allocation failed'); } }) };
  await assert.rejects(exportPsd({ base, composite, layers: [], bits: 8 }), /Không đủ bộ nhớ/);
});

// Pass-through groups in each other, each with a blended layer and a layer clipped to it.
function deepGroups(depth) {
  const path = Array.from({ length: depth }, (_, i) => group(i + 1));
  const layers = [];
  for (let level = depth; level; level--) {
    layers.push(inside(path.slice(0, level), third(level % 2, { color: '#c0a080', blend: 'multiply' }), { blendMode: 'multiply' }),
      top(path.slice(0, level - 1), { color: '#4060ff', height: 60 }, { opacity: .5 }));
  }
  return layers;
}

test('drawing clipped layers of nested groups takes work in proportion to the depth', t => {
  useSoftCanvas(t);
  const { createElement } = document;
  const canvases = depth => {
    let count = 0;
    document.createElement = name => { count++; return createElement(name); };
    renderLayers(softCanvas(2, 2, '#ffffff').getContext('2d'), deepGroups(depth));
    return count;
  };
  const step = canvases(3) - canvases(2);
  assert.ok(step <= 4, `${step} per level`);
  assert.equal(canvases(10), canvases(2) + 8 * step);
});

test('overlapping layers of a translucent group are named, since only the preview fades them one by one', async t => {
  useSoftCanvas(t);
  const half = group(1, { opacity: .5 }), solid = group(1), inner = group(2, { opacity: .5 });
  const lined = { ...half, frame: { width: 6, height: 6 }, effects: { stroke: [{ ...line('inside').stroke[0], size: { units: 'Pixels', value: 1 } }] } };
  const run = async (layers, bits) => {
    await prepareLayers(layers);
    const canvas = () => softCanvas(6, 6, '#ffffff');
    initializeCanvas(softCanvas, (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));
    return (await exportPsd({ base: canvas(), composite: canvas(), layers, bits })).warnings.join();
  };
  const invert = groups => ({ ...inside(groups), type: 'adjustment', adjustment: { type: 'invert' } });
  const isolated = { ...lined, key: 3, opacity: 1, blendMode: 'normal' };
  for (const bits of [8, 16]) {
    assert.match(await run([inside([half], third(0)), inside([half], third(.5))], bits), /Nhóm “Nhóm 1”.*chồng/);
    // An adjustment inside leaves a pass-through group without styles, so its layers fade one by one, also in another group.
    assert.match(await run([inside([lined], third(0)), inside([lined], third(0)), invert([lined])], bits), /Nhóm “Nhóm 1”.*chồng/);
    assert.match(await run([inside([isolated, inner], third(0)), inside([isolated, inner], third(0)), invert([isolated, inner])], bits), /Nhóm “Nhóm 2”.*chồng/);
    assert.match(await run([inside([solid, inner], third(0)), inside([solid], third(1)), inside([solid, inner], third(0)), inside([solid, inner], third(0))], bits), /Nhóm “Nhóm 2”.*chồng/);
    const quiet = [
      [inside([half], third(0)), inside([half], third(1))], // side by side
      [inside([half], third(1)), inside([half], third(0))],
      [inside([solid], third(0)), inside([solid], third(0))],
      [inside([half], third(0)), inside([half], third(0), {}, { visible: false })],
      [inside([half], third(0)), inside([half], third(0, { clipping: true }))],
      [inside([half], third(0)), createLayer('rect', full), inside([half], third(0))], // saved as two groups
      [inside([half], third(0)), inside([half], third(0)), top()],
      [inside([lined], third(0)), inside([lined], third(0))], // the styles make the preview fade it as one
      [inside([lined, inner], third(0)), inside([lined, inner], third(0))],
    ];
    for (const layers of quiet) assert.doesNotMatch(await run(layers, bits), /chồng/);
  }
});

// Red of a layer from -4 to 10 on a 6 x 6 page, seen through the styles.
const beyond = (x, y, size = 14) => ({ imageData: { width: size, height: size, data: new Uint16Array(size * size * 4).map((_, i) => i % 4 === 3 ? 65535 : 40000) }, left: x, top: y });
function page(entries, size = 6) {
  const warnings = new Set(), data = mergeAll(entries, size, size, warnings);
  assert.deepEqual([...warnings], []);
  return (x, y) => data[(y * size + x) * 4];
}
const line = (position, size = 2) => ({ stroke: [{ ...defaultEffect('stroke'), position, size: { value: size }, color: { r: 0, g: 0, b: 0 } }] });

test('styles ignore the page border and follow layers that continue beyond it', t => {
  useSoftCanvas(t);
  const inner = { innerShadow: [{ ...defaultEffect('innerShadow'), size: { value: 2 }, distance: { value: 1 }, opacity: 1, blendMode: 'normal' }] };
  const satin = { satin: { ...defaultEffect('satin'), size: { value: 2 }, distance: { value: 1 }, blendMode: 'normal', opacity: 1, contour: undefined } };
  const bevel = { bevel: { ...defaultEffect('bevel'), size: { value: 2 }, soften: { value: 0 } } };
  const clip = { ...beyond(0, 0, 6), clipping: true };
  for (const effects of [line('inside'), line('center'), inner, satin, bevel]) {
    const kind = Object.keys(effects)[0];
    const cases = {
      layer: [{ ...beyond(-4, -4), effects }],
      'layer with a clipped layer': [{ ...beyond(-4, -4), effects }, clip],
      'layer with a clipped adjustment': [{ ...beyond(-4, -4), effects }, { adjustment: { type: 'invert' }, clipping: true }],
      group: [{ ...beyond(-4, -4), groups: [group(1, { effects })] }],
      'group in a group': [{ ...beyond(-4, -4), groups: [group(1, { effects }), group(2, { effects, opacity: 1, blendMode: 'normal' })] }],
      'layer in a masked group': [{ ...beyond(-4, -4), effects, groups: [group(1, { opacity: .999, mask: { imageData: flat(65535, 65535, 1), left: 0, top: 0, defaultColor: 255 } })] }],
    };
    for (const [name, entries] of Object.entries(cases)) {
      const at = page(entries), middle = at(3, 3);
      for (const [x, y] of [[0, 0], [5, 0], [0, 5], [5, 5], [0, 3], [3, 5]]) assert.ok(Math.abs(at(x, y) - middle) <= 1, `${name}, ${kind}: ${at(x, y)} at ${x}, ${y} is not ${middle}`);
    }
  }
});

test('a style appears where the layer really ends, at the page border or just outside it', t => {
  useSoftCanvas(t);
  const wrap = effects => [[{ ...beyond(0, -4), effects }], [{ ...beyond(0, -4), effects }, { ...beyond(0, 0, 6), clipping: true }],
    [{ ...beyond(0, -4), groups: [group(1, { effects })] }]];
  for (const entries of wrap(line('inside'))) {
    const at = page(entries);
    assert.deepEqual([at(0, 3), at(1, 3), at(2, 3), at(5, 3)], [0, 0, 40000, 40000]);
  }
  // Ends one pixel to the left of the page: only one pixel of its outline is visible.
  for (const groups of [[], [group(1, { effects: line('outside') })]]) {
    const at = page([{ ...beyond(-15, -4), groups, effects: groups.length ? undefined : line('outside') }]);
    assert.deepEqual([at(0, 3), at(1, 3)], [0, 65535]);
  }
});

test('a path cuts styles only where it runs, also outside the page', async t => {
  useSoftCanvas(t);
  const path = (l, tp, r, b) => ({ paths: [{ open: false, operation: 'combine', fillRule: 'non-zero', knots: [knot(l, tp), knot(r, tp), knot(r, b), knot(l, b)] }] });
  const at = page([{ ...beyond(-4, -4), vectorMask: path(-3, -3, 4, 9), effects: line('inside', 1) }]);
  assert.deepEqual([at(0, 0), at(0, 3), at(2, 3), at(3, 3), at(4, 3)], [40000, 40000, 40000, 0, 65535]);
  const g = page([{ ...beyond(-4, -4), groups: [group(1, { vectorMask: path(-3, -3, 4, 9), effects: line('inside', 1) })] }]);
  assert.deepEqual([g(0, 0), g(0, 3), g(2, 3), g(3, 3), g(4, 3)], [40000, 40000, 40000, 0, 65535]);
  // A mask that ends at column 4, in a group inside the one with the style.
  const mask = { imageData: flat(65535, 65535, 4), left: 0, top: 3, defaultColor: 0 };
  const m = page([{ ...beyond(-4, -4), groups: [group(1, { effects: line('inside', 0) }), group(2, { mask })] }]);
  assert.deepEqual([m(0, 3), m(3, 3), m(4, 3), m(0, 2)], [40000, 40000, 65535, 65535]);
});

test('a canvas without memory falls back to 8 bit, a programming error does not', t => {
  useSoftCanvas(t);
  const vectorMask = { paths: [{ open: false, operation: 'combine', fillRule: 'non-zero', knots: [knot(0, 0), knot(6, 0), knot(6, 6)] }] };
  const run = getContext => {
    const { createElement } = document;
    document.createElement = name => Object.assign(createElement(name), { getContext });
    const warnings = new Set();
    try {
      return [mergeAll([{ ...beyond(0, 0, 6), vectorMask }], 6, 6, warnings)[0], [...warnings].join()];
    } finally {
      document.createElement = createElement;
    }
  };
  const failing = error => () => ({ translate() { throw error; } });
  for (const getContext of [() => null, failing(new DOMException('The object is in an invalid state.', 'InvalidStateError')),
    failing(new RangeError('Array buffer allocation failed'))]) {
    const [value, message] = run(getContext);
    assert.equal(value, 7 * 257);
    assert.match(message, /bộ nhớ.*8 bit/);
  }
  assert.throws(() => run(failing(new TypeError('x is not a function'))), TypeError);
});

test('nested groups with styles on a large document fall back before anything is allocated', () => {
  const width = 6000, height = 4000, data = new Uint16Array(4), warnings = new Set(), paths = new Map();
  const children = [1, 2].map(() => ({ imageData: { width: 1, height: 1, data } }));
  const run = depth => {
    data.slice = () => { throw new Error('allocated'); };
    paths.set(children[1], Array.from({ length: depth }, (_, i) => group(i + 1, { opacity: .5, ...(!i && { effects: line('inside') }) })));
    children[0].imageData = { width, height, data };
    const composite = { width, height, getContext: () => ({ getImageData: () => ({ data: new Uint8ClampedArray(4).fill(7) }) }) };
    return preparePixels(children, composite, null, 16, 'srgb', warnings, paths).data[0];
  };
  assert.equal(run(3), 7 * 257); // three copies of 24 million pixels
  assert.match([...warnings].join(), /bộ nhớ.*8 bit/);
  assert.throws(() => run(2), /allocated/);
});

test('a flat 16-bit copy reports what made its picture differ, and nothing about saving a PSD', async t => {
  useSoftCanvas(t);
  const run = async layers => {
    await prepareLayers(layers);
    return exportPsd({ base: softCanvas(6, 6, '#ffffff'), composite: softCanvas(6, 6, '#ffffff'), overlay: softCanvas(6, 6), layers, bits: 16, profile: 'srgb', pixelsOnly: true });
  };
  assert.deepEqual((await run([createLayer('rect', full)])).warnings, []);
  const strange = createLayer('rect', { ...full, name: 'Lạ', blend: 'dissolve' });
  const { warnings, data } = await run([strange]);
  assert.ok(data instanceof Uint16Array);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /“Lạ”.*Bản sao dùng dữ liệu 8 bit\.$/);
  assert.match((await run([inside([group(1, { opacity: .5 })], third(0)), inside([group(1, { opacity: .5 })], third(0))])).warnings.join(), /chồng/);
});

test('a layer clipped to a pass-through group also covers a group inside with its own clipped layer', async t => {
  useSoftCanvas(t);
  const g = group(1), inner = group(2);
  const layers = [inside([g], third(0, { color: '#808080', blend: 'multiply' }), { blendMode: 'multiply' }),
    inside([g, inner], third(1)), top([g], { color: '#00ff00' }), top()];
  await prepareLayers(layers);
  const canvas = softCanvas(6, 6, '#ffffff');
  renderLayers(canvas.getContext('2d'), layers);
  const { data } = canvas.getContext('2d').getImageData(0, 0, 6, 6);
  assert.deepEqual([0, 2, 4].map(x => [...data.slice(x * 4, x * 4 + 3)]), [[0, 0, 255], [0, 0, 255], [255, 255, 255]]);
});

// Saves, opens again, and returns the first pixel of the preview, of the 16-bit merge and of the opened file.
async function threeLooks(nodes, change = layers => layers) {
  const show = async layers => {
    await prepareLayers(layers);
    const canvas = softCanvas(3, 1, '#ffffff');
    renderLayers(canvas.getContext('2d'), layers);
    return canvas;
  };
  const pixel = canvas => [...canvas.getContext('2d').getImageData(0, 0, 1, 1).data.subarray(0, 3)];
  const doc = await importPsd(build({ width: 3, height: 1, imageData: solid(3, 1), children: nodes }));
  const layers = change(doc.layers), composite = await show(layers);
  const saved = await exportPsd({ base: softCanvas(3, 1, '#ffffff'), composite, layers, colorInfo: doc.colorInfo, bits: 16 });
  const { data } = await exportPsd({ base: softCanvas(3, 1, '#ffffff'), composite, layers, colorInfo: doc.colorInfo, bits: 16, pixelsOnly: true });
  const again = await importPsd(file(saved.blob));
  return { preview: pixel(composite), merged: [...data.subarray(0, 3)].map(v => Math.round(v / 257)),
    reopened: pixel(await show(again.layers)), warnings: saved.warnings.join(' ') };
}
const psdLayer = (name, color, properties) => ({ name, left: 0, top: 0, imageData: solid(3, 1, [...color, 255]), ...properties });
const psdGroup = (name, opacity, ...children) => ({ name, opacity, blendMode: 'pass through', children });
const RED = [255, 0, 0], GREEN = [0, 255, 0], BLUE = [0, 0, 255], YELLOW = [255, 255, 0], cut = { clipping: true };
const order = (...names) => layers => names.map(name => layers.find(layer => layer.name === name));
const raise = (name, opacity) => layers => layers.map(layer => layer.name === name ? { ...layer, opacity } : layer);
const close = (a, b) => a.every((v, c) => Math.abs(v - b[c]) <= 1);

test('a translucent group is named although a group inside it has a clipped layer', async t => {
  usePsdCanvas(t);
  const { warnings } = await threeLooks([psdGroup('Ngoài', .5, psdLayer('nền', RED), psdGroup('Trong', 1, psdLayer('a', GREEN)), psdLayer('cắt', BLUE, cut))]);
  assert.match(warnings, /Nhóm “Ngoài” có độ hiện dưới 100%/);
});

test('raising a layer keeps an inner group whole that starts with the outer one', async t => {
  usePsdCanvas(t);
  const looks = await threeLooks([psdGroup('Ngoài', 1, psdGroup('Trong', .5, psdLayer('a', RED), psdLayer('b', GREEN)),
    psdLayer('cắt trong', BLUE, cut)), psdLayer('cắt ngoài', YELLOW, { ...cut, left: 2, imageData: solid(1, 1, [...YELLOW, 255]) })], raise('a', 70));
  assert.ok(close(looks.preview, looks.merged) && close(looks.preview, looks.reopened), JSON.stringify(looks));
  assert.match(looks.warnings, /nhóm “Trong” được chuyển vào từng lớp/);
});

test('a layer moved between a base and its clipped layer hides nothing', async t => {
  usePsdCanvas(t);
  const nodes = [psdGroup('G', 1, psdLayer('a', [0, 0, 0]), psdLayer('b', BLUE, cut)), psdLayer('c', RED, { ...cut, opacity: .5 }), psdLayer('x', GREEN)];
  const looks = await threeLooks(nodes, order('a', 'x', 'b', 'c'));
  assert.deepEqual(looks.preview, [128, 0, 128]);
  assert.ok(close(looks.preview, looks.merged) && close(looks.preview, looks.reopened), JSON.stringify(looks));
});

test('a raised clipped layer that was moved out of its group leaves the others in theirs', async t => {
  usePsdCanvas(t);
  const nodes = [psdGroup('G', .5, psdLayer('a', RED), psdLayer('b', GREEN), psdLayer('c', BLUE, cut)), psdLayer('d', YELLOW, cut)];
  const looks = await threeLooks(nodes, layers => raise('c', 100)(order('a', 'b', 'd', 'c')(layers)));
  assert.ok(close(looks.preview, looks.merged) && close(looks.preview, looks.reopened), JSON.stringify(looks));
});

test('a flat 16-bit copy has nothing to say about feather and density of a group mask', async t => {
  usePsdCanvas(t);
  const mask = { left: 0, top: 0, defaultColor: 0, imageData: solid(2, 1, [255, 255, 255, 255]), userMaskFeather: 5 };
  const { layers } = await importPsd(build({ width: 3, height: 1, imageData: solid(3, 1), children: [psdLayer('nền', RED), { name: 'G', mask, children: [psdLayer('a', GREEN)] }] }));
  await prepareLayers(layers);
  const { warnings } = await exportPsd({ base: softCanvas(3, 1, '#ffffff'), composite: softCanvas(3, 1, '#ffffff'), layers, bits: 16, profile: 'srgb', pixelsOnly: true });
  assert.deepEqual(warnings, []);
});

const strip = (...values) => ({ width: 3, height: 1, data: Uint8ClampedArray.from(values.flatMap(v => [v, v, v, 255])) });
// Opened as the photo itself, which leaves the next layer a layer.
const PAGE = { name: 'Ảnh nền', left: 0, top: 0, imageData: { width: 3, height: 1, data: new Uint8ClampedArray(12).fill(255) } };
const maskOf = (...values) => ({ mask: { left: 0, top: 0, defaultColor: 0, imageData: strip(...values) } });

test('a group mask hides the same in the preview, the 16-bit merge and the opened file', async t => {
  usePsdCanvas(t);
  for (const [name, nodes, expected] of [
    ['pass through', [{ ...psdGroup('G', 1, psdLayer('a', RED), psdLayer('b', BLUE)), ...maskOf(100, 255, 0) }], [155, 155, 255]],
    ['an adjustment inside', [PAGE, psdLayer('nền', RED), { ...psdGroup('G', 1, { name: 'đảo', adjustment: { type: 'invert' } }), ...maskOf(255, 0, 0) }], [0, 255, 255]],
    ['a clipped layer inside', [{ ...psdGroup('G', 1, psdLayer('a', RED), psdLayer('b', BLUE, cut)), ...maskOf(100, 0, 0) }], [155, 155, 255]],
    ['a layer clipped to the group', [{ ...psdGroup('G', 1, psdLayer('a', RED)), ...maskOf(100, 0, 0) }, psdLayer('b', BLUE, cut)], [155, 155, 255]],
    ['a disabled mask', [{ ...psdGroup('G', 1, psdLayer('a', RED)), mask: { ...maskOf(0, 0, 0).mask, disabled: true } }], [255, 0, 0]],
    ['a mask inside a mask', [{ ...psdGroup('Ngoài', 1, { ...psdGroup('Trong', 1, psdLayer('a', [0, 0, 0])), ...maskOf(128, 0, 0) }), ...maskOf(128, 0, 0) }], [191, 191, 191]],
  ]) {
    const looks = await threeLooks(nodes);
    assert.ok(expected.every((v, c) => Math.abs(v - looks.preview[c]) <= 1), `${name}: ${looks.preview}`);
    assert.ok(close(looks.preview, looks.merged) && close(looks.preview, looks.reopened), `${name}: ${JSON.stringify(looks)}`);
    assert.doesNotMatch(looks.warnings, /mặt nạ/, name);
  }
});

test('blend modes stay inside a normal group, and a group has its own blend mode', async t => {
  usePsdCanvas(t);
  const mixed = (blendMode, inner) => [PAGE, psdLayer('dưới', [255, 128, 0]), { ...psdGroup('G', 1, psdLayer('a', [128, 128, 255], { blendMode: inner })), blendMode }];
  for (const [mode, inner, expected] of [['normal', 'multiply', [128, 128, 255]], ['pass through', 'multiply', [128, 64, 0]], ['multiply', 'normal', [128, 64, 0]]]) {
    const looks = await threeLooks(mixed(mode, inner));
    assert.ok(expected.every((v, c) => Math.abs(v - looks.preview[c]) <= 1), `${mode}: ${looks.preview}`);
    assert.ok(close(looks.preview, looks.merged) && close(looks.preview, looks.reopened), JSON.stringify(looks));
  }
});

test('a raised layer stays under the mask of its group', async t => {
  usePsdCanvas(t);
  const looks = await threeLooks([{ ...psdGroup('G', .5, psdLayer('a', RED), psdLayer('b', BLUE)), ...maskOf(0, 255, 255) }], raise('b', 100));
  assert.deepEqual(looks.preview, [255, 255, 255]);
  assert.deepEqual(looks.reopened, [255, 255, 255]);
});

test('a layer clipped to a hidden adjustment blends inside its normal group', async t => {
  usePsdCanvas(t);
  const nodes = blendMode => [PAGE, { ...psdGroup('G', 1, psdLayer('a', [90, 90, 255]), { name: 'đảo', hidden: true, adjustment: { type: 'invert' } },
    psdLayer('b', [90, 0, 0], { ...cut, blendMode: 'screen' })), blendMode }];
  for (const mode of ['normal', 'pass through']) {
    const looks = await threeLooks(nodes(mode));
    for (const look of ['preview', 'merged', 'reopened']) assert.ok(close(looks[look], [148, 90, 255]), `${mode}, ${look}: ${looks[look]}`);
  }
});

test('a group of one clipped layer above a hidden adjustment group stays in the 16-bit merge', async t => {
  usePsdCanvas(t);
  const looks = await threeLooks([PAGE, { ...psdGroup('Ẩn', 1, { name: 'đảo', adjustment: { type: 'invert' } }), hidden: true }, psdGroup('G', 1, psdLayer('b', RED, cut))]);
  assert.deepEqual(looks.preview, RED);
  assert.ok(close(looks.merged, RED), JSON.stringify(looks));
});

test('a layer clipped to an adjustment in a translucent group is named in the overlap warning', async t => {
  usePsdCanvas(t);
  const { warnings } = await threeLooks([PAGE, psdGroup('G', .5, { name: 'đảo', adjustment: { type: 'invert' } }, psdLayer('x', [90, 255, 180], cut))]);
  assert.match(warnings, /Nhóm “G” có độ hiện dưới 100%/);
});

test('a group mask without pixels hides or shows the whole group and is saved', async t => {
  usePsdCanvas(t);
  const empty = defaultColor => ({ mask: { left: 0, top: 0, right: 0, bottom: 0, defaultColor } });
  for (const [defaultColor, expected] of [[0, [255, 255, 255]], [255, RED]]) {
    const looks = await threeLooks([PAGE, { ...psdGroup('G', 1, psdLayer('a', RED)), ...empty(defaultColor) }]);
    for (const look of ['preview', 'merged', 'reopened']) assert.ok(close(looks[look], expected), `${defaultColor}, ${look}: ${looks[look]}`);
  }
  const { layers } = await importPsd(build({ width: 3, height: 1, imageData: solid(3, 1), children: [PAGE, { ...psdLayer('a', RED), ...empty(0) }] }));
  assert.ok(layers[0].mask.source, 'the same mask on a layer');
});

test('opening names a group blend mode that is not shown, and a vector mask may have settings alone', async t => {
  usePsdCanvas(t);
  const knot = (x, y) => ({ linked: false, points: [x, y, x, y, x, y] });
  const vectorMask = { paths: [{ open: false, operation: 'combine', fillRule: 'non-zero', knots: [knot(0, 0), knot(3, 0), knot(3, 1), knot(0, 1)] }] };
  const opened = async properties => importPsd(build({ width: 3, height: 1, imageData: solid(3, 1), children: [PAGE, { ...psdGroup('G', 1, psdLayer('a', RED)), ...properties }] }));
  assert.match((await opened({ blendMode: 'linear burn' })).warnings.join(' '), /chế độ hòa trộn có thể khác bản gốc/);
  const doc = await opened({ vectorMask, mask: { left: 0, top: 0, right: 0, bottom: 0, defaultColor: 0, vectorMaskFeather: 6 } });
  assert.doesNotMatch(doc.warnings.join(' '), /độ mềm/);
  const canvas = softCanvas(3, 1, '#ffffff');
  renderLayers(canvas.getContext('2d'), doc.layers);
  assert.deepEqual([...canvas.getContext('2d').getImageData(1, 0, 1, 1).data.subarray(0, 3)], [255, 252, 252]); // three pixels, blurred by six
});

test('a group mask that was drawn from its path is not cut by the path again', async t => {
  usePsdCanvas(t);
  const knot = (x, y) => ({ linked: false, points: [x, y, x, y, x, y] });
  const vectorMask = { paths: [{ open: false, operation: 'combine', fillRule: 'non-zero', knots: [knot(2, 0), knot(3, 0), knot(3, 1), knot(2, 1)] }] };
  const looks = await threeLooks([PAGE, { ...psdGroup('G', 1, psdLayer('a', [0, 0, 0])), vectorMask, mask: { ...maskOf(100, 200, 255).mask, fromVectorData: true } }]);
  for (const look of ['preview', 'merged', 'reopened']) assert.ok(close(looks[look], [155, 155, 155]), `${look}: ${looks[look]}`);
});

test('a group mask of an old draft, which does not know its size, leaves the picture as it was', async t => {
  usePsdCanvas(t);
  const { layers } = await importPsd(build({ width: 3, height: 1, imageData: solid(3, 1), children: [PAGE, { ...psdGroup('G', 1, psdLayer('a', RED)), ...maskOf(0, 0, 255) }] }));
  const old = layers.map(layer => ({ ...layer, nativeProperties: { ...layer.nativeProperties, groups: layer.nativeProperties.groups.map(g => ({ ...g, frame: undefined })) } }));
  const left = shownLayers => {
    const canvas = softCanvas(3, 1, '#ffffff');
    renderLayers(canvas.getContext('2d'), shownLayers);
    return [...canvas.getContext('2d').getImageData(0, 0, 1, 1).data.subarray(0, 3)];
  };
  assert.deepEqual(left(layers), [255, 255, 255]);
  assert.deepEqual(left(old), RED);
});

test('a raised layer above a hidden adjustment group keeps its look in the saved file', async t => {
  usePsdCanvas(t);
  const looks = await threeLooks([PAGE, { ...psdGroup('G', .5, { ...psdGroup('Ẩn', 1, { name: 'đảo', adjustment: { type: 'invert' } }), hidden: true },
    { ...psdGroup('Trong', 1, psdLayer('L', [51, 255, 255], cut)), blendMode: 'normal' }), blendMode: 'normal' }], raise('L', 100));
  assert.deepEqual(looks.preview, [51, 255, 255]);
  assert.ok(close(looks.preview, looks.reopened), JSON.stringify(looks));
});

test('a layer mask without pixels costs no pixels: white is dropped, black hides the layer and is saved', async t => {
  usePsdCanvas(t);
  const masked = defaultColor => ({ mask: { left: 0, top: 0, right: 0, bottom: 0, defaultColor } });
  const doc = await importPsd(build({ width: 3, height: 1, imageData: solid(3, 1), children: [PAGE,
    { ...psdLayer('trắng', RED), ...masked(255) }, { name: 'đảo', adjustment: { type: 'invert' }, ...masked(0) }] }));
  assert.ok(!doc.layers[0].mask.source);
  assert.equal(doc.layers[1].mask.hidesAll, doc.layers[1].mask.source);
  const { blob } = await exportPsd({ base: softCanvas(3, 1, '#ffffff'), composite: softCanvas(3, 1, '#ffffff'), layers: doc.layers, colorInfo: doc.colorInfo, bits: 8 });
  const { layers } = await importPsd(file(blob));
  assert.ok(layers[1].mask.source);
  const { mask } = readPsd(new Uint8Array(await blob.arrayBuffer()), { useImageData: true }).children.at(-1);
  assert.deepEqual([mask.imageData.width, mask.imageData.height, mask.defaultColor], [1, 1, 0]);
});

test('raising a layer clipped to a group leaves an adjustment at the top of that group in its groups', async t => {
  usePsdCanvas(t);
  const invert = { name: 'đảo', adjustment: { type: 'invert' } };
  for (const hidden of [false, true]) {
    const looks = await threeLooks([PAGE, psdGroup('Ngoài', .5, { ...psdGroup('Trong', 1, psdLayer('a', [200, 60, 20]), { ...invert, hidden },
      psdLayer('x', GREEN, { ...cut, left: 2, imageData: solid(1, 1, [...GREEN, 255]) })), blendMode: 'normal' }, psdLayer('y', BLUE, cut))], raise('y', 100));
    assert.ok(close(looks.preview, looks.merged) && close(looks.preview, looks.reopened), JSON.stringify(looks));
  }
});

test('a layer above a masked adjustment group is drawn, and leaves its own group alone when raised', async t => {
  usePsdCanvas(t);
  const looks = await threeLooks([PAGE, { ...psdGroup('Che', 1, { name: 'đảo', adjustment: { type: 'invert' } }), ...maskOf(0, 0, 255) },
    psdGroup('G', .5, psdLayer('x', RED, cut))], raise('x', 100));
  for (const look of ['preview', 'merged', 'reopened']) assert.deepEqual(looks[look], RED, look);
});

test('the path of a group counts when its mask says it was drawn but has no pixels', async t => {
  usePsdCanvas(t);
  const knot = (x, y) => ({ linked: false, points: [x, y, x, y, x, y] });
  const vectorMask = { paths: [{ open: false, operation: 'combine', fillRule: 'non-zero', knots: [knot(1, 0), knot(3, 0), knot(3, 1), knot(1, 1)] }] };
  const looks = await threeLooks([PAGE, { ...psdGroup('G', 1, psdLayer('a', RED)), vectorMask, mask: { left: 0, top: 0, right: 0, bottom: 0, defaultColor: 0, fromVectorData: true } }]);
  for (const look of ['preview', 'merged', 'reopened']) assert.deepEqual(looks[look], [255, 255, 255], look);
});

test('a raised clipped layer does not take the layer below out of its masked group', async t => {
  usePsdCanvas(t);
  const nodes = [PAGE, { ...psdGroup('Che', 1, psdLayer('p', GREEN)), ...maskOf(100, 0, 255) }, psdGroup('G', .5, psdLayer('x', RED, cut))];
  const looks = await threeLooks(nodes, raise('x', 100));
  assert.ok(close(looks.preview, looks.merged) && close(looks.preview, looks.reopened), JSON.stringify(looks));
  assert.ok(looks.preview[1] > 100, 'the mask still counts');
});

test('the styles of a group follow all its layers together, in the preview as in the 16-bit merge', async t => {
  useSoftCanvas(t);
  const color = (r, g, b) => ({ r, g, b });
  const fill = { solidFill: [{ ...defaultEffect('solidFill'), opacity: 1, color: color(200, 40, 0) }] };
  const line = position => ({ stroke: [{ ...defaultEffect('stroke'), position, size: { value: 1 }, opacity: 1, color: color(0, 0, 255) }] });
  const frame = { width: 6, height: 6 };
  const styled = (effects, rest) => group(1, { effects, frame, ...rest });
  const [left, right] = [{ x: 100 / 3, width: 100 / 3 }, { x: 200 / 3, width: 100 / 3 }].map(box => ({ ...box, height: 200 / 3 }));
  const looks = {};
  for (const [name, rest] of Object.entries({ plain: {}, normal: { blendMode: 'normal' }, translucent: { opacity: .5 }, multiply: { blendMode: 'multiply' } })) {
    for (const [kind, effects] of Object.entries({ fill, inside: line('inside'), outside: line('outside') })) {
      const groups = [styled(effects, rest)];
      const result = await both([inside(groups, { ...left, color: '#808080' }), inside(groups, { ...right, color: '#404040' })]);
      if (kind !== 'outside') agree(result);
      // Outer corners differ a little for single layers too.
      else for (const [x, y] of [[0, 2], [2, 0], [5, 3], [3, 5], [2, 2]]) agree(result.map(data => data.slice((y * 6 + x) * 4, (y * 6 + x) * 4 + 4)));
      looks[name + ' ' + kind] = (x, y) => [...result[0].slice((y * 6 + x) * 4, (y * 6 + x) * 4 + 3)];
    }
  }
  assert.deepEqual(looks['plain fill'](2, 2), [200, 40, 0]);
  assert.deepEqual(looks['plain inside'](1, 2), [0, 0, 255]);
  assert.deepEqual(looks['plain inside'](2, 2), [128, 128, 128]); // no line where the layers touch
  assert.deepEqual(looks['plain outside'](0, 2), [0, 0, 255]);
  assert.deepEqual(looks['translucent fill'](2, 2), [227, 147, 128]);

  // A fill replaces the color of translucent layers too, and a translucent group inside fades as one.
  const faint = group(3, { opacity: .5 }), base = [styled(fill)];
  for (const layers of [[inside(base, { color: '#000000' }, { opacity: .5 })], [inside([...base, faint], { color: '#000000' }), inside([...base, faint], { color: '#ffffff' })]]) {
    const result = await both(layers);
    agree(result);
    assert.deepEqual([...result[0].slice(0, 3)], [227, 147, 128]);
  }

  // Inside another group, below clipped layers, and switched off.
  const outer = group(2, { opacity: .5, blendMode: 'normal' }), groups = [styled(line('inside'))];
  agree(await both([inside([outer, ...groups], { ...left, color: '#808080' }), inside([outer, ...groups], { ...right, color: '#404040' })]));
  const clip = inside([], { color: '#00ff00', clipping: true }), invert = { ...inside([], { clipping: true }), type: 'adjustment', adjustment: { type: 'invert' } };
  for (const top of [clip, invert]) agree(await both([inside(groups, { ...left, color: '#808080' }), inside(groups, { ...right, color: '#404040' }), top]));
  const off = await both([inside([styled({ ...line('inside'), disabled: true })], { ...left, color: '#808080' })]);
  assert.deepEqual([...off[0].slice((2 * 6 + 1) * 4, (2 * 6 + 1) * 4 + 3)], [128, 128, 128]);

  // A layer that goes on beyond the page has no line along the border.
  const [beyondPage] = await both([inside(groups, { x: 20, width: 100, color: '#808080' })]);
  assert.deepEqual([...beyondPage.slice(2 * 6 * 4, 2 * 6 * 4 + 3)], [128, 128, 128]);
  // A clipped layer beyond the page does not count: the group ends with its base, at the border.
  const clipped = await both([inside(groups, { color: '#808080' }), inside(groups, { width: 200, height: 200, color: '#00ff00', clipping: true })]);
  agree(clipped);
  assert.deepEqual([...clipped[0].slice(2 * 6 * 4, 2 * 6 * 4 + 3)], [0, 0, 255]);

  // One layer raised a little above the others leaves the look of the rest.
  const half = [styled(line('inside'), { opacity: .5 })];
  const raised = opacity => both([inside(half, { ...left, color: '#808080' }), inside(half, { ...right, color: '#404040' }, {}, { opacity })]);
  const [before] = await raised(50), [after] = await raised(51);
  for (const [i, v] of before.entries()) assert.ok(Math.abs(after[i] - v) <= 10, `${i}: ${after[i]} is not ${v}`);

  // The same with a layer clipped to the group.
  const top = inside([], { color: '#00ff00', width: 100 / 3, clipping: true });
  const under = opacity => both([inside(half, { ...left, color: '#808080' }), inside(half, { ...right, color: '#404040' }, {}, { opacity }), top]);
  const [first] = await under(50), [second] = await under(51);
  // Slightly translucent artwork lets some of the outline through.
  for (const [i, v] of first.entries()) assert.ok(Math.abs(second[i] - v) <= 16, `${i}: ${second[i]} is not ${v}`);

  // The outline stays at the edge when a layer is made more transparent.
  for (const opacity of [99, 90, 50, 10]) {
    const solo = groups => [inside(groups, { color: '#808080' }, {}, { opacity })];
    const [lines] = await both(solo([styled(line('inside'))])), [bare] = await both(solo([group(1)]));
    for (const c of [0, 1, 2]) assert.ok(Math.abs(lines[(2 * 6 + 2) * 4 + c] - bare[(2 * 6 + 2) * 4 + c]) <= 2, `${opacity}: ${lines.slice(56, 59)}, ${bare.slice(56, 59)}`);
    assert.ok(lines[2] > lines[0], `${opacity}: a line at the border`);
  }

  // A layer clipped to an adjustment is drawn as if it were not clipped, so its opacity counts like that of the others.
  const own = [styled(line('inside'), { opacity: .5, blendMode: 'normal' })], plainGroup = [group(1, { opacity: .5, blendMode: 'normal' })];
  const upon = groups => [inside(groups, { color: '#808080' }), { ...inside(groups), type: 'adjustment', adjustment: { type: 'invert' } },
    inside(groups, { color: '#ff8000', clipping: true }, {}, { opacity: 100 })];
  const middle = data => [...data.slice((2 * 6 + 2) * 4, (2 * 6 + 2) * 4 + 3)];
  assert.deepEqual(middle((await both(upon(own)))[0]), middle((await both(upon(plainGroup)))[0]));

  // Layers that blend with what is below the group leave it without styles, wherever they are in it.
  const flip = groups => ({ ...inside(groups), type: 'adjustment', adjustment: { type: 'invert' } });
  const photo = inside([], { color: '#ff0000' }), masked = [styled(fill), group(5, { frame, blendMode: 'multiply' })];
  const half50 = [styled(fill, { opacity: .5 })];
  for (const layers of [[flip([styled(fill)]), inside([styled(fill)], { color: '#008040' })], [flip(half50), inside(half50, { color: '#008040' })], [inside(masked, { color: '#ffffff' }), flip([styled(fill)])]]) {
    const bare = layers.map(layer => ({ ...layer, nativeProperties: { ...layer.nativeProperties, groups: layer.nativeProperties.groups.map(g => ({ ...g, effects: undefined })) } }));
    assert.deepEqual((await both([photo, ...layers]))[0], (await both([photo, ...bare]))[0]);
  }

  // Patterns are not drawn, so they change nothing.
  const pattern = { patternOverlay: { enabled: true, present: true, opacity: 1, blendMode: 'normal' } };
  const beside = inside([styled(pattern)], {}, {}, { type: 'adjustment', adjustment: { type: 'invert' } });
  const [patterned] = await both([inside([], { color: '#ff0000' }), beside]);
  assert.deepEqual([...patterned.slice(0, 3)], [0, 255, 255]);
});

test('the outline of a translucent layer stays at its edge, in the preview as in the 16-bit merge', async t => {
  const source = 'data:image/png;base64,translucent';
  const image = softCanvas(6, 6), ctx = image.getContext('2d');
  ctx.globalAlpha = .5;
  ctx.fillRect(0, 0, 6, 6);
  useSoftCanvas(t, { [source]: image });
  const line = position => ({ stroke: [{ ...defaultEffect('stroke'), position, size: { value: 1 }, opacity: 1, color: { r: 0, g: 0, b: 255 } }] });
  for (const position of ['inside', 'outside']) {
    const box = position === 'inside' ? {} : { width: 200 / 3, height: 200 / 3 };
    const [plain] = await both([inside([], { type: 'photo', source, ...box })]);
    const result = await both([inside([], { type: 'photo', source, ...box, effects: line(position) })]);
    const pixel = (data, x, y) => [...data.slice((y * 6 + x) * 4, (y * 6 + x) * 4 + 3)];
    assert.deepEqual(pixel(result[0], 3, 3), pixel(plain, 3, 3), position);
    assert.notDeepEqual(pixel(result[0], 0, 3), pixel(plain, 0, 3), position);
    if (position === 'inside') agree(result);
    else for (const [x, y] of [[0, 3], [3, 0], [5, 3], [1, 1], [3, 3]]) agree(result.map(data => data.slice((y * 6 + x) * 4, (y * 6 + x) * 4 + 4)));
  }
});

test('a normal group keeps its blending inside, so the group around it has its styles', async t => {
  useSoftCanvas(t);
  const fill = { solidFill: [{ ...defaultEffect('solidFill'), opacity: .5, color: { r: 200, g: 40, b: 0 } }] };
  const frame = { width: 6, height: 6 }, photo = inside([], { color: '#ff0000' });
  const outer = effects => group(1, { effects, frame }), normal = group(2, { blendMode: 'normal' }), through = group(3);
  const flip = groups => ({ ...inside(groups), type: 'adjustment', adjustment: { type: 'invert' } });
  const paths = { direct: [normal], 'pass-through group between': [through, normal], 'pass-through group inside': [normal, through] };
  for (const [name, path] of Object.entries(paths)) for (const opacity of [1, .5]) {
    const layers = effects => {
      const groups = [{ ...outer(effects), opacity }, ...path];
      return [photo, inside(groups, { color: '#008040' }), flip(groups)];
    };
    const result = await both(layers(fill)), color = opacity === 1 ? [228, 84, 96] : [241, 42, 48];
    agree(result);
    for (const [i, v] of color.entries()) assert.ok(Math.abs(result[0][i] - v) <= 2, `${name} ${opacity}: ${result[0].slice(0, 3)}`);
    assert.deepEqual(groupsWithoutStyles(layers(fill)), []);
  }
  // A mode of the inner group, or a pass-through group alone, still reaches what is below.
  for (const inner of [group(2, { blendMode: 'multiply' }), through]) {
    const groups = [outer(fill), inner];
    assert.equal(groupsWithoutStyles([photo, inside(groups), flip(groups)]).length, 1);
  }
});

test('Fill of a layer fades its artwork and not its styles, on the screen as in the 16-bit merge', async t => {
  useSoftCanvas(t);
  const on = { enabled: true, present: true, opacity: 1, blendMode: 'normal' }, line = position => ({ stroke: [{ ...on, position, size: { value: 1 }, color: { r: 0, g: 0, b: 255 } }] });
  const paint = (opacity, blendMode = 'normal') => ({ solidFill: [{ ...on, opacity, blendMode, color: { r: 200, g: 40, b: 0 } }] });
  const cases = [line('inside'), paint(1), paint(.5), paint(.6, 'multiply'), { ...paint(.5), ...line('inside') }, { ...line('inside'), disabled: true }];
  for (const effects of cases) for (const fill of [0, 30, 100]) {
    const layer = createLayer('rect', { x: 50, y: 50, width: 200 / 3, height: 200 / 3, color: '#40a060', effects, fill });
    agree(await both([layer]));
    agree(await both([{ ...layer, opacity: 60, blend: 'multiply' }]));
    agree(await both([layer, createLayer('rect', { ...full, height: 50, color: '#101010', clipping: true })]));
    agree(await both([layer, { ...createLayer('adjustment', { adjustment: { type: 'invert' } }), clipping: true }]));
  }
  const [hollow] = await both([createLayer('rect', { x: 50, y: 50, width: 200 / 3, height: 200 / 3, color: '#40a060', effects: line('inside'), fill: 0 })]);
  assert.deepEqual([...hollow.slice((3 * 6 + 3) * 4, (3 * 6 + 3) * 4 + 3)], [255, 255, 255]);
  assert.deepEqual([...hollow.slice((3 * 6 + 1) * 4, (3 * 6 + 1) * 4 + 3)], [0, 0, 255]);
});

test('Fill is kept apart from opacity through a PSD, with and without styles', async t => {
  usePsdCanvas(t);
  const effects = { stroke: [{ enabled: true, present: true, showInDialog: true, opacity: 1, blendMode: 'normal', position: 'inside', fillType: 'color', size: { units: 'Pixels', value: 1 }, color: { r: 0, g: 0, b: 255 } }] };
  const doc = await importPsd(build({ children: [{ name: 'Nền', imageData: solid(40, 30, [255, 255, 255, 255]) },
    { name: 'Rỗng', imageData: solid(10, 10), fillOpacity: 0, effects }, { name: 'Mờ', imageData: solid(10, 10), opacity: .5, fillOpacity: 77 / 255, effects }, { name: 'Trơn', imageData: solid(10, 10), fillOpacity: .5 }] }));
  assert.deepEqual(doc.layers.map(({ opacity, fill }) => [opacity, fill]), [[100, 0], [50, 30], [100, 50]]);
  const read = async layers => {
    const base = softCanvas(40, 30, '#ffffff'), composite = softCanvas(40, 30, '#ffffff');
    const { blob } = await exportPsd({ base, composite, layers });
    return readPsd(await blob.arrayBuffer(), { useImageData: true }).children.slice(1).map(({ opacity, fillOpacity }) => [Math.round(opacity * 255), Math.round((fillOpacity ?? 1) * 255)]);
  };
  assert.deepEqual(await read(doc.layers), [[255, 0], [128, 77], [255, 128]]);
  const [hollow, faint, plain] = doc.layers;
  assert.deepEqual(await read([{ ...hollow, fill: 40 }, { ...faint, opacity: 80 }, plain]), [[255, 102], [204, 77], [255, 128]]);
});

test('screen, merge and file agree on Fill when a layer gets its first style, also in a draft that has Fill in the opacity', async t => {
  usePsdCanvas(t);
  const effects = { stroke: [{ enabled: true, present: true, showInDialog: true, opacity: 1, blendMode: 'normal', position: 'inside', fillType: 'color', size: { units: 'Pixels', value: 2 }, color: { r: 200, g: 0, b: 0 } }] };
  const white = { name: 'Nền', imageData: solid(40, 30, [255, 255, 255, 255]) }, at = [(10 * 40 + 11) * 4, (15 * 40 + 15) * 4]; // in the stroke, in the middle
  const screen = async layers => {
    await prepareLayers(layers);
    const canvas = softCanvas(40, 30, '#ffffff');
    renderLayers(canvas.getContext('2d'), layers);
    return canvas;
  };
  const colors = ({ data }, by = 1) => at.map(i => [...data.slice(i, i + 3)].map(v => v / by));
  const near = (a, b, name) => a.flat().forEach((v, i) => assert.ok(Math.abs(v - b.flat()[i]) <= 2, `${name}: ${a} is not ${b}`));
  const check = async (layer, name) => {
    const composite = await screen([layer]), shown = colors(composite.getContext('2d').getImageData(0, 0, 40, 30)), base = softCanvas(40, 30, '#ffffff');
    near(colors(await exportPsd({ base, composite, layers: [layer], bits: 16, pixelsOnly: true }), 257), shown, name + ', merge');
    const { blob } = await exportPsd({ base, composite, layers: [layer] }), again = await importPsd(new File([blob], 'a.psd'));
    near(colors((await screen(again.layers)).getContext('2d').getImageData(0, 0, 40, 30)), shown, name + ', reopened');
    return shown;
  };
  const child = { name: 'A', left: 10, top: 5, imageData: solid(20, 20, [0, 0, 0, 255]), fillOpacity: .5 };
  for (const children of [[white, child], [white, { name: 'Nhóm', opacity: .8, blendMode: 'normal', children: [child] }]]) {
    const [layer] = (await importPsd(build({ children }))).layers;
    await check(layer, 'as opened');
    for (const fill of [undefined, 0, 50, 100]) for (const opacity of [layer.opacity, 40]) await check({ ...layer, opacity, effects, ...(fill !== undefined && { fill }) }, `Fill ${fill}, opacity ${opacity}`);
    // As the version before saved it: no Fill, and half the opacity.
    const { fill, nativeProperties: { original: { fill: _, ...original }, ...props }, ...rest } = layer, opacity = Math.round(layer.opacity * fill / 100);
    const old = { ...rest, opacity, nativeProperties: { ...props, opacity, original } };
    for (const edit of [{}, { effects }, { effects, fill: 30 }, { opacity: 20 }]) await check({ ...old, ...edit }, 'draft ' + Object.keys(edit));
  }
});

test('Fill of an adjustment is its opacity, whatever is said about styles', async t => {
  usePsdCanvas(t);
  for (const effects of [undefined, { disabled: true, stroke: [] }, { solidFill: [{ enabled: false, present: true, showInDialog: true, opacity: 1, blendMode: 'normal', color: { r: 0, g: 0, b: 0 } }] }]) {
    const { layers: [layer] } = await importPsd(build({ children: [{ name: 'Nền', imageData: solid(40, 30, [200, 200, 200, 255]) }, { name: 'Đảo', adjustment: { type: 'invert' }, fillOpacity: .5, effects }] }));
    assert.deepEqual([layer.opacity, layer.fill], [50, undefined]);
  }
});

test('a stroke inside a group does not fill a layer with a style and a Fill just below 100%', async t => {
  useSoftCanvas(t);
  const color = (r, g, b) => ({ enabled: true, present: true, showInDialog: true, opacity: 1, blendMode: 'normal', color: { r, g, b } });
  const inner = { ...color(200, 0, 0), position: 'inside', fillType: 'color', size: { units: 'Pixels', value: 1 } };
  for (const fill of [50, 88, 95, 100]) {
    const holder = group(1, { blendMode: 'normal', frame: { width: 6, height: 6 }, effects: { stroke: [inner] } });
    const layer = inside([holder], { color: '#0000ff', fill, effects: { solidFill: [{ ...color(0, 0, 0), opacity: 0 }] } });
    const result = await both([layer]), at = (3 * 6 + 3) * 4;
    agree(result);
    const middle = result[0][at];
    assert.ok(Math.abs(middle - 255 * (1 - fill / 100)) <= 2, `Fill ${fill}: ${middle}`);
  }
});

test('an adjustment that was not touched keeps its opacity and Fill in the file', async t => {
  usePsdCanvas(t);
  const fill = { enabled: true, present: true, showInDialog: true, opacity: 1, blendMode: 'normal', color: { r: 0, g: 0, b: 0 } };
  for (const effects of [undefined, { solidFill: [fill] }]) {
    const { layers } = await importPsd(build({ children: [{ name: 'Nền', imageData: solid(40, 30) }, { name: 'Đảo', adjustment: { type: 'invert' }, opacity: .8, fillOpacity: .5, effects }] }));
    const base = softCanvas(40, 30, '#ffffff'), { blob } = await exportPsd({ base, composite: base, layers });
    const { children: [, saved] } = readPsd(await blob.arrayBuffer(), { useImageData: true });
    assert.deepEqual([saved.opacity, saved.fillOpacity].map(v => Math.round(v * 100)), [80, 50]);
  }
});
