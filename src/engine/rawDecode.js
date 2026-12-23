const formats = 'dng nef nrw cr2 cr3 arw raf rw2 orf pef srw raw rwl 3fr iiq kdc dcr mrw erf sr2 srf'.split(' ');
export const RAW_FILE_ACCEPT = formats.map(format => '.' + format).join(',');

export function isRawFile(file) {
  const name = (file?.name || '').toLowerCase();
  return (name.includes('.') && formats.includes(name.split('.').at(-1))) ||
    /^image\/(?:x-)?(?:adobe-dng|canon-cr[23]|nikon-n(?:ef|rw)|sony-arw|fuji-raf|panasonic-rw2|olympus-orf|pentax-pef|samsung-srw|dng)$/i.test(file?.type || '');
}

function runDecoder(file, highDepth) {
  if (!globalThis.crossOriginIsolated || typeof WebAssembly !== 'object') {
    throw new Error('Mở RAW cần trang web có chế độ cách ly. Hãy tải lại trang trên HTTPS hoặc localhost.');
  }
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./rawDecode.worker.js', import.meta.url), { type: 'module' });
    const finish = (blob, error, pixels) => {
      clearTimeout(timeout);
      worker.terminate();
      if (error) reject(new Error(error));
      else {
        const preview = new File([blob], (file.name || 'RAW').replace(/\.[^.]+$/, '') + '.png', {
          type: 'image/png', lastModified: file.lastModified,
        });
        resolve(highDepth ? { preview, highDepth: pixels } : preview);
      }
    };
    const timeout = setTimeout(() => finish(null, 'Giải mã RAW quá lâu. Hãy thử ảnh nhỏ hơn.'), 120000);
    worker.onerror = () => finish(null, 'Không thể khởi động trình đọc RAW. Hãy tải lại trang.');
    worker.onmessage = ({ data }) => finish(data.blob, data.error, data.highDepth);
    worker.postMessage({ file, highDepth });
  });
}

// Decode one sensor at a time even when the album imports a whole batch.
let queue = Promise.resolve();
export async function decodeRaw(file, { highDepth = false } = {}) {
  if (!file.size) throw new Error('Tệp RAW trống.');
  if (file.size > 160 * 1024 * 1024) throw new Error('Tệp RAW vượt quá 160 MB.');
  const result = queue.then(() => runDecoder(file, highDepth));
  queue = result.then(() => {}, () => {});
  return result;
}
