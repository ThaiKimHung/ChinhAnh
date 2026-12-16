import test from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS } from '../src/engine/imagePipeline.js';
import { matchesPresetSearch, normalizePresetValues, parsePresetFile, serializePresetFile, validatePreset } from '../src/engine/presetLibrary.js';
import { cachePresetPreview, makePresetPreviewSource, renderPresetPreview } from '../src/engine/presetPreview.js';

globalThis.ImageData ??= class ImageData {
  constructor(data, width, height) { this.data = data; this.width = width; this.height = height; }
};

test('JSON round-trips built-in colors and HSL without retaining caller references', () => {
  const imported = parsePresetFile(serializePresetFile(PRESETS));
  assert.equal(imported.length, PRESETS.length);
  for (let i = 0; i < imported.length; i++) assert.deepEqual(imported[i].values, PRESETS[i].values);
  imported[0].values.hsl.red[0] = 42;
  assert.equal(PRESETS[0].values.hsl.red[0], 0);
});

test('legacy saved presets get new defaults with independent HSL arrays', () => {
  const preset = validatePreset({ name: '  Màu cũ  ', values: { exposure: 22, saturation: -14 } });
  assert.equal(preset.name, 'Màu cũ');
  assert.equal(preset.values.exposure, 22);
  assert.equal(preset.values.fade, 0);
  assert.deepEqual(preset.values.hsl.orange, [0, 0, 0]);
  preset.values.hsl.red[0] = 55;
  assert.equal(normalizePresetValues({}).hsl.red[0], 0);
});

test('import rejects an entire invalid or incompatible collection', () => {
  const valid = { name: 'Tốt', values: { exposure: 15 } };
  const file = (presets, extra = {}) => JSON.stringify({ format: 'lk-magic-presets', version: 1, presets, ...extra });
  assert.throws(() => parsePresetFile('no json'), /JSON/);
  assert.throws(() => parsePresetFile(file([valid], { version: 2 })), /phiên bản/);
  assert.throws(() => parsePresetFile(file([])), /1 đến 200/);
  assert.throws(() => parsePresetFile(file(Array(201).fill(valid))), /1 đến 200/);
  assert.throws(() => parsePresetFile(file([valid, { name: 'Sai', values: { exposure: 101 } }])), /exposure/);
  assert.throws(() => parsePresetFile(file([{ name: 'Sai', values: { grain: -1 } }])), /grain/);
  assert.throws(() => parsePresetFile(file([{ name: 'Sai', values: { hsl: { red: [0, 2, 101] } } }])), /HSL/);
  assert.throws(() => parsePresetFile(file([{ name: 'Sai', values: { hsl: { cyan: [0, 0, 0] } } }])), /HSL/);
  assert.throws(() => parsePresetFile(file([{ name: 'Sai', values: { exposure: '30' } }])), /exposure/);
  assert.throws(() => parsePresetFile(file([{ name: 'Sai', values: { exposure: null } }])), /exposure/);
  assert.throws(() => parsePresetFile(file([{ name: 'Sai', values: { hsl: null } }])), /HSL/);
  assert.throws(() => parsePresetFile(file([{ name: 'Sai', values: { skinSmooth: 20 } }])), /không hỗ trợ/);
  assert.throws(() => parsePresetFile(file([{ name: ' ', values: {} }])), /Tên/);
  assert.throws(() => parsePresetFile(' '.repeat(1024 * 1024 + 1)), /1 MB/);
});

test('search accepts Vietnamese without accents and ignores case', () => {
  assert.equal(matchesPresetSearch({ name: 'Đen Trắng Nghệ Thuật' }, ' den trang '), true);
  assert.equal(matchesPresetSearch({ name: 'Cưới Hàn Quốc' }, 'CUOI HAN'), true);
  assert.equal(matchesPresetSearch({ name: 'Ảnh gốc' }, 'film'), false);
});

test('a large library exports as independent valid parts and rejects unsupported giant files', () => {
  const presets = Array.from({ length: 201 }, (_, i) => ({ name: `Preset ${i + 1}`, values: { exposure: i % 100 } }));
  assert.throws(() => serializePresetFile(presets), /1 đến 200/);
  const first = parsePresetFile(serializePresetFile(presets.slice(0, 200)));
  const second = parsePresetFile(serializePresetFile(presets.slice(200, 400)));
  assert.equal(first.length, 200);
  assert.equal(second.length, 1);
  assert.equal(second[0].name, 'Preset 201');
  assert.throws(() => validatePreset({ name: 'x'.repeat(81), values: {} }), /80/);
});

test('thumbnail source is bounded to 160px and preserves visible color at alpha edges', () => {
  const source = { width: 640, height: 320, data: new Uint8ClampedArray(640 * 320 * 4) };
  for (let i = 0; i < source.data.length; i += 4) source.data.set([140, 70, 30, 255], i);
  const before = source.data.slice();
  const thumbnail = makePresetPreviewSource(source);
  assert.equal(thumbnail.width, 160);
  assert.equal(thumbnail.height, 80);
  assert.deepEqual(source.data, before);
  assert.deepEqual([...thumbnail.data.slice(0, 4)], [140, 70, 30, 255]);
  const edge = makePresetPreviewSource({ width: 2, height: 1, data: new Uint8ClampedArray([220, 100, 40, 255, 0, 255, 200, 0]) }, 1);
  assert.deepEqual([...edge.data], [220, 100, 40, 128]);
});

test('preview applies each preset to the same source and keeps alpha', () => {
  const source = { width: 2, height: 1, data: new Uint8ClampedArray([120, 80, 40, 255, 80, 100, 130, 128]) };
  const before = source.data.slice();
  const first = renderPresetPreview(source, PRESETS[1].values);
  const original = renderPresetPreview(source, PRESETS[0].values);
  assert.notDeepEqual(first.data, before);
  assert.deepEqual(original.data, before);
  assert.deepEqual(source.data, before);
  assert.equal(first.data[3], 255);
  assert.equal(first.data[7], 128);
});

test('preview cache stays bounded and refreshes existing entries', () => {
  const cache = new Map();
  for (let i = 0; i < 80; i++) cachePresetPreview(cache, String(i), i);
  assert.equal(cache.size, 48);
  assert.equal(cache.has('0'), false);
  cachePresetPreview(cache, '32', 'refreshed');
  cachePresetPreview(cache, '80', 80);
  assert.equal(cache.size, 48);
  assert.equal(cache.get('32'), 'refreshed');
  assert.equal(cache.has('33'), false);
});
