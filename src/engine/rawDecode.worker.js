// Emit the original Emscripten module and WASM as local assets. The module
// also starts its own pthreads, which must resolve the same JavaScript URL.
import moduleUrl from 'libraw-wasm/dist/libraw.js?url';
import wasmUrl from 'libraw-wasm/dist/libraw.wasm?url';
import { decodeInRegions, SRGB_GAMMA } from './rawRegions.js';

const valid = (w, h) => w > 0 && h > 0 && Math.max(w, h) <= 16384 && w * h <= 64_000_000;
const tooLarge = { message: 'failed with code -100012' }; // LibRaw's own "too big"

// LibRaw's C++ exceptions reach JavaScript as a bare heap pointer. Emscripten
// keeps the type_info pointer 20 bytes before the object.
function describe(error, memory) {
  if (error?.excPtr === undefined) return { name: error?.name, message: String(error?.message ?? error) };
  const words = new Uint32Array(memory.buffer), bytes = new Uint8Array(memory.buffer);
  const text = start => String.fromCharCode(...bytes.subarray(start, bytes.indexOf(0, start)).subarray(0, 200));
  const object = error.excPtr >>> 0;
  const type = text(words[(words[(object - 20) >>> 2] + 4) >>> 2]);
  // std::runtime_error keeps its message pointer after the vtable.
  return { type, code: words[object >>> 2], message: type.includes('runtime_error') ? text(words[(object + 4) >>> 2]) : '' };
}

/** The photo decoded in regions, each in its own thread, or null when it has to be decoded whole. */
async function decodeOnThreads(file, decoder, count) {
  if (count < 2) return null;
  const workers = [];
  const decodePart = part => new Promise((resolve, reject) => {
    const worker = new Worker(self.location.href, { type: 'module' });
    workers.push(worker);
    const settle = (done, value) => { worker.terminate(); done(value); };
    const fail = event => {
      event.preventDefault(); // or the page hears of it too, and gives up on the photo
      settle(reject, new Error('a region stopped'));
    };
    worker.onerror = worker.onmessageerror = fail;
    worker.onmessage = ({ data }) => {
      if (data.failure) settle(reject, new Error(JSON.stringify(data.failure)));
      else if (!data.stage) settle(resolve, data);
    };
    worker.postMessage({ file, part });
  });
  try {
    return await decodeInRegions(decoder.metadata(true), count, decodePart);
  } catch (error) {
    // Most likely memory. One thread needs less of it, once the other regions have let go.
    for (const worker of workers) worker.terminate();
    console.warn('RAW regions failed, decoding the photo whole:', error);
    return null;
  }
}

self.onmessage = async ({ data: { file, highDepth, regions = 1, part } }) => {
  let stage = 'load';
  let memory;
  try {
    const { default: init } = await import(/* @vite-ignore */ moduleUrl);
    // The module's own default sizes; owning the memory lets describe() read it.
    memory = new WebAssembly.Memory({ initial: 4096, maximum: 32768, shared: true });
    const { LibRaw } = await init({ locateFile: () => wasmUrl, mainScriptUrlOrBlob: moduleUrl, wasmMemory: memory });
    stage = 'decode';
    self.postMessage({ stage });
    const decoder = new LibRaw();
    const input = new Uint8Array(await file.arrayBuffer());
    // Request sRGB primaries and transfer curve explicitly. LibRaw's default
    // gamma is closer to BT.709 even when outputColor selects sRGB.
    decoder.open(input, { useCameraWb: true, outputColor: 1, outputBps: 16, gamm: SRGB_GAMMA, ...part });
    input.buffer.transfer?.(0); // LibRaw has its own copy: free this one before demosaicing
    if (part) {
      const { data } = decoder.imageData();
      return self.postMessage({ data, maximum: decoder.metadata(true).color_data.maximum }, [data.buffer]);
    }
    const meta = decoder.metadata(false);
    if (!valid(meta.width, meta.height)) return self.postMessage({ failure: tooLarge });
    const { data, width, height, colors, bits } = await decodeOnThreads(file, decoder, regions) ?? decoder.imageData();
    if (!valid(width, height)) return self.postMessage({ failure: tooLarge });
    if (bits !== 16 || !(data instanceof Uint16Array) || ![1, 3].includes(colors) || data.length !== width * height * colors) {
      return self.postMessage({ failure: { stage } });
    }
    stage = 'render';
    self.postMessage({ stage });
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
    data.buffer.transfer?.(0); // not needed while the PNG is encoded
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    canvas.width = canvas.height = 0;
    if (rgba) self.postMessage({ blob, highDepth: { data: rgba, width, height, colorSpace: 'srgb' } }, [rgba.buffer]);
    else self.postMessage({ blob });
  } catch (error) {
    self.postMessage({ failure: { stage, ...describe(error, memory) } });
  }
};
