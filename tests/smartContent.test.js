import assert from 'node:assert/strict';
import test from 'node:test';
import { createLayer } from '../src/engine/layers.js';
import { drawPhoto, duplicateLayer, editContent, filterPixels, replaceContent } from '../src/engine/smartContent.js';
import { createFilter } from '../src/engine/smartFilters.js';

test('linked artwork follows replacement while masks and frame transforms stay independent', () => {
  const source = createLayer('photo', { source: 'old', mask: { shape: 'ellipse' } });
  const linked = duplicateLayer([source], source, 'linked', true);
  const moved = { ...linked[1], rotation: 25, flipX: true, mask: { ...source.mask, shape: 'rect' } };
  const withCopy = duplicateLayer([linked[0], moved], moved, 'copy');
  const replaced = editContent(withCopy, moved, { source: 'new', filters: { saturation: -100 } });
  assert.deepEqual(replaced.map(l => l.source), ['new', 'new', 'old']);
  assert.deepEqual(replaced.map(l => l.filters?.saturation), [-100, -100, undefined]);
  assert.deepEqual(replaced.map(l => l.rotation), [0, 25, 25]);
  assert.deepEqual(replaced.map(l => l.mask.shape), ['ellipse', 'rect', 'rect']);
  assert.equal(withCopy[0].source, 'old');
  assert.equal(source.smartId, undefined);
  const detached = { ...moved, smartId: null };
  assert.equal(editContent([linked[0], detached], detached, { source: 'independent' })[0].source, 'old');
});

test('instance transforms reflect the image within its local frame and scale filter blur', () => {
  const calls = [];
  const ctx = {
    filter: 'none',
    translate: (...args) => calls.push(args),
    scale: (...args) => calls.push(args),
    drawImage: (...args) => calls.push(args),
  };
  const layer = createLayer('photo', { flipX: true, filters: { brightness: 10, saturation: -100, blur: 50 } });
  drawPhoto(ctx, 'source', layer, 200, 100, 300, 100);
  assert.deepEqual(calls, [[200, 0], [-1, 1], ['source', -50, 0, 300, 100]]);
  assert.equal(ctx.filter, 'brightness(110%) contrast(100%) saturate(0%) blur(2px)');
});

test('CPU fallback desaturates without changing alpha', () => {
  const data = new Uint8ClampedArray([255, 0, 0, 64, 50, 50, 50, 0]);
  filterPixels(data, { saturation: -100 });
  assert.deepEqual(Array.from(data), [54, 54, 54, 64, 50, 50, 50, 0]);
});

const cameraFilter = (filter, extra) => ({ ...createFilter('camera raw', filter), ...extra });
const stackOf = list => ({ enabled: true, maskEnabled: true, maskLinked: true, maskExtendWithWhite: true, validAtPosition: true, list });

// What DesignPanel's readPhoto returns for each kind of file.
const jpeg = createLayer('photo', { source: 'jpeg', name: 'b.jpg' });
const otherRaw = createLayer('photo', {
  source: 'raw2', name: 'c.nef', rawName: 'c.nef', smartFile: 'nef', highDepth: 'deep2',
  smartFilters: stackOf([cameraFilter({}, { fromRaw: true })]),
});

function rawPair(list) {
  const layer = createLayer('photo', {
    source: 'raw1', name: 'a.dng', rawName: 'a.dng', smartFile: 'dng', highDepth: 'deep1',
    filterMask: { strokes: [] }, smartFilters: stackOf(list),
  });
  const linked = duplicateLayer([layer], layer, 'copy', true);
  const blur = createFilter('gaussian blur');
  linked[1] = { ...linked[1], smartFilters: stackOf([...list, blur]) };
  return { layers: linked, blur };
}

