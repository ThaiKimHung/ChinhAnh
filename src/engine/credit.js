// The author, the copyright line and how the photo was taken, in an exported picture, as XMP: the one form that JPEG, PNG, WebP and PSD share
// and that Photoshop, Lightroom and file browsers read.
import { crc32 } from './exportImage.js';

const NAMESPACES = 'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmpRights="http://ns.adobe.com/xap/1.0/rights/" ' +
  'xmlns:exif="http://ns.adobe.com/exif/1.0/" xmlns:tiff="http://ns.adobe.com/tiff/1.0/" xmlns:aux="http://ns.adobe.com/exif/1.0/aux/"';
const encode = text => new TextEncoder().encode(text);
const escaped = text => text.trim().replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
  // oxlint-disable-next-line no-control-regex -- XML allows none of these, not even escaped
  .replace(/[\0-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '');

/** When a photo was taken, from "2023:04:05 06:07:08" of a camera or as written here before, or ''. */
function takenAt({ taken = '', zone = '' }) {
  const [, year, month, day, time, known] = taken.match(/^(\d{4})[:-](\d\d)[:-](\d\d)[ T](\d\d:\d\d:\d\d)([+-]\d\d:\d\d)?$/) ?? [];
  const at = `${year}-${month}-${day}T${time}`;
  return Date.parse(at) ? at + (known ?? (/^[+-][01]\d:[0-5]\d$/.test(zone) ? zone : '')) : ''; // a clock never set gives zeros
}

/** The description of `credit` inside an XMP packet, or '' when nothing is known. `shot` comes from `readShot`; it never has a place. */
export function creditXmp({ author = '', copyright = '', shot } = {}) {
  const [by, rights] = [escaped(author), escaped(copyright)];
  const taken = Object.entries({ 'exif:DateTimeOriginal': takenAt(shot ?? {}), 'tiff:Make': shot?.make, 'tiff:Model': shot?.model, 'aux:Lens': shot?.lens })
    .map(([key, value]) => [key, escaped(value ?? '')]).filter(([, value]) => value).map(([key, value]) => ` ${key}="${value}"`).join('');
  return by || rights || taken ? `<rdf:Description rdf:about="" ${NAMESPACES}${taken}>` +
    (by && `<dc:creator><rdf:Seq><rdf:li>${by}</rdf:li></rdf:Seq></dc:creator>`) +
    (rights && `<dc:rights><rdf:Alt><rdf:li xml:lang="x-default">${rights}</rdf:li></rdf:Alt></dc:rights><xmpRights:Marked>True</xmpRights:Marked>`) +
    '</rdf:Description>' : '';
}

const packet = content => encode('<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/">' +
  `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">${content}</rdf:RDF></x:xmpmeta><?xpacket end="w"?>`);

function jpegParts(bytes, view, xmp) {
  const name = encode('http://ns.adobe.com/xap/1.0/\0');
  const head = new Uint8Array([0xff, 0xe1, 0, 0]);
  new DataView(head.buffer).setUint16(2, 2 + name.length + xmp.length);
  const at = view.getUint16(2) === 0xffe0 ? 4 + view.getUint16(4) : 2; // JFIF comes first
  return [bytes.subarray(0, at), head, name, xmp, bytes.subarray(at)];
}

function pngParts(bytes, xmp) {
  const body = new Uint8Array([...encode('iTXtXML:com.adobe.xmp'), 0, 0, 0, 0, 0, ...xmp]);
  const length = new DataView(new ArrayBuffer(4)), check = new DataView(new ArrayBuffer(4));
  length.setUint32(0, body.length - 4);
  check.setUint32(0, crc32(body));
  const at = 8 + 25; // after the header
  return [bytes.subarray(0, at), length, body, check, bytes.subarray(at)];
}

function webpParts(bytes, view, xmp) {
  const kind = String.fromCharCode(...bytes.subarray(12, 16));
  let extended, rest = bytes.subarray(12);
  if (kind === 'VP8X') {
    extended = rest.slice(0, 18);
    rest = rest.subarray(18);
  } else { // the simple form has no room for XMP
    const lossless = kind === 'VP8L', bits = lossless ? view.getUint32(21, true) : 0;
    const width = lossless ? (bits & 0x3fff) + 1 : view.getUint16(26, true) & 0x3fff;
    const height = lossless ? (bits >>> 14 & 0x3fff) + 1 : view.getUint16(28, true) & 0x3fff;
    extended = new Uint8Array([...encode('VP8X'), 10, 0, 0, 0, bits >>> 28 & 1 ? 0x10 : 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const size = new DataView(extended.buffer);
    size.setUint16(12, width - 1, true); // three bytes each, a canvas needs two
    size.setUint16(15, height - 1, true);
  }
  extended[8] |= 4;
  const chunk = new Uint8Array(8 + xmp.length + xmp.length % 2);
  chunk.set(encode('XMP '));
  new DataView(chunk.buffer).setUint32(4, xmp.length, true);
  chunk.set(xmp, 8);
  const head = bytes.slice(0, 12);
  new DataView(head.buffer).setUint32(4, 4 + extended.length + rest.length + chunk.length, true);
  return [head, extended, rest, chunk];
}

/** `blob` (a JPEG, PNG or WebP file from a canvas) with `credit` written into it. */
export async function withCredit(blob, credit) {
  const content = creditXmp(credit);
  if (!content) return blob;
  const bytes = new Uint8Array(await blob.arrayBuffer()), view = new DataView(bytes.buffer), xmp = packet(content);
  const parts = blob.type === 'image/jpeg' ? jpegParts(bytes, view, xmp)
    : blob.type === 'image/png' ? pngParts(bytes, xmp) : webpParts(bytes, view, xmp);
  return new Blob(parts, { type: blob.type });
}
