import assert from 'node:assert/strict';
import test from 'node:test';
import { applyCutoutMatte } from '../src/engine/cutout.js';
import {
  buildOriginalSource,
  buildOriginalSourceAsync,
  originalExportSize,
  DEFAULT_EXPORT_QUALITY,
  EXPORT_QUALITY_PRESETS,
  createZip,
  encodeCanvas,
  enlargedSize,
  isSupportedCanvasSize,
  getTransformedSize,
  legacyReplaceMask,
  sanitizeExportName,
  transformImageCanvas,
  uniqueExportName,
} from '../src/engine/exportImage.js';

test('original dimensions apply the same edit geometry at source size', () => {
  const operations = [
    { type: 'rotate', degrees: 90 },
    { type: 'flip', direction: 'h' },
    { type: 'crop', rect: { x: 10, y: 10, w: 50, h: 75 } },
    { type: 'straighten', angle: 30 },
  ];
  assert.deepEqual(getTransformedSize({ width: 4000, height: 3000 }, operations), {
    width: 803,
    height: 1607,
  });
  assert.deepEqual(getTransformedSize({ width: 1600, height: 1200 }, operations), {
    width: 321,
    height: 643,
  });
});

test('a crop ending at the right and bottom edges stays inside a small source', (t) => {
  const source = { width: 20, height: 20 };
  const crop = { type: 'crop', rect: { x: 85, y: 85, w: 15, h: 15 } };
  const previousDocument = globalThis.document;
  let drawArgs;
  globalThis.document = {
    createElement: () => ({
      getContext: () => ({ drawImage: (...args) => { drawArgs = args; }, resetTransform() {} }),
    }),
  };
  t.after(() => { globalThis.document = previousDocument; });

  assert.deepEqual(getTransformedSize(source, [crop]), { width: 3, height: 3 });
  const result = transformImageCanvas(source, crop);
  assert.equal(result.width, 3);
  assert.equal(result.height, 3);
  assert.deepEqual(drawArgs, [source, 17, 17, 3, 3, 0, 0, 3, 3]);
});

test('straightening a small source reports the in-bounds canvas dimensions', (t) => {
  const source = { width: 12, height: 12 };
  const operation = { type: 'straighten', angle: 10 };
  const previousDocument = globalThis.document;
  globalThis.document = {
    createElement: () => ({ getContext: () => ({ translate() {}, rotate() {}, drawImage() {}, resetTransform() {} }) }),
  };
  t.after(() => { globalThis.document = previousDocument; });

  assert.deepEqual(getTransformedSize(source, [operation]), { width: 10, height: 10 });
  const result = transformImageCanvas(source, operation);
  assert.deepEqual([result.width, result.height], [10, 10]);
});

test('a photo beyond a limit is exported as large as the limit allows, not refused', () => {
  const small = { width: 4000, height: 3000 };
  assert.equal(originalExportSize(small, []).source, small);
  // 26 MP camera file, a PSD page of at most 20 MP.
  const { source, size } = originalExportSize({ width: 6246, height: 4170 }, [], 20_000_000);
  assert.deepEqual(size, source);
  assert.ok(size.width * size.height <= 20_000_000 && size.width * size.height > 19_900_000, `${size.width} × ${size.height}`);
  assert.ok(Math.abs(size.width / size.height - 6246 / 4170) < .001);
  // The whole photo has to fit on a canvas, also when most of it is cut away.
  const half = [{ type: 'crop', rect: { x: 0, y: 0, w: 50, h: 50 } }, { type: 'rotate', degrees: 90 }];
  const cropped = originalExportSize({ width: 8000, height: 6000 }, half);
  assert.ok(cropped.source.width * cropped.source.height <= 32_000_000 && cropped.source.width * cropped.source.height > 31_900_000);
  assert.deepEqual(cropped.size, getTransformedSize(cropped.source, half));
  // Only the crop has to fit the page of the PSD.
  const page = { width: 6246, height: 4170 };
  assert.equal(originalExportSize(page, half, 20_000_000).source, page);
  const long = originalExportSize({ width: 20000, height: 10 }, []);
  assert.ok(long.size.width <= 16384 && long.size.width > 16300 && long.size.height > 0);
});

