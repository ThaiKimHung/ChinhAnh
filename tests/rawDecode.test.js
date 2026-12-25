import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { makeDng } from '../e2e/rawFixture.js';
import { decodeRaw, isRawFile, RAW_FILE_ACCEPT, rawErrorKind } from '../src/engine/rawDecode.js';

test('camera files are recognized with empty or camera-specific MIME types', () => {
  for (const ext of RAW_FILE_ACCEPT.split(',')) {
    assert.ok(isRawFile({ name: 'DSC_1621' + ext.toUpperCase(), type: '' }));
  }
  assert.ok(isRawFile({ name: 'photo', type: 'image/x-nikon-nef' }));
  assert.ok(isRawFile({ name: 'photo', type: 'image/x-adobe-dng' }));
  assert.equal(isRawFile({ name: 'IMG.DNG.jpg', type: 'image/jpeg' }), false);
  assert.equal(isRawFile({ name: 'raw' }), false);
});

test('empty and oversized RAW files are rejected before loading WebAssembly', async () => {
  await assert.rejects(decodeRaw({ size: 0 }), /trống/);
  await assert.rejects(decodeRaw({ size: 160 * 1024 * 1024 + 1 }), /160 MiB/);
});

// Read one IFD entry of the generated DNG back out of its bytes.
function dngTag(dng, wanted) {
  for (let i = 0; i < dng.readUInt16LE(8); i++) {
    const pos = 10 + i * 12;
    if (dng.readUInt16LE(pos) !== wanted) continue;
    const type = dng.readUInt16LE(pos + 2), count = dng.readUInt32LE(pos + 4);
    const size = type === 1 ? 1 : type === 3 ? 2 : 4;
    const at = count * size <= 4 ? pos + 8 : dng.readUInt32LE(pos + 8);
    return Array.from({ length: count }, (_, j) => dng.readUIntLE(at + j * size, size));
  }
}

test('the DNG fixture takes size, depth, pattern and orientation without changing its default bytes', () => {
  assert.equal(createHash('sha256').update(makeDng()).digest('hex'),
    'ca6005347d8ef3827a40c372e916a06ee565f2e0cf7515dd21fc0a09a7efee8a');
  for (const bits of [12, 14, 16]) {
    const dng = makeDng({ width: 40, height: 24, bits, pattern: 'BGGR', orientation: 6 });
    assert.deepEqual([256, 257, 258, 274, 278, 279, 33422, 50717].map(tag => dngTag(dng, tag)),
      [[40], [24], [16], [6], [24], [1920], [2, 1, 1, 0], [2 ** bits - 1]]);
    assert.equal(dng.length, 4096 + 1920);
    let max = 0;
    for (let i = 4096; i < dng.length; i += 2) max = Math.max(max, dng.readUInt16LE(i));
    assert.ok(max < 2 ** bits && max > 2 ** (bits - 1), bits + ' bits uses its own range: ' + max);
  }
});

// Run the real worker and the real LibRaw in node. Vite's `?url` imports have no
// node equivalent, and the module has to be handed its WebAssembly bytes.
const dist = new URL('../node_modules/libraw-wasm/dist/', import.meta.url).href;
const moduleSource = code => 'data:text/javascript,' + encodeURIComponent(code);
const libraw = moduleSource(`import { readFileSync } from 'node:fs';
  import init from '${dist}libraw.js';
  export default options => init({ ...options, printErr() {},
    wasmBinary: globalThis.brokenWasm ?? readFileSync(new URL('${dist}libraw.wasm')) });`);
registerHooks({
  resolve(specifier, context, next) {
    if (!specifier.endsWith('?url')) return next(specifier, context);
    const url = specifier.includes('.wasm') ? 'libraw.wasm' : libraw;
    return { url: moduleSource(`export default ${JSON.stringify(url)}`), shortCircuit: true };
  },
});

