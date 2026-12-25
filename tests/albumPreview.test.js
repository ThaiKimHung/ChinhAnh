import test from 'node:test';
import assert from 'node:assert/strict';
import { albumPreviewIds, albumQueue, decodeThumbnail, readAlbumPixels, sampleAlbumPixels } from '../src/engine/albumPreview.js';

test('album samples bound the longest dimension and retain alpha without cloning full pixels', () => {
  const source = { width: 8, height: 4, data: new Uint8ClampedArray(8 * 4 * 4) };
  for (let i = 0; i < source.data.length; i += 4) source.data.set([i / 4, 120, 210, 80], i);
  const sample = sampleAlbumPixels(source, 4);
  assert.equal(sample.width, 4);
  assert.equal(sample.height, 2);
  assert.equal(sample.data.length, 32);
  assert.deepEqual(Array.from(sample.data.slice(0, 4)), [9, 120, 210, 80]);
  assert.equal(sampleAlbumPixels(source, 8), source);
  assert.equal(source.data.length, 128);
});

test('representative previews include the active photo and at most three distinct targets', () => {
  const images = Array.from({ length: 30 }, (_, id) => ({ id }));
  assert.deepEqual([...albumPreviewIds(images, 8)], [8, 15, 29]);
  assert.deepEqual([...albumPreviewIds(images.slice(0, 2), 1)], [1, 0]);
  assert.deepEqual([...albumPreviewIds([], 1)], []);
  assert.deepEqual(albumQueue(images, 8).map(({ id }) => id), [8, ...images.filter(({ id }) => id !== 8).map(({ id }) => id)]);
});

test('cancelled album decoding does not fetch or allocate a bitmap', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(readAlbumPixels({ url: 'unread' }, controller.signal), { name: 'AbortError' });
});

test('unopened album files decode smaller and close their bitmap and canvas', async (t) => {
  let closed = false;
  let decodedOptions;
  const canvas = {
    width: 0, height: 0,
    getContext: () => ({ drawImage() {}, getImageData: (_x, _y, width, height) => ({ width, height }) }),
  };
  const originalImage = globalThis.Image;
  globalThis.Image = class {
    naturalWidth = 960;
    naturalHeight = 480;
    set src(url) {
      if (url === '') return;
      if (url === 'narrow') {
        this.naturalWidth = 1;
        this.naturalHeight = 4000;
      }
      this.onload();
    }
  };
  const originalBitmap = globalThis.createImageBitmap;
  const originalDocument = globalThis.document;
  t.after(() => {
    globalThis.Image = originalImage;
    globalThis.createImageBitmap = originalBitmap;
    globalThis.document = originalDocument;
  });
  globalThis.createImageBitmap = async (_blob, options) => {
    decodedOptions = options;
    return { width: 960, height: 480, close() { closed = true; } };
  };
  globalThis.document = { createElement: () => canvas };
  const result = await readAlbumPixels({ blob: new Blob() }, new AbortController().signal);
  assert.equal(decodedOptions.resizeWidth, 480);
  assert.deepEqual(result, { width: 480, height: 240 });
  assert.equal(closed, true);
  const narrow = await readAlbumPixels({ url: 'narrow', blob: new Blob() }, new AbortController().signal);
  assert.deepEqual(narrow, { width: 1, height: 480 });
  assert.equal(decodedOptions.resizeWidth, 1);
  assert.equal(decodedOptions.resizeHeight, 480);
  assert.equal(canvas.width, 0);
  assert.equal(canvas.height, 0);
});

function mockProbe(t, { load = true, decode = async () => {} } = {}) {
  const originalImage = globalThis.Image;
  const originalBitmap = globalThis.createImageBitmap;
  let probe;
  globalThis.Image = class {
    naturalWidth = 960;
    naturalHeight = 480;
    removed = false;
    constructor() { probe = this; }
    set src(value) {
      this.url = value;
      if (value === '') {
        this.removed = true;
        return;
      }
      if (load) this.onload();
    }
    decode = decode;
  };
  t.after(() => {
    globalThis.Image = originalImage;
    globalThis.createImageBitmap = originalBitmap;
  });
  return () => probe;
}

