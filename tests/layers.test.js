import assert from 'node:assert/strict';
import test from 'node:test';
import { createLayer, layerPoint, prepareLayers, renderLayers, snapLayer } from '../src/engine/layers.js';

test('duplicates have independent default masks and serializable settings', () => {
  const a = createLayer('rect'), b = createLayer('rect');
  assert.notEqual(a.id, b.id);
  assert.notEqual(a.mask.strokes, b.mask.strokes);
  const c = createLayer('rect', { mask: { shape: 'ellipse' } });
  assert.deepEqual(c.mask.strokes, []);
  assert.deepEqual(JSON.parse(JSON.stringify(c)), c);
});

test('brush follows rotated layers on a landscape canvas and at export scale', () => {
  const layer = createLayer('photo', { x: 30, y: 60, width: 30, height: 40, rotation: 90 });
  assert.deepEqual(layerPoint(layer, 30, 60, 800, 400), [50, 50]);
  assert.deepEqual(layerPoint(layer, 40, 90, 800, 400).map(Math.round), [100, 0]);
  assert.deepEqual(layerPoint(layer, 40, 90, 3200, 1600).map(Math.round), [100, 0]);
  assert.ok(layerPoint(layer, 41, 90, 800, 400)[1] < 0);
});

function makeContext(width, height) {
  const calls = [], stack = [];
  const state = () => ({
    globalAlpha: ctx.globalAlpha, globalCompositeOperation: ctx.globalCompositeOperation,
  });
  const ctx = {
    canvas: { width, height }, calls, globalAlpha: 1, globalCompositeOperation: 'source-over',
    save() { stack.push(state()); },
    restore() { Object.assign(ctx, stack.pop()); },
    translate() {}, rotate() {}, clip() {}, beginPath() {}, moveTo() {}, lineTo() {}, rect() {},
    arc(x, y, radius) { ctx.dab = [x, y, radius]; },
    fill() { if (ctx.dab) calls.push({ ...state(), dab: ctx.dab }); },
    stroke() { calls.push(state()); },
    fillRect(...args) { calls.push({ ...state(), color: ctx.fillStyle, args }); },
    drawImage(image, ...args) { calls.push({ ...state(), image, args }); },
  };
  return ctx;
}

test('layers preserve painter order, visibility, blend and parent state', () => {
  const ctx = makeContext(100, 100);
  ctx.globalAlpha = 0.8;
  renderLayers(ctx, [
    createLayer('rect', { color: 'red', locked: true }),
    createLayer('rect', { visible: false }),
    createLayer('rect', { color: 'blue', opacity: 25, blend: 'multiply' }),
  ]);
  assert.deepEqual(ctx.calls.map(c => c.color), ['red', 'blue']);
  assert.equal(ctx.calls[1].globalAlpha, 0.2);
  assert.equal(ctx.calls[1].globalCompositeOperation, 'multiply');
  assert.equal(ctx.globalAlpha, 0.8);
  assert.equal(ctx.globalCompositeOperation, 'source-over');
});

test('mask erasure and restoration touch only the isolated layer surface', t => {
  const buffers = [];
  globalThis.document = { createElement() {
    const ctx = makeContext(0, 0);
    buffers.push(ctx);
    return { getContext: () => ctx };
  } };
  t.after(() => { delete globalThis.document; });
  const ctx = makeContext(200, 200);
  const strokes = [
    { points: [[50, 50], [50, 50]], size: 10, restore: false },
    { points: [[50, 50], [60, 55]], size: 10, restore: true },
  ];
  renderLayers(ctx, [createLayer('rect', { width: 50, height: 75, mask: { strokes } })]);
  assert.deepEqual(buffers[1].calls.map(c => c.globalCompositeOperation), ['destination-out', 'source-over']);
  assert.deepEqual(buffers[1].calls[0].dab, [50, 75, 5]);
  assert.equal(buffers[1].lineWidth, 10);
  assert.equal(buffers[0].calls.at(-1).globalCompositeOperation, 'destination-in');
  assert.deepEqual(ctx.calls.map(c => c.globalCompositeOperation), ['source-over']);
});

test('smart photos share originals across copies and refit from source for export', async t => {
  let decodes = 0;
  globalThis.Image = class {
    naturalWidth = 200;
    naturalHeight = 100;
    async decode() { decodes++; }
    set src(value) { this.url = value; this.onload(); }
    get src() { return this.url; }
  };
  globalThis.Path2D = class { rect() {} };
  t.after(() => { delete globalThis.Image; delete globalThis.Path2D; });
  const layer = createLayer('photo', { source: 'data:image/png;base64,AA==' });
  const copy = { ...layer, fit: 'contain' };
  const dims = await prepareLayers([layer, copy]);
  assert.deepEqual(dims[0], { width: 200, height: 100 });
  assert.equal(decodes, 1);
  const ctx = makeContext(400, 400);
  renderLayers(ctx, [layer, copy]);
  assert.deepEqual(ctx.calls[0].args, [-100, 0, 400, 200]);
  assert.deepEqual(ctx.calls[1].args, [0, 50, 200, 100]);
  assert.equal(ctx.calls[0].image, ctx.calls[1].image);
  const full = makeContext(1600, 1600);
  renderLayers(full, [JSON.parse(JSON.stringify(layer))]);
  assert.equal(full.calls[0].image, ctx.calls[0].image);
  assert.deepEqual(full.calls[0].args, [-400, 0, 1600, 800]);
  await assert.rejects(prepareLayers([{ ...layer, source: 'https://example.org/assets.png' }]));
});

test('a dragged layer stops at the middle and at the edges of the page', () => {
  const layer = createLayer('rect', { width: 20, height: 10 }); // 200 by 50 on a page of 1000 by 500
  const snap = (x, y, more) => snapLayer({ ...layer, ...more }, x, y, 1000, 500);
  assert.deepEqual(snap(50.5, 51), { x: 50, y: 50, lines: { x: 50, y: 50 } });
  assert.deepEqual(snap(50.7, 52), { x: 50.7, y: 52, lines: { x: undefined, y: undefined } }); // 7 and 10 pixels away
  assert.deepEqual(snap(10.4, 94.5), { x: 10, y: 95, lines: { x: 0, y: 100 } });
  // Turned by 90 degrees it is 50 wide and 200 high.
  const turned = snap(2.2, 21, { rotation: 90 });
  assert.ok(Math.abs(turned.x - 2.5) < 1e-9 && Math.abs(turned.y - 20) < 1e-9);
  assert.deepEqual(turned.lines, { x: 0, y: 0 });
  // Wider than the page: only its middle and the edges it can reach.
  assert.equal(snap(99.8, 30, { width: 200 }).x, 100);
});
