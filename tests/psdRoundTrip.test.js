// PSD files written by ag-psd, opened, changed, saved and opened again. None of
// this compares anything with Photoshop.
import assert from 'node:assert/strict';
import test from 'node:test';
import { memoryToOpen } from '../src/engine/psdExport.js';
import { createRequire } from 'node:module';
import { readPsd } from 'ag-psd';
import { importPsd, psdPreview } from '../src/engine/psdImport.js';
import { openDocument } from '../src/engine/imageFiles.js';
import { createFilter } from '../src/engine/smartFilters.js';
import { createLayer, layerPages, placedVectorMask, renderLayers } from '../src/engine/layers.js';
import { duplicateLayer, replaceContent, sharesContent } from '../src/engine/smartContent.js';
import { softCanvas } from './softCanvas.js';
import { build, file, reopen, save, solid, usePsdCanvas } from './psdCanvas.js';

const id = '329f5725-263f-49a4-87f2-de27d8aba2b4';
const box = (l, t, r, b) => [l, t, r, t, r, b, l, b];
const flat = { style: 'none', value: 0, perspective: 0, perspectiveOther: 0, rotate: 'horizontal',
  bounds: { top: { units: 'Pixels', value: 0 }, left: { units: 'Pixels', value: 0 }, bottom: { units: 'Pixels', value: 10 }, right: { units: 'Pixels', value: 10 } },
  uOrder: 4, vOrder: 4 };
const placed = extra => ({ id, type: 'raster', width: 10, height: 10, transform: box(5, 5, 15, 15), warp: flat, ...extra });
const base = { name: 'Base', imageData: solid(40, 30, [255, 255, 255, 255]) };
const knot = (x, y) => ({ linked: false, points: [x, y, x, y, x, y] });
const path = (l, t, r, b) => ({ paths: [{ open: false, operation: 'combine', fillRule: 'non-zero',
  knots: [knot(l, t), knot(r, t), knot(r, b), knot(l, b)] }] });
const anchors = mask => mask.paths[0].knots.map(k => k.points.slice(2, 4).map(v => Math.round(v * 100) / 100));
const whole = values => values.map(v => Math.round(v * 1e6) / 1e6);
const read = blob => blob.arrayBuffer().then(bytes => readPsd(bytes, { useImageData: true }));
const says = (doc, pattern) => assert.match([...doc.warnings].join('\n'), pattern);
const nested = () => build({ width: 10, height: 10, imageData: solid(10, 10), children: [{ name: 'In', imageData: solid(10, 10) }] });

test('a vector-masked photo keeps its path on the picture after it is moved, saved and reopened', async t => {
  usePsdCanvas(t);
  const doc = await importPsd(build({ children: [base,
    { name: 'Photo', left: 5, top: 5, imageData: solid(20, 20), vectorMask: path(5, 5, 15, 25) }] }));
  const [photo] = doc.layers;
  assert.deepEqual(photo.vectorFrame, { width: 40, height: 30, x: photo.x, y: photo.y, w: photo.width, h: photo.height, rotation: 0 });
  assert.equal(placedVectorMask(photo, 40, 30), photo.vectorMask, 'untouched path stays as it is');
  const copy = duplicateLayer(JSON.parse(JSON.stringify(doc.layers)), photo, 'copy')[1];
  assert.deepEqual(copy.vectorFrame, photo.vectorFrame);
  const moved = { ...photo, x: photo.x + 25 }; // 10 px
  const again = await reopen(doc, [moved]);
  assert.deepEqual(anchors(again.layers[0].vectorMask), [[15, 5], [25, 5], [25, 25], [15, 25]]);
  assert.equal(again.layers[0].vectorFrame.x, moved.x);
  const old = { ...moved, vectorFrame: undefined };
  assert.deepEqual(anchors((await reopen(doc, [old])).layers[0].vectorMask), anchors(photo.vectorMask));
});

test('the size chosen for a PSD counts every picture that is written', async t => {
  const { url } = usePsdCanvas(t);
  const width = 200, height = 150, source = url(solid(60, 20)), place = { x: 45, y: 55, width: 70, height: 60 };
  const at = { left: 20, top: 30, imageData: solid(120, 90) };
  const opened = await importPsd(build({ width, height, bitsPerChannel: 16, imageData: solid(width, height), children: [
    { name: 'Base', imageData: solid(width, height) }, { name: 'Masked', ...at, mask: { ...at, defaultColor: 0 } }] }));
  const [masked] = opened.layers;
  assert.ok(masked.nativeMask);
  const cases = {
    cover: createLayer('photo', { ...place, source, fit: 'cover' }),
    contain: createLayer('photo', { ...place, source, fit: 'contain' }),
    'cover that fits': createLayer('photo', { ...place, width: 45, height: 20, source, fit: 'cover' }),
    'turned cover': createLayer('photo', { ...place, source, fit: 'cover', rotation: 30 }),
    shape: createLayer('rect', { ...place, rotation: 20 }),
    'masked shape': createLayer('rect', { ...place, mask: { shape: 'ellipse' } }),
    text: createLayer('text', place),
    adjustment: createLayer('adjustment', { ...place, mask: { shape: 'ellipse' } }),
    'moved native mask': { ...masked, x: masked.x + 5 },
  };
  for (const [name, layer] of Object.entries(cases)) {
    const { blob } = await save({ ...opened, colorInfo: undefined }, [layer], { bits: 16 });
    const [, child] = (await read(blob)).children;
    const area = image => image ? image.width * image.height : 0;
    const written = area(child.imageData) + area(child.mask?.imageData), counted = layerPages([layer], { width, height }) * width * height;
    // Each picture is rounded out to whole pixels.
    assert.ok(written <= counted + 2 * 2 * (width + height) && written >= counted - 2 * 2 * (width + height), `${name}: ${written} written, ${counted} counted`);
  }
  // Rounded to whole pixels, a reduced page cuts a little off even this one.
  const fits = [cases['cover that fits']];
  assert.ok(Math.abs(layerPages(fits, { width, height }) - .09) < 1e-9);
  for (const page of [{ width, height }, { width: width - 2, height }]) assert.ok(Math.abs(layerPages(fits, page, true) - .18) < 1e-9);
});

test('clipping alone gives no warning, an unmapped blend mode does', async t => {
  usePsdCanvas(t);
  const at = { left: 5, top: 5, imageData: solid(10, 10) };
  const clipped = await importPsd(build({ children: [base, { name: 'A', ...at }, { name: 'B', ...at, clipping: true }] }));
  assert.deepEqual(clipped.warnings, []);
  assert.equal(clipped.layers[1].clipping, true);
  says(await importPsd(build({ children: [base, { name: 'A', ...at, blendMode: 'vivid light' }] })), /hòa trộn/);
});

