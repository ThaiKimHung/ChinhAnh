import assert from 'node:assert/strict';
import test from 'node:test';
import { brushScale, defaultWorkMaxDim } from '../src/engine/workingSize.js';

const capable = { deviceMemory: 8, cores: 8, finePointer: true };

test('a capable computer starts at 2400 and everything else at 1600', () => {
  assert.equal(defaultWorkMaxDim(capable), 2400);
  assert.equal(defaultWorkMaxDim({ ...capable, deviceMemory: undefined }), 2400, 'browsers without deviceMemory');
  assert.equal(defaultWorkMaxDim({ ...capable, deviceMemory: 4 }), 1600);
  assert.equal(defaultWorkMaxDim({ ...capable, cores: 4 }), 1600);
  assert.equal(defaultWorkMaxDim({ ...capable, cores: undefined }), 1600);
  assert.equal(defaultWorkMaxDim({ ...capable, finePointer: false }), 1600, 'a phone or tablet');
  assert.equal(defaultWorkMaxDim({ ...capable, finePointer: undefined }), 1600);
});

test('brush sizes grow with the working copy but never shrink below the usual', () => {
  assert.equal(brushScale(1600, 1065), 1);
  assert.equal(brushScale(1065, 1600), 1);
  assert.equal(brushScale(2400, 1597), 1.5);
  assert.equal(brushScale(800, 600), 1);
  assert.equal(brushScale(4024, 6048), 3.78);
  assert.equal(brushScale(9000, 6000), 4);
  assert.equal(brushScale(undefined, undefined), 1);
});
