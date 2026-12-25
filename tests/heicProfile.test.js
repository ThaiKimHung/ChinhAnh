import assert from 'node:assert/strict';
import { test } from 'node:test';
import { iccProfile } from '../src/engine/colorProfiles.js';
import { heicProfile, isHeicCutOff, withProfile } from '../src/engine/heicProfile.js';

const text = value => [...value].map(c => c.charCodeAt(0));
const u32 = n => [n >>> 24, n >>> 16 & 255, n >>> 8 & 255, n & 255];
const box = (type, body) => [...u32(8 + body.length), ...text(type), ...body];
const icc = (space, size = 40) => Object.assign(new Array(size).fill(7), text(space).reduce((o, c, i) => ({ ...o, [16 + i]: c }), {}));
const blob = (...parts) => new Blob([new Uint8Array(parts.flat())]);

test('the RGB profile of a HEIC file is found before or after the picture, others are not taken', async () => {
  const meta = (...profiles) => box('meta', [0, 0, 0, 0, ...box('iprp', box('ipco', profiles.flatMap(p => box('colr', p))))]);
  const start = box('ftyp', text('heic')), mdat = box('mdat', text('colrprof'));
  const own = [...text('prof'), ...icc('RGB ')], grey = [...text('prof'), ...icc('GRAY')], numbers = [...text('nclx'), 0, 1, 0, 13, 0, 6, 128];
  assert.deepEqual([...await heicProfile(blob(start, meta(own), mdat))], icc('RGB '));
  const long = [...u32(1), ...text('mdat'), ...u32(0), ...u32(24), ...text('12345678')];
  assert.deepEqual([...await heicProfile(blob(start, long, meta(numbers, grey, own)))], icc('RGB '));
  const p3 = transfer => [...text('nclx'), 0, 12, 0, transfer, 0, 6, 128];
  assert.deepEqual(await heicProfile(blob(start, meta(p3(13)), mdat)), iccProfile('displayP3'));
  assert.deepEqual([...await heicProfile(blob(start, meta(p3(13), own), mdat))], icc('RGB '));
  for (const file of [blob(start, meta(p3(16)), mdat), blob(start, meta(numbers, grey), mdat), blob(start, mdat), blob([1, 2, 3]), blob(u32(3), text('free'), start)]) {
    assert.equal(await heicProfile(file), null);
  }
});

test('a HEIC file that was not copied to its end is told from a whole one', async () => {
  const start = box('ftyp', text('heic')), long = [...u32(1), ...text('mdat'), ...u32(0), ...u32(24), ...text('12345678')], open = [...u32(0), ...text('mdat'), 1, 2];
  const more = text('trailing bytes'), jpeg = [0xff, 0xd8, 0xff, 0xe0, 0, 16, ...text('JFIF'), 0xff, 0xd9]; // named .heic
  for (const whole of [[start, long, more], [jpeg], [start, long], [start, long, box('free', [])], [start, open], [start]]) assert.equal(await isHeicCutOff(blob(...whole)), false);
  for (const cut of [[start, long.slice(0, -1)], [start.slice(0, -1)], [start, box('meta', [1, 2, 3]).slice(0, -2)]]) assert.equal(await isHeicCutOff(blob(...cut)), true);
});

test('a profile takes the place of the one in the JPEG, in several parts when it is large', async () => {
  const segment = (mark, body) => [0xff, mark, body.length + 2 >> 8, body.length + 2 & 255, ...body];
  const start = [0xff, 0xd8], jfif = segment(0xe0, text('JFIF')), old = segment(0xe2, text('ICC_PROFILE\0\x01\x01old')), rest = [...segment(0xdb, [1]), 0xff, 0xd9];
  const read = async (jpeg, profile) => [...new Uint8Array(await (await withProfile(jpeg, profile)).arrayBuffer())];
  const part = (i, count, body) => segment(0xe2, [...text('ICC_PROFILE\0'), i, count, ...body]);
  assert.deepEqual(await read(blob(start, jfif, old, rest), new Uint8Array([5, 6])), [start, jfif, part(1, 1, [5, 6]), rest].flat());
  assert.deepEqual(await read(blob(start, rest), new Uint8Array([5])), [start, part(1, 1, [5]), rest].flat());
  const large = new Uint8Array(65520).fill(3);
  assert.deepEqual(await read(blob(start, old, rest), large), [start, part(1, 2, [...large.subarray(1)]), part(2, 2, [3]), rest].flat());
});
