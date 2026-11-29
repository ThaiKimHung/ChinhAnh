import test from 'node:test';
import assert from 'node:assert/strict';
import { getStraightenedSize, getStraightenPreviewTransform } from '../src/engine/imagePipeline.js';

test('straighten preview maps the exported crop back onto the stage', () => {
  for (const size of [{ width: 3000, height: 1000 }, { width: 1000, height: 3000 }, { width: 31, height: 8 }, { width: 2, height: 100 }, { width: 100, height: 2 }]) {
    for (const angle of [10, -10]) {
      const crop = getStraightenedSize(size, angle);
      const { scaleX, scaleY } = getStraightenPreviewTransform(size, angle);
      assert.equal(scaleX * crop.width, size.width);
      assert.equal(scaleY * crop.height, size.height);
      const radians = angle * Math.PI / 180;
      assert.ok(Math.abs(Math.cos(radians)) * crop.width + Math.abs(Math.sin(radians)) * crop.height <= size.width + 1e-9);
      assert.ok(Math.abs(Math.sin(radians)) * crop.width + Math.abs(Math.cos(radians)) * crop.height <= size.height + 1e-9);
    }
  }
});