test('original rendering preserves fine detail while resampling brush changes and the cutout mask', (t) => {
  const imageData = (reds, alpha = 255) => ({
    width: reds.length,
    height: 1,
    data: new Uint8ClampedArray(reds.flatMap((red) => [red, 0, 0, alpha])),
  });
  const source = imageData([25, 75, 20, 80]);
  const makeCanvas = () => ({
    getContext: () => ({
      drawImage() {},
      getImageData: () => imageData([25, 75, 20, 80]),
    }),
  });
  const formerDocument = globalThis.document;
  globalThis.document = { createElement: makeCanvas };
  t.after(() => { globalThis.document = formerDocument; });

  const result = buildOriginalSource(source, {
    geometry: [],
    origData: imageData([50, 50]),
    workData: imageData([50, 54]),
    cutoutAlpha: new Uint8ClampedArray([0, 255]),
  });

  // Small retouching changes are added on top of the full-resolution pixels.
  assert.deepEqual(Array.from(result.workData.data).filter((_, i) => i % 4 === 0), [25, 76, 23, 84]);
  assert.deepEqual(Array.from(result.cutoutAlpha), [0, 64, 191, 255]);
  assert.equal(result.workData.width, 4);
  assert.equal(result.workData.height, 1);
});

test('original source without a pixel worker is made on the page, and too big a photo is read smaller', async (t) => {
  const pixels = (reds) => ({ width: reds.length, height: 1, data: new Uint8ClampedArray(reds.flatMap((red) => [red, 0, 0, 255])) });
  const source = pixels([25, 75, 20, 80]);
  const formerDocument = globalThis.document;
  globalThis.document = { createElement: () => ({ getContext: () => ({ drawImage() {}, getImageData: () => pixels([25, 75, 20, 80]) }) }) };
  t.after(() => { globalThis.document = formerDocument; });
  const session = { geometry: [], origData: pixels([50, 50]), workData: pixels([50, 54]) };

  const result = await buildOriginalSourceAsync(source, session);
  assert.deepEqual(result, buildOriginalSource(source, session));
  assert.equal(result.origCanvas, undefined);
  assert.equal(result.workData.width, 4);

  const sizes = [];
  globalThis.document = { createElement: () => ({ getContext: () => ({
    drawImage: (...args) => sizes.push(args.slice(3)), getImageData: () => pixels([25, 75, 20, 80]) }) }) };
  await buildOriginalSourceAsync({ naturalWidth: 8, naturalHeight: 4 }, session, 8);
  assert.deepEqual(sizes, [[4, 2]]);
});

test('original rendering does not bring back sharp detail of an object removed in the edit', (t) => {
  const W = 16;
  const row = Array.from({ length: W }, (_, x) => (x === 8 ? 30 : 150));
  const source = { width: W, height: 1, data: new Uint8ClampedArray(row.flatMap((v) => [v, v, v, 255])) };
  const previousDocument = globalThis.document;
  globalThis.document = {
    createElement: () => ({ getContext: () => ({ drawImage() {}, getImageData: () => source }) }),
  };
  t.after(() => { globalThis.document = previousDocument; });
  const small = (values) => ({ width: values.length, height: 1, data: new Uint8ClampedArray(values.flatMap((v) => [v, v, v, 255])) });

  const { workData } = buildOriginalSource(source, {
    origData: small([150, 150, 120, 150]), // the wire averaged into one working pixel
    workData: small([150, 150, 150, 150]), // removed in the edit
  });

  const reds = Array.from(workData.data).filter((_, i) => i % 4 === 0);
  assert.ok(Math.abs(reds[8] - 150) <= 6, `wire pixel came back as ${reds[8]}`);
  assert.ok(reds.every((v) => v >= 140), `ghost halo ${reds}`);
  assert.equal(reds[0], 150, 'untouched pixels keep their full-resolution value');
});

