import { iccProfile } from './colorProfiles.js';

// libheif gives the colours of a HEIC photo as they are in the file, without saying what they mean. Those of an iPhone are
// Display P3: read as sRGB they look faded. So the profile of the file goes into the JPEG that is made from it.

/** The boxes a HEIC file is made of. The last one may say that it goes on after the end of the file. */
async function* boxes(file) {
  for (let at = 0; at + 8 <= file.size;) {
    const head = new DataView(await file.slice(at, at + 16).arrayBuffer());
    let size = head.getUint32(0);
    if (size === 1 && head.byteLength === 16) size = Number(head.getBigUint64(8));
    if (!size) size = file.size - at;
    if (size < 8) return;
    yield { type: head.getUint32(4), at, end: at + size };
    at += size;
  }
}

/** Whether the end of a HEIC file is missing. */
export async function isHeicCutOff(file) {
  // `ftyp`, `meta` or `mdat`: what else follows, or is in a JPEG named .heic, only looks like a box.
  for await (const { type, end } of boxes(file)) if (end > file.size) return [0x66747970, 0x6d657461, 0x6d646174].includes(type);
  return false;
}

/**
 * The RGB colour profile of a HEIC file, or null.
 * shortcut: the first one in the file, which may not be that of the main picture in a file with several, read `pitm` and `ipma` if such files turn up.
 */
export async function heicProfile(file) {
  for await (const { type, at, end: next } of boxes(file)) {
    if (type === 0x6d657461) { // `meta`: about the pictures in the file, which are elsewhere
      const bytes = await file.slice(at, next).arrayBuffer(), text = new TextDecoder('latin1').decode(bytes);
      for (const { index } of text.matchAll(/colr(?:prof|rICC)/g)) {
        const start = index + 8, end = index - 4 + new DataView(bytes).getUint32(index - 4);
        if (text.slice(start + 16, start + 20) === 'RGB ') return new Uint8Array(bytes.slice(start, end));
      }
      // Some name Display P3 by its number (12) instead. The number after it is not that of HDR (16, 18).
      // oxlint-disable-next-line no-control-regex -- numbers
      return /colrnclx\0\x0c\0[^\x10\x12]/.test(text) ? iccProfile('displayP3') : null;
    }
  }
  return null;
}

/** `jpeg`, a file from a canvas, with `profile` in place of its own. */
export async function withProfile(jpeg, profile) {
  const buffer = await jpeg.arrayBuffer(), view = new DataView(buffer);
  const next = at => at + 2 + view.getUint16(at + 2);
  const start = view.getUint16(2) === 0xffe0 ? next(2) : 2; // JFIF comes first
  let rest = start;
  while (view.getUint16(rest) === 0xffe2) rest = next(rest);
  const most = 65519, count = Math.ceil(profile.length / most), parts = [];
  for (let i = 0; i < count; i++) {
    const part = profile.subarray(i * most, (i + 1) * most), length = part.length + 16;
    parts.push(new Uint8Array([0xff, 0xe2, length >> 8, length & 255]), 'ICC_PROFILE\0', new Uint8Array([i + 1, count]), part);
  }
  return new Blob([buffer.slice(0, start), ...parts, buffer.slice(rest)], { type: 'image/jpeg' });
}
