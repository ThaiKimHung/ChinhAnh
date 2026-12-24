import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createPrintTransform, engineError, isCmykProfile, printChoice, profileReadError, proofPending, unprintable } from '../src/engine/printColor.js';
import { cmykProfile } from './cmykProfile.js';
import { iccProfile } from '../src/engine/colorProfiles.js';

test('untagged mode has explicit positive ink conventions and keeps 16-bit precision', async () => {
  const t = await createPrintTransform();
  const rgb = Uint16Array.of(65535, 65535, 65535, 123, 0, 0, 0, 65534, 0, 65535, 65535, 1);
  assert.equal(t.approximate, true);
  const inks = t.toCMYK(rgb);
  assert.deepEqual([...inks], [0, 0, 0, 0, 123, 0, 0, 0, 65535, 65534, 65535, 0, 0, 0, 1]);
  assert.deepEqual(t.toRGB(inks), rgb);
  assert.ok(t.proof(rgb)[0] < 65535);
  assert.equal(t.proof(rgb)[3], 123);
  assert.throws(() => t.toCMYK(Uint16Array.of(1)));
});

test('wrong profile type or truncated profile does not silently switch to generic ink', async () => {
  const rgb = iccProfile('srgb');
  assert.equal(isCmykProfile(rgb), false);
  await assert.rejects(createPrintTransform(rgb), /CMYK/);
  assert.equal(isCmykProfile(rgb.slice(0, 32)), false);
});

test('profiles that cannot be a print output, or are malformed or truncated, are rejected', () => {
  const header = (deviceClass = 'prtr', edit) => {
    const bytes = new Uint8Array(160);
    const view = new DataView(bytes.buffer);
    const text = (pos, value) => bytes.set(Buffer.from(value), pos);
    view.setUint32(0, 160);
    text(12, deviceClass);
    text(16, 'CMYK');
    text(20, 'Lab ');
    text(36, 'acsp');
    view.setUint32(128, 1);
    text(132, 'B2A0');
    view.setUint32(136, 144);
    view.setUint32(140, 16);
    edit?.(view, text);
    return bytes;
  };
  for (const ok of ['prtr', 'mntr', 'scnr', 'spac']) assert.equal(isCmykProfile(header(ok)), true, ok);
  for (const bad of ['link', 'abst', 'nmcl', '    ']) assert.equal(isCmykProfile(header(bad)), false, bad);
  assert.equal(isCmykProfile(header('prtr', (view, text) => text(20, 'CMYK'))), false);
  assert.equal(isCmykProfile(header('prtr', view => view.setUint32(128, 0x20000000))), false);
  // A tag that reaches past the end is for LittleCMS to judge: it may not be needed at all.
  assert.equal(isCmykProfile(header('prtr', view => view.setUint32(140, 17))), true);
  assert.equal(isCmykProfile(header('prtr', view => view.setUint32(0, 161))), false);
  assert.equal(isCmykProfile(header().slice(0, 150)), false);
});

test('transparency passes through both directions and never becomes black ink', async () => {
  const t = await createPrintTransform();
  checkAlpha(t);
});

function checkAlpha(t) {
  for (const Type of [Uint16Array, Uint8ClampedArray]) {
    const max = Type === Uint16Array ? 65535 : 255;
    const color = [max >> 1, max >> 2, max >> 3];
    const alphas = [0, 1, 77, max];
    const ink = t.toCMYK(Type.from(alphas.flatMap(a => [...color, a])));
    alphas.forEach((a, i) => {
      assert.deepEqual(ink.slice(i * 5, i * 5 + 4), ink.slice(0, 4));
      assert.equal(ink[i * 5 + 4], a);
    });
    const rgb = t.toRGB(ink);
    alphas.forEach((a, i) => {
      assert.deepEqual(rgb.slice(i * 4, i * 4 + 3), rgb.slice(0, 3));
      assert.equal(rgb[i * 4 + 3], a);
    });
  }
}

// A system or user profile is read in place; none is committed (CI has none).
const file = process.env.PRINT_ICC ?? '/System/Library/ColorSync/Profiles/Generic CMYK Profile.icc';
const skip = !existsSync(file) && 'needs a CMYK profile (PRINT_ICC)';