test('original rendering resamples alpha corrections without reviving hidden colors', (t) => {
  const imageData = (pixels) => ({ width: pixels.length / 4, height: 1, data: new Uint8ClampedArray(pixels) });
  const source = imageData([255, 0, 0, 0, 240, 0, 0, 255]);
  const previousDocument = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      getContext: () => ({ drawImage() {}, getImageData: () => source }),
    }),
  };
  t.after(() => { globalThis.document = previousDocument; });

  const { workData } = buildOriginalSource(source, {
    origData: imageData([240, 0, 0, 128]),
    workData: imageData([240, 0, 0, 64]),
  });

  assert.deepEqual(Array.from(workData.data), [0, 0, 0, 0, 240, 0, 0, 191]);
});

test('original rendering leaves erased fine alpha detail invisible and preserves unedited alpha', (t) => {
  const imageData = (alphas) => ({
    width: alphas.length,
    height: 1,
    data: new Uint8ClampedArray(alphas.flatMap((alpha) => [211, 30, 12, alpha])),
  });
  const source = imageData([255, 0, 255, 0, 255, 0, 255, 0]);
  const previousDocument = globalThis.document;
  globalThis.document = {
    createElement: () => ({ getContext: () => ({ drawImage() {}, getImageData: () => source }) }),
  };
  t.after(() => { globalThis.document = previousDocument; });

  const { workData } = buildOriginalSource(source, {
    origData: imageData([128, 128, 128, 128]),
    workData: imageData([128, 128, 0, 0]),
  });

  assert.deepEqual(Array.from(workData.data.subarray(0, 12)).filter((_, i) => i % 4 === 3), [255, 0, 255]);
  assert.deepEqual(Array.from(workData.data.subarray(20)), Array(12).fill(0));
});

test('export names normalize Vietnamese text, avoid paths and deduplicate case-insensitively', () => {
  const used = new Set();
  assert.equal(sanitizeExportName('  Ảnh/gốc:1?  '), 'Ảnh-gốc-1-');
  assert.equal(sanitizeExportName('...'), 'LenMau-Export');
  assert.equal(sanitizeExportName('NUL'), 'NUL-');
  assert.equal(uniqueExportName('Chân dung', 'image/jpeg', used), 'Chân dung.jpg');
  assert.equal(uniqueExportName('chân dung', 'image/jpeg', used), 'chân dung-2.jpg');
});

test('ZIP records Vietnamese filenames, UTF-8 flags, file bytes and valid offsets', async () => {
  const zip = await createZip([
    { name: 'Ảnh thử.txt', blob: new Blob(['123456789']) },
    { name: 'Ảnh 2.txt', blob: new Blob(['abc']) },
  ]);
  const buf = await zip.arrayBuffer();
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  const decoder = new TextDecoder();
  const end = bytes.length - 22;
  const central = view.getUint32(end + 16, true);
  const nameLength = view.getUint16(26, true);

  assert.equal(zip.type, 'application/zip');
  assert.equal(view.getUint32(0, true), 0x04034b50);
  assert.equal(view.getUint16(6, true), 0x0800);
  assert.equal(view.getUint32(14, true), 0xcbf43926);
  assert.equal(view.getUint32(18, true), 9);
  assert.equal(decoder.decode(bytes.slice(30, 30 + nameLength)), 'Ảnh thử.txt');
  assert.equal(decoder.decode(bytes.slice(30 + nameLength, 39 + nameLength)), '123456789');
  assert.equal(view.getUint32(39 + nameLength, true), 0x04034b50);
  assert.equal(view.getUint32(central, true), 0x02014b50);
  assert.equal(view.getUint32(central + 46 + nameLength + 42, true), 39 + nameLength);
  assert.equal(view.getUint32(end, true), 0x06054b50);
  assert.equal(view.getUint16(end + 10, true), 2);
});

