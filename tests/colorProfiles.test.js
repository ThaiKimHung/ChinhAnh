import assert from 'node:assert/strict';
import test from 'node:test';
import { readPsd, writePsdBuffer } from 'ag-psd';
import { PROFILE_NAMES, canConvertProfile, convertProfile, detectProfile, iccProfile } from '../src/engine/colorProfiles.js';

test('RGB profiles use aligned ICC tags and survive the PSD resource writer', () => {
  for (const key of Object.keys(PROFILE_NAMES)) {
    const profile = iccProfile(key);
    const view = new DataView(profile.buffer);
    assert.equal(view.getUint32(0), profile.length);
    assert.equal(Buffer.from(profile.subarray(36, 40)).toString(), 'acsp');
    for (let i = 0; i < view.getUint32(128); i++) {
      const pos = view.getUint32(136 + i * 12);
      assert.equal(pos % 4, 0);
      assert.ok(pos + view.getUint32(140 + i * 12) <= profile.length);
    }
    const imageData = { width: 1, height: 1, data: Uint8ClampedArray.of(12, 223, 150, 255) };
    const bytes = writePsdBuffer({ width: 1, height: 1, imageData, imageResources: { iccProfile: profile } });
    const read = readPsd(bytes, { skipLayerImageData: true, skipCompositeImageData: true });
    assert.equal(detectProfile(read.imageResources.iccProfile), key);
    assert.deepEqual([...read.imageResources.iccProfile], [...profile]);
  }
});

test('sRGB primaries map to the expected wide-gamut values with unassociated alpha', () => {
  const colors = Uint8ClampedArray.of(255, 0, 0, 17, 0, 255, 0, 234, 0, 0, 255, 0);
  assert.deepEqual([...convertProfile(colors, 'srgb', 'displayP3')], [234, 51, 35, 17, 117, 251, 76, 234, 0, 0, 245, 0]);
  assert.deepEqual([...convertProfile(colors, 'srgb', 'adobeRGB')], [219, 0, 0, 17, 144, 255, 60, 234, 0, 0, 250, 0]);
});

test('16-bit conversion keeps detail below 8-bit code steps', () => {
  const input = Uint16Array.of(50000, 30000, 31000, 12, 50001, 30000, 31000, 21);
  const wide = convertProfile(input, 'srgb', 'displayP3');
  assert.notEqual(wide[0], wide[4]);
  const result = convertProfile(wide, 'displayP3', 'srgb');
  input.forEach((x, i) => assert.ok(Math.abs(result[i] - x) <= (i % 4 === 3 ? 0 : 1)));
  assert.equal(input[0], 50000);
});

test('custom linear matrix profile works and malformed input fails without implicit assignment', () => {
  const profile = iccProfile('srgb');
  const pos = Buffer.from(profile).indexOf('para');
  const view = new DataView(profile.buffer);
  view.setUint16(pos + 8, 0);
  view.setInt32(pos + 12, 65536);
  assert.equal(detectProfile(profile), null);
  assert.equal(canConvertProfile(profile), true);
  const data = Uint8Array.of(128, 128, 128, 200);
  assert.deepEqual([...convertProfile(data, profile, 'srgb')], [188, 188, 188, 200]);
  view.setUint32(136, 0xfffffff0);
  assert.equal(canConvertProfile(profile), false);
  assert.equal(detectProfile(null), null);
  assert.throws(() => convertProfile(data, profile, 'srgb'));
});
