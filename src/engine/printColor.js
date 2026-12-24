// RGB is sRGB, ink is positive CMYK (0 = no ink). Both have unassociated
// alpha at the end of each pixel. PSD inverts ink in its own codec.
export const profileError = 'Không đọc được cấu hình in. Hãy chọn tệp ICC hoặc ICM CMYK của nhà in.';
export const engineError = 'Không tải được bộ xử lý màu. Hãy kiểm tra kết nối rồi thử lại.';
export const profileReadError = error => error.message === engineError ? engineError
  : 'Hãy chọn hồ sơ CMYK .icc hoặc .icm tối đa 32 MiB. Lựa chọn trước vẫn được giữ.';
const limit = 32 * 1024 * 1024;
// Printer, display, input and colour-space profiles can convert to and from ink;
// device links, abstract and named-colour profiles cannot.
const deviceClasses = ['prtr', 'mntr', 'scnr', 'spac'];
export function isCmykProfile(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 132 || bytes.length > limit) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = pos => String.fromCharCode(...bytes.subarray(pos, pos + 4));
  const size = view.getUint32(0), count = view.getUint32(128), table = 132 + count * 12;
  // Tags are left to LittleCMS: it skips one that reaches past the end.
  return size <= bytes.length && table <= size && deviceClasses.includes(text(12)) && text(16) === 'CMYK' &&
    ['Lab ', 'XYZ '].includes(text(20)) && text(36) === 'acsp';
}

// The embedded profile is the default. A chosen printer ICC applies only to the
// explicit CMYK choice, and the dialog always shows the notice returned here.
export function printChoice({ profile, originalCmyk, originalPrintProfile, printFile }) {
  const cmyk = profile === 'cmyk' || (profile === 'original' && !!originalCmyk);
  const chosen = profile === 'cmyk' && printFile;
  const source = chosen ? 'chosen' : originalPrintProfile ? 'embedded' : 'none';
  // undefined, never null: writeInks compares this with the document's profile to keep ink.
  const bytes = !cmyk ? undefined : chosen ? printFile.bytes : originalPrintProfile ?? undefined;
  const notice = source === 'chosen' ? `Sẽ dùng và nhúng hồ sơ nhà in: ${printFile.name}.`
    : source === 'embedded' ? 'Sẽ dùng và nhúng hồ sơ CMYK có sẵn trong ảnh.'
      : `${originalCmyk ? 'Ảnh không có ICC CMYK đọc được' : 'Chưa chọn hồ sơ ICC'}: tệp xuất sẽ không gắn ICC, màu chỉ là ước lượng.`;
  return { cmyk, source, bytes, notice };
}