test('LittleCMS proof and CMYK conversion preserve alpha across chunks at both depths', { skip }, async () => {
  const bytes = readFileSync(file);
  const t = await createPrintTransform(bytes);
  try {
    assert.equal(t.approximate, false);
    checkAlpha(t);
    for (const Type of [Uint16Array, Uint8ClampedArray]) {
      const max = Type === Uint16Array ? 65535 : 255;
      const image = new Type(65537 * 4).fill(max);
      image.set([max, 0, 0, max - 1], image.length - 4);
      const ink = t.toCMYK(image);
      assert.equal(ink.length, 65537 * 5);
      assert.ok(ink[ink.length - 4] > ink[ink.length - 5]);
      assert.equal(ink.at(-1), max - 1);
      assert.equal(t.toRGB(ink).at(-1), max - 1);
      const proof = t.proof(image);
      assert.equal(proof.at(-1), max - 1);
      assert.notDeepEqual(proof.slice(-4), image.slice(-4));
    }
  } finally {
    t.close();
  }
  assert.throws(() => t.proof(new Uint8Array(4)), /đóng/);
});

test('both intents, paper white, neutral black and round-trip tolerance', { skip }, async () => {
  const bytes = readFileSync(file);
  const colors = Uint8Array.of(255, 255, 255, 255, 0, 0, 0, 255, 128, 128, 128, 255, 180, 140, 120, 255, 90, 110, 130, 255);
  for (const intent of ['relative', 'perceptual']) {
    const paper = await createPrintTransform(bytes, { intent });
    const plain = await createPrintTransform(bytes, { intent, paper: false });
    try {
      const white = plain.proof(colors).slice(0, 3);
      assert.ok(white.every(v => v >= 253), `${intent} white ${white}`);
      assert.notDeepEqual(paper.proof(colors).slice(0, 3), white);
      const back = plain.toRGB(plain.toCMYK(colors));
      // Black point compensation keeps black dark and neutral. It cannot be exact: the
      // ink's own black point shows (about 7 relative, 17 perceptual on the macOS profile).
      const black = back.slice(4, 7);
      assert.ok(Math.max(...black) <= 24 && Math.max(...black) - Math.min(...black) <= 6, `${intent} black ${black}`);
      // Every other in-gamut sample returns within 8 of 255 codes.
      colors.forEach((v, i) => assert.ok((i >= 4 && i < 7) || Math.abs(back[i] - v) <= 8,
        `${intent} round trip ${i}: ${v} -> ${back[i]}`));
    } finally {
      paper.close();
      plain.close();
    }
  }
});

test('LittleCMS decides about a bad tag: an unused one is ignored, a needed one rejects the profile', async () => {
  const stretch = (bytes, name) => {
    const view = new DataView(bytes.buffer);
    for (let pos = 132; pos < 132 + view.getUint32(128) * 12; pos += 12) {
      if (Buffer.from(bytes.subarray(pos, pos + 4)).toString() === name) view.setUint32(pos + 8, 0x1000000);
    }
    return bytes;
  };
  (await createPrintTransform(stretch(cmykProfile(), 'cprt'), { both: true })).close();
  await assert.rejects(createPrintTransform(stretch(cmykProfile(), 'A2B0')), /CMYK/);
  await assert.rejects(createPrintTransform(stretch(cmykProfile(), 'B2A0'), { both: true }), /CMYK/);
});

test('a printer profile needs both directions, reading a document only CMYK to RGB', async () => {
  const bytes = cmykProfile({ without: ['B2A0'] });
  await assert.rejects(createPrintTransform(bytes, { both: true }), /CMYK/);
  const t = await createPrintTransform(bytes);
  try {
    assert.deepEqual([...t.toRGB(Uint8Array.of(0, 0, 0, 0, 9))], [255, 255, 255, 9]);
    assert.throws(() => t.toCMYK(Uint8Array.of(0, 0, 0, 255)), /CMYK/);
  } finally {
    t.close();
  }
  await assert.rejects(createPrintTransform(cmykProfile({ without: ['A2B0'] })), /CMYK/);
});