test('ZIP accepts only leaf filenames', async () => {
  await assert.rejects(createZip([{ name: '../Ảnh.png', blob: new Blob(['abc']) }]), /tên tệp không hợp lệ/);
});

test('invalid or unsupported canvas encodes report a failure', async () => {
  const canvas = { width: 80, height: 40, toBlob: (cb) => cb(new Blob([], { type: 'image/png' })) };
  await assert.rejects(encodeCanvas(canvas, 'image/webp', 0.9), /định dạng/);
  await assert.rejects(encodeCanvas({ ...canvas, width: 20000 }, 'image/png', 0.9), /quá lớn/);
});

test('a picture is enlarged as asked, or as far as a canvas can hold it', () => {
  assert.deepEqual(enlargedSize({ width: 3001, height: 2000 }, 2), { width: 6002, height: 4000 });
  assert.deepEqual(enlargedSize({ width: 3001, height: 1999 }, 0.5), { width: 1501, height: 1000 });
  assert.deepEqual(enlargedSize({ width: 6531, height: 4899 }, 1), { width: 6531, height: 4899 });
  for (const size of [{ width: 6531, height: 4899 }, { width: 8000, height: 4000 }, { width: 5000, height: 4000 }, { width: 10000, height: 300 }, { width: 16384, height: 1 }]) {
    const large = enlargedSize(size, 2);
    assert.ok(isSupportedCanvasSize(large), JSON.stringify(large));
    assert.ok(large.width >= size.width && large.height >= size.height);
    assert.ok(Math.abs(large.width / size.width - Math.min(2, Math.sqrt(32e6 / size.width / size.height), 16384 / size.width)) < 0.001);
  }
  // A WebP is at most 16383 pixels wide or high; browsers cut off the rest.
  assert.deepEqual(enlargedSize({ width: 9000, height: 1000 }, 2, 'image/webp'), { width: 16383, height: 1820 });
  assert.equal(enlargedSize({ width: 16384, height: 1000 }, 1, 'image/webp').width, 16383);
});

test('quality choices include the sharpest one as default and stay inside the slider range', () => {
  const values = EXPORT_QUALITY_PRESETS.map(({ value }) => value);
  assert.deepEqual(values, [...values].sort((a, b) => a - b));
  assert.ok(values.every((value) => value >= 40 && value <= 100));
  assert.ok(values.includes(DEFAULT_EXPORT_QUALITY));
  assert.equal(DEFAULT_EXPORT_QUALITY, 100);
  assert.equal(Math.max(...values), 100);
});

test('encoding passes the quality on, never resamples at 100% and downscales with high smoothing', async (t) => {
  const previousDocument = globalThis.document;
  const created = [];
  const encodes = [];
  globalThis.document = {
    createElement: () => {
      const canvas = {
        width: 0,
        height: 0,
        draws: [],
        smoothing: null,
        getContext: () => ({
          fillRect() {},
          drawImage: (_source, ...args) => canvas.draws.push(args),
          set imageSmoothingQuality(value) { canvas.smoothing = value; },
        }),
        toBlob: (callback, type, quality) => {
          encodes.push({ canvas, type, quality });
          callback(new Blob(['x'], { type }));
        },
      };
      created.push(canvas);
      return canvas;
    },
  };
  t.after(() => {
    globalThis.document = previousDocument;
  });
  const source = {
    width: 400,
    height: 300,
    toBlob: (callback, type, quality) => {
      encodes.push({ canvas: source, type, quality });
      callback(new Blob(['x'], { type }));
    },
  };

  // PNG and WebP at full size encode the render itself, with no copy.
  await encodeCanvas(source, 'image/png', 1, 1);
  await encodeCanvas(source, 'image/webp', 0.95, 1);
  assert.equal(created.length, 0);
  assert.deepEqual(encodes.map(({ canvas, quality }) => [canvas === source, quality]), [[true, 1], [true, 0.95]]);

  // JPEG goes onto white at 1:1, which copies the pixels without filtering.
  encodes.length = 0;
  await encodeCanvas(source, 'image/jpeg', 0.95, 1);
  assert.deepEqual(created[0].draws, [[0, 0, 400, 300]]);
  assert.equal(encodes[0].quality, 0.95);

  // Downscaling asks the browser for its best filter and encodes only once.
  encodes.length = 0;
  await encodeCanvas(source, 'image/jpeg', 0.95, 0.75);
  assert.equal(created[1].smoothing, 'high');
  assert.deepEqual(created[1].draws, [[0, 0, 300, 225]]);
  assert.equal(encodes.length, 1);
});