test('replacing a RAW with a plain photo drops the RAW Camera Raw entry and keeps added filters', () => {
  const added = createFilter('camera raw', { saturation: -100 });
  const { layers, blur } = rawPair([added, cameraFilter({ exposure: 1 }, { fromRaw: true })]);
  const before = structuredClone(layers);
  const [first, copy] = replaceContent(layers, layers[1], jpeg);
  assert.deepEqual(first.smartFilters.list, [added]);
  assert.deepEqual(copy.smartFilters.list, [added, blur]);
  assert.deepEqual([first.source, copy.source, first.rawName, copy.highDepth, copy.smartFile],
    ['jpeg', 'jpeg', undefined, undefined, undefined]);
  assert.deepEqual(layers, before, 'undo still sees the old layers');

  const alone = createLayer('photo', { rawName: 'a.dng', filterMask: {}, smartFilters: stackOf([cameraFilter({}, { fromRaw: true })]) });
  const [empty] = replaceContent([alone], alone, jpeg);
  assert.deepEqual([empty.smartFilters.list, empty.smartFilters.maskEnabled, empty.filterMask], [[], false, null]);
});

test('replacing a RAW with another RAW starts from the new file settings on every linked copy', () => {
  const { layers, blur } = rawPair([cameraFilter({ exposure: 2 }, { fromRaw: true })]);
  for (const layer of replaceContent(layers, layers[0], otherRaw)) {
    assert.deepEqual(layer.smartFilters.list[0], otherRaw.smartFilters.list[0]);
    assert.equal(layer.highDepth, 'deep2');
  }
  assert.deepEqual(replaceContent(layers, layers[0], otherRaw)[1].smartFilters.list, [...otherRaw.smartFilters.list, blur]);
});

test('drafts and PSD files without the mark treat the leading Camera Raw of a RAW layer as its own', () => {
  const added = createFilter('camera raw', { saturation: -100 });
  const { layers } = rawPair([cameraFilter({ exposure: 1 }), added]);
  assert.deepEqual(replaceContent(layers, layers[0], jpeg)[0].smartFilters.list, [added]);
});

test('replacing a plain photo leaves its filters alone, and a RAW brings its settings first', () => {
  const added = createFilter('camera raw', { saturation: -100 });
  const layer = createLayer('photo', { source: 'old', smartFilters: stackOf([added]) });
  assert.equal(replaceContent([layer], layer, jpeg)[0].smartFilters, layer.smartFilters);
  assert.deepEqual(replaceContent([layer], layer, otherRaw)[0].smartFilters.list, [...otherRaw.smartFilters.list, added]);
  const bare = createLayer('photo', { source: 'old' });
  assert.deepEqual(replaceContent([bare], bare, otherRaw)[0].smartFilters, otherRaw.smartFilters);
  assert.equal(replaceContent([bare], bare, jpeg)[0].smartFilters, undefined);
});

test('settings changed on a duplicate or linked copy do not affect the original', async () => {
  const { developDepth } = await import('../src/engine/depth.js');
  const entries = [new Uint8Array([1, 2, 3])];
  const settings = { exposure: 1, _rawPsdEntries: entries, hsl: { hue: { red: 5 } } };
  const highDepth = { width: 2, height: 1, data: new Uint16Array([1000, 2000, 3000, 65535, 4000, 5000, 6000, 65535]) };
  const source = createLayer('photo', { highDepth, smartFilters: stackOf([cameraFilter(settings)]) });
  for (const linked of [false, true]) {
    const [original, copy] = duplicateLayer([source], source, 'copy', linked);
    assert.deepEqual(copy.smartFilters.list[0].filter._rawPsdEntries, entries);
    // The same immutable update the panel's sliders make.
    const item = copy.smartFilters.list[0];
    const changed = { ...copy, smartFilters: { ...copy.smartFilters, list: [{ ...item, filter: { ...item.filter, exposure: 3 } }] } };
    assert.equal(original.smartFilters.list[0].filter.exposure, 1);
    assert.equal(changed.smartFilters.list[0].filter._rawPsdEntries, entries);
    // Rendering either instance must not write into the shared 16-bit source or settings.
    const pixels = highDepth.data.slice();
    assert.notDeepEqual(developDepth(changed, 2, 1).data, developDepth(original, 2, 1).data);
    assert.deepEqual(highDepth.data, pixels);
    assert.deepEqual(original.smartFilters.list[0].filter, { saturation: 0, ...settings });
  }
});
