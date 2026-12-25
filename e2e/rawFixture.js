// Tiny uncompressed RGGB mosaic, deliberately without an embedded JPEG or thumbnail.
// `pattern` is the square sensor pattern, row by row: 4 letters for Bayer, 36 for X-Trans.
// `bits` is the sensor depth: samples are always stored in 16-bit words and the white level says how many are used.
export function makeDng({ width: w = 256, height: h = 160, bits = 16, pattern = 'RGGB', orientation = 1 } = {}) {
  const rgb = [1, 0, 0, 0, 1, 0, 0, 0, 1].flatMap(x => [x, 1]);
  const side = Math.sqrt(pattern.length);
  const entries = [
    [254, 4, [0]], [256, 4, [w]], [257, 4, [h]], [258, 3, [16]], [259, 3, [1]], [262, 3, [32803]],
    [271, 2, 'Studio'], [272, 2, 'Fixture'], [273, 4, [4096]], [274, 3, [orientation]], [277, 3, [1]],
    [278, 4, [h]], [279, 4, [2 * w * h]], [284, 3, [1]], [33421, 3, [side, side]], [33422, 1, [...pattern].map(color => 'RGB'.indexOf(color))],
    [50706, 1, [1, 4, 0, 0]], [50707, 1, [1, 1, 0, 0]], [50708, 2, 'Studio Fixture'],
    [50710, 1, [0, 1, 2]], [50711, 3, [1]], [50714, 3, [0]], [50717, 4, [2 ** bits - 1]],
    [50721, 10, rgb], [50728, 5, [1, 1, 1, 1, 1, 1]], [50778, 3, [21]],
  ];
  const out = Buffer.alloc(4096 + 2 * w * h);
  out.write('II');
  out.writeUInt16LE(42, 2);
  out.writeUInt32LE(8, 4);
  out.writeUInt16LE(entries.length, 8);
  let offset = 512;
  entries.forEach(([tag, type, values], i) => {
    const pos = 10 + i * 12;
    const size = type === 1 ? 1 : type === 3 ? 2 : 4;
    const bytes = type === 2 ? Buffer.from(values + '\0') : Buffer.alloc(values.length * size);
    if (type !== 2) values.forEach((value, j) => bytes.writeUIntLE(value, j * size, size));
    out.writeUInt16LE(tag, pos);
    out.writeUInt16LE(type, pos + 2);
    out.writeUInt32LE(bytes.length / (type === 2 ? 1 : type >= 5 ? 8 : size), pos + 4);
    if (bytes.length <= 4) bytes.copy(out, pos + 8);
    else {
      out.writeUInt32LE(offset, pos + 8);
      bytes.copy(out, offset);
      offset += bytes.length + (bytes.length % 2);
    }
  });
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    // The same gradient at any size, kept inside the sensor depth.
    out.writeUInt16LE((1024 + Math.floor(x * 40960 / w) + Math.floor(y * 8000 / h)) >> (16 - bits), 4096 + 2 * (x + y * w));
  }
  return out;
}
