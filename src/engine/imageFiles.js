// Accepting photo files, including iPhone HEIC/HEIF photos that most browsers
// other than Safari cannot decode. HEIC files are converted to JPEG once, when
// they are added, so drafts and exports only ever deal with web formats.

import { decodeRaw, isRawFile, RAW_FILE_ACCEPT } from './rawDecode.js';
export { isRawFile };

const HEIC_TYPES = new Set(['image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence']);
const HEIC_EXT = /\.(heic|heif)$/i;

/** `accept` attribute for file inputs. HEIC is listed explicitly because some OSes report no MIME type. */
export const IMAGE_FILE_ACCEPT = 'image/*,.heic,.heif,' + RAW_FILE_ACCEPT;
export const DOCUMENT_FILE_ACCEPT = IMAGE_FILE_ACCEPT + ',.psd,.psb,image/vnd.adobe.photoshop';

export function isPsdFile(file) {
  return /\.ps[bd]$/i.test(file.name ?? '') || ['image/vnd.adobe.photoshop', 'image/x-photoshop', 'application/photoshop'].includes(file.type);
}

/** Store the original PSD stack separately for reset, comparison and unopened album items. */
export async function openDocument(file) {
  if (isRawFile(file)) {
    const { openRawDocument } = await import('./rawDocument.js');
    return layeredDocument(file.name, await openRawDocument(file));
  }
  if (!isPsdFile(file)) {
    const blob = await toEditableImageFile(file);
    // Shown each time this photo comes up, like the warnings of a PSD.
    return { name: blob.name, blob, ...(await isCutOff(blob) && { psdWarnings: [CUT_OFF] }) };
  }
  const { importPsd } = await import('./psdImport.js');
  return layeredDocument(file.name, await importPsd(file));
}

function layeredDocument(name, { base, layers, warnings, colorInfo }) {
  return {
    name, blob: base, psdLayers: layers, psdWarnings: warnings, colorInfo,
    // Keep the large RAW render and typed descriptor bytes out of JSON.
    psdStack: new Blob([JSON.stringify(layers, function (key, value) {
      if (key === 'source' && this.rawName) return undefined;
      return ['embeddedPsd', 'smartFile', 'nativeSmart', 'smartFilters', 'highDepth', 'nativeInks', 'nativeMask', 'nativeProperties', 'adjustment', 'effects', 'comps'].includes(key) ? undefined : value;
    })], { type: 'application/json' }),
    psdContents: layers.map(layer => layer.embeddedPsd ?? null),
    psdSmart: layers.map(({ nativeSmart, smartFile, smartFilters, rawName, source, highDepth, nativeInks, nativeMask, nativeProperties, adjustment, effects, comps }) =>
      ({ nativeSmart, smartFile, smartFilters, highDepth, nativeInks, nativeMask, nativeProperties,
        ...(adjustment && { adjustment }), ...(effects && { effects }), ...(comps && { comps }), ...(rawName && { source }) })),
  };
}

export function isHeicFile(file) {
  return HEIC_TYPES.has((file.type || '').toLowerCase()) || HEIC_EXT.test(file.name || '');
}

export function isImageFile(file) {
  return (file.type || '').startsWith('image/') || isHeicFile(file) || isRawFile(file);
}

export function heicOutputName(name) {
  return HEIC_EXT.test(name) ? name.replace(HEIC_EXT, '.jpg') : `${name}.jpg`;
}

async function browserCanDecode(blob) {
  if (typeof createImageBitmap !== 'function') return false;
  try {
    const bitmap = await createImageBitmap(blob);
    bitmap.close?.();
    return true;
  } catch {
    return false;
  }
}

export const CUT_OFF = 'Tệp ảnh này có thể bị thiếu dữ liệu, do chép hoặc tải chưa xong. Hãy xem kỹ phần dưới của ảnh, và chép hoặc tải lại tệp nếu thấy thiếu.';

/** Whether data is missing at the end of a photo. An <img> shows what there is without an error; `createImageBitmap` fails. */
export async function isCutOff(file) {
  if (isHeicFile(file)) return (await import('./heicProfile.js')).isHeicCutOff(file);
  const read = async (from, to) => new Uint8Array(await file.slice(from, to).arrayBuffer());
  const endsWith = async (...bytes) => String(await read(-bytes.length)) === String(bytes);
  const complete = {
    'image/jpeg': () => endsWith(0xff, 0xd9),
    'image/png': () => endsWith(0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82),
    // It says its own length, less the first 8 bytes.
    'image/webp': async () => (await read(4, 8)).reduceRight((sum, byte) => sum * 256 + byte, 0) + 8 === file.size,
  }[file.type];
  return !!complete && !await complete() && !await browserCanDecode(file); // decoded only if it does not end as it should
}

/** Whether a JPEG is of a kind (arithmetic coding, 12 bits) that Chrome loads without an error, as an empty picture. */
async function isUnreadableJpeg(file) {
  const read = async (at, length) => new Uint8Array(await file.slice(at, at + length).arrayBuffer());
  const [first, second] = await read(0, 2);
  if (first !== 0xff || second !== 0xd8) return false;
  for (let at = 2; at < file.size;) {
    const [mark, kind, high, low, bits] = await read(at, 5);
    if (mark !== 0xff || kind === 0xda) return false; // the picture itself: no frame header before it
    if (kind === 0xff) { at++; continue; } // a marker may have any number of these in front of it
    if (kind >= 0xc0 && kind <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(kind)) return kind > 0xc8 || bits > 8;
    at += 2 + (high << 8 | low);
  }
  return false;
}

/**
 * Returns a file the editor can open: HEIC/HEIF is converted to JPEG unless the
 * browser decodes it natively (Safari). Other files are returned unchanged.
 */
export async function toEditableImageFile(file, { decodeCheck = browserCanDecode, convert } = {}) {
  if (isRawFile(file)) return decodeRaw(file);
  if (await isUnreadableJpeg(file)) throw new Error('Chrome không đọc được kiểu nén của tệp JPEG này. Hãy lưu lại thành JPG thường (8 bit) hoặc PNG rồi mở lại.');
  if (!isHeicFile(file)) return file;
  if (await decodeCheck(file)) return file;
  const heicTo = convert ?? (await import('heic-to')).heicTo;
  const { heicProfile, withProfile } = await import('./heicProfile.js');
  const profile = await heicProfile(file);
  let jpeg = await heicTo({ blob: file, type: 'image/jpeg', quality: 0.95 });
  if (profile) jpeg = await withProfile(jpeg, profile);
  return new File([jpeg], heicOutputName(file.name), { type: 'image/jpeg', lastModified: file.lastModified });
}