test('PSB opens as a document and as an added layer, and is always saved as PSD', async t => {
  usePsdCanvas(t);
  const psb = build({ children: [base, { name: 'Lớp', left: 4, top: 6, imageData: solid(10, 8) }] }, { psb: true });
  assert.equal(new DataView(await psb.arrayBuffer()).getUint16(4), 2);
  const doc = await openDocument(new File([psb], 'Lớn.PSB'));
  assert.deepEqual(doc.psdLayers.map(l => l.name), ['Lớp']);
  says({ warnings: doc.psdWarnings }, /PSB.*PSD/);
  assert.match(await psdPreview(psb), /^data:image/);
  const { blob } = await save({ width: 40, height: 30, colorInfo: doc.colorInfo }, doc.psdLayers);
  assert.equal(new DataView(await blob.arrayBuffer()).getUint16(4), 1);

  const layer = createLayer('photo', { source: await psdPreview(psb), embeddedPsd: psb, name: 'Lớn.psb' });
  const saved = await save({ width: 40, height: 30 }, [layer]);
  assert.equal((await read(saved.blob)).linkedFiles[0].name, 'Lớn.psb');
  assert.ok((await importPsd(file(saved.blob))).layers[0].embeddedPsd);
});

test('damaged, unsupported and oversized files are told apart, also with 8-byte PSB lengths', async t => {
  usePsdCanvas(t);
  const children = [base, { name: 'A', imageData: solid(40, 30) }];
  for (const psb of [false, true]) {
    const bytes = new Uint8Array(await build({ children }, { psb }).arrayBuffer());
    for (const part of [28, 40, bytes.length >> 2, bytes.length >> 1]) {
      await assert.rejects(importPsd(file(bytes.slice(0, part))), /bị hỏng/, `${psb} ${part}`);
      await assert.rejects(psdPreview(file(bytes.slice(0, part))), /bị hỏng/);
    }
    says(await importPsd(file(bytes.slice(0, bytes.length - 8))), /bị cụt/);
    // The length of the layer section, after the two sections before it.
    const view = new DataView(bytes.buffer);
    const offset = 34 + view.getUint32(30);
    for (const value of [1, 0x7fffffff, 0xffffffff]) {
      const hostile = bytes.slice();
      new DataView(hostile.buffer).setUint32(offset, psb ? value : value | 0x40000000);
      await assert.rejects(importPsd(file(hostile)), /bị hỏng/);
    }
  }
  const deep = solid(3000, 2100);
  await assert.rejects(importPsd(build({ width: 3000, height: 2100, imageData: deep,
    children: Array.from({ length: 21 }, (_, i) => ({ name: 'L' + i, imageData: deep })) })), /Không đủ bộ nhớ/);
  const text = new Uint8Array(await build({ children: [base, { name: 'T', left: 1, top: 1, imageData: solid(9, 9), text: { text: 'a' } }] }).arrayBuffer());
  const at = Buffer.from(text.buffer).indexOf('TySh');
  text[at + 9] = 9; // a later version of the text record
  await assert.rejects(importPsd(file(text)), error => /tính năng/.test(error.message) && /TySh/.test(error.cause.message));
});

test('a Smart Object without its file opens on its preview and keeps pointing at the file', async t => {
  usePsdCanvas(t);
  const at = { left: 5, top: 5, imageData: solid(10, 10) };
  const linkedFile = { fileSize: 9, name: 'b.jpg', fullPath: 'file:///b.jpg', originalPath: '/b.jpg', relativePath: 'b.jpg' };
  const other = id.replace('3', '4');
  const doc = await importPsd(build({ linkedFiles: [{ id: other, name: 'b.jpg', linkedFile }], children: [base,
    { name: 'Lạc', ...at, placedLayer: placed() }, { name: 'Ngoài', ...at, placedLayer: placed({ id: other, external: true }) }] }));
  says(doc, /“Lạc”, “Ngoài”/);
  assert.deepEqual(doc.layers.map(l => [l.missingSource, l.placeholder, l.previewOnly]), Array(2).fill([true, undefined, true]));
  const { blob, warnings } = await save(doc, doc.layers.map(l => ({ ...l, x: l.x + 25 })));
  assert.match(warnings.join('\n'), /“Lạc” vẫn thiếu tệp nguồn/);
  const psd = await read(blob);
  assert.equal(psd.children[1].placedLayer.id, id);
  assert.deepEqual(whole(psd.children[1].placedLayer.transform), box(15, 5, 25, 15));
  assert.equal(psd.linkedFiles.length, 1, 'the preview is not embedded as if it were the original');
  assert.equal(psd.linkedFiles[0].linkedFile.fullPath, linkedFile.fullPath);
  assert.equal(psd.linkedFiles[0].id, psd.children[2].placedLayer.id);
  assert.deepEqual((await importPsd(file(blob))).layers.map(l => l.missingSource), [true, true]);
});

for (const bits of [8, 16]) test(`a Smart Object without any picture is marked, saved empty and replaceable (${bits} bit)`, async t => {
  const { url } = usePsdCanvas(t);
  const doc = await importPsd(build({ children: [base,
    { name: 'Rỗng', placedLayer: placed() }, { name: 'Méo', placedLayer: placed({ transform: [0, 0, 20, 5, 16, 20, 0, 10] }) }] }));
  says(doc, /“Rỗng”, “Méo”/);
  const [empty, skewed] = doc.layers;
  assert.ok(empty.placeholder && empty.missingSource && empty.previewOnly);
  assert.deepEqual([empty.x, empty.width, skewed.x, skewed.height].map(v => Math.round(v * 10) / 10), [25, 25, 25, 66.7]);
  assert.match(empty.source, /^data:image\/svg/);
  const { blob, warnings } = await save(doc, doc.layers, { bits });
  assert.match(warnings.join('\n'), /“Rỗng” chưa có ảnh/);
  const psd = await read(blob);
  assert.ok(psd.children.slice(1).every(c => !c.imageData?.data.some((v, i) => i % 4 === 3 && v)), 'no placeholder pixels');
  assert.deepEqual(psd.children[2].placedLayer.transform.map(v => Math.round(v)), [0, 0, 20, 5, 16, 20, 0, 10]);
  const again = await importPsd(file(blob));
  assert.ok(again.layers.every(l => l.placeholder && l.missingSource));

  const photo = createLayer('photo', { source: url(solid(10, 10)), name: 'mới.png' });
  const replaced = replaceContent(duplicateLayer(doc.layers, empty, 'copy', true), empty, photo);
  assert.ok(replaced.every(l => !l.missingSource && !l.placeholder && !l.previewOnly), 'linked copies too');
  const fixed = await reopen(doc, replaced);
  assert.ok(fixed.layers.every(l => !l.missingSource));
});