for (const [label, load, missing] of [['synthetic', () => cmykProfile(), false],
  ['system', () => new Uint8Array(readFileSync(file)), skip]]) {
  test(`black point compensation keeps dark tones apart (${label} profile)`, { skip: missing }, async () => {
    const bytes = load();
    // Far below the printer's black without compensation, all of these clip to the same ink.
    const darks = Uint8Array.of(0, 0, 0, 255, 8, 8, 8, 255);
    for (const intent of ['relative', 'perceptual']) {
      const t = await createPrintTransform(bytes, { intent });
      try {
        const ink = t.toCMYK(darks);
        const total = i => ink[i] + ink[i + 1] + ink[i + 2] + ink[i + 3];
        // Perceptual tables of a real profile already compensate, so only relative must differ there.
        if (label === 'synthetic' || intent === 'relative') assert.ok(total(0) > total(5), `${intent} ${ink}`);
      } finally {
        t.close();
      }
    }
  });
}

test('a file that cannot be read is told apart from an engine that did not load', () => {
  assert.equal(profileReadError(new Error(engineError)), engineError);
  assert.match(profileReadError(new Error('x')), /Hãy chọn hồ sơ CMYK/);
});

test('the export dialog always states which ICC will be used and embedded', () => {
  const embedded = Uint8Array.of(1), chosen = { bytes: Uint8Array.of(2), name: 'NhaIn.icc' };
  const base = { originalCmyk: true, originalPrintProfile: embedded, printFile: chosen };

  const original = printChoice({ ...base, profile: 'original' });
  assert.deepEqual([original.cmyk, original.source, original.bytes], [true, 'embedded', embedded]);
  assert.match(original.notice, /có sẵn trong ảnh/);

  const picked = printChoice({ ...base, profile: 'cmyk' });
  assert.deepEqual([picked.source, picked.bytes], ['chosen', chosen.bytes]);
  assert.match(picked.notice, /NhaIn\.icc/);

  const rgb = printChoice({ ...base, profile: 'srgb' });
  assert.deepEqual([rgb.cmyk, rgb.bytes], [false, undefined]);

  const unreadable = printChoice({ profile: 'original', originalCmyk: true, originalPrintProfile: null });
  assert.equal(unreadable.source, 'none');
  assert.equal(unreadable.bytes, undefined);
  assert.match(unreadable.notice, /không gắn ICC.*ước lượng/);
  assert.match(unreadable.notice, /ảnh không có ICC CMYK đọc được/i);

  const untagged = printChoice({ profile: 'cmyk', originalCmyk: false, originalPrintProfile: null });
  assert.match(untagged.notice, /không gắn ICC.*ước lượng/);
  assert.doesNotMatch(untagged.notice, /đọc được/);
});

test('the proof is never pending without a canvas to simulate', () => {
  assert.equal(proofPending(null, null, {}), false);
  assert.equal(proofPending({ width: 0, height: 10 }, null, {}), false);
  const task = {};
  assert.equal(proofPending({ width: 1, height: 1 }, null, task), true);
  assert.equal(proofPending({ width: 1, height: 1 }, task, task), false);
});

test('the warning marks what this very profile cannot print, not what paper and ink always change', async () => {
  const picture = Uint8ClampedArray.from([[255, 255, 255, 255], [128, 128, 128, 255], [30, 30, 30, 255], [230, 40, 30, 255], [0, 80, 255, 255], [0, 80, 255, 0]].flat());
  const before = picture.slice();
  // A printer with black ink alone.
  const gray = await createPrintTransform(cmykProfile(), { intent: 'relative' });
  assert.deepEqual([...unprintable(picture, gray)], [0, 0, 0, 1, 1, 0]);
  assert.deepEqual(picture, before);
  gray.close();
});

test('a real printer profile marks bright blue and green, not skin or gray', { skip }, async () => {
  const picture = Uint8ClampedArray.from([[0, 0, 255, 255], [0, 255, 0, 255], [225, 180, 155, 255], [120, 120, 120, 255], [255, 255, 255, 255]].flat());
  const transform = await createPrintTransform(new Uint8Array(readFileSync(file)), { intent: 'relative' });
  assert.deepEqual([...unprintable(picture, transform)], [1, 1, 0, 0, 0]);
  transform.close();
});