const workers = [];
let behave; // what the next fake worker does with its job
let runWorker;
async function withWorkers(t) {
  const names = ['Worker', 'OffscreenCanvas', 'self', 'crossOriginIsolated'];
  const previous = names.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  t.after(() => {
    for (const [name, value] of previous) {
      if (value) Object.defineProperty(globalThis, name, value);
      else delete globalThis[name];
    }
  });
  const define = (name, value) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  define('self', {});
  define('crossOriginIsolated', true);
  define('Worker', class {
    constructor() { this.terminated = false; workers.push(this); }
    postMessage(job) { behave(this, job); }
    terminate() { this.terminated = true; }
  });
  define('OffscreenCanvas', class {
    constructor(width, height) { this.width = width; this.pixels = new Uint8ClampedArray(width * height * 4); }
    getContext() {
      return {
        createImageData: (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
        putImageData: (strip, x, y) => this.pixels.set(strip.data.subarray(0, this.pixels.length - y * strip.width * 4), y * strip.width * 4),
      };
    }
    convertToBlob() { return Promise.resolve(new Blob([this.pixels])); }
  });
  if (!runWorker) { // the module is evaluated once; keep its handler
    await import('../src/engine/rawDecode.worker.js');
    runWorker = globalThis.self.onmessage;
  }
  const real = (worker, job) => {
    globalThis.self.postMessage = data => { if (!worker.terminated) worker.onmessage({ data }); };
    runWorker({ data: job });
  };
  behave = real;
  return real;
}

const rawFile = bytes => new File([bytes], 'Test.DNG');

test('decoding keeps LibRaw\'s samples and frees the file and RGB copies early', async t => {
  await withWorkers(t);
  const dng = makeDng({ width: 48, height: 300, pattern: 'GBRG' });
  const freed = [];
  const transfer = ArrayBuffer.prototype.transfer;
  t.after(() => { ArrayBuffer.prototype.transfer = transfer; });
  ArrayBuffer.prototype.transfer = function (length) {
    freed.push(this.byteLength);
    return transfer.call(this, length);
  };
  const { preview, highDepth } = await decodeRaw(rawFile(dng), { highDepth: true });
  assert.deepEqual(freed, [dng.length, 48 * 300 * 6]);

  const { default: init } = await import(libraw);
  const { LibRaw } = await init({});
  const decoder = new LibRaw();
  decoder.open(new Uint8Array(dng), { useCameraWb: true, outputColor: 1, outputBps: 16, gamm: [1 / 2.4, 12.92, 0, 0, 0, 0] });
  const { data, width, height } = decoder.imageData();
  const expected = new Uint16Array(width * height * 4);
  for (let i = 0; i < width * height; i++) expected.set([...data.subarray(i * 3, i * 3 + 3), 65535], i * 4);
  assert.deepEqual([highDepth.width, highDepth.height], [width, height]);
  assert.deepEqual(highDepth.data, expected);
  assert.deepEqual(new Uint8ClampedArray(await preview.arrayBuffer()), Uint8ClampedArray.from(expected, v => v / 257));
});

test('RAW brightness follows the sRGB curve', async t => {
  await withWorkers(t);
  const dng = makeDng();
  const { highDepth: { data } } = await decodeRaw(rawFile(dng), { highDepth: true });
  const { LibRaw } = await (await import(libraw)).default({});
  const decoder = new LibRaw();
  decoder.open(new Uint8Array(dng), { useCameraWb: true, outputColor: 1, outputBps: 16, noAutoBright: true, gamm: [1, 1, 0, 0, 0, 0] });
  const linear = decoder.imageData().data;
  // Undoing the curve has to leave the sensor's light times one factor, the automatic brightness.
  const factors = [];
  for (let i = 0; i < linear.length / 3; i += 7) {
    const value = data[i * 4 + 1] / 65535, light = linear[i * 3 + 1] / 65535;
    if (value > .02 && value < .98) factors.push((value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4) / light);
  }
  assert.ok(factors.length > 1000);
  assert.ok(Math.max(...factors) / Math.min(...factors) < 1.01, Math.min(...factors) + ' to ' + Math.max(...factors));
});

test('each kind of LibRaw failure says what happened, and the queue carries on', async t => {
  await withWorkers(t);
  const Memory = WebAssembly.Memory;
  t.after(() => { WebAssembly.Memory = Memory; });
  const good = async () => assert.ok((await decodeRaw(rawFile(makeDng()))).size);

  await assert.rejects(decodeRaw(rawFile(Buffer.alloc(5000, 7))), /chưa được hỗ trợ/);
  await good();
  await assert.rejects(decodeRaw(rawFile(makeDng().subarray(0, 6000))), /bị lỗi/);
  await good();
  await assert.rejects(decodeRaw(rawFile(makeDng({ width: 16400, height: 32 }))), /16\.384 px/);
  await good();
  // Stop the decoder's heap from growing past its initial 256 MiB.
  WebAssembly.Memory = class extends Memory {
    constructor(options) { super({ ...options, maximum: 4096 }); }
  };
  await assert.rejects(decodeRaw(rawFile(makeDng({ width: 6000, height: 5000 }))), /Không đủ bộ nhớ/);
  WebAssembly.Memory = Memory;
  await good();
  assert.equal(workers.filter(worker => !worker.terminated).length, 0);
});

test('an X-Trans region that fails stops the others and the photo is decoded whole', async t => {
  const real = await withWorkers(t);
  const names = ['navigator', 'matchMedia'].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  t.after(() => names.forEach(([name, value]) => value ? Object.defineProperty(globalThis, name, value) : delete globalThis[name]));
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { hardwareConcurrency: 8 } });
  Object.defineProperty(globalThis, 'matchMedia', { configurable: true, value: () => ({ matches: true }) });
  globalThis.self.location = { href: 'worker.js' };
  t.mock.method(console, 'warn', () => {});
  const pattern = 'GBGGRGRGRBGBGBGGRGGRGGBGBGBRGRGRGGBG';
  const file = rawFile(makeDng({ width: 5000, height: 600, pattern }));
  let prevented = false;
  for (const fail of [
    worker => worker.onmessage({ data: { failure: {} } }),
    worker => worker.onerror({ preventDefault() { prevented = true; } }),
  ]) {
    const before = workers.length;
    let parts = 0;
    behave = (worker, job) => {
      if (!job.part) return real(worker, job);
      if (job.part.halfSize) queueMicrotask(() => worker.onmessage({ data: { maximum: 65535 } }));
      else if (++parts === 2) queueMicrotask(() => fail(worker)); // the others never answer
    };
    const { highDepth } = await decodeRaw(file, { highDepth: true });
    assert.deepEqual([highDepth.width, highDepth.height], [5000, 600]);
    assert.ok(parts > 2);
    assert.equal(workers.length - before, parts + 2);
    assert.equal(workers.filter(worker => !worker.terminated).length, 0);
  }
  assert.ok(prevented, 'an error left alone would reach the page, which gives up on the photo');
  assert.equal(console.warn.mock.callCount(), 2);
});

