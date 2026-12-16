import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeEraseSelection } from '../src/engine/eraseSelection.js';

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
