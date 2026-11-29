import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeRect, pastePatch } from '../src/engine/patch.js';
import { drawStage } from '../src/engine/stageDraw.js';

function image(width, height, color) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(color(x, y), (y * width + x) * 4);
  return { width, height, data };
}
const px = (img, x, y) => [...img.data.slice((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)];

test('selection rectangles are normalised, clamped and rejected when tiny', () => {
  assert.deepEqual(normalizeRect({ x: 30, y: 20, w: -10, h: -5 }, 100, 100), { x: 20, y: 15, w: 10, h: 5 });
  assert.deepEqual(normalizeRect({ x: -5, y: 90, w: 20, h: 30 }, 100, 100), { x: 0, y: 90, w: 15, h: 10 });
  assert.equal(normalizeRect({ x: 10, y: 10, w: 2, h: 40 }, 100, 100), null);
});

test('a hard-edged paste copies the source exactly', () => {
  const img = image(60, 30, (x) => (x < 30 ? [200, 50, 50, 255] : [20, 40, 60, 255]));
  assert.equal(pastePatch(img, { x: 2, y: 5, w: 20, h: 20 }, 34, 0, { feather: 0, toneMatch: false }), true);
  assert.deepEqual(px(img, 40, 15), [200, 50, 50, 255]);
  assert.deepEqual(px(img, 36, 5), [200, 50, 50, 255]);
  assert.deepEqual(px(img, 35, 15), [20, 40, 60, 255], 'outside the pasted area is untouched');
});

test('an opaque patch fills a transparent destination even when only alpha changes', () => {
  const img = image(20, 10, (x) => [200, 20, 10, x < 10 ? 255 : 0]);
  assert.equal(pastePatch(img, { x: 0, y: 0, w: 10, h: 10 }, 10, 0, { feather: 0, toneMatch: false }), true);
  assert.deepEqual(px(img, 15, 5), [200, 20, 10, 255]);
});

test('a semitransparent patch blends with the destination instead of covering it', () => {
  const img = image(20, 10, (x) => (x < 10 ? [200, 20, 10, 128] : [20, 40, 150, 255]));
  pastePatch(img, { x: 0, y: 0, w: 10, h: 10 }, 10, 0, { feather: 0, toneMatch: false });
  assert.deepEqual(px(img, 15, 5), [110, 30, 80, 255]);
});

test('feathering a patch onto transparency fades alpha without mixing invisible colors', () => {
  const img = image(20, 10, (x) => (x < 10 ? [200, 20, 10, 255] : [30, 90, 255, 0]));
  pastePatch(img, { x: 0, y: 0, w: 10, h: 10 }, 10, 0, { feather: 2, toneMatch: false });
  assert.deepEqual(px(img, 10, 5), [200, 20, 10, 40]);
  assert.deepEqual(px(img, 15, 5), [200, 20, 10, 255]);
});

test('transparent source pixels leave the destination unchanged', () => {
  const img = image(20, 10, (x) => (x < 10 ? [200, 20, 10, 0] : [20, 40, 150, 128]));
  assert.equal(pastePatch(img, { x: 0, y: 0, w: 10, h: 10 }, 10, 0, { feather: 0, toneMatch: false }), false);
  assert.deepEqual(px(img, 15, 5), [20, 40, 150, 128]);
});

test('feathering blends the edge but keeps the centre fully pasted', () => {
  const img = image(60, 30, (x) => (x < 30 ? [200, 200, 200, 255] : [0, 0, 0, 255]));
  pastePatch(img, { x: 2, y: 2, w: 24, h: 24 }, 32, 0, { feather: 6, toneMatch: false });
  assert.deepEqual(px(img, 46, 14), [200, 200, 200, 255]);
  const edge = px(img, 34, 14)[0];
  assert.ok(edge > 0 && edge < 120, `edge ${edge}`);
});

test('a large feather setting still leaves a fully covering centre in a small patch', () => {
  const img = image(32, 24, (x) => (x < 16 ? [150, 150, 150, 255] : [250, 250, 250, 255]));
  pastePatch(img, { x: 4, y: 8, w: 8, h: 8 }, 16, 0, { feather: 16, toneMatch: false });
  assert.deepEqual(px(img, 23, 11), [150, 150, 150, 255]);
  const edge = px(img, 20, 11)[0];
  assert.ok(edge > 150 && edge < 250);
});

test('tone matching adopts the brightness around the destination while keeping texture', () => {
  // Source: bright with a 1-px dark line; destination: a darker plain area.
  const img = image(80, 40, (x, y) => (x < 40 ? (y === 20 ? [120, 120, 120, 255] : [210, 210, 210, 255]) : [150, 150, 150, 255]));
  pastePatch(img, { x: 4, y: 4, w: 32, h: 32 }, 40, 0, { feather: 0, toneMatch: true });
  assert.ok(Math.abs(px(img, 60, 10)[0] - 150) <= 2, `plain area ${px(img, 60, 10)[0]}`);
  assert.ok(px(img, 60, 20)[0] < px(img, 60, 19)[0] - 60, 'the copied line is still visible');
});

test('flip mirrors the copy and pasting partly outside the image is safe', () => {
  const img = image(40, 10, (x) => [x * 5, 0, 0, 255]);
  pastePatch(img, { x: 0, y: 0, w: 10, h: 10 }, 20, 0, { feather: 0, toneMatch: false, flip: true });
  assert.equal(px(img, 20, 5)[0], 45);
  assert.equal(px(img, 29, 5)[0], 0);
  assert.doesNotThrow(() => pastePatch(img, { x: 0, y: 0, w: 10, h: 10 }, 35, 5, { feather: 3 }));
});

test('tone matching ignores an object that pokes through the edge of the target', () => {
  // Plain grey destination with a green "leaf" crossing the left edge of the target.
  const img = image(90, 40, (x, y) => {
    if (x < 40) return [200, 200, 200, 255];
    if (x >= 48 && x <= 54 && y >= 8 && y <= 30) return [40, 120, 40, 255];
    return [150, 150, 150, 255];
  });
  pastePatch(img, { x: 4, y: 4, w: 32, h: 32 }, 48, 0, { feather: 0, toneMatch: true });
  const centre = px(img, 68, 20);
  assert.ok(Math.abs(centre[0] - 150) <= 4 && Math.abs(centre[1] - 150) <= 4, `centre ${centre}`);
});

test('tone matching follows a consistent hue change around a different background', () => {
  const target = [70, 115, 150, 255];
  const img = image(90, 40, (x, y) => {
    if (x < 40) return [120, 120, 120, 255];
    if (x >= 48 && x <= 54 && y >= 8 && y <= 30) return [40, 120, 40, 255];
    return target;
  });
  pastePatch(img, { x: 4, y: 4, w: 32, h: 32 }, 48, 0, { feather: 8, toneMatch: true });
  assert.deepEqual(px(img, 68, 20), target);
});

test('the processed preview replaces the stage image rather than covering it as an opaque patch', () => {
  const display = { width: 20, height: 20, layer: 'display' };
  const patchPreview = { width: 20, height: 20, layer: 'preview' };
  const original = { width: 20, height: 20, layer: 'original' };
  const calls = [];
  const ctx = {
    clearRect() {}, save() {}, restore() {}, setLineDash() {}, strokeRect() {},
    drawImage: (...args) => calls.push(args),
  };
  const canvas = { width: 20, height: 20, getContext: () => ctx };
  const patch = { rect: { x: 2, y: 2, w: 8, h: 8 }, offset: { dx: 5, dy: 4 } };
  drawStage(canvas, {
    display, original, patchPreview, patch, zoom: 1, compare: false, splitAt: null,
  });
  assert.deepEqual(calls, [[patchPreview, 0, 0]]);
  calls.length = 0;
  drawStage(canvas, {
    display, original, patchPreview: null, patch, zoom: 1, compare: false, splitAt: null,
  });
  assert.deepEqual(calls, [[display, 0, 0]]);
  calls.length = 0;
  drawStage(canvas, {
    display, original, patchPreview, patch, zoom: 1, compare: true, splitAt: null,
  });
  assert.deepEqual(calls, [[original, 0, 0]]);
});

test('cutout paste carries effective alpha through feathering and transparent destination', async () => {
  const { applyCutoutMatte } = await import('../src/engine/cutout.js');
  const img = image(16, 8, (x) => x < 8 ? [200, 20, 10, 128] : [20, 40, 150, 255]);
  const matte = Uint8ClampedArray.from({ length: 128 }, (_, p) => p % 16 < 8 ? 128 : 0);
  pastePatch(img, { x: 0, y: 0, w: 8, h: 8 }, 8, 0, { feather: 0, toneMatch: false, matte });
  applyCutoutMatte(img, matte, { feather: 0 });
  assert.deepEqual(px(img, 12, 4), [200, 20, 10, 64]);
});

test('flipped overlapping paste snapshots the source matte', async () => {
  const { applyCutoutMatte } = await import('../src/engine/cutout.js');
  const img = image(12, 8, (x) => [x * 10, 0, 0, 255]);
  const matte = Uint8ClampedArray.from({ length: 96 }, (_, p) => p % 12 < 4 ? 255 : 0);
  pastePatch(img, { x: 0, y: 0, w: 8, h: 8 }, 4, 0, { feather: 0, toneMatch: false, flip: true, matte });
  applyCutoutMatte(img, matte, { feather: 0 });
  assert.equal(px(img, 11, 4)[3], 255);
  assert.equal(px(img, 8, 4)[3], 255);
});