test('unreadable text or shapes keep their pixels, and stop only without any', async t => {
  usePsdCanvas(t);
  const { infoHandlersMap } = createRequire(import.meta.url)('../node_modules/ag-psd/dist/additionalInfo.js');
  const { read: original } = infoHandlersMap.TySh;
  t.after(() => { infoHandlersMap.TySh.read = original; });
  infoHandlersMap.TySh.read = (reader, target, ...rest) => { original(reader, target, ...rest); target.text = {}; };
  const text = { name: 'Tựa', left: 5, top: 5, text: { text: 'Tựa' } };
  const doc = await importPsd(build({ children: [base, { ...text, imageData: solid(10, 10) }] }));
  says(doc, /lớp chữ “Tựa”.*chuyển thành ảnh/);
  assert.deepEqual([doc.layers[0].type, doc.layers[0].nativeText], ['photo', undefined]);
  const { blob } = await save(doc);
  const [, saved] = (await read(blob)).children;
  assert.equal(saved.text, undefined);
  assert.deepEqual([...saved.imageData.data.slice(0, 4)], [200, 100, 50, 255]);
  await assert.rejects(importPsd(build({ children: [base, text] })), /“Tựa”.*Đã dừng/);
});

test('missing fonts are named once with their layers and survive saving', async t => {
  usePsdCanvas(t, ['Arial', 'Open Sans']);
  const type = (name, ...fonts) => ({ name, left: 5, top: 5, imageData: solid(20, 10), text: { text: 'ab'.repeat(fonts.length),
    style: { fontSize: 8 }, styleRuns: fonts.map(font => ({ length: 2, style: { font: { name: font }, fontSize: 8 } })) } });
  const doc = await importPsd(build({ children: [base, type('Một', 'ArialMT', 'Lobster-Regular'), type('Hai', 'Lobster-Regular'),
    type('Ba', 'OpenSans-Bold'), type('Bốn', 'Inter-Regular'), type('Năm', 'Interstate-Bold')] }));
  const [warning] = doc.warnings.filter(text => /phông/.test(text));
  assert.match(warning, /Lobster-Regular, Interstate-Bold của lớp chữ “Một”, “Hai”, “Năm”/);
  assert.deepEqual(doc.layers.map(l => l.missingFonts?.join()), ['Lobster-Regular', 'Lobster-Regular', undefined, undefined, 'Interstate-Bold']);
  assert.deepEqual(doc.layers.map(l => l.fontFamily).slice(0, 4), ['Arial', 'Lobster', 'Open Sans', 'Inter Variable']);
  const { blob } = await save(doc, doc.layers.map(l => ({ ...l, text: l.text + 'c' })));
  const names = (await read(blob)).children.slice(1).map(({ text }) =>
    (text.styleRuns ?? [{}]).map(run => run.style?.font?.name ?? text.style.font.name).join());
  assert.deepEqual(names, ['ArialMT,Lobster-Regular', 'Lobster-Regular', 'OpenSans-Bold', 'Inter-Regular', 'Interstate-Bold']);
});

// The loop useDraftPersistence.js runs on a saved item.
async function fromDraft({ psdStack, psdContents, psdSmart }) {
  const layers = JSON.parse(await psdStack.text());
  layers.forEach((layer, i) => {
    if (psdContents?.[i]) layer.embeddedPsd = psdContents[i];
    if (psdSmart?.[i]) Object.assign(layer, psdSmart[i]);
  });
  return layers;
}

test('a draft keeps the binary tables of a color lookup, and older drafts still load', async t => {
  usePsdCanvas(t);
  const lut3DFileData = new Uint8Array([1, 2, 3, 250]), profile = new Uint8Array([9, 8, 7, 6]);
  const adjustment = { type: 'color lookup', lookupType: '3dlut', name: 'x.cube', dither: true, profile, lut3DFileData, lut3DFileName: 'x.cube' };
  const doc = await openDocument(build({ children: [base, { name: 'LUT', adjustment }, { name: 'A', left: 1, top: 1, imageData: solid(5, 5) }] }));
  const draft = structuredClone({ psdStack: doc.psdStack, psdContents: doc.psdContents, psdSmart: doc.psdSmart });
  assert.doesNotMatch(await draft.psdStack.text(), /lut3DFileData/);
  const layers = await fromDraft(draft);
  assert.deepEqual(layers[0].adjustment, doc.psdLayers[0].adjustment);
  const { blob } = await save({ width: 40, height: 30, colorInfo: doc.colorInfo }, layers);
  const saved = (await read(blob)).children[1].adjustment;
  assert.deepEqual([[...saved.lut3DFileData], [...saved.profile]], [[...lut3DFileData], [...profile]]);

  const tone = { type: 'brightness/contrast', brightness: 12, contrast: 3 };
  const old = { psdStack: new Blob([JSON.stringify([createLayer('adjustment', { adjustment: tone })])]), psdSmart: [{ nativeProperties: {} }] };
  assert.deepEqual((await fromDraft(old))[0].adjustment, tone);
});

const rawBytes = () => crypto.getRandomValues(new Uint8Array(40000));

test('separate copies of one original get their own files and linked copies share one', async t => {
  usePsdCanvas(t);
  const inside = nested();
  const one = createLayer('photo', { name: 'x.psd', source: await psdPreview(inside), embeddedPsd: inside, width: 20, height: 20 });
  const layers = duplicateLayer(duplicateLayer(duplicateLayer([one], one, 'plain'), one, 'other'), { ...one, id: 'other' }, 'pair', true);
  const links = list => list.map(a => list.map(b => +sharesContent(a, b)).join(''));
  assert.deepEqual(links(layers), ['1000', '0100', '0011', '0011']);
  const { blob, warnings } = await save({ width: 40, height: 30 }, layers);
  assert.doesNotMatch(warnings.join(), /bản sao/);
  const psd = await read(blob);
  assert.equal(psd.linkedFiles.length, 3);
  const ids = psd.children.slice(1).map(child => child.placedLayer.id);
  assert.deepEqual([new Set(ids).size, ids[2]], [3, ids[3]]);
  assert.doesNotMatch(Buffer.from(psd.imageResources.xmpMetadata.match(/<lm:layers>([^<]+)/)[1], 'base64').toString(), /copyId/);
  assert.deepEqual(links((await importPsd(file(blob))).layers), ['1000', '0100', '0011', '0011']);
});

test('several layers placing one file open as linked copies, and a duplicate of them is separate', async t => {
  usePsdCanvas(t);
  const data = rawBytes(), at = { left: 5, top: 5, imageData: solid(10, 10), placedLayer: placed() };
  const doc = await importPsd(build({ linkedFiles: [{ id, name: 'x.bin', data }], children: [base, { name: 'A', ...at }, { name: 'B', ...at }] }));
  assert.ok(sharesContent(...doc.layers));
  assert.equal(doc.layers[0].smartFile, doc.layers[1].smartFile, 'the file is held in memory once');
  const { blob } = await save(doc, duplicateLayer(doc.layers, doc.layers[0], 'copy'));
  const psd = await read(blob);
  assert.deepEqual(psd.linkedFiles.map(f => Buffer.from(f.data).equals(Buffer.from(data))), [true, true]);
  const [, a, b, copy] = psd.children.map(child => child.placedLayer?.id);
  assert.ok(a === b && copy !== a);
});

