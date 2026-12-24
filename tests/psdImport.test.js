import { test } from 'node:test';
import assert from 'node:assert/strict';
import { placedGeometry, validatePsdHeader, importPsd } from '../src/engine/psdImport.js';
import { isPsdFile } from '../src/engine/imageFiles.js';

function header(width = 100, height = 100, bits = 8, mode = 3, version = 1) {
  const data = new DataView(new ArrayBuffer(26));
  data.setUint32(0, 0x38425053);
  data.setUint16(4, version);
  data.setUint16(12, 3);
  data.setUint32(14, height);
  data.setUint32(18, width);
  data.setUint16(22, bits);
  data.setUint16(24, mode);
  return data.buffer;
}

test('PSD selection accepts mixed case and MIME-only files', () => {
  assert.ok(isPsdFile({ name: 'Hồ sơ.PsD' }));
  assert.ok(isPsdFile({ name: 'Hồ sơ.psb' }));
  assert.ok(isPsdFile({ type: 'image/vnd.adobe.photoshop' }));
  assert.equal(isPsdFile({ name: 'hinh.psd.png', type: 'image/png' }), false);
});

test('PSD header guards run before canvas allocation', async () => {
  validatePsdHeader(header());
  validatePsdHeader(header(1200, 1400, 8, 1));
  assert.throws(() => validatePsdHeader(new ArrayBuffer(5)), /PSD/);
  assert.throws(() => validatePsdHeader(header(9000, 6000)), /quá lớn/);
  validatePsdHeader(header(100, 100, 16));
  assert.throws(() => validatePsdHeader(header(100, 100, 32)), /16 bit/);
  for (const bits of [8, 16]) validatePsdHeader(header(100, 100, bits, 4));
  assert.throws(() => validatePsdHeader(header(100, 100, 8, 9)), /RGB/);
  validatePsdHeader(header(100, 100, 8, 3, 2));
  assert.throws(() => validatePsdHeader(header(40000, 100, 8, 3, 2)), /quá lớn/);
  assert.throws(() => validatePsdHeader(header(100, 100, 8, 3, 3)), /không phải PSD/);
  await assert.rejects(importPsd({ size: 129 * 1024 * 1024 }), /128 MiB/);
});

test('smart layer transforms preserve rotation, reject perspective and retain reflection', () => {
  const rotated = placedGeometry([100, 20, 100, 80, 60, 80, 60, 20], 200, 100);
  assert.deepEqual(rotated, { x: 40, y: 50, width: 30, height: 40, rotation: 90, flipY: false });
  assert.equal(placedGeometry([10, 0, 80, 0, 100, 100, 0, 100], 100, 100), null);
  assert.ok(placedGeometry([0, 60, 50, 60, 50, 10, 0, 10], 100, 100).flipY);
});
