import { test } from 'node:test';
import assert from 'node:assert/strict';
import { subjectMaskPixels } from '../src/engine/subjectMask.js';

test('a subject mask keeps soft edges, and the background mask is its complement', () => {
  const alpha = new Uint8ClampedArray([0, 90, 255]);
  const coverage = data => [3, 7, 11].map(i => data[i]);
  assert.deepEqual(coverage(subjectMaskPixels(alpha, false)), [0, 90, 255]);
  assert.deepEqual(coverage(subjectMaskPixels(alpha, true)), [255, 165, 0]);
});