test('a separate copy of a layer whose original is absent stays separate', async t => {
  usePsdCanvas(t);
  const doc = await importPsd(build({ children: [base, { name: 'A', left: 5, top: 5, imageData: solid(10, 10), placedLayer: placed() }] }));
  assert.ok(doc.layers[0].missingSource);
  const { blob } = await save(doc, duplicateLayer(doc.layers, doc.layers[0], 'copy'));
  const [, a, copy] = (await read(blob)).children.map(child => child.placedLayer?.id);
  assert.deepEqual([a, copy === a], [id, false]);
  const again = await importPsd(file(blob));
  assert.ok(!sharesContent(...again.layers) && again.layers.every(l => l.missingSource));
});

// What Photoshop sees: the placement without the parameters the app adds.
async function withoutMetadata(blob) {
  const bytes = Buffer.from(await blob.arrayBuffer());
  for (const tag of ['<lm:layers>', '</lm:layers>']) bytes.write(tag.replace('layers', 'absent'), bytes.indexOf(tag));
  return file(bytes);
}

test('a Smart Object saved by the app reopens from its source without the app metadata', async t => {
  usePsdCanvas(t);
  const inside = nested();
  const photo = createLayer('photo', { name: 'x.psd', source: await psdPreview(inside), embeddedPsd: inside, fit: 'contain', width: 25, height: 100 / 3 });
  const { blob } = await save({ width: 40, height: 30 }, [photo]);
  assert.equal((await read(blob)).children[1].placedLayer.warp.style, 'none');
  const { layers: [again] } = await importPsd(await withoutMetadata(blob));
  assert.deepEqual([again.previewOnly, again.embeddedPsd?.size], [undefined, inside.size]);
});

test('an identity custom warp counts as flat, a bent one is kept and shown from its preview', async t => {
  usePsdCanvas(t);
  const inside = new Uint8Array(await nested().arrayBuffer());
  const open = async warp => importPsd(build({ linkedFiles: [{ id, name: 'x.psd', data: inside }], children: [base,
    { name: 'A', left: 5, top: 5, imageData: solid(10, 10), placedLayer: placed({ warp }) }] }));
  const [flatLayer] = (await open(undefined)).layers; // ag-psd writes the identity, as earlier versions of the app did
  assert.equal(flatLayer.nativeSmart.placed.warp.style, 'custom');
  assert.equal(flatLayer.previewOnly, undefined);
  const identity = flatLayer.nativeSmart.placed.warp;
  const bent = { ...identity, customEnvelopeWarp: { meshPoints: identity.customEnvelopeWarp.meshPoints.map((p, i) => i === 5 ? { x: p.x + 2, y: p.y } : p) } };
  const doc = await open(bent);
  assert.equal(doc.layers[0].previewOnly, true);
  const saved = (await read((await save(doc)).blob)).children[1].placedLayer.warp;
  assert.deepEqual(saved.customEnvelopeWarp.meshPoints, bent.customEnvelopeWarp.meshPoints);
});

const tile = (name, color, extra) => ({ name, left: 0, top: 0, imageData: solid(40, 30, [...color, 255]), ...extra });
const outline = nodes => nodes.map(n => n.children ? { [n.name]: outline(n.children) } : n.name + (n.clipping ? '^' : ''));
const alter = (doc, changes) => doc.layers.map(l => ({ ...l, ...changes[l.name] }));

test('a layer made more opaque than its group leaves it, in place and with the layers clipped to it', async t => {
  usePsdCanvas(t);
  const group = { name: 'G', opacity: 0.5, blendMode: 'pass through', children: [tile('a', [255, 0, 0]), tile('b', [0, 255, 0]),
    tile('c', [0, 0, 255], { clipping: true, opacity: 0.8 }), tile('d', [9, 9, 9], { opacity: 0 })] };
  const doc = await importPsd(build({ children: [base, group, tile('e', [0, 0, 0], { opacity: 0 })] }));
  const { blob, warnings } = await save(doc, alter(doc, { b: { opacity: 100 } }));
  assert.match(warnings.join('\n'), /“b”.*ra khỏi nhóm/);
  const psd = await read(blob);
  assert.deepEqual(outline(psd.children), ['Ảnh nền', { G: ['a'] }, 'b', 'c^', { G: ['d'] }, 'e']);
  const [, , b, c] = psd.children;
  assert.deepEqual([b.opacity, Math.round(c.opacity * 100)], [1, 80]);

  // The 16-bit image, computed from the saved structure, agrees with the preview.
  const deep = await read((await save(doc, alter(doc, { b: { opacity: 100 } }), { bits: 16 })).blob);
  const shown = [...psd.imageData.data.slice(0, 3)];
  shown.forEach((v, i) => assert.ok(Math.abs(v - [0, 51, 204][i]) <= 1, `${shown}`));
  shown.forEach((v, i) => assert.ok(Math.abs(deep.imageData.data[i] / 257 - v) <= 2));
});

// The saved 8-bit image, drawn like the preview, against the 16-bit one computed from the saved structure.
async function sameMerged(doc, layers) {
  const [eight, deep] = await Promise.all([8, 16].map(async bits => (await read((await save(doc, layers, { bits })).blob)).imageData.data));
  eight.forEach((v, i) => assert.ok(Math.abs(deep[i] / 257 - v) <= 2, `${i}: ${deep[i] / 257} is not ${v}`));
}

test('a raised layer leaves only the groups that limit it', async t => {
  usePsdCanvas(t);
  const inner = { name: 'Trong', opacity: 0.5, blendMode: 'pass through', children: [tile('a', [255, 0, 0]), tile('b', [0, 255, 0]),
    tile('c', [0, 0, 255], { clipping: true, opacity: 0.8 }), tile('d', [9, 9, 9], { imageData: solid(20, 30, [9, 9, 9, 255]) })] };
  const doc = await importPsd(build({ children: [base, { name: 'Ngoài', opacity: 0.8, blendMode: 'pass through',
    children: [tile('x', [90, 90, 90]), inner, tile('y', [0, 0, 0], { opacity: 0 })] }] }));
  const raised = async opacity => {
    const { blob, warnings } = await save(doc, alter(doc, { b: { opacity } }));
    return [await read(blob), warnings.join('\n')];
  };
  const [some, message] = await raised(70);
  assert.deepEqual(outline(some.children), ['Ảnh nền', { Ngoài: ['x', { Trong: ['a'] }, 'b', 'c^', { Trong: ['d'] }, 'y'] }]);
  assert.deepEqual(some.children[1].children.slice(2, 4).map(l => Math.round(l.opacity * 100)), [87, 80]); // 70 of 80
  assert.match(message, /“b” được đưa ra khỏi nhóm “Trong”/);
  assert.doesNotMatch(message, /“b”[^\n]*“Ngoài”/);
  const [all, both] = await raised(90);
  assert.deepEqual(outline(all.children), ['Ảnh nền', { Ngoài: ['x', { Trong: ['a'] }] }, 'b', 'c^', { Ngoài: [{ Trong: ['d'] }, 'y'] }]);
  assert.match(both, /“b”.*“Ngoài”, “Trong”/);
});