test('a worker that dies, stays silent or cannot start is terminated and does not block the next file', async t => {
  const real = await withWorkers(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const fail = async (action, message) => {
    behave = action;
    const before = workers.length;
    const decoding = assert.rejects(decodeRaw(rawFile(makeDng())), message);
    await new Promise(setImmediate);
    if (action.silent) t.mock.timers.tick(120000);
    await decoding;
    assert.ok(workers.length === before + 1 && workers.at(-1).terminated);
    behave = real;
    assert.ok((await decodeRaw(rawFile(makeDng()))).size);
  };
  await fail(worker => queueMicrotask(() => worker.onerror({})), /Không tải được bộ đọc RAW/);
  await fail(worker => queueMicrotask(() => {
    worker.onmessage({ data: { stage: 'decode' } });
    worker.onerror({});
  }), /Không đủ bộ nhớ/);
  await fail(() => { throw new DOMException('could not be cloned', 'DataCloneError'); }, /Không tải được bộ đọc RAW/);
  await fail(Object.assign(() => {}, { silent: true }), /quá lâu/);

  const Fake = globalThis.Worker;
  globalThis.Worker = class { constructor() { throw new Error('blocked'); } };
  await assert.rejects(decodeRaw(rawFile(makeDng())), /Không tải được bộ đọc RAW/);
  globalThis.Worker = Fake;
  assert.ok((await decodeRaw(rawFile(makeDng()))).size);
});

test('rawLayer marks the Camera Raw entry that opening a RAW adds', async t => {
  await withWorkers(t);
  const previous = globalThis.FileReader;
  t.after(() => { globalThis.FileReader = previous; });
  globalThis.FileReader = class {
    readAsDataURL() { this.result = 'data:image/png;base64,'; queueMicrotask(() => this.onload()); }
  };
  const { rawLayer } = await import('../src/engine/rawDocument.js');
  const layer = await rawLayer(rawFile(makeDng()));
  assert.deepEqual(layer.smartFilters.list.map(item => [item.type, item.fromRaw]), [['camera raw', true]]);
});

test('a reader that cannot load and a file that cannot be read say so', async t => {
  await withWorkers(t);
  t.after(() => { delete globalThis.brokenWasm; });
  // What a 404 page looks like to the real LibRaw module.
  globalThis.brokenWasm = new TextEncoder().encode('<!doctype html>404');
  await assert.rejects(decodeRaw(rawFile(makeDng())), /Không tải được bộ đọc RAW/);
  delete globalThis.brokenWasm;
  const gone = rawFile(makeDng());
  gone.arrayBuffer = () => Promise.reject(new DOMException('The requested file could not be read', 'NotReadableError'));
  await assert.rejects(decodeRaw(gone), /Không đọc được tệp RAW.*chọn lại/);
});

test('failures are sorted into what the user can do about them', () => {
  const runtime = code => ({ stage: 'decode', type: 'St13runtime_error', message: `LibRaw: unpack() failed with code ${code}` });
  const thrown = code => ({ stage: 'decode', type: '17LibRaw_exceptions', code, message: '' });
  const cases = [
    ['unsupported', runtime(-2), runtime(-100009), thrown(4), { stage: 'decode' },
      { stage: 'decode', name: 'RuntimeError', message: 'memory access out of bounds' }],
    ['memory', runtime(-100007), thrown(1), { stage: 'decode', type: 'St9bad_alloc' },
      { stage: 'decode', name: 'RuntimeError', message: 'Aborted(). Build with -sASSERTIONS for more info.' },
      { stage: 'load', name: 'RangeError', message: 'WebAssembly.Memory(): could not allocate memory' },
      { stage: 'render', name: 'InvalidStateError' }],
    ['size', runtime(-100012), thrown(10)],
    // Captured from libraw-wasm: a 404 page, a truncated file, a dropped connection.
    ['load', { stage: 'load', name: 'TypeError', message: 'Failed to fetch dynamically imported module' },
      { stage: 'load', name: 'RuntimeError', message: 'Aborted(CompileError: WebAssembly.instantiate(): expected magic word 00 61 73 6d, found 3c 21 64 6f @+0). Build with -sASSERTIONS for more info.' },
      { stage: 'load', name: 'RuntimeError', message: 'Aborted(CompileError: WebAssembly.instantiate(): section (code 1, "Type") extends past end of the module (length 4, remaining bytes 0) @+8). Build with -sASSERTIONS for more info.' },
      { stage: 'load', name: 'RuntimeError', message: 'Aborted(both async and sync fetching of the wasm failed). Build with -sASSERTIONS for more info.' },
      { stage: 'load', name: 'RuntimeError', message: "Aborted(NetworkError: Failed to execute 'send' on 'XMLHttpRequest': Failed to load 'http://localhost/assets/libraw.wasm'.). Build with -sASSERTIONS for more info." }],
    ['memory', { stage: 'load', name: 'RuntimeError', message: 'Aborted(RangeError: WebAssembly.instantiate(): Out of memory: Cannot allocate Wasm memory for new instance). Build with -sASSERTIONS for more info.' }],
    ['read', { stage: 'decode', name: 'NotReadableError', message: 'The requested file could not be read' },
      { stage: 'decode', name: 'NotFoundError', message: 'A requested file or directory could not be found' }],
  ];
  for (const [kind, ...failures] of cases) {
    for (const failure of failures) assert.equal(rawErrorKind(failure), kind, JSON.stringify(failure));
  }
});
