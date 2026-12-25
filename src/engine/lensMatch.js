// The camera, lens and focal length that a photo names, and how much that lens bends lines, from the measurements of
// Lensfun in lensData.js (made by scripts/make-lens-data.mjs).

const HEAD_BYTES = 1 << 20, WHOLE_BYTES = 1 << 26;
const TAGS = { 0x010f: 'make', 0x0110: 'model', 0x9003: 'taken', 0x9011: 'zone', 0x920a: 'focal', 0xa405: 'focal35', 0xa434: 'lens' };
const XMP = { make: 'tiff:Make', model: 'tiff:Model', taken: 'exif:DateTimeOriginal', lens: 'aux:Lens' };

function readTiff(view, start, found) {
  const order = view.getUint16(start);
  if (order !== 0x4949 && order !== 0x4d4d) return;
  const little = order === 0x4949, u16 = at => view.getUint16(at, little), u32 = at => view.getUint32(at, little);
  const directory = (at, main) => {
    for (let i = 0, count = u16(at); i < count; i++) {
      const entry = at + 2 + i * 12, tag = u16(entry), size = u32(entry + 4);
      if (tag === 0x8769 && main) {
        main = false; // once: a damaged file may point there from every entry
        directory(start + u32(entry + 8));
      }
      const name = TAGS[tag];
      if (!name || name in found) continue;
      if (name === 'focal35') found[name] = u16(entry + 8);
      else if (name === 'focal') found[name] = u32(start + u32(entry + 8)) / u32(start + u32(entry + 8) + 4);
      else {
        const from = size > 4 ? start + u32(entry + 8) : entry + 8;
        if (from > view.byteLength - Math.min(size, 200)) continue; // damaged: the others still count
        found[name] = new TextDecoder().decode(new Uint8Array(view.buffer, from, Math.min(size, 200))).replace(/\0[^]*/, '').trim();
      }
    }
  };
  directory(start + u32(start + 4), true);
}

/**
 * What a JPEG, HEIC or camera RAW file, or a picture that this app has saved, says about how it was taken:
 * { make, model, lens, focal, focal35, taken, zone }, as far as known.
 */
export async function readShot(file) {
  // WebP, and some HEIC files, keep it behind the picture.
  const behind = /^RIFF|^.{4}ftyp(?!crx)/s.test(await file.slice(0, 12).text());
  const found = {}, bytes = new Uint8Array(await file.slice(0, behind ? WHOLE_BYTES : HEAD_BYTES).arrayBuffer()), view = new DataView(bytes.buffer);
  const text = (at, length) => new TextDecoder('latin1').decode(bytes.subarray(at, at + length));
  const read = at => {
    try {
      readTiff(view, at, found);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error; // cut off or damaged: what was read before still counts
    }
  };
  if (['II', 'MM'].includes(text(0, 2))) read(0);
  else if (text(4, 8) === 'ftypcrx ') { // Canon CR3 keeps two directories in boxes of their own
    const boxes = text(0, 65536);
    for (const at of ['CMT1', 'CMT2'].map(name => boxes.indexOf(name))) if (at > 0) read(at + 4);
  } else if (text(4, 4) === 'ftyp') { // HEIC
    const at = text(0, bytes.length).search(/Exif\0\0(II|MM)/);
    if (at > 0) read(at + 6);
  } else {
    let at = text(0, 8) === 'FUJIFILM' ? view.getUint32(84) : 0; // a Fujifilm RAF has a JPEG inside
    if (at + 2 <= bytes.length && view.getUint16(at) === 0xffd8) {
      for (at += 2; at + 10 <= bytes.length && bytes[at] === 0xff && bytes[at + 1] !== 0xda; at += 2 + view.getUint16(at + 2)) {
        if (bytes[at + 1] !== 0xe1 || text(at + 4, 6) !== 'Exif\0\0') continue;
        read(at + 10);
        break;
      }
    }
  }
  if (!found.taken && text(4, 4) !== 'ftyp') { // credit.js writes it this way
    const all = new TextDecoder().decode(bytes);
    for (const [name, key] of Object.entries(XMP)) {
      const value = all.match(new RegExp(`\\s${key}="([^"<]{1,200})"`))?.[1];
      if (value) found[name] ??= value.replace(/&(amp|lt|gt|quot);/g, (_, c) => ({ amp: '&', lt: '<', gt: '>', quot: '"' })[c]);
    }
  }
  if (!(found.focal > 0 && found.focal < 5000)) delete found.focal;
  return found;
}

const measurements = () => import('./lensData.js').then(file => file.default);
const plain = text => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

export async function lensNames() {
  const { lenses } = await measurements();
  return [...new Set(lenses.map(([name]) => name))].sort((a, b) => a.localeCompare(b));
}

async function cameraOf({ model, focal, focal35 } = {}) {
  const { cameras } = await measurements();
  const [, [crop, lens] = []] = Object.entries(cameras).find(([name]) => model && plain(name) === plain(model)) ?? [];
  return { crop: crop ?? (focal > 0 && focal35 > 0 ? focal35 / focal : undefined), lens };
}

/** The name in the list of the lens that a photo was taken with, or undefined. */
export async function lensOfShot(shot) {
  const { lenses } = await measurements();
  const { lens: fixed } = await cameraOf(shot), wanted = plain(shot.lens ?? '');
  if (fixed !== undefined) return lenses[fixed][0];
  return wanted && lenses.find(([name, , , other = name]) => [name, other].some(known =>
    plain(known) === wanted || plain(known.replace(/^\S+\s+/, '')) === wanted))?.[0];
}

/**
 * The `lens` strength of perspective.js that straightens the lines of a whole photo taken with the lens of this name
 * at `focal` mm. Null when it was not measured there: at another focal length, or only on a smaller sensor.
 */
export async function lensStrength(name, focal, shot) {
  const { lenses } = await measurements();
  const { crop } = await cameraOf(shot);
  const known = lenses.filter(lens => lens[0] === name && (!crop || lens[1] <= crop * 1.04)).sort((a, b) => b[1] - a[1])[0];
  if (!known) return null;
  const [, measured, list] = known, points = list.flatMap((at, i) => i % 2 ? [] : [[at, list[i + 1]]]);
  if (!(focal >= points[0][0] * .95 && focal <= points.at(-1)[0] * 1.05)) return null;
  const next = points.findIndex(([at]) => at >= focal), to = points[next < 0 ? points.length - 1 : next], from = points[Math.max(0, (next < 0 ? points.length : next) - 1)];
  const bend = from === to || to[0] === from[0] ? to[1] : from[1] + (to[1] - from[1]) * (focal - from[0]) / (to[0] - from[0]);
  // A smaller sensor sees only the middle, where lines bend less.
  return Math.max(-100, Math.min(100, Math.round(bend * (crop ? measured / crop : 1) ** 2 * 500)));
}