test('displayed opacity is rounded, so half a percent above the group is not a raised layer', async t => {
  usePsdCanvas(t);
  // 254 of 255 levels is 99.6 %, shown as 100 %.
  const doc = await importPsd(build({ children: [base, { name: 'G', opacity: 254 / 255, children: [tile('a', [255, 0, 0]), tile('b', [0, 255, 0])] }] }));
  assert.equal(doc.layers[0].opacity, 100);
  const placed = async opacity => outline((await read((await save(doc, [{ ...doc.layers[0], opacity: 99 },
    { ...doc.layers[1], opacity, nativeProperties: { ...doc.layers[1].nativeProperties, opacity: 90 } }])).blob)).children);
  assert.deepEqual(await placed(100), ['Ảnh nền', { G: ['a', 'b'] }]);
  const lower = await importPsd(build({ children: [base, { name: 'G', opacity: 0.5, children: [tile('a', [255, 0, 0])] }] }));
  const saved = await save(lower, alter(lower, { a: { opacity: 53 } }));
  assert.deepEqual(outline((await read(saved.blob)).children), ['Ảnh nền', 'a']);
});

test('raising a layer keeps the group that another layer is clipped to', async t => {
  usePsdCanvas(t);
  const half = (name, color, x) => tile(name, color, { left: x, imageData: solid(10, 30, [...color, 255]) });
  const doc = await importPsd(build({ children: [base, { name: 'G', opacity: 0.5, blendMode: 'pass through',
    children: [half('a', [255, 0, 0], 0), half('b', [0, 255, 0], 10)] }, tile('c', [0, 0, 255], { clipping: true })] }));
  const layers = alter(doc, { a: { opacity: 100 } });
  const { blob, warnings } = await save(doc, layers);
  const psd = await read(blob);
  assert.deepEqual(outline(psd.children), ['Ảnh nền', { G: ['a', 'b'] }, 'c^']);
  assert.deepEqual([psd.children[1].opacity, ...psd.children[1].children.map(l => Math.round(l.opacity * 100))], [1, 100, 50]);
  assert.match(warnings.join('\n'), /“G”.*“a”/);
  await sameMerged(doc, layers);
});

test('opacity the group allows, or that only affects a clipped layer, does not split the group', async t => {
  usePsdCanvas(t);
  const doc = await importPsd(build({ children: [base, { name: 'G', opacity: 0.5, children: [tile('a', [255, 0, 0]),
    tile('b', [0, 255, 0], { clipping: true, opacity: 0.5 })] }] }));
  for (const [changes, a, b] of [[{ a: { opacity: 25 } }, 50, 50], [{ b: { opacity: 100 } }, 100, 100], [{ b: { opacity: 10 } }, 100, 20]]) {
    const { blob, warnings } = await save(doc, alter(doc, changes));
    assert.doesNotMatch(warnings.join(), /ra khỏi nhóm/);
    const psd = await read(blob);
    assert.deepEqual(outline(psd.children), ['Ảnh nền', { G: ['a', 'b^'] }]);
    assert.deepEqual(psd.children[1].children.map(l => Math.round(l.opacity * 100)), [a, b]);
  }
});

test('a layer shown inside a fully transparent or hidden group leaves it, others stay hidden', async t => {
  usePsdCanvas(t);
  const children = [tile('a', [255, 0, 0]), tile('b', [0, 255, 0], { clipping: true })];
  const clear = await importPsd(build({ children: [base, { name: 'G', opacity: 0, children }] }));
  const psd = await read((await save(clear, alter(clear, { a: { opacity: 70 } }))).blob);
  assert.deepEqual(outline(psd.children), ['Ảnh nền', 'a', 'b^']);
  assert.equal(Math.round(psd.children[1].opacity * 100), 70);

  const hidden = await importPsd(build({ children: [base, { name: 'G', opacity: 0.5, hidden: true, children }] }));
  const kept = await read((await save(hidden, alter(hidden, { a: { opacity: 100 } }))).blob);
  assert.ok(kept.children.slice(1).every(l => l.hidden), 'nothing hidden becomes visible');
});

test('a group clipped to the layer below stays clipped, and the 16-bit image follows it', async t => {
  usePsdCanvas(t);
  const group = { name: 'G', clipping: true, blendMode: 'normal', opacity: 0.5, children: [tile('a', [0, 0, 255]), tile('b', [0, 255, 0])] };
  const doc = await importPsd(build({ children: [base, tile('Đáy', [255, 0, 0], { imageData: solid(20, 30, [255, 0, 0, 255]) }), group] }));
  says(doc, /Nhóm “G”.*cắt theo lớp bên dưới/);
  const { blob, warnings } = await save(doc, doc.layers, { bits: 16 });
  assert.doesNotMatch(warnings.join('\n'), /Ảnh gộp dùng dữ liệu 8 bit/);
  const psd = await read(blob);
  assert.deepEqual([psd.children[2].name, psd.children[2].clipping, psd.children[1].clipping], ['G', true, false]);
  const at = x => [...psd.imageData.data.slice(x * 4, x * 4 + 3)].map(v => Math.round(v / 257));
  assert.deepEqual([at(5), at(30)], [[127, 128, 0], [255, 255, 255]]);
  assert.equal((await reopen(doc)).layers[1].nativeProperties.groups[0].clipping, true);

  const split = await read((await save(doc, alter(doc, { a: { opacity: 100 } }))).blob);
  assert.deepEqual(split.children.slice(2).map(n => [n.name, n.clipping]), [['a', true], ['G', true]]);
});

