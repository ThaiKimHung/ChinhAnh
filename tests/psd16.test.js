import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { readPsd, writePsdBuffer } from 'ag-psd';
import { attachPreviews, releasePreviews } from '../src/engine/psd16.js';
import { importPsd, psdPreview } from '../src/engine/psdImport.js';
import { build, solid, usePsdCanvas } from './psdCanvas.js';

const pixels = (...values) => ({ width: 2, height: 1, data: Uint16Array.from(values) });
const composite = pixels(1000, 1001, 1002, 65535, 50000, 50001, 50002, 65535);
const layer = pixels(17, 18, 19, 15014, 65533, 65534, 65535, 65535);
const mask = pixels(3, 3, 3, 65535, 32999, 32999, 32999, 65535);

test('16-bit Lr16, ZIP prediction, group, alpha, masks and ICC retain native precision', () => {
  const iccProfile = new Uint8Array([1, 5, 9, 11]);
  const bytes = writePsdBuffer({
    width: 2, height: 1, bitsPerChannel: 16, imageData: composite, imageResources: { iccProfile },
    children: [{ name: 'Group', children: [{
      name: 'Photo', imageData: layer, mask: { imageData: mask }, opacity: 0.75, blendMode: 'screen',
    }] }],
  }, { noBackground: true, trimImageData: true });
  assert.equal(bytes.readUInt16BE(22), 16);
  assert.ok(bytes.includes('8BIMLr16'));
  const doc = readPsd(bytes, { useImageData: true, imageResourcesWhitelist: ['iccProfile'] });
  const photo = doc.children[0].children[0];
  assert.deepEqual(Array.from(doc.imageResources.iccProfile), [...iccProfile]);
  assert.deepEqual(doc.imageData, composite);
  assert.deepEqual(photo.imageData, layer);
  assert.deepEqual(photo.mask.imageData, mask);
  assert.equal(photo.opacity, Math.round(.75 * 255) / 255);
  assert.equal(photo.blendMode, 'screen');
  const raw = readPsd(bytes, { skipCompositeImageData: true, useRawData: true });
  assert.ok(raw.children[0].children[0].rawData.channels.every(channel => channel.compression === 3));
});

test('preview generation visits nested masks without applying the RGB display transform to coverage', () => {
  const photo = { imageData: layer, mask: { imageData: mask }, realMask: { imageData: mask } };
  const doc = { imageData: composite, children: [{ children: [photo] }] };
  const previous = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      getContext() {
        return {
          createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
          putImageData: image => { this.pixels = image.data; },
        };
      },
    }),
  };
  try {
    attachPreviews(doc, image => image.data[0]);
    assert.equal(doc.canvas, 1000);
    assert.equal(photo.canvas, 17);
    for (const item of [photo.mask, photo.realMask]) {
      assert.deepEqual([...item.canvas.pixels], [0, 0, 0, 255, 128, 128, 128, 255]);
      assert.equal(item.imageData.data[4], 32999);
    }
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
});

test('previews are only made when asked for, once, and are let go with the pixels', () => {
  const made = [], image = () => ({ width: 1, height: 1, data: new Uint8Array(4) });
  const used = { imageData: image() }, unused = { imageData: image() }, plain = {};
  attachPreviews({ children: [used, unused, plain] }, source => {
    const canvas = { source, width: 1 };
    made.push(canvas);
    return canvas;
  });
  assert.equal(made.length, 0);
  assert.equal(used.canvas, used.canvas);
  assert.equal({ ...used }.canvas, made[0]);
  assert.equal(made.length, 1);
  assert.equal('canvas' in plain, false);
  for (const node of [used, unused, plain]) releasePreviews(node);
  assert.equal(made.length, 1);
  assert.equal(made[0].width, 0);
  for (const node of [used, unused]) assert.deepEqual([node.canvas, node.imageData], [undefined, undefined]);
});

test('16-bit layer with mixed RLE and ZIP samples preserves grayscale mask and transparency', () => {
  const channels = [-1, 0, 1, 2, -2].map(id => {
    const input = id === -2 ? mask.data : layer.data;
    const offset = id === -1 ? 3 : Math.max(id, 0);
    const data = Buffer.alloc(4);
    data.writeUInt16BE(input[offset]);
    data.writeUInt16BE(input[offset + 4], 2);
    return id === 1 ? { id, compression: 2, data: deflateSync(data) } :
      { id, compression: 1, data: Buffer.concat([Buffer.from([0, 5, 3]), data]) };
  });
  const bounds = { top: 0, left: 0, bottom: 1, right: 2 };
  const bytes = writePsdBuffer({
    width: 2, height: 1, bitsPerChannel: 16, imageData: composite,
    children: [{ ...bounds, mask: { ...bounds }, rawData: { channels, colorMode: 3, bitsPerChannel: 16, large: false } }],
  });
  const [decoded] = readPsd(bytes, { useImageData: true }).children;
  assert.deepEqual(decoded.imageData, layer);
  assert.deepEqual(decoded.mask.imageData, mask);
});

// Independent minimal PSD, no writer or preview data involved.
for (const compression of [0, 1, 2, 3]) {
  test('16-bit composite loads sub-byte differences with compression ' + compression, () => {
    const header = Buffer.alloc(40);
    header.write('8BPS');
    header.writeUInt16BE(1, 4);
    header.writeUInt16BE(3, 12);
    header.writeUInt32BE(1, 14);
    header.writeUInt32BE(2, 18);
    header.writeUInt16BE(16, 22);
    header.writeUInt16BE(3, 24);
    header.writeUInt16BE(compression, 38);
    const channels = [0, 1, 2].map(c => {
      const plane = Buffer.alloc(4);
      plane.writeUInt16BE(1000 + c);
      plane.writeUInt16BE(compression === 3 ? 49000 : 50000 + c, 2);
      return plane;
    });
    let data = Buffer.concat(channels);
    if (compression === 1) {
      data = Buffer.concat([Buffer.from([0, 5, 0, 5, 0, 5]), ...channels.flatMap(c => [Buffer.from([3]), c])]);
    } else if (compression >= 2) data = deflateSync(data);
    const doc = readPsd(Buffer.concat([header, data]), { useImageData: true });
    assert.deepEqual(doc.imageData, composite);
  });
}

test('running out of memory for the picture of a layer is explained, also after the file has been read', async t => {
  usePsdCanvas(t);
  const psd = build({ children: [{ name: 'A', left: 3, top: 3, imageData: solid(20, 15) }] });
  await importPsd(psd);
  const { ImageData } = globalThis;
  t.after(() => { globalThis.ImageData = ImageData; });
  globalThis.ImageData = class { constructor() { throw new RangeError('Array buffer allocation failed'); } };
  await assert.rejects(importPsd(psd), /Không đủ bộ nhớ để mở PSD này/);
  await assert.rejects(psdPreview(psd), /Không đủ bộ nhớ để mở PSD này/);
});