test('aborting a pending image load promptly releases its source and handlers', async (t) => {
  const getProbe = mockProbe(t, { load: false });
  let bitmapCalls = 0;
  globalThis.createImageBitmap = async () => { bitmapCalls++; };
  const controller = new AbortController();
  const pending = decodeThumbnail({ url: 'pending', name: 'pending' }, controller.signal, 480);
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  controller.abort();
  await rejected;
  assert.equal(getProbe().removed, true);
  assert.equal(getProbe().onload, null);
  assert.equal(getProbe().onerror, null);
  assert.equal(bitmapCalls, 0);
});

test('a bitmap resolving after cancellation is closed without waiting for it to cancel', async (t) => {
  const getProbe = mockProbe(t);
  let resolveBitmap;
  let started;
  const bitmapStarted = new Promise((resolve) => { started = resolve; });
  globalThis.createImageBitmap = () => {
    started();
    return new Promise((resolve) => { resolveBitmap = resolve; });
  };
  const controller = new AbortController();
  const pending = decodeThumbnail({ url: 'bitmap' }, controller.signal, 480);
  await bitmapStarted;
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  controller.abort();
  await rejected;
  assert.equal(getProbe().removed, true);
  let closes = 0;
  resolveBitmap({ close() { closes++; } });
  await Promise.resolve();
  assert.equal(closes, 1);
});

test('fallback image decode is abortable and a successful fallback retains its source until close', async (t) => {
  let resolveDecode;
  let started;
  const decodeStarted = new Promise((resolve) => { started = resolve; });
  const getProbe = mockProbe(t, { decode: () => {
    started();
    return new Promise((resolve) => { resolveDecode = resolve; });
  } });
  globalThis.createImageBitmap = undefined;
  const controller = new AbortController();
  const pending = decodeThumbnail({ url: 'fallback' }, controller.signal, 480);
  await decodeStarted;
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  controller.abort();
  await rejected;
  assert.equal(getProbe().removed, true);
  resolveDecode();

  const nextDecodeStarted = new Promise((resolve) => { started = resolve; });
  const success = decodeThumbnail({ url: 'fallback' }, new AbortController().signal, 480);
  await nextDecodeStarted;
  resolveDecode();
  const thumbnail = await success;
  assert.equal(getProbe().removed, false);
  assert.equal(thumbnail.width, 480);
  assert.equal(thumbnail.height, 240);
  thumbnail.close();
  assert.equal(getProbe().removed, true);
  assert.equal(getProbe().onload, null);
  assert.equal(getProbe().onerror, null);
});

test('image load failures release probe resources', async (t) => {
  const getProbe = mockProbe(t, { load: false });
  const pending = decodeThumbnail({ url: 'broken', name: 'broken' }, new AbortController().signal, 480);
  getProbe().onerror();
  await assert.rejects(pending, /Không đọc được ảnh broken/);
  assert.equal(getProbe().removed, true);
  assert.equal(getProbe().onload, null);
  assert.equal(getProbe().onerror, null);
});

test('a photo without a file is decoded before a bitmap is made of it', async (t) => {
  let decoded = false;
  mockProbe(t, { decode: async () => { decoded = true; } });
  let decodedInTime;
  globalThis.createImageBitmap = async () => {
    decodedInTime = decoded;
    return { close() {} };
  };
  await decodeThumbnail({ url: 'sample' }, new AbortController().signal, 160);
  assert.equal(decodedInTime, true);
  decoded = false;
  await decodeThumbnail({ url: 'file', blob: new Blob() }, new AbortController().signal, 160);
  assert.equal(decoded, false, 'files are decoded small, not at full size');
});

test('a photo with data missing at its end is read from the <img>, and released when closed', async t => {
  const fails = async () => { throw new Error('The source image could not be decoded.'); };
  const getProbe = mockProbe(t, { decode: fails });
  globalThis.createImageBitmap = fails;
  const { image, width, height, close } = await decodeThumbnail({ url: 'cut', blob: new Blob() }, new AbortController().signal, 480);
  assert.equal(image, getProbe());
  assert.deepEqual([width, height, image.removed], [480, 240, false]);
  close();
  assert.equal(image.removed, true);
});
