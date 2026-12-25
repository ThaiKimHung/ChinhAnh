import assert from 'node:assert/strict';
import test from 'node:test';
import { alignLayers, coversPage, createLayer, fillsPage, layerPages, layerPoint, prepareLayers, psdPageLimit, renderLayers, snapLayer } from '../src/engine/layers.js';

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

test('a dragged layer also lines up with the edges and middles of the other layers', () => {
  const layer = createLayer('rect', { x: 30, y: 60, width: 20, height: 10 });
  const other = createLayer('photo', { x: 60, y: 30, width: 20, height: 20 }); // from 50 to 70 and from 20 to 40
  const snap = (x, y, ...others) => snapLayer(layer, x, y, 1000, 500, others);
  assert.deepEqual(snap(60.4, 66, other), { x: 60, y: 66, lines: { x: 60, y: undefined } }); // the middles
  assert.deepEqual(snap(80.4, 25.5, other), { x: 80, y: 25, lines: { x: 70, y: 20 } }); // left on right, top on top
  assert.deepEqual(snap(39.7, 34.6, other), { x: 40, y: 35, lines: { x: 50, y: 40 } }); // right on left, bottom on bottom
  assert.equal(snap(50.2, 66, { ...other, x: 50.5 }).x, 50); // the nearest line
  assert.equal(snap(50.2, 66, { ...other, x: 50.1 }).x, 50.1);
  for (const off of [{ visible: false }, { type: 'adjustment' }]) assert.equal(snap(60.4, 66, { ...other, ...off }).x, 60.4);
});

test('the pictures a PSD needs count layers by their area, also turned, and their masks', () => {
  const page = { width: 200, height: 100 };
  const full = { width: 100, height: 100 };
  const near = (layers, expected) => assert.ok(Math.abs(layerPages(layers, page) - expected) < 1e-9, `${layerPages(layers, page)}`);
  near([], 0);
  near([createLayer('photo', { ...full, fit: 'contain' }), createLayer('rect', { width: 50, height: 50 })], 1.25);
  near([createLayer('photo', { ...full, fit: 'contain', mask: { feather: 5 } })], 2);
  near([createLayer('photo', full)], 2); // the mask for what its frame cuts off
  near([createLayer('adjustment')], 0);
  near([createLayer('adjustment', { mask: { shape: 'ellipse' } })], 1);
  // Turned by 45°, its box is 150/√2·2 wide and high.
  near([createLayer('rect', { ...full, rotation: 45 })], (300 / Math.SQRT2) ** 2 / 20000);
  near([createLayer('rect', { ...full, mask: { source: 'data:x', hidesAll: 'data:x' } })], 1);
});

test('a mask that came with the PSD is free on the page it was made for, unless the layer was moved', () => {
  const size = { width: 6000, height: 4000 };
  const layer = createLayer('photo', { width: 60, height: 60, fit: 'contain', mask: { source: 'data:x' } });
  layer.nativeMask = { mask: {}, ...size, x: 50, y: 50, w: 60, h: 60, rotation: 0, initial: layer.mask };
  assert.equal(psdPageLimit([layer], 2, size), 24e6);
  assert.ok(Math.abs(psdPageLimit([layer, { ...layer, x: 58 }], 2, size) - 60e6 / (2 + .36 * 4)) < 1); // no size but its own keeps one
  assert.ok(Math.abs(psdPageLimit([{ ...layer, x: 58 }], 2, size) - 60e6 / (2 + .36 * 2)) < 1);
});

test('several layers line up inside the box around them, also turned ones, and the others stay', () => {
  const layers = [createLayer('rect', { x: 20, y: 30, width: 20, height: 10 }),
    createLayer('rect', { x: 70, y: 60, width: 40, height: 20, rotation: 90 }), // 10 wide and 80 high on this page
    createLayer('rect', { x: 95, y: 5, width: 4, height: 4 })];
  const ids = layers.slice(0, 2).map(layer => layer.id);
  const places = (axis, side) => alignLayers(layers, ids, axis, side, 1000, 500).map(layer => Math.round(layer['xy'[axis]] * 1e6) / 1e6);
  assert.deepEqual([-1, 0, 1].map(side => places(0, side)), [[20, 15, 95], [42.5, 42.5, 95], [65, 70, 95]]);
  assert.deepEqual([-1, 0, 1].map(side => places(1, side)), [[25, 60, 5], [60, 60, 5], [95, 60, 5]]);
  assert.equal(alignLayers(layers, ids, 0, -1, 1000, 500)[2], layers[2]);
  // A layer that is there already stays the same: a rounding error would cost it the original mask of its PSD.
  const at = createLayer('rect', { x: 31 / 2.4, y: 10, width: 22 / 2.4, height: 10 }), other = createLayer('rect', { x: 70, y: 10, width: 7, height: 10 });
  assert.equal(alignLayers([at, other], [at.id, other.id], 0, -1, 240, 160)[0], at);
});

test('a photo layer fills the page only when its whole picture is on it', () => {
  const layer = (changes = {}) => createLayer('photo', { width: 100, height: 100, highDepth: { width: 600, height: 400 }, ...changes });
  assert.equal(fillsPage(layer(), 300, 200), true);
  assert.equal(fillsPage(layer({ rotation: 90, width: 150, height: 100 / 1.5 }), 200, 300), true);
  for (const changes of [{ width: 180, height: 180 }, { x: 60 }, { rotation: 5 }, { rotation: 90 }, { visible: false }, { highDepth: undefined }]) assert.equal(fillsPage(layer(changes), 300, 200), false);
  assert.equal(fillsPage(layer(), 200, 200), false);
});

test('a layer covers the page when its box reaches every edge', () => {
  const covers = changes => coversPage(createLayer('photo', { width: 100, height: 100, ...changes }), 300, 200);
  for (const changes of [{}, { width: 180, height: 180, x: 70 }, { rotation: 90, width: 100 / 1.5, height: 150 }]) assert.equal(covers(changes), true);
  for (const changes of [{ x: 60 }, { width: 60 }, { visible: false }, { rotation: 90 }]) assert.equal(covers(changes), false);
});