const linear = Float32Array.from({ length: 256 }, (_, v) => v <= 10 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4);
const cubeRoot = t => t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116;
/** 8-bit sRGB to CIE Lab, relative to its own white. */
function toLab(data, i) {
  const r = linear[data[i]], g = linear[data[i + 1]], b = linear[data[i + 2]];
  const x = cubeRoot((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.9505), y = cubeRoot(0.2126 * r + 0.7152 * g + 0.0722 * b);
  const z = cubeRoot((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.089);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

const VISIBLE = 6; // Lab units (delta E 1976): smaller shifts are hard to see in a photo
/**
 * Which pixels of an 8-bit sRGB picture ink cannot print: 1 where they come back visibly different.
 * `transform` is one from `createPrintTransform` with the relative intent, which only moves such colors.
 */
export function unprintable(data, transform) {
  const printed = transform.toRGB(transform.toCMYK(data));
  return Uint8Array.from({ length: data.length / 4 }, (_, p) => {
    const a = toLab(data, p * 4), b = toLab(printed, p * 4);
    return data[p * 4 + 3] && Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > VISIBLE ? 1 : 0;
  });
}

export const proofPending = (canvas, completed, task) => !!canvas?.width && !!canvas.height && completed !== task;

let runtime;
async function loadCms() {
  const cms = await import('lcms-wasm');
  const options = {};
  if (import.meta.env?.MODE) {
    const { default: url } = await import('lcms-wasm/dist/lcms.wasm?url');
    options.locateFile = () => url;
  }
  return { cms, lib: await cms.instantiate(options) };
}

async function engine() {
  try {
    return await (runtime ??= loadCms());
  } catch (cause) {
    runtime = undefined; // a later call may reach the server
    throw new Error(engineError, { cause });
  }
}

function output(input, from, to) {
  if (!(input instanceof Uint8Array || input instanceof Uint8ClampedArray || input instanceof Uint16Array)
      || input.length % from !== 0) throw new Error('Cần dữ liệu màu RGBA hoặc CMYKA 8 hay 16 bit.');
  return new input.constructor(input.length / from * to);
}

// Untagged files use maximum black generation. Proof alone simulates
// moderate dot gain, limited black and a slightly warm sheet of paper.
function approximateTransform(paper) {
  const convert = (input, reverse, proof = false) => {
    const out = output(input, reverse ? 5 : 4, reverse || proof ? 4 : 5);
    const max = input instanceof Uint16Array ? 65535 : 255;
    const sheet = paper ? [0.965, 0.953, 0.919] : [1, 1, 1];
    for (let i = 0, j = 0; i < input.length; i += reverse ? 5 : 4, j += reverse || proof ? 4 : 5) {
      const gain = reverse ? (max - input[i + 3]) / max : Math.max(input[i], input[i + 1], input[i + 2]) / max;
      for (let c = 0; c < 3; c++) {
        const v = input[i + c] / max;
        const value = proof ? sheet[c] * (0.055 + 0.945 * v ** 1.18)
          : reverse ? (1 - v) * gain : gain ? 1 - v / gain : 0;
        out[j + c] = Math.round(value * max);
      }
      if (!reverse && !proof) out[j + 3] = Math.round((1 - gain) * max);
      out[j + (reverse || proof ? 3 : 4)] = input[i + (reverse ? 4 : 3)];
    }
    return out;
  };
  return { approximate: true, toCMYK: data => convert(data, false), toRGB: data => convert(data, true),
    proof: data => convert(data, false, true), close() {} };
}

/** Reading a document needs CMYK to RGB only; `both` also demands the way to ink, as a printer profile must. */
export async function createPrintTransform(profileBytes = null, { intent = 'relative', paper = true, both = false } = {}) {
  if (!profileBytes) return approximateTransform(paper);
  if (!isCmykProfile(profileBytes)) throw new Error(profileError);
  const { cms, lib } = await engine();
  const mode = intent === 'perceptual' ? cms.INTENT_PERCEPTUAL : cms.INTENT_RELATIVE_COLORIMETRIC;
  const flags = cms.cmsFLAGS_BLACKPOINTCOMPENSATION;
  const transforms = new Map();
  let rgb, ink, closed = false;
  function close() {
    if (closed) return;
    closed = true;
    for (const handle of transforms.values()) lib.cmsDeleteTransform(handle);
    if (ink) lib.cmsCloseProfile(ink);
    if (rgb) lib.cmsCloseProfile(rgb);
  }
  function transform(operation, deep) {
    const key = operation + deep;
    if (transforms.has(key)) return transforms.get(key);
    const rgbFormat = deep ? cms.TYPE_RGB_16 : cms.TYPE_RGB_8;
    const inkFormat = deep ? cms.TYPE_CMYK_16 : cms.TYPE_CMYK_8;
    const handle = operation === 'proof'
      ? lib.cmsCreateProofingTransform(rgb, rgbFormat, rgb, rgbFormat, ink, mode,
        paper ? cms.INTENT_ABSOLUTE_COLORIMETRIC : cms.INTENT_RELATIVE_COLORIMETRIC,
        cms.cmsFLAGS_SOFTPROOFING | (paper ? 0 : flags))
      : operation === 'toCMYK'
        ? lib.cmsCreateTransform(rgb, rgbFormat, ink, inkFormat, mode, flags)
        : lib.cmsCreateTransform(ink, inkFormat, rgb, rgbFormat, mode, flags);
    if (!handle) throw new Error(profileError);
    transforms.set(key, handle);
    return handle;
  }
  function apply(operation, input) {
    if (closed) throw new Error('Cấu hình in đã đóng.');
    const from = operation === 'toRGB' ? 4 : 3;
    const to = operation === 'toCMYK' ? 4 : 3;
    const out = output(input, from + 1, to + 1);
    const handle = transform(operation, input instanceof Uint16Array);
    const count = input.length / (from + 1);
    const batch = 65536;
    const channels = new input.constructor(Math.min(batch, count) * from);
    for (let start = 0; start < count; start += batch) {
      const n = Math.min(batch, count - start);
      for (let p = 0; p < n; p++) {
        const src = (start + p) * (from + 1);
        for (let c = 0; c < from; c++) channels[p * from + c] = input[src + c];
        out[(start + p) * (to + 1) + to] = input[src + from];
      }
      const result = lib.cmsDoTransform(handle, channels.subarray(0, n * from), n);
      for (let p = 0; p < n; p++) {
        const dst = (start + p) * (to + 1);
        for (let c = 0; c < to; c++) out[dst + c] = result[p * to + c];
      }
    }
    return out;
  }
  try {
    rgb = lib.cmsCreate_sRGBProfile();
    const ptr = lib._malloc(profileBytes.length);
    if (!ptr) throw new Error(profileError);
    try {
      lib.HEAPU8.set(profileBytes, ptr);
      ink = lib._cmsOpenProfileFromMem(ptr, profileBytes.length);
    } finally {
      lib._free(ptr);
    }
    if (!rgb || !ink || lib.cmsGetColorSpaceASCII(ink) !== 'CMYK') throw new Error(profileError);
    // A header can look right while the tables for one direction are missing.
    transform('toRGB', false);
    if (both) transform('toCMYK', false);
    return { approximate: false, toCMYK: data => apply('toCMYK', data), toRGB: data => apply('toRGB', data),
      proof: data => apply('proof', data), close };
  } catch {
    close();
    throw new Error(profileError);
  }
}
