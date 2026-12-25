import assert from 'node:assert/strict';
import test from 'node:test';
import { heicOutputName, isHeicFile, isImageFile, openDocument, toEditableImageFile } from '../src/engine/imageFiles.js';

const file = (name, type) => new File([new Uint8Array([1, 2, 3])], name, { type });

test('HEIC is recognised by MIME type or by extension when the OS reports none', () => {
  assert.equal(isHeicFile(file('IMG_0001.HEIC', '')), true);
  assert.equal(isHeicFile(file('photo.heif', '')), true);
  assert.equal(isHeicFile(file('photo', 'image/heic')), true);
  assert.equal(isHeicFile(file('photo.jpg', 'image/jpeg')), false);
});

test('only images and HEIC files are accepted', () => {
  assert.equal(isImageFile(file('a.png', 'image/png')), true);
  assert.equal(isImageFile(file('IMG_0001.HEIC', '')), true);
  assert.equal(isImageFile(file('notes.txt', 'text/plain')), false);
});

test('converted files keep their name with a .jpg extension', () => {
  assert.equal(heicOutputName('IMG_0001.HEIC'), 'IMG_0001.jpg');
  assert.equal(heicOutputName('scan'), 'scan.jpg');
});

test('non-HEIC files and HEIC the browser can decode are passed through', async () => {
  const jpg = file('a.jpg', 'image/jpeg');
  assert.equal(await toEditableImageFile(jpg), jpg);
  const heic = file('a.heic', 'image/heic');
  const convert = () => assert.fail('should not convert');
  assert.equal(await toEditableImageFile(heic, { decodeCheck: async () => true, convert }), heic);
});

test('HEIC the browser cannot decode becomes a JPEG file', async () => {
  const heic = file('IMG_0002.HEIC', '');
  let received;
  const out = await toEditableImageFile(heic, {
    decodeCheck: async () => false,
    convert: async (args) => {
      received = args;
      return new Blob([new Uint8Array([9])], { type: 'image/jpeg' });
    },
  });
  assert.equal(received.blob, heic);
  assert.equal(received.type, 'image/jpeg');
  assert.equal(out.name, 'IMG_0002.jpg');
  assert.equal(out.type, 'image/jpeg');
});

test('a JPEG that Chrome would load as an empty picture is refused, others are not opened differently', async () => {
  // Metadata and the frame header: its kind and its bits per colour.
  const jpeg = (kind, bits) => new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, 6, 0xff, 0xc9, 0, 11, 0xff, kind, 0, 11, bits, 0, 1, 0, 1, 1, 1, 0x11, 0, 0xff, 0xda])], 'a.jpg', { type: 'image/jpeg' });
  for (const kind of [0xc0, 0xc1, 0xc2, 0xc3]) {
    const usual = jpeg(kind, 8);
    assert.equal(await toEditableImageFile(usual), usual);
  }
  for (const odd of [jpeg(0xc1, 12), jpeg(0xc9, 8), jpeg(0xca, 8)]) await assert.rejects(toEditableImageFile(odd), /Chrome không đọc được/);
  // Fill bytes in front of a marker do not hide what comes after it.
  const filled = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xff, 0xff, 0xe1, 0, 4, 1, 2, 0xff, 0xff, 0xc1, 0, 11, 12, 0, 1, 0, 1, 1, 1, 0x11, 0, 0xff, 0xda])], 'a.jpg', { type: 'image/jpeg' });
  await assert.rejects(toEditableImageFile(filled), /Chrome không đọc được/);
  for (const bytes of [[], [0xff, 0xd8], [0xff, 0xd8, 0xff, 0xe0, 0, 0], [0xff, 0xd8, 1, 2, 3]]) {
    const broken = new File([new Uint8Array(bytes)], 'b.jpg', { type: 'image/jpeg' });
    assert.equal(await toEditableImageFile(broken), broken);
  }
});

test('a photo that ends too early opens with a warning, and a good one is not even decoded', async t => {
  let decoded = 0, whole = false;
  globalThis.createImageBitmap = async () => { decoded++; if (!whole) throw new Error('The source image could not be decoded.'); return {}; };
  t.after(() => { delete globalThis.createImageBitmap; });
  const open = async (bytes, type = 'image/jpeg') => (await openDocument(new File([new Uint8Array(bytes)], 'a.jpg', { type }))).psdWarnings?.[0];
  const start = [0xff, 0xd8, 0xff, 0xda, 0, 2, 7];
  assert.equal(await open([...start, 0xff, 0xd9]), undefined);
  const pngEnd = [0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82], webp = [0x52, 0x49, 0x46, 0x46, 6, 1, 0, 0, ...Array(262).fill(7)];
  assert.equal(await open([0x89, 0x50, ...pngEnd], 'image/png'), undefined);
  assert.equal(await open(webp, 'image/webp'), undefined);
  assert.equal(await open(start, 'image/gif'), undefined);
  assert.equal(decoded, 0);
  assert.match(await open(start), /thiếu dữ liệu/);
  assert.match(await open([0x89, 0x50, ...pngEnd.slice(0, -1)], 'image/png'), /thiếu dữ liệu/);
  assert.match(await open(webp.slice(0, -1), 'image/webp'), /thiếu dữ liệu/);
  assert.match(await open([...start, 0xd9]), /thiếu dữ liệu/); // both bytes of the end mark count
  whole = true; // something else follows the picture
  assert.equal(await open([...start, 0xff, 0xd9, 1, 2]), undefined);
});