test('explicit replacement removes a low-contrast wire without blurring neighboring texture', (t) => {
  const small = (values) => ({ width: values.length, height: 1, data: new Uint8ClampedArray(values.flatMap((v) => [v, v, v, 255])) });
  const source = small([110, 190, 110, 190, 150, 150, 150, 150, 136, 150, 150, 150, 110, 190, 110, 190]);
  const previousDocument = globalThis.document;
  globalThis.document = { createElement: () => ({ getContext: () => ({ drawImage() {}, getImageData: () => source }) }) };
  t.after(() => { globalThis.document = previousDocument; });
  const { workData } = buildOriginalSource(source, {
    origData: small([150, 150, 146, 150]),
    workData: small([150, 150, 150, 150]),
    replaceMask: new Uint8ClampedArray([0, 0, 255, 0]),
  });
  const reds = Array.from(workData.data).filter((_, i) => i % 4 === 0);
  assert.ok(reds[8] >= 148, `wire remains at ${reds[8]}`);
  assert.deepEqual(reds.slice(0, 4), [110, 190, 110, 190]);
  assert.deepEqual(reds.slice(14), [110, 190]);
});

test('explicit replacement applies even when the working baseline and edit match', (t) => {
  const image = (values) => ({ width: values.length, height: 1, data: new Uint8ClampedArray(values.flatMap((v) => [v, v, v, 255])) });
  const source = image([100, 200, 100, 200, 100, 200, 100, 200]);
  const previousDocument = globalThis.document;
  globalThis.document = { createElement: () => ({ getContext: () => ({ drawImage() {}, getImageData: () => source }) }) };
  t.after(() => { globalThis.document = previousDocument; });
  const baseline = image([150, 150]);
  const { workData } = buildOriginalSource(source, { origData: baseline, workData: baseline, replaceMask: new Uint8ClampedArray([255, 0]) });
  const reds = Array.from(workData.data).filter((_, i) => i % 4 === 0);
  assert.deepEqual(reds.slice(0, 2), [150, 150]);
  assert.deepEqual(reds.slice(6), [100, 200]);
});

test('explicit replacement uses premultiplied alpha and preserves cutout mask resampling', (t) => {
  const image = (pixels) => ({ width: pixels.length / 4, height: 1, data: new Uint8ClampedArray(pixels) });
  const source = image([200, 0, 0, 255, 200, 0, 0, 255, 0, 200, 0, 255, 0, 200, 0, 255]);
  const previousDocument = globalThis.document;
  globalThis.document = { createElement: () => ({ getContext: () => ({ drawImage() {}, getImageData: () => source }) }) };
  t.after(() => { globalThis.document = previousDocument; });
  const { workData, cutoutAlpha } = buildOriginalSource(source, {
    origData: image([200, 0, 0, 255, 0, 200, 0, 255]),
    workData: image([0, 0, 255, 0, 0, 200, 0, 255]),
    replaceMask: new Uint8ClampedArray([255, 0]),
    cutoutAlpha: new Uint8ClampedArray([0, 255]),
  });
  assert.deepEqual(Array.from(workData.data.slice(0, 4)), [0, 0, 0, 0]);
  assert.deepEqual(Array.from(workData.data.slice(12)), [0, 200, 0, 255]);
  assert.deepEqual(Array.from(cutoutAlpha), [0, 255, 255, 255]);
});

