import assert from 'node:assert/strict';
import test from 'node:test';
import { readPsd, writePsdBuffer } from 'ag-psd';
import { PROFILE_NAMES, canConvertProfile, convertProfile, depthNotice, detectProfile, iccProfile, unclippedConversion } from '../src/engine/colorProfiles.js';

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

test('16-bit export names the tools that only reach 8 bits, otherwise notes 8-bit sources', () => {
  assert.match(depthNotice(16, 16, ['cọ chỉnh da', 'nắn ảnh']), /cọ chỉnh da, nắn ảnh có thể dùng mẫu 8 bit/);
  assert.match(depthNotice(16, 8, ['cọ chỉnh da']), /cọ chỉnh da/);
  assert.match(depthNotice(16, 8), /Nguồn 8 bit/);
  assert.equal(depthNotice(16, 16), null);
  assert.equal(depthNotice(8, 8, ['nắn ảnh']), null);
  assert.equal(depthNotice(16, 16, [], true), 'Chữ và hình được vẽ ở 8 bit.');
  assert.match(depthNotice(16, 16, ['nắn ảnh'], true), /nắn ảnh có thể.* Chữ và hình/);
  assert.equal(depthNotice(8, 16, [], true), null);
});

/** The sRGB profile with its curves replaced by a table of values from 0 to 1. */
function tableProfile(at, size = 1024) {
  const profile = iccProfile('adobeRGB'), view = new DataView(profile.buffer);
  const bytes = new Uint8Array(Math.ceil((profile.length + 12 + size * 2) / 4) * 4);
  bytes.set(profile);
  const out = new DataView(bytes.buffer), start = profile.length;
  bytes.set([99, 117, 114, 118], start); // 'curv'
  out.setUint32(start + 8, size);
  for (let i = 0; i < size; i++) out.setUint16(start + 12 + i * 2, Math.round(at(i / (size - 1)) * 65535));
  out.setUint32(0, bytes.length);
  for (let pos = 132; pos < 132 + 12 * view.getUint32(128); pos += 12) {
    if (Buffer.from(profile.subarray(pos + 1, pos + 4)).toString() !== 'TRC') continue;
    out.setUint32(pos + 4, start);
    out.setUint32(pos + 8, 12 + size * 2);
  }
  return bytes;
}

test('an unclipped conversion to sRGB and back returns the words, whatever the gamut', () => {
  const levels = [0, 1, 5, 300, 5000, 33966, 65534, 65535];
  const colors = levels.flatMap(r => levels.flatMap(g => levels.flatMap(b => [r, g, b, 1234])));
  const table = tableProfile(x => x ** 1.2);
  assert.equal(canConvertProfile(table), true);
  for (const space of ['srgb', 'adobeRGB', 'displayP3', iccProfile('displayP3'), table]) {
    const values = Float64Array.from(colors);
    unclippedConversion(space, 'srgb')(values);
    unclippedConversion('srgb', space)(values);
    values.forEach((v, i) => assert.ok(Math.abs(v - colors[i]) <= 1, `${v} for ${colors[i]}`));
  }
});

test('an unclipped conversion agrees with the clipped one inside the gamut and goes on smoothly outside it', () => {
  for (const space of ['adobeRGB', 'displayP3']) {
    const inside = Uint16Array.of(30000, 28000, 26000, 9, 12000, 14000, 15000, 65535, 700, 650, 640, 0);
    const values = Float64Array.from(inside);
    unclippedConversion(space, 'srgb')(values);
    convertProfile(inside, space, 'srgb').forEach((v, i) => assert.ok(Math.abs(values[i] - v) <= 1));
  }
  const green = Float64Array.of(0, 65535, 0, 65535), red = Float64Array.of(65535, 0, 0, 65535);
  unclippedConversion('adobeRGB', 'srgb')(green);
  unclippedConversion('displayP3', 'srgb')(red);
  assert.ok(green[0] < -30000 && red[0] > 66000 && red[1] < -10000, `${green} ${red}`);
  // Only the pixels asked for.
  const two = Float64Array.of(0, 65535, 0, 1, 0, 65535, 0, 1);
  unclippedConversion('adobeRGB', 'srgb')(two, 4, 8);
  assert.deepEqual([...two.slice(0, 4)], [0, 65535, 0, 1]);
  assert.ok(two[4] < -30000);
  // A table that is flat at its end has nothing to go on with, but still tells brighter from white.
  const flat = unclippedConversion('displayP3', tableProfile(x => Math.min(1, x * 1.2)));
  const bright = Float64Array.of(65535, 0, 0, 65535, 60000, 0, 0, 65535);
  flat(bright);
  assert.ok(bright.every(Number.isFinite));
  assert.ok(bright[0] > bright[4]);
  assert.throws(() => unclippedConversion(new Uint8Array(200), 'srgb'));
});
