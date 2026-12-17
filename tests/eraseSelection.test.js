import test from 'node:test';
import assert from 'node:assert/strict';
import { growSelection, mergeEraseSelection } from '../src/engine/eraseSelection.js';

test('point masks use bounded scratch memory, retain brush strokes and upload only changed tiles', () => {
  const width = 781, height = 523, count = width * height;
  const mask = new Uint8Array(count), selection = new Uint8Array(count);
  mask[1] = 1;
  selection[255] = selection[count - 1] = 255;
  const writes = [];
  const context = {
    createImageData(w, h) {
      assert.ok(w <= 256 && h <= 256);
      return { width: w, data: new Uint8ClampedArray(w * h * 4) };
    },
    putImageData(tile, x, y, _dx, _dy, w, h) {
      writes.push([x, y, w, h]);
      for (let r = 0; r < h; r++) {
        for (let c = 0; c < w; c++) {
          const index = (y + r) * width + x + c;
          const expected = index === 1 || index === 255 || index === count - 1;
          assert.equal(tile.data[(r * tile.width + c) * 4 + 3], expected ? 255 : 0);
          assert.equal(mask[index], expected ? 1 : 0);
        }
      }
    },
  };
  const canvas = { width, height, getContext: () => context };
  assert.equal(mergeEraseSelection(canvas, mask, selection), true);
  assert.deepEqual(writes, [[0, 0, 256, 256], [768, 512, 13, 11]]);
  assert.equal(mergeEraseSelection(canvas, mask, selection.fill(255)), false);
  assert.equal(mergeEraseSelection(canvas, mask, selection.fill(0)), false);
  assert.equal(writes.length, 2);
});

test('a tapped object is selected with its soft edge, in proportion to the photo', () => {
  for (const [width, height, margin] of [[1600, 40, 6], [4000, 60, 15], [100, 40, 2]]) {
    const selection = new Uint8Array(width * height);
    const row = height / 2;
    selection.fill(255, row * width + 40, row * width + 50);
    const grown = growSelection(selection, width, height);
    const at = (x, y) => grown[y * width + x] > 0;
    assert.ok(at(40 - margin, row) && !at(40 - margin - 1, row));
    assert.ok(at(45, row + margin) && !at(45, row + margin + 1));
    assert.equal(selection[row * width + 39], 0, 'the answer of the model is left alone');
  }
});
