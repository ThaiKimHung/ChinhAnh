/** The metadata of a photo as a TIFF, in either byte order: text, numbers and fractions by tag, in two directories. */
export function tiff(little, main, exif) {
  const bytes = new Uint8Array(600), view = new DataView(bytes.buffer);
  let free = 300;
  const directory = (at, tags) => {
    view.setUint16(at, Object.keys(tags).length, little);
    Object.entries(tags).forEach(([tag, value], i) => {
      const entry = at + 2 + i * 12;
      view.setUint16(entry, Number(tag), little);
      if (typeof value === 'string') {
        const text = new TextEncoder().encode(value + '\0');
        view.setUint32(entry + 4, text.length, little);
        if (text.length > 4) view.setUint32(entry + 8, free, little);
        bytes.set(text, text.length > 4 ? free : entry + 8);
        free += text.length;
      } else if (Array.isArray(value)) {
        view.setUint32(entry + 8, free, little);
        value.forEach((v, n) => view.setUint32(free + n * 4, v, little));
        free += 8;
      } else if (tag === '34665') view.setUint32(entry + 8, value, little);
      else view.setUint16(entry + 8, value, little);
    });
  };
  bytes.set(little ? [0x49, 0x49] : [0x4d, 0x4d]);
  view.setUint32(4, 8, little);
  directory(8, { ...main, 0x8769: 150 });
  directory(150, exif);
  return bytes;
}
/** The start of a JPEG with this metadata: put the rest of a JPEG, without its first two bytes, behind it. */
export const jpeg = data => [new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xe1, (data.length + 8) >> 8, (data.length + 8) & 255]), 'Exif\0\0', data];