test('the Camera Raw entry of an embedded RAW is marked without touching the shared filters', async t => {
  const { url } = usePsdCanvas(t);
  const picture = url(solid(10, 10)), data = rawBytes();
  const highDepth = { width: 10, height: 10, data: new Uint16Array(400).fill(65535), colorSpace: 'srgb' };
  const stubs = {
    crossOriginIsolated: true,
    Worker: class {
      constructor(url) { if (!/rawDecode/.test(url)) throw new Error('This one only decodes RAW files'); }
      postMessage() { queueMicrotask(() => this.onmessage({ data: { blob: new Blob(['x']), highDepth } })); }
      terminate() {}
    },
    FileReader: class { result = picture; readAsDataURL() { queueMicrotask(() => this.onload()); } },
  };
  for (const [key, value] of Object.entries(stubs)) Object.defineProperty(globalThis, key, { value, configurable: true });
  t.after(() => { for (const key of Object.keys(stubs)) delete globalThis[key]; });
  const list = [createFilter('gaussian blur'), createFilter('camera raw', { exposure: 1 }), createFilter('camera raw', { saturation: -100 })];
  const filter = { enabled: true, validAtPosition: true, maskEnabled: false, maskLinked: true, maskExtendWithWhite: true, list };
  const doc = await importPsd(build({ linkedFiles: [{ id, name: 'a.dng', data }], children: [base,
    { name: 'RAW', left: 5, top: 5, imageData: solid(10, 10), placedLayer: placed({ filter }) }] }));
  const [raw] = doc.layers;
  assert.equal(raw.rawName, 'a.dng');
  assert.deepEqual(raw.smartFilters.list.map(f => f.fromRaw), [undefined, true, undefined]);
  assert.ok(raw.nativeSmart.placed.filter.list.every(f => !('fromRaw' in f)));
  const [replaced] = replaceContent([raw], raw, createLayer('photo', { source: picture, name: 'b.png' }));
  assert.deepEqual(replaced.smartFilters.list.map(f => f.filter.saturation), [undefined, -100]);
  const { blob } = await save(doc, duplicateLayer([raw], raw, 'copy'));
  assert.deepEqual((await read(blob)).linkedFiles.map(f => f.name), ['a.dng', 'a.dng']);
  assert.equal(sharesContent(...(await importPsd(file(blob))).layers), false);
});

test('structure and values survive opening, changing, saving and opening again', async t => {
  usePsdCanvas(t);
  const inside = new Uint8Array(await nested().arrayBuffer());
  const effects = { dropShadow: [{ enabled: true, present: true, size: { units: 'Pixels', value: 12 }, distance: { units: 'Pixels', value: 5 },
    color: { r: 10, g: 20, b: 30 }, opacity: 0.7, blendMode: 'multiply', angle: 30, choke: { units: 'Pixels', value: 0 } }] };
  const filter = { enabled: true, validAtPosition: true, maskEnabled: false, maskLinked: true, maskExtendWithWhite: true,
    list: [createFilter('gaussian blur', { radius: { units: 'Pixels', value: 2 } }), createFilter('camera raw', { exposure: 1.5 })] };
  const maskPixels = { left: 5, top: 5, defaultColor: 0, imageData: solid(10, 10, [128, 128, 128, 255]) };
  const doc = await importPsd(build({ linkedFiles: [{ id, name: 'x.psd', data: inside }], children: [base,
    { name: 'Nhóm', opacity: 0.8, blendMode: 'pass through', opened: true, children: [
      { name: 'Chữ', left: 5, top: 5, imageData: solid(20, 8), effects, text: { text: 'Chào', transform: [1, 0, 0, 1, 5, 12],
        style: { fontSize: 8, tracking: 40, font: { name: 'ArialMT' }, fillColor: { r: 1, g: 2, b: 3 } } } },
      { name: 'Hình', left: 2, top: 2, imageData: solid(10, 10), vectorFill: { type: 'color', color: { r: 237, g: 133, b: 5 } }, vectorMask: path(2, 2, 12, 12) },
    ] },
    { name: 'Đặt', left: 5, top: 5, imageData: solid(10, 10), mask: maskPixels, placedLayer: placed({ filter }) },
    { name: 'Cắt', left: 6, top: 6, imageData: solid(4, 4, [0, 0, 255, 255]), clipping: true, blendMode: 'multiply', opacity: 0.4 },
  ] }));
  const change = { Chữ: { text: 'Chào bạn' }, Hình: { color: '#112233' }, Đặt: { x: 50 }, Cắt: { opacity: 60 } };
  const { blob } = await save(doc, doc.layers.map(l => ({ ...l, ...change[l.name] })));
  const psd = await read(blob);
  const [, group, smart, clipped] = psd.children;
  const [type, shape] = group.children;
  assert.deepEqual([psd.children.length, group.name, group.blendMode, Math.round(group.opacity * 100)], [4, 'Nhóm', 'pass through', 80]);
  assert.deepEqual([type.text.text, type.text.style.font.name, type.text.style.tracking], ['Chào bạn', 'ArialMT', 40]);
  assert.deepEqual([type.effects.dropShadow[0].size.value, type.effects.dropShadow[0].blendMode], [12, 'multiply']);
  assert.deepEqual(shape.vectorFill.color, { r: 17, g: 34, b: 51 });
  assert.deepEqual(anchors(shape.vectorMask), [[2, 2], [12, 2], [12, 12], [2, 12]]);
  assert.deepEqual(whole(smart.placedLayer.transform), box(15, 5, 25, 15));
  assert.deepEqual(smart.placedLayer.filter.list.map(f => f.type), ['gaussian blur', 'camera raw']);
  assert.deepEqual([smart.placedLayer.filter.list[0].filter.radius.value, smart.placedLayer.filter.list[1].filter.exposure], [2, 1.5]);
  assert.deepEqual([...psd.linkedFiles.find(f => f.id === smart.placedLayer.id).data], [...inside]);
  const x = smart.left + 5 - smart.mask.left, y = smart.top + 5 - smart.mask.top;
  assert.equal(smart.mask.imageData.data[(y * smart.mask.imageData.width + x) * 4], 128, 'mask moved with its layer');
  assert.deepEqual([clipped.clipping, clipped.blendMode, Math.round(clipped.opacity * 100)], [true, 'multiply', 60]);
  assert.deepEqual([...clipped.imageData.data.slice(0, 4)], [0, 0, 255, 255]);

  const again = await importPsd(file(blob));
  assert.deepEqual(again.layers.map(l => [l.type, l.opacity, l.blend, !!l.clipping]),
    [['text', 80, 'source-over', false], ['rect', 80, 'source-over', false], ['photo', 100, 'source-over', false], ['photo', 60, 'multiply', true]]);
  assert.deepEqual([again.layers[0].text, again.layers[1].color, Math.round(again.layers[2].x)], ['Chào bạn', '#112233', 50]);
  assert.equal(again.layers[0].nativeProperties.groups[0].name, 'Nhóm');
});

const gray = (width, height, value) => solid(width, height, [value, value, value, 255]);
const word = image => ({ ...image, data: Uint16Array.from(image.data, v => v * 257) });
const red = (psd, x, y) => Math.round(psd.imageData.data[(y * psd.width + x) * 4 + 1] / (psd.bitsPerChannel === 16 ? 257 : 1));

