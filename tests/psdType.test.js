import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initializeCanvas, readPsd, writePsdUint8Array } from 'ag-psd';
import { importType, exportType } from '../src/engine/psdType.js';

const text = {
  text: 'Hà Nội', transform: [1, 0, 0.2, 1, 12, 30], shapeType: 'box',
  boxBounds: [0, 0, 90, 40], antiAlias: 'sharp',
  style: { fontSize: 15, leading: 18, tracking: 55, fillColor: { r: 18, g: 52, b: 86 } },
  styleRuns: [
    { length: 3, style: { font: { name: 'ArialMT' }, underline: true } },
    { length: 3, style: { font: { name: 'CourierNewPSMT' }, fauxItalic: true } },
  ],
  paragraphStyle: { justification: 'right' },
};
const node = { text, left: 10, top: 10, right: 100, bottom: 50 };
const layer = importType(node, 200, 100);

test('native text survives a no-op save with styles, box and transform intact', () => {
  assert.equal(layer.type, 'text');
  assert.equal(layer.color, '#123456');
  assert.equal(layer.align, 'right');
  assert.deepEqual(exportType(layer, 200, 100), text);
  assert.equal(importType({}, 200, 100), null);
});

test('edits preserve styled suffix, skew and tracking while moving and recoloring type', () => {
  const changed = exportType({
    ...layer, text: 'Thủ đô Hà Nội', color: '#00ff00', x: layer.x + 10, fontSize: layer.fontSize * 2,
  }, 200, 100);
  assert.deepEqual(changed.transform, [1, 0, 0.2, 1, 32, 30]);
  assert.deepEqual(changed.styleRuns.map(r => r.length), [10, 3]);
  assert.equal(changed.styleRuns[1].style.font.name, 'CourierNewPSMT');
  assert.deepEqual(changed.styleRuns[0].style.fillColor, { r: 0, g: 255, b: 0 });
  assert.equal(changed.style.tracking, 55);
  assert.equal(changed.style.leading, 36);
  assert.equal(text.style.leading, 18);
});

test('serialized PSD retains editable mixed-font paragraph after text edit', () => {
  const pixels = (width, height) => ({ width, height, data: new Uint8ClampedArray(4 * width * height).fill(255) });
  initializeCanvas(() => { throw new Error('Unexpected canvas'); }, pixels);
  const roundTrip = descriptor => {
    const data = writePsdUint8Array({
      width: 200, height: 100, imageData: pixels(200, 100),
      children: [{ ...node, imageData: pixels(90, 40), text: descriptor }],
    }, { noBackground: true });
    return readPsd(data, { useImageData: true }).children[0];
  };
  const initial = importType(roundTrip(text), 200, 100);
  const result = roundTrip(exportType({ ...initial, text: 'Thủ đô Hà Nội' }, 200, 100));
  assert.equal(result.text.text, 'Thủ đô Hà Nội');
  assert.deepEqual(result.text.transform, text.transform);
  assert.deepEqual(result.text.styleRuns.map(run => run.style.font.name), ['ArialMT', 'CourierNewPSMT']);
  assert.equal(result.text.shapeType, 'box');
  assert.deepEqual(result.text.boxBounds, text.boxBounds);
});