test('original export preserves combined coverage when the edit and matte share a transparent edge', (t) => {
  const image = (alphas) => ({ width: alphas.length, height: 1,
    data: new Uint8ClampedArray(alphas.flatMap((alpha) => [200, 70, 30, alpha])) });
  const source = image([255, 255, 255, 255]);
  const previousDocument = globalThis.document;
  globalThis.document = { createElement: () => ({ getContext: () => ({
    drawImage() {}, getImageData: () => image([255, 255, 255, 255]),
  }) }) };
  t.after(() => { globalThis.document = previousDocument; });
  const { workData, cutoutAlpha } = buildOriginalSource(source, {
    origData: image([255, 255]), workData: image([0, 255]),
    replaceMask: new Uint8ClampedArray([255, 255]), cutoutAlpha: new Uint8ClampedArray([0, 255]),
  });
  applyCutoutMatte(workData, cutoutAlpha, { feather: 0, decontaminate: false });
  assert.deepEqual(Array.from(workData.data).filter((_, i) => i % 4 === 3), [0, 64, 191, 255]);
});

test('original export does not invent a visible band between fully excluded working pixels', (t) => {
  const image = (alphas) => ({ width: alphas.length, height: 1,
    data: new Uint8ClampedArray(alphas.flatMap((alpha) => [200, 70, 30, alpha])) });
  const source = image([255, 191, 64, 0]);
  const previousDocument = globalThis.document;
  globalThis.document = { createElement: () => ({ getContext: () => ({
    drawImage() {}, getImageData: () => image([255, 191, 64, 0]),
  }) }) };
  t.after(() => { globalThis.document = previousDocument; });
  const small = image([255, 0]);
  const { workData, cutoutAlpha } = buildOriginalSource(source, {
    origData: small, workData: small, replaceMask: new Uint8ClampedArray([255, 255]),
    cutoutAlpha: new Uint8ClampedArray([0, 255]),
  });
  applyCutoutMatte(workData, cutoutAlpha, { feather: 0, decontaminate: false });
  assert.deepEqual(Array.from(workData.data).filter((_, i) => i % 4 === 3), [0, 0, 0, 0]);
});


test('legacy replacement coverage can seed a new explicit mask', () => {
  const image = (values) => ({ width: values.length, height: 1, data: new Uint8ClampedArray(values.flatMap((v) => [v, v, v, 255])) });
  const original = image([150, 150, 120, 150]);
  const edited = image([150, 150, 150, 150]);
  assert.deepEqual(Array.from(legacyReplaceMask(original, edited)), [255, 255, 255, 255]);
  assert.deepEqual(Array.from(legacyReplaceMask(original, original)), [0, 0, 0, 0]);
});

test('explicit partial coverage blends replacement while zero coverage preserves nearby detail', (t) => {
  const image = (values) => ({ width: values.length, height: 1, data: new Uint8ClampedArray(values.flatMap((v) => [v, v, v, 255])) });
  const source = image([100, 200, 100, 200, 100, 200, 100, 200]);
  const previousDocument = globalThis.document;
  globalThis.document = { createElement: () => ({ getContext: () => ({ drawImage() {}, getImageData: () => source }) }) };
  t.after(() => { globalThis.document = previousDocument; });
  const { workData } = buildOriginalSource(source, {
    origData: image([100, 150]),
    workData: image([150, 150]),
    replaceMask: new Uint8ClampedArray([128, 0]),
  });
  const reds = Array.from(workData.data).filter((_, i) => i % 4 === 0);
  assert.deepEqual(reds.slice(6), [100, 200]);
  assert.ok(reds[0] >= 149 && reds[0] <= 151);
  assert.ok(reds[1] >= 199 && reds[1] <= 201);
});