for (const [width, height] of [[40, 30], [20, 15], [80, 60], [20, 30]]) test(`group masks and paths follow the document to ${width} x ${height}`, async t => {
  usePsdCanvas(t);
  // The pixel mask shows columns 10 to 30, the path rows 6 to 18 of 40 x 30. The other group hides a corner.
  const mask = { left: 10, top: 0, defaultColor: 0, imageData: gray(20, 30, 255), userMaskFeather: 4 };
  const doc = await importPsd(build({ children: [base,
    { name: 'G', blendMode: 'pass through', mask, vectorMask: path(0, 6, 40, 18), children: [tile('a', [255, 0, 0])] },
    { name: 'H', blendMode: 'pass through', mask: { left: 0, top: 0, defaultColor: 255, imageData: gray(20, 24, 0) }, children: [
      tile('b', [255, 0, 0], { top: 20, imageData: solid(40, 10, [255, 0, 0, 255]) })] }] }));
  says(doc, /Nhóm “G”.*mặt nạ/);
  const x = width / 40, y = height / 30, size = { ...doc, width, height };
  const frozen = structuredClone(doc.layers[0].nativeProperties.groups);
  const deep = await read((await save(size, doc.layers, { bits: 16 })).blob);
  for (const [px, py, value] of [[20, 12, 0], [4, 12, 255], [36, 12, 255], [20, 2, 255], [4, 22, 255], [30, 25, 0], [4, 25, 0]]) {
    assert.equal(red(deep, Math.floor(px * x), Math.floor(py * y)), value, `${px}, ${py}`);
  }
  const { blob, warnings } = await save(size);
  assert.match(warnings.join('\n'), /Nhóm “G”.*mặt nạ/);
  for (const psd of [deep, await read(blob)]) {
    const [, g, h] = psd.children;
    assert.deepEqual([g.mask.left, g.mask.top, g.mask.right, g.mask.bottom], [10 * x, 0, 30 * x, 30 * y]);
    assert.ok(g.mask.imageData.data.every(v => v === (psd === deep ? 65535 : 255)));
    assert.equal(g.mask.userMaskFeather, 4 * Math.sqrt(x * y));
    assert.deepEqual([h.mask.right, h.mask.bottom, h.mask.defaultColor], [20 * x, 24 * y, 255]);
    assert.deepEqual(anchors(g.vectorMask), [[0, 6 * y], [40 * x, 6 * y], [40 * x, 18 * y], [0, 18 * y]]);
  }
  assert.deepEqual(doc.layers[0].nativeProperties.groups, frozen);
});

test('a 16-bit group mask keeps its samples, also in an 8-bit file, and partial edges blend with the default', async t => {
  usePsdCanvas(t);
  const mask = { left: 1, top: 0, defaultColor: 0, imageData: word(gray(20, 30, 128)) };
  mask.imageData.data.fill(32900);
  const doc = await importPsd(build({ bitsPerChannel: 16, imageData: word(solid(40, 30)), children: [{ ...base, imageData: word(base.imageData) },
    { name: 'G', mask, children: [tile('a', [255, 0, 0], { imageData: word(solid(40, 30, [255, 0, 0, 255])) })] }] }));
  assert.equal(doc.colorInfo.bits, 16);
  const same = await read((await save(doc)).blob);
  assert.equal(same.children[1].mask.imageData.data[0], 32900);
  const eight = await read((await save(doc, doc.layers, { bits: 8 })).blob);
  assert.deepEqual([...eight.children[1].mask.imageData.data.slice(0, 3)], [128, 128, 128]);
  const half = await read((await save({ ...doc, width: 20, height: 15 })).blob);
  const { mask: small } = half.children[1];
  assert.deepEqual([small.left, small.right], [0, 11]); // 0.5 to 10.5
  assert.deepEqual([0, 5, 10].map(x => small.imageData.data[x * 4]), [16450, 32900, 16450]);
});

test('a group mask from a draft without the document size is named, and an unsaved default stays exact', async t => {
  usePsdCanvas(t);
  const doc = await importPsd(build({ children: [base, { name: 'G', mask: { left: 0, top: 0, defaultColor: 0, imageData: gray(20, 30, 255) },
    children: [tile('a', [255, 0, 0])] }] }));
  const [layer] = doc.layers, { frame, ...group } = layer.nativeProperties.groups[0];
  assert.deepEqual(frame, { width: 40, height: 30 });
  assert.doesNotMatch((await save(doc)).warnings.join('\n'), /Bản nháp cũ/);
  // Older drafts also hold the mask only as a picture.
  delete (group.mask = { ...group.mask }).imageData;
  const old = { ...layer, nativeProperties: { ...layer.nativeProperties, groups: [group] } };
  const { blob, warnings } = await save(doc, [old]);
  assert.match(warnings.join('\n'), /Bản nháp cũ.*“G”/);
  const { mask } = (await read(blob)).children[1];
  assert.deepEqual([mask.right, mask.imageData.data[0]], [20, 255]);
});

test('a layer clipped to an empty layer opens hidden and unclipped, and its neighbours stay as they are', async t => {
  usePsdCanvas(t);
  const doc = await importPsd(build({ children: [base, tile('Dưới', [255, 0, 0]), { name: 'Rỗng' },
    tile('Cắt', [0, 255, 0], { clipping: true }), { name: 'Nhóm cắt', clipping: true, children: [tile('Trong', [0, 0, 255])] },
    tile('Tiếp', [9, 9, 9]), tile('Theo', [0, 0, 255], { clipping: true }), { name: 'Nhóm rỗng', children: [] },
    tile('Cuối', [1, 1, 1], { clipping: true })] }));
  assert.deepEqual(doc.layers.map(l => [l.name, l.visible, !!l.clipping]), [['Dưới', true, false], ['Cắt', false, false],
    ['Trong', false, false], ['Tiếp', true, false], ['Theo', true, true], ['Cuối', false, false]]);
  says(doc, /“Cắt”.*“Rỗng”/);
  says(doc, /“Nhóm cắt”.*“Rỗng”/);
  says(doc, /“Cuối”.*“Nhóm rỗng”/);
  const psd = await read((await save(doc)).blob);
  assert.deepEqual(outline(psd.children), ['Ảnh nền', 'Dưới', 'Cắt', { 'Nhóm cắt': ['Trong'] }, 'Tiếp', 'Theo^', 'Cuối']);
  assert.deepEqual(psd.children.map(l => !!l.hidden), [false, false, true, true, false, false, true]);
  assert.equal(psd.children[3].clipping, false);
});

test('a layer clipped to a clipped or blended group is named when the file opens', async t => {
  usePsdCanvas(t);
  const open = (name, extra, blend) => importPsd(build({ children: [base, tile('Đáy', [1, 2, 3]),
    { name, ...extra, children: [tile('a', [255, 0, 0], { blendMode: blend })] }, tile('Trên', [0, 0, 255], { clipping: true })] }));
  says(await open('G', { clipping: true, blendMode: 'normal' }, 'normal'), /“Trên”.*nhóm “G”/);
  says(await open('G', { blendMode: 'pass through' }, 'multiply'), /“Trên”.*nhóm “G”/);
  for (const [mode, blend] of [['pass through', 'normal'], ['normal', 'multiply']]) {
    assert.doesNotMatch((await open('G', { blendMode: mode }, blend)).warnings.join('\n'), /“Trên”/);
  }
});

