const formats = 'dng nef nrw cr2 cr3 arw raf rw2 orf pef srw raw rwl 3fr iiq kdc dcr mrw erf sr2 srf'.split(' ');
export const RAW_FILE_ACCEPT = formats.map(format => '.' + format).join(',');

export function isRawFile(file) {
  const name = (file?.name || '').toLowerCase();
  return (name.includes('.') && formats.includes(name.split('.').at(-1))) ||
    /^image\/(?:x-)?(?:adobe-dng|canon-cr[23]|nikon-n(?:ef|rw)|sony-arw|fuji-raf|panasonic-rw2|olympus-orf|pentax-pef|samsung-srw|dng)$/i.test(file?.type || '');
}

export const rawErrors = {
  unsupported: 'Tệp RAW bị lỗi hoặc máy ảnh chưa được hỗ trợ. Hãy thử bản DNG không nén.',
  memory: 'Không đủ bộ nhớ để mở ảnh RAW. Hãy đóng bớt thẻ và ứng dụng khác, hoặc thử ảnh nhỏ hơn.',
  size: 'Ảnh RAW vượt giới hạn 64 triệu điểm ảnh hoặc 16.384 px mỗi cạnh. Hãy thử ảnh nhỏ hơn.',
  load: 'Không tải được bộ đọc RAW. Hãy kiểm tra kết nối rồi tải lại trang.',
  timeout: 'Giải mã RAW quá lâu. Hãy thử ảnh nhỏ hơn.',
  read: 'Không đọc được tệp RAW. Hãy chọn lại tệp.',
};

/**
 * Which of `rawErrors` a decoder failure is. `stage` is how far the worker got
 * ('load', 'decode' or 'render'); `type` and `code` describe a C++ exception.
 */
export function rawErrorKind({ stage, type = '', code, name, message = '' }) {
  // LibRaw reports error codes (-100007 memory, -100012 too big) or throws an enum (1 allocation, 10 too big).
  const thrown = type.includes('LibRaw_exceptions') ? code : undefined;
  const failed = Number(/failed with code (-?\d+)/.exec(message)?.[1]);
  if (name === 'NotReadableError' || name === 'NotFoundError') return 'read';
  // Emscripten wraps a failed download or compile in "Aborted(...)", like its out-of-memory abort.
  if (stage === 'load' && /CompileError|LinkError|NetworkError|fetching of the wasm failed/.test(message) &&
      !/out of memory/i.test(message)) return 'load';
  if (failed === -100012 || thrown === 10) return 'size';
  if (failed === -100007 || thrown === 1 || name === 'RangeError' || type.includes('bad_alloc') ||
      /out of memory|enlarge memory|allocation|\bOOM\b|^Aborted/i.test(message)) return 'memory';
  if (stage === 'load') return 'load';
  return stage === 'render' ? 'memory' : 'unsupported';
}

/**
 * How many regions of an X-Trans photo to decode at once. Each one holds its own
 * copy of the sensor data, so phones and computers short of memory decode it whole.
 * Safari and Firefox do not report `deviceMemory`, which counts as plenty.
 */
export function regionCount({ deviceMemory = 8, cores = 1, finePointer }) {
  return finePointer && deviceMemory >= 8 ? Math.max(1, Math.min(6, cores - 2)) : 1;
}

function runDecoder(file, highDepth) {
  if (!globalThis.crossOriginIsolated || typeof WebAssembly !== 'object') {
    throw new Error('Mở RAW cần trang web có chế độ cách ly. Hãy tải lại trang trên HTTPS hoặc localhost.');
  }
  return new Promise((resolve, reject) => {
    let worker;
    try {
      worker = new Worker(new URL('./rawDecode.worker.js', import.meta.url), { type: 'module' });
    } catch {
      return reject(new Error(rawErrors.load));
    }
    let stage = 'load';
    const finish = (result, kind) => {
      clearTimeout(timeout);
      worker.terminate();
      if (kind) reject(new Error(rawErrors[kind]));
      else {
        const preview = new File([result.blob], (file.name || 'RAW').replace(/\.[^.]+$/, '') + '.png', {
          type: 'image/png', lastModified: file.lastModified,
        });
        resolve(highDepth ? { preview, highDepth: result.highDepth } : preview);
      }
    };
    const timeout = setTimeout(() => finish(null, 'timeout'), 120000);
    // A worker that dies after the reader has loaded has almost always run out of memory.
    worker.onerror = () => finish(null, stage === 'load' ? 'load' : 'memory');
    worker.onmessageerror = () => finish(null, 'memory');
    worker.onmessage = ({ data }) => {
      if (data.stage) stage = data.stage;
      else if (data.failure) finish(null, rawErrorKind(data.failure));
      else finish(data);
    };
    try {
      worker.postMessage({ file, highDepth, regions: regionCount({
        deviceMemory: navigator.deviceMemory, cores: navigator.hardwareConcurrency,
        finePointer: !!globalThis.matchMedia?.('(pointer: fine)').matches,
      }) });
    } catch (error) {
      finish(null, rawErrorKind({ stage, name: error.name, message: error.message }));
    }
  });
}

// Decode one sensor at a time even when the album imports a whole batch.
let queue = Promise.resolve();
export async function decodeRaw(file, { highDepth = false } = {}) {
  if (!file.size) throw new Error('Tệp RAW trống.');
  if (file.size > 160 * 1024 * 1024) throw new Error('Tệp RAW vượt quá 160 MiB. Hãy thử bản RAW nhỏ hơn.');
  const result = queue.then(() => runDecoder(file, highDepth));
  queue = result.then(() => {}, () => {});
  return result;
}
