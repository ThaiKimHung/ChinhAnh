import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initializeCanvas, readPsd } from 'ag-psd';
import { exportPsd } from '../src/engine/psdExport.js';
import { createLayer } from '../src/engine/layers.js';

const pixels = (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) });
function surface(width = 100, height = 80) {
  const canvas = { width, height, getContext: () => ctx };
  const ctx = {
    canvas, globalAlpha: 1, getImageData: (x, y, w, h) => pixels(w, h),
    save() {}, restore() {}, translate() {}, rotate() {}, scale() {}, clip() {}, drawImage() {},
    fillText() {}, fillRect() {}, measureText: text => ({ width: text.length }),
  };
  return canvas;
}

test('PSD writes real layers, linked smart content, masks, type and separate overlay', async t => {
  initializeCanvas(surface, pixels);
  globalThis.document = { createElement: () => surface() };
  globalThis.Path2D = class { rect() {} };
  globalThis.Image = class {
    naturalWidth = 100;
    naturalHeight = 50;
    set src(value) { this.url = value; this.onload(); }
    get src() { return this.url; }
    async decode() {}
  };
  t.after(() => {
    delete globalThis.document;
    delete globalThis.Path2D;
    delete globalThis.Image;
  });
  const photo = createLayer('photo', {
    source: 'data:image/png;base64,AQID', smartId: 'linked', flipX: true,
    opacity: 60, blend: 'soft-light', visible: false, locked: true,
  });
  const layers = [
    photo, { ...photo, rotation: 90, visible: true, id: 'copy' },
    createLayer('text', { text: 'Hà Nội', fontFamily: 'Times New Roman' }),
  ];
  const { blob } = await exportPsd({ base: surface(), composite: surface(), layers, overlay: surface() });
  const bytes = await blob.arrayBuffer();
  assert.equal(new DataView(bytes).getUint32(0), 0x38425053);
  const doc = readPsd(bytes, { useImageData: true });
  assert.equal(doc.children.length, 5);
  const [, one, two, text] = doc.children;
  assert.equal(doc.linkedFiles.length, 1);
  assert.deepEqual([...doc.linkedFiles[0].data], [1, 2, 3]);
  assert.equal(one.placedLayer.id, doc.linkedFiles[0].id);
  assert.equal(two.placedLayer.id, one.placedLayer.id);
  assert.notEqual(two.placedLayer.placed, one.placedLayer.placed);
  assert.deepEqual(one.placedLayer.transform, [90, 20, 10, 20, 10, 60, 90, 60]);
  assert.equal(one.mask.imageData.width, 50);
  assert.equal(one.blendMode, 'soft light');
  assert.equal(one.opacity, 0.6);
  assert.ok(one.hidden && one.protected.all);
  assert.equal(text.text.text, 'Hà Nội');
  const meta = doc.imageResources.xmpMetadata.match(/<lm:layers>([^<]+)/)[1];
  const data = JSON.parse(Buffer.from(meta, 'base64').toString('utf8'));
  assert.equal(data[1].id, one.id);
  assert.equal(data[1].layer.photoId, one.placedLayer.id);
  assert.equal(data[1].layer.source, undefined);
  assert.equal(data[3].layer.text, 'Hà Nội');
});

test('large design export rejects before allocating layer surfaces', async () => {
  await assert.rejects(exportPsd({ base: surface(), composite: surface(5000, 5000),
    layers: [createLayer('rect', { width: 100, height: 100 })] }), /quá nhiều điểm ảnh/);
});
