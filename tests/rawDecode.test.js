import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeRaw, isRawFile, RAW_FILE_ACCEPT } from '../src/engine/rawDecode.js';

test('camera files are recognized with empty or camera-specific MIME types', () => {
  for (const ext of RAW_FILE_ACCEPT.split(',')) {
    assert.ok(isRawFile({ name: 'DSC_1621' + ext.toUpperCase(), type: '' }));
  }
  assert.ok(isRawFile({ name: 'photo', type: 'image/x-nikon-nef' }));
  assert.ok(isRawFile({ name: 'photo', type: 'image/x-adobe-dng' }));
  assert.equal(isRawFile({ name: 'IMG.DNG.jpg', type: 'image/jpeg' }), false);
  assert.equal(isRawFile({ name: 'raw' }), false);
});

test('empty and oversized RAW files are rejected before loading WebAssembly', async () => {
  await assert.rejects(decodeRaw({ size: 0 }), /trống/);
  await assert.rejects(decodeRaw({ size: 160 * 1024 * 1024 + 1 }), /160 MB/);
});
