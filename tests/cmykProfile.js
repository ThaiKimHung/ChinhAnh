// A tiny CMYK printer profile (ICC v2, 16-bit tables), so LittleCMS is exercised
// where no system profile exists. It prints gray only: black ink darkens the sheet
// from L* 95 to L* 20, which gives black point compensation something to do.
const PAPER = 95, BLACK = 20;
const lightness = L => Math.round(L / 100 * 0xff00); // the 16-bit Lab encoding of ICC v2

function lut(inputs, outputs, inputCurve, grid) {
  const entries = 256, points = 2 ** inputs;
  const bytes = new Uint8Array(52 + 2 * (inputs * entries + points * outputs + outputs * 2));
  const view = new DataView(bytes.buffer);
  bytes.set(Buffer.from('mft2'));
  bytes.set([inputs, outputs, 2], 8);
  for (let i = 0; i < 3; i++) view.setInt32(12 + i * 16, 0x10000); // identity matrix
  view.setUint16(48, entries);
  view.setUint16(50, 2);
  let pos = 52;
  const put = value => { view.setUint16(pos, value); pos += 2; };
  for (let c = 0; c < inputs; c++) for (let i = 0; i < entries; i++) put(inputCurve(c, i / (entries - 1)));
  // The first input channel varies slowest.
  for (let p = 0; p < points; p++) grid(Array.from({ length: inputs }, (_, c) => (p >> (inputs - 1 - c)) & 1)).forEach(put);
  for (let c = 0; c < outputs; c++) { put(0); put(0xffff); }
  return bytes;
}

const clamp = x => Math.min(1, Math.max(0, x));
const linear = (c, x) => Math.round(x * 0xffff);
// CMYK to Lab follows black ink alone.
const toLab = () => lut(4, 3, linear, ([, , , k]) => [lightness(k ? BLACK : PAPER), 0x8000, 0x8000]);
// Lab to CMYK: the curve on L* turns lightness into the black ink that prints it.
const toInk = () => lut(3, 4, (c, x) => c ? linear(c, x) : Math.round(clamp((PAPER - x * 0xffff / 0xff00 * 100) / (PAPER - BLACK)) * 0xffff),
  ([k]) => [0, 0, 0, k * 0xffff]);

/** `without` leaves out tags by signature, e.g. ['B2A0'] for a profile that cannot separate. */
export function cmykProfile({ without = [] } = {}) {
  const text = new Uint8Array(16);
  text.set(Buffer.from('text'));
  text.set(Buffer.from('test'), 8);
  const desc = new Uint8Array(96);
  desc.set(Buffer.from('desc'));
  desc[11] = 5;
  desc.set(Buffer.from('test'), 12);
  const white = new Uint8Array(20);
  white.set(Buffer.from('XYZ '));
  [0xf6d6, 0x10000, 0xd32d].forEach((v, i) => new DataView(white.buffer).setInt32(8 + i * 4, v));
  const tags = Object.entries({ desc, cprt: text, wtpt: white, A2B0: toLab(), B2A0: toInk() })
    .filter(([name]) => !without.includes(name));
  let offset = 132 + tags.length * 12;
  const bytes = new Uint8Array(tags.reduce((n, [, tag]) => n + Math.ceil(tag.length / 4) * 4, offset));
  const view = new DataView(bytes.buffer);
  const sign = (pos, value) => bytes.set(Buffer.from(value), pos);
  view.setUint32(0, bytes.length);
  view.setUint32(8, 0x02400000);
  sign(12, 'prtr');
  sign(16, 'CMYK');
  sign(20, 'Lab ');
  sign(36, 'acsp');
  [0xf6d6, 0x10000, 0xd32d].forEach((v, i) => view.setInt32(68 + i * 4, v));
  view.setUint32(128, tags.length);
  tags.forEach(([name, tag], i) => {
    sign(132 + i * 12, name);
    view.setUint32(136 + i * 12, offset);
    view.setUint32(140 + i * 12, tag.length);
    bytes.set(tag, offset);
    offset += Math.ceil(tag.length / 4) * 4;
  });
  return bytes;
}
