// Emit the original Emscripten module and WASM as local assets. The module
// also starts its own pthreads, which must resolve the same JavaScript URL.
import moduleUrl from 'libraw-wasm/dist/libraw.js?url';
import wasmUrl from 'libraw-wasm/dist/libraw.wasm?url';

const valid = (w, h) => w > 0 && h > 0 && Math.max(w, h) <= 16384 && w * h <= 64_000_000;
const tooLarge = 'Ảnh RAW vượt giới hạn 64 triệu điểm ảnh hoặc 16.384 px mỗi cạnh.';

self.onmessage = async ({ data: { file, highDepth } }) => {
  let error = 'Không tải được bộ đọc RAW. Hãy kiểm tra kết nối rồi tải lại trang.';
  try {
    const { default: init } = await import(/* @vite-ignore */ moduleUrl);
    const { LibRaw } = await init({ locateFile: () => wasmUrl, mainScriptUrlOrBlob: moduleUrl });
    error = 'Tệp RAW bị lỗi hoặc máy ảnh chưa được hỗ trợ. Hãy thử bản DNG không nén.';
    const decoder = new LibRaw();
    // Request sRGB primaries and transfer curve explicitly. LibRaw's default
    // gamma is closer to BT.709 even when outputColor selects sRGB.
    decoder.open(new Uint8Array(await file.arrayBuffer()), {
      useCameraWb: true, outputColor: 1, outputBps: 16, gamm: [1 / 2.4, 12.92],
    });
    const meta = decoder.metadata(false);
    if (!valid(meta.width, meta.height)) return self.postMessage({ error: tooLarge });
    const { data, width, height, colors, bits } = decoder.imageData();
    if (!valid(width, height)) return self.postMessage({ error: tooLarge });
    if (bits !== 16 || !(data instanceof Uint16Array) || ![1, 3].includes(colors) || data.length !== width * height * colors) {
      return self.postMessage({ error });
    }
    error = 'Không đủ bộ nhớ để mở ảnh RAW. Hãy thử tệp nhỏ hơn.';
    const rgba = highDepth ? new Uint16Array(width * height * 4) : null;
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    const rows = Math.min(256, height);
    const strip = ctx.createImageData(width, rows);
    for (let y = 0; y < height; y += rows) {
      const count = width * Math.min(rows, height - y);
      for (let i = 0, j = width * y * colors; i < count * 4; i += 4, j += colors) {
        const r = data[j], g = colors === 1 ? r : data[j + 1], b = colors === 1 ? r : data[j + 2];
        if (rgba) {
          const p = y * width * 4 + i;
          rgba[p] = r;
          rgba[p + 1] = g;
          rgba[p + 2] = b;
          rgba[p + 3] = 65535;
        }
        strip.data[i] = r / 257;
        strip.data[i + 1] = g / 257;
        strip.data[i + 2] = b / 257;
        strip.data[i + 3] = 255;
      }
      ctx.putImageData(strip, 0, y);
    }
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    if (rgba) self.postMessage({ blob, highDepth: { data: rgba, width, height, colorSpace: 'srgb' } }, [rgba.buffer]);
    else self.postMessage({ blob });
  } catch {
    self.postMessage({ error });
  }
};
