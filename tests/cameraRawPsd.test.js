import assert from 'node:assert/strict';
import test from 'node:test';
import { readPsd, writePsdBuffer } from 'ag-psd';
import { createFilter } from '../src/engine/smartFilters.js';
import { exportFilters, rememberPlacement } from '../src/engine/psdSmart.js';

const imageData = { width: 2, height: 2, data: new Uint8ClampedArray(16).fill(255) };
function documentWith(list) {
  const filter = { enabled: true, validAtPosition: true, maskEnabled: false, maskLinked: true, maskExtendWithWhite: true, list };
  const placedLayer = { id: '329f5725-263f-49a4-87f2-de27d8aba2b4', type: 'raster', width: 2, height: 2,
    transform: [0, 0, 2, 0, 2, 2, 0, 2], filter };
  return writePsdBuffer({ ...imageData, imageData, children: [{ imageData, placedLayer }] });
}

function load(bytes) {
  return readPsd(bytes, { skipLayerImageData: true, skipCompositeImageData: true }).children[0];
}

test('unmapped Camera Raw double, curve and enum survive slider edits, structured clone and reordering', () => {
  const bytes = documentWith([createFilter('camera raw', {
    exposure: 1.25, contrast: 22, whiteBalance: 'Cst ',
    pointCurve: { red: [{ input: 20, output: 40 }, { input: 130, output: 142 }] },
  }), createFilter('camera raw', { saturation: 30 })]);
  // Mimic unsupported keys without invoking our passthrough writer to create the fixture.
  for (const [signature, replacement] of [['Ex12doub', 'XX01'], ['CrvRVlLs', 'XX02'], ['WBalenum', 'XX03']]) {
    const start = bytes.indexOf(signature);
    assert.ok(start > 0, signature);
    bytes.write(replacement, start, 4, 'ascii');
  }
  const layer = { x: 50, y: 50, width: 100, height: 100 };
  rememberPlacement(layer, load(bytes), {}, 2, 2);
  const filters = structuredClone(layer.smartFilters);
  const edited = filters.list[0];
  assert.equal(edited.filter._rawPsdEntries.length, 3);
  edited.filter = { ...edited.filter, contrast: -18 };
  filters.list.reverse();
  const output = documentWith(exportFilters({ ...layer, smartFilters: filters }, 2).list);
  const [first, last] = load(output).placedLayer.filter.list;
  assert.equal(first.filter._rawPsdEntries, undefined);
  assert.equal(last.filter.contrast, -18);
  assert.deepEqual(last.filter._rawPsdEntries, edited.filter._rawPsdEntries);
  for (const field of edited.filter._rawPsdEntries) assert.ok(output.includes(field));
  assert.equal(output.indexOf('Ex12doub'), -1);
});