// Small repeatable random numbers (mulberry32).
function random(seed) {
  return () => {
    seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

function shownPixels(doc, layers) {
  const canvas = softCanvas(doc.width, doc.height, '#ffffff');
  renderLayers(canvas.getContext('2d'), layers);
  return [...canvas.getContext('2d').getImageData(0, 0, doc.width, doc.height).data];
}

test('moving a layer out of its group changes nothing more after saving and opening again', async t => {
  usePsdCanvas(t);
  const strip = (name, color, extra) => ({ name, left: 0, top: 0, imageData: solid(6, 1, [...color, 255]), ...extra });
  const doc = await importPsd(build({ width: 6, height: 1, imageData: solid(6, 1), children: [
    { name: 'G', opacity: 0.5, children: [strip('A', [255, 0, 0]), strip('B', [0, 255, 0], { clipping: true })] },
    strip('C', [0, 0, 255], { clipping: true, opacity: 0.5 })] }));
  const [a, b, c] = doc.layers;
  const before = shownPixels(doc, [a, c, b]);
  const again = await reopen(doc, [a, c, b]);
  assert.deepEqual(again.layers.map(l => l.name), ['A', 'C', 'B']);
  shownPixels(again, again.layers).forEach((v, i) => assert.ok(Math.abs(v - before[i]) <= 2, `${i}: ${v} is not ${before[i]}`));
});

test('one swap in random groups looks the same after saving and opening again', async t => {
  usePsdCanvas(t);
  const failed = [];
  for (let seed = 1; seed <= 300; seed++) {
    const next = random(seed), pick = list => list[Math.floor(next() * list.length)];
    let serial = 0;
    const nodes = depth => Array.from({ length: 1 + Math.floor(next() * 3) }, () => {
      const common = { name: 'L' + ++serial, opacity: pick([1, 1, 0.5, 0.8]), hidden: next() < 0.1 };
      if (depth && next() < 0.45) return { ...common, blendMode: pick(['pass through', 'normal']), clipping: next() < 0.1, children: nodes(depth - 1) };
      const left = Math.floor(next() * 4), width = 2 + Math.floor(next() * 3);
      return { ...common, clipping: next() < 0.4, blendMode: pick(['normal', 'normal', 'normal', 'multiply']), left, top: 0,
        imageData: solid(width, 1, [pick([0, 128, 255]), pick([0, 128, 255]), pick([0, 128, 255]), 255]) };
    });
    const doc = await importPsd(build({ width: 6, height: 1, imageData: solid(6, 1), children: nodes(3) }));
    if (doc.layers.length < 2) continue;
    const layers = [...doc.layers], i = Math.floor(next() * (layers.length - 1));
    [layers[i], layers[i + 1]] = [layers[i + 1], layers[i]];
    const before = shownPixels(doc, layers), { blob } = await save(doc, layers);
    const again = await importPsd(file(blob)), after = shownPixels(again, again.layers);
    const worst = Math.max(...before.map((v, j) => Math.abs(v - after[j])));
    if (worst > 4) failed.push(`${seed}: ${worst}`);
  }
  assert.deepEqual(failed, []);
});

test('layer and group styles are saved at the size the document is exported at', async t => {
  usePsdCanvas(t);
  const px = value => ({ units: 'Pixels', value }), color = { r: 0, g: 0, b: 0 }, on = { enabled: true, present: true, showInDialog: true, color, opacity: 1, blendMode: 'normal' };
  const effects = { stroke: [{ ...on, size: px(8), position: 'inside', fillType: 'color' }],
    dropShadow: [{ ...on, enabled: false, size: px(6), distance: px(10), choke: px(20), angle: 30 }],
    outerGlow: { ...on, enabled: false, size: px(12), choke: px(0) }, satin: { ...on, enabled: false, size: px(4), distance: px(2), angle: 9 },
    bevel: { enabled: false, present: true, size: px(10), soften: px(2), strength: 1, angle: 30, altitude: 30, highlightColor: color, shadowColor: color } };
  const doc = await importPsd(build({ children: [base, tile('a', [255, 0, 0], { effects }),
    { name: 'G', effects, children: [tile('b', [255, 0, 0], { opacity: 0 })] }] }));
  const frozen = structuredClone(doc.layers);
  const sizes = ({ effects: fx }) => [fx.stroke[0].size.value, fx.dropShadow[0].size.value, fx.dropShadow[0].distance.value, fx.dropShadow[0].choke.value,
    fx.outerGlow.size.value, fx.satin.size.value, fx.satin.distance.value, fx.bevel.size.value, fx.bevel.soften.value];
  for (const [width, height, expected] of [[40, 30, [8, 6, 10, 20, 12, 4, 2, 10, 2]], [20, 15, [4, 3, 5, 20, 6, 2, 1, 5, 1]]]) {
    const psd = await read((await save({ ...doc, width, height }, doc.layers, { bits: 16 })).blob);
    for (const node of psd.children.slice(1)) assert.deepEqual(sizes(node), expected);
    // The stroke in the merged picture is as wide as in the preview.
    const reds = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(y => psd.imageData.data[(y * width + width / 2) * 4] > 30000);
    assert.equal(reds.indexOf(true), expected[0] === 8 ? 8 : 4);
  }
  assert.deepEqual(doc.layers, frozen);
  // Styles made in the editor have no opened size. They keep their pixels at every size, as in the preview.
  const made = { ...doc.layers[0], effectWidth: undefined };
  assert.equal(sizes((await read((await save({ ...doc, width: 20, height: 15 }, [made])).blob)).children[1])[0], 8);
});

test('the memory to open a file again counts masks of layers and groups, and the extra ink channel of CMYK while a picture is read', () => {
  const page = { width: 100, height: 10 }, layer = { width: 200, height: 20 }; // 1000 and 4000 pixels
  const group = { key: 'g', mask: { imageData: page } };
  const children = [{ imageData: page }, { imageData: layer, mask: { imageData: page } }, { imageData: page }];
  assert.equal(memoryToOpen([children[0]], new Map(), page, false), 2000);
  assert.equal(memoryToOpen([children[0]], new Map(), page, true), 1000 + 2250);
  assert.equal(memoryToOpen(children.slice(0, 2), new Map(), page, false), 7000);
  assert.equal(memoryToOpen([{ imageData: page }, { imageData: layer }], new Map(), page, true), 1000 + 9000); // the layer needs more than the page does after it
  // The mask of a group is read after its last layer, once.
  assert.equal(memoryToOpen(children, new Map([[children[0], [group]], [children[1], [group]]]), page, false), 9000);
});
