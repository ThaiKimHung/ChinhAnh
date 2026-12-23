import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initializeCanvas, readPsd, writePsdBuffer } from 'ag-psd';
import { createLayer } from '../src/engine/layers.js';
import { exportVector, importVector } from '../src/engine/psdVector.js';

function roundtrip(descriptors) {
  const pixels = (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) });
  initializeCanvas(() => { throw new Error('no canvas'); }, pixels);
  const data = writePsdBuffer({
    width: 100, height: 100, imageData: pixels(100, 100),
    children: [{ name: 'Path', imageData: pixels(100, 100), ...descriptors }],
  }, { noBackground: true });
  return readPsd(data, { useImageData: true }).children[0];
}

test('rectangles and ellipses are stored as PSD shape paths with fill descriptors', () => {
  for (const type of ['rect', 'ellipse']) {
    const layer = createLayer(type, { color: '#f54901', width: 50, height: 25 });
    const node = roundtrip(exportVector(layer, 100, 100));
    assert.deepEqual(node.vectorFill.color, { r: 245, g: 73, b: 1 });
    const path = node.vectorMask.paths[0];
    assert.equal(path.knots.length, 4);
    assert.equal(path.open, false);
    assert.equal(path.knots[0].linked, type === 'ellipse');
    assert.equal(path.knots[0].points[2], type === 'ellipse' ? 50 : 25);
    assert.equal(path.knots[0].points[3], 37.5);
  }
});

test('native path and stroke remain editable through color changes and rotation', () => {
  const shape = exportVector(createLayer('ellipse', { width: 50, height: 50 }), 100, 100);
  shape.vectorStroke = { strokeEnabled: true, fillEnabled: true, lineWidth: { units: 'Pixels', value: 2 },
    content: { type: 'color', color: { r: 255, g: 128, b: 0 } } };
  shape.vectorMask.paths[0].knots[0].points[0] = 12.5;
  const node = roundtrip(shape);
  const layer = importVector(node, 100, 100);
  const changed = roundtrip(exportVector({ ...layer, color: '#0080ff' }, 100, 100));
  assert.deepEqual(changed.vectorMask, node.vectorMask);
  assert.deepEqual(changed.vectorStroke, node.vectorStroke);
  assert.deepEqual(changed.vectorFill.color, { r: 0, g: 128, b: 255 });
  const rotated = exportVector({ ...layer, rotation: 90 }, 200, 200);
  assert.deepEqual(rotated.vectorMask.paths[0].knots[0].points.slice(0, 4).map(v => Number(v.toFixed(5))), [150, 25, 150, 100]);
  assert.equal(rotated.vectorStroke.lineWidth.value, 4);
});
