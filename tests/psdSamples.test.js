import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initializeCanvas, readPsd } from 'ag-psd';
import { makeSamples } from '../scripts/make-psd-samples.mjs';
import { adjustmentNames } from '../src/engine/adjustment.js';
import { iccProfile } from '../src/engine/colorProfiles.js';

initializeCanvas(() => { throw new Error('Unexpected canvas'); },
  (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));

const temporary = () => mkdtemp(join(tmpdir(), 'psd-samples-'));
const paths = (children, prefix = '') => children.flatMap(node => node.children
  ? [prefix + node.name, ...paths(node.children, prefix + node.name + '/')] : [prefix + node.name]);
const find = (children, [name, ...rest]) => {
  const node = children.find(item => item.name === name);
  return rest.length ? find(node.children, rest) : node;
};

test('PSD samples match their manifest and are byte for byte repeatable', async t => {
  const first = await temporary(), second = await temporary();
  t.after(() => Promise.all([first, second].map(dir => rm(dir, { recursive: true, force: true }))));
  const manifest = await makeSamples(first);
  await makeSamples(second);
  const names = (await readdir(first)).sort();
  assert.deepEqual(names, [...manifest.files.map(f => f.file), 'manifest.json'].sort());
  for (const name of names) {
    assert.ok((await readFile(join(first, name))).equals(await readFile(join(second, name))), name + ' differs');
  }
  assert.deepEqual(JSON.parse(await readFile(join(first, 'manifest.json'), 'utf8')), manifest);

  const docs = {};
  for (const entry of manifest.files) {
    const bytes = await readFile(join(first, entry.file));
    const doc = docs[entry.file] = readPsd(bytes, { useImageData: true });
    assert.equal(bytes.readUInt16BE(4), entry.file.endsWith('.psb') ? 2 : 1, entry.file);
    assert.deepEqual([doc.width, doc.height, doc.bitsPerChannel, doc.colorMode],
      [entry.width, entry.height, entry.bitsPerChannel, { rgb: 3, gray: 1, cmyk: 4 }[entry.colorMode]], entry.file);
    const icc = doc.imageResources?.iccProfile;
    if (entry.profile) assert.deepEqual(new Uint8Array(icc), iccProfile(entry.profile), entry.file);
    else assert.equal(icc, undefined, entry.file);
    assert.deepEqual(paths(doc.children), entry.layers, entry.file);
    for (const { at, x, y, value } of entry.points) {
      const [path, isMask] = at.split('#');
      const node = at === 'merged' ? { left: 0, top: 0, imageData: doc.imageData } : find(doc.children, path.split('/'));
      const box = isMask ? node.mask : node;
      const image = box.imageData;
      const i = ((y - box.top) * image.width + x - box.left) * 4;
      const data = entry.colorMode === 'cmyk' ? image.inkData : image.data;
      assert.deepEqual(Array.from(data.slice(i, i + value.length)), value, `${entry.file} ${at} ${x},${y}`);
    }
  }

  // Literal values, so a wrong generator cannot agree with itself.
  const point = (file, at, x, y) => manifest.files.find(f => f.file === file).points
    .find(p => p.at === at && p.x === x && p.y === y).value;
  assert.deepEqual(point('rgb-16bit.psd', 'merged', 1, 0), [1, 1, 1, 65535]);
  assert.deepEqual(point('rgb-16bit.psd', 'merged', 255, 191), [65535, 65535, 65535, 65535]);
  assert.deepEqual(point('cmyk-8bit.psd', 'merged', 126, 142), [153, 128, 128, 255]);
  assert.deepEqual(point('cmyk-16bit.psd', 'merged', 44, 52), [65535, 0, 0, 0]);
  assert.deepEqual(point('clipping.psd', 'merged', 96, 96), [20, 150, 90, 255]);
  assert.deepEqual(point('clipping.psd', 'merged', 200, 96), [200, 128, 128, 255]);
  assert.deepEqual(point('masks.psd', 'merged', 40, 40), [220, 30, 40, 255]);
  assert.deepEqual(point('masks.psd', 'merged', 192, 64), [192, 85, 128, 255]);

  const layers = file => docs[file].children.slice(1);
  assert.deepEqual(layers('adjustments.psd').map(l => l.adjustment.type).sort(), Object.keys(adjustmentNames).sort());
  assert.ok(layers('adjustments.psd').every(l => l.hidden));
  assert.ok(layers('blend-modes.psd').every(l => l.blendMode === l.name));
  assert.equal(layers('blend-modes.psd').length, 27);
  assert.ok(layers('effects.psd').every(l => l.effects[l.name]));
  assert.equal(docs['patterns.psd'].patterns.length, 1);
  assert.ok(layers('patterns.psd').every(l => (l.effects.patternOverlay ?? l.effects.stroke[0]).pattern.id === docs['patterns.psd'].patterns[0].id));
  assert.equal(layers('styles-mixed.psd').at(-1).fillOpacity, 0);
  assert.deepEqual(layers('blend-if.psd')[1].blendingRanges.compositeGrayBlendSource, [64, 192, 255, 255]);
  assert.ok(layers('clipping.psd')[1].clipping);
  assert.deepEqual(docs['layer-comps.psd'].imageResources.layerComps.list.map(comp => comp.id), [101, 102, 103]);
  assert.deepEqual(layers('layer-comps.psd')[0].comps.settings[1].offset, { x: 120, y: 0 });
  const [half, holed, off, vector] = layers('masks.psd');
  assert.equal(holed.mask.defaultColor, 255);
  assert.ok(half.mask && off.mask.disabled && vector.vectorMask.paths[0].knots.length === 4);
  const soft = layers('soft-masks.psd');
  assert.deepEqual(soft.map(({ mask }) => [mask.userMaskFeather, mask.userMaskDensity, mask.vectorMaskFeather, mask.vectorMaskDensity].map(v => v && Math.round(v * 100) / 100)), [
    [6, undefined, undefined, undefined], [undefined, .5, undefined, undefined], [undefined, undefined, 6, undefined], [undefined, undefined, 6, .5],
    [6, undefined, undefined, undefined], [undefined, undefined, 6, undefined], [undefined, undefined, undefined, .5]]);
  const [hidden, translucent, , clipped] = layers('groups.psd');
  assert.ok(hidden.hidden && clipped.clipping && Math.abs(translucent.opacity - 0.5) < 0.01);
  assert.equal(layers('text.psd')[0].text.text, 'Lên Màu: ỄỮỢ đường');
  for (const shape of layers('shapes.psd')) {
    assert.ok(shape.vectorFill && shape.vectorStroke.strokeEnabled && shape.vectorMask);
  }
  const smart = docs['smart-object.psd'];
  assert.deepEqual(smart.children[1].placedLayer.filter.list.map(f => f.type), ['gaussian blur', 'brightness/contrast']);
  assert.equal(smart.linkedFiles[0].id, smart.children[1].placedLayer.id);
  assert.equal(readPsd(smart.linkedFiles[0].data, { useImageData: true }).children[0].name, 'Hai màu');
  assert.equal(smart.children[1].placedLayer.warp.style, 'none');
  const missing = docs['smart-object-missing.psd'];
  assert.equal(missing.linkedFiles[0].data, undefined);
  assert.equal(missing.linkedFiles[0].linkedFile.relativePath, 'missing.psd');
  assert.equal(missing.children[1].placedLayer.id, missing.linkedFiles[0].id);
});
