import test from 'node:test';
import assert from 'node:assert/strict';
import { creditXmp, withCredit } from '../src/engine/credit.js';
import { crc32 } from '../src/engine/exportImage.js';
import { readShot } from '../src/engine/lensMatch.js';

const credit = { author: ' Nguyễn <An> & Bình\u0001 ', copyright: '© 2026 An' };
const bytesOf = async blob => Buffer.from(await blob.arrayBuffer());
const add = async (bytes, type) => bytesOf(await withCredit(new Blob([bytes], { type }), credit));
const chunk = (name, body) => {
  const out = Buffer.alloc(8 + body.length + body.length % 2);
  out.write(name, 'latin1');
  out.writeUInt32LE(body.length, 4);
  Buffer.from(body).copy(out, 8);
  return out;
};
const webp = (...chunks) => {
  const body = Buffer.concat([Buffer.from('WEBP'), ...chunks]), head = Buffer.from('RIFF\0\0\0\0', 'latin1');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
};
const chunksOf = file => {
  const found = [];
  for (let at = 12; at < file.length;) {
    const size = file.readUInt32LE(at + 4);
    found.push([file.toString('latin1', at, at + 4), file.subarray(at + 8, at + 8 + size)]);
    at += 8 + size + size % 2;
  }
  return found;
};
const isPacket = text => {
  assert.match(text, /^<\?xpacket begin="\ufeff" .*<\?xpacket end="w"\?>$/s);
  assert.ok(text.includes('<rdf:li>Nguyễn &lt;An&gt; &amp; Bình</rdf:li>') && text.includes('© 2026 An'));
};

test('nothing is written without an author and a copyright line', async () => {
  const blob = new Blob(['x'], { type: 'image/png' });
  assert.equal(await withCredit(blob, { author: ' ', copyright: '' }), blob);
  assert.equal(await withCredit(blob), blob);
  assert.doesNotMatch(creditXmp({ author: 'An' }), /rights>/);
});

test('a JPEG gets the credit after its JFIF header and keeps everything else', async () => {
  const jfif = Buffer.from([0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  const rest = Buffer.from([0xff, 0xdb, 0, 3, 7, 0xff, 0xd9]);
  for (const first of [jfif, Buffer.alloc(0)]) {
    const file = await add(Buffer.concat([Buffer.from([0xff, 0xd8]), first, rest]), 'image/jpeg');
    const at = 2 + first.length, size = file.readUInt16BE(at + 2);
    assert.deepEqual(file.subarray(2, at), first);
    assert.equal(file.readUInt16BE(at), 0xffe1);
    assert.equal(file.toString('latin1', at + 4, at + 33), 'http://ns.adobe.com/xap/1.0/\0');
    isPacket(file.toString('utf8', at + 33, at + 2 + size));
    assert.deepEqual(file.subarray(at + 2 + size), rest);
  }
});

test('a PNG gets the credit as a valid text chunk after its header', async () => {
  const start = Buffer.alloc(33, 1), rest = Buffer.from('rest');
  const file = await add(Buffer.concat([start, rest]), 'image/png');
  const size = file.readUInt32BE(33), body = file.subarray(37, 41 + size);
  assert.equal(body.toString('latin1', 0, 26), 'iTXtXML:com.adobe.xmp\0\0\0\0\0');
  isPacket(body.toString('utf8', 26));
  assert.equal(file.readUInt32BE(41 + size), crc32(body));
  assert.deepEqual([file.subarray(0, 33), file.subarray(45 + size)], [start, rest]);
});

test('a WebP of each kind becomes an extended one of the same size with the credit', async () => {
  const lossy = Buffer.from([0, 0, 0, 0x9d, 1, 0x2a, 0x2c, 0x41, 0xc8, 0x00, 9]); // 300 x 200, with scaling bits set
  const lossless = Buffer.from([0x2f, 0, 0, 0, 0, 5]);
  lossless.writeUInt32LE((299 | 199 << 14 | 1 << 28) >>> 0, 1);
  const extended = Buffer.from([0x10, 0, 0, 0, 0x2b, 1, 0, 199, 0, 0]);
  for (const [chunks, flags] of [[[['VP8 ', lossy]], 4], [[['VP8L', lossless]], 0x14], [[['VP8X', extended], ['ALPH', Buffer.from('abc')], ['VP8 ', lossy]], 0x14]]) {
    const file = await add(webp(...chunks.map(c => chunk(...c))), 'image/webp');
    assert.equal(file.readUInt32LE(4), file.length - 8);
    const [[name, head], ...rest] = chunksOf(file), [last, xmp] = rest.pop();
    assert.deepEqual([name, head[0], head.readUIntLE(4, 3) + 1, head.readUIntLE(7, 3) + 1], ['VP8X', flags, 300, 200]);
    assert.deepEqual(rest, chunks.filter(([n]) => n !== 'VP8X'));
    assert.equal(last, 'XMP ');
    isPacket(xmp.toString('utf8'));
  }
});

test('how a photo was taken is written into every kind of file and read back, so that a second edit keeps it', async () => {
  const shot = { make: 'Canon', model: 'EOS "R6" <II> & Co', lens: 'RF24-70mm F2.8 L', focal: 50, taken: '2023:04:05 06:07:08', zone: '+07:00', place: '10.7,106.6' };
  const files = {
    'image/jpeg': Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0, 3, 7, 0xff, 0xd9]), 'image/png': Buffer.alloc(40, 1),
    'image/webp': webp(chunk('VP8L', Buffer.concat([Buffer.from([0x2f, 1, 0, 0, 0]), Buffer.alloc(3e6)]))),
  };
  for (const [type, bytes] of Object.entries(files)) {
    const once = await withCredit(new Blob([bytes], { type }), { shot }), text = await once.text();
    assert.ok(text.includes('exif:DateTimeOriginal="2023-04-05T06:07:08+07:00"') && !text.includes('10.7'), type);
    const back = await readShot(once);
    assert.deepEqual(back, { make: shot.make, model: shot.model, lens: shot.lens, taken: '2023-04-05T06:07:08+07:00' });
    assert.equal(creditXmp({ shot: back }), creditXmp({ shot }));
  }
  assert.ok(creditXmp({ shot: { taken: '2023:04:05 06:07:08', zone: '   :  ' } }).includes('"2023-04-05T06:07:08"'));
  for (const taken of ['0000:00:00 00:00:00', '2023:13:45 25:61:61', '    :  :     :  :  ', 'hôm qua', undefined]) assert.equal(creditXmp({ shot: { taken } }), '');
});
