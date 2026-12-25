import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLayer, forgetStyles, renderLayers } from '../src/engine/layers.js';
import { defaultEffect } from '../src/engine/layerEffects.js';
import { softCanvas, useSoftCanvas } from './softCanvas.js';

const line = (value = 1, position = 'inside') => ({ stroke: [{ ...defaultEffect('stroke'), position, size: { value }, opacity: 1, color: { r: 0, g: 0, b: 255 } }] });
const fill = (r = 200) => ({ solidFill: [{ ...defaultEffect('solidFill'), opacity: .5, color: { r, g: 40, b: 0 } }] });
const frame = { width: 8, height: 8 };
const group = (key, properties) => ({ key, name: 'Nhóm', blendMode: 'pass through', opacity: 1, fillOpacity: 1, frame, ...properties });
const rect = (properties, groups = []) => createLayer('rect', { x: 50, y: 50, width: 60, height: 60, ...properties, nativeProperties: { groups, visible: true } });

const draw = (layers, options) => {
  const canvas = softCanvas(8, 8, '#ffffff');
  renderLayers(canvas.getContext('2d'), layers, options);
  return canvas.pixels;
};
// Layers with a mark of their own are not those of any kept styles, so they are drawn from the start.
let marks = 0;
const fresh = layers => draw(layers.map(layer => ({ ...layer, mark: ++marks })));
/** How many canvases drawing takes. */
function work(layers, options) {
  const { createElement } = document;
  let count = 0;
  document.createElement = (...args) => { count++; return createElement(...args); };
  try {
    draw(layers, options);
  } finally {
    document.createElement = createElement;
  }
  return count;
}

test('moving another layer leaves the styles of a layer, a clipping base and a group as they are', t => {
  useSoftCanvas(t);
  const styled = [group(1, { effects: line() })];
  const cases = {
    layer: [rect({ effects: line() })],
    'clipping base': [rect({ effects: line() }), rect({ color: '#00ff00', width: 30, clipping: true })],
    group: [rect({ x: 30 }, styled), rect({ x: 60 }, styled)],
    'group in two parts': [rect({ x: 30 }, styled), rect({ width: 10 }), rect({ x: 60 }, styled)],
    'group with a clipped layer': [rect({ x: 30 }, styled), rect({ x: 60 }, styled), rect({ color: '#00ff00', width: 30, clipping: true })],
  };
  for (const [name, layers] of Object.entries(cases)) {
    const other = rect({ color: '#ff0000', width: 20 });
    assert.ok(work([...layers, other]) > 0, name);
    draw([...layers, other], { keep: true });
    assert.equal(work([...layers, { ...other, x: 20 }], { keep: true }), 0, name);
    // The styled part itself still follows its own changes.
    const changed = [{ ...layers[0], width: 40 }, ...layers.slice(1), other];
    assert.ok(work(changed, { keep: true }) > 0, name);
    assert.deepEqual(draw(changed, { keep: true }), fresh(changed), name);
  }
  // A single layer keeps its styles while it is moved, turned or faded itself.
  const [layer] = cases.layer;
  draw([layer], { keep: true });
  assert.equal(work([{ ...layer, x: 20, rotation: 30, opacity: 40 }], { keep: true }), 0);
});

test('a picture for a file neither keeps styles nor lets go of those on screen', t => {
  useSoftCanvas(t);
  const layer = rect({ effects: line(2) });
  draw([layer]);
  assert.ok(work([layer]) > 0);
  draw([layer], { keep: true });
  draw([layer]);
  assert.equal(work([layer], { keep: true }), 0);
});

test('styles that do not all fit in memory do not push each other out at every redraw', t => {
  // Pages of 24 million pixels, on canvases that only know their size.
  const context = canvas => new Proxy({ canvas }, { get: (target, key) => target[key] ?? (() => {}) });
  const create = (width = 0, height = 0) => { const canvas = { width, height }; canvas.getContext = () => canvas.context ??= context(canvas); return canvas; };
  let count;
  globalThis.document = { createElement: () => { count++; return create(); } };
  t.after(() => { delete globalThis.document; });
  const made = layers => {
    count = 0;
    renderLayers(create(6000, 4000).getContext(), layers, { keep: true });
    return count;
  };
  const [a, b, c] = [1, 2, 3].map(() => rect({ width: 100, height: 100, effects: fill() }));
  for (let i = 0; i < 3; i++) made([]); // styles of other tests may go now
  const one = made([a]);
  assert.ok(one > 0);
  assert.equal(made([a]), 0);
  assert.equal(made([a, b, c]), 2 * one);
  for (let i = 0; i < 3; i++) assert.equal(made([a, b, c]), one); // only the one without room
  for (let i = 0; i < 3; i++) made([c]);
  assert.equal(made([c]), 0);
});

test('redrawing with kept styles gives the same picture as drawing everything again', t => {
  useSoftCanvas(t);
  let seed = 7;
  const random = () => (seed = seed * 48271 % 2147483647) / 2147483647, pick = list => list[Math.floor(random() * list.length)];
  const number = (from, to) => from + Math.floor(random() * (to - from + 1));
  const effects = () => pick([undefined, line(number(1, 2)), line(1, 'outside'), fill(number(0, 255)), { ...line(), ...fill() }, { ...line(), disabled: true }]);
  const mode = () => pick(['pass through', 'pass through', 'normal', 'multiply']);
  const color = () => '#' + Array.from({ length: 3 }, () => number(0, 255).toString(16).padStart(2, '0')).join('');
  for (let run = 0; run < 25; run++) {
    const groups = [1, 2, 3].map(key => group(key, { effects: effects(), blendMode: mode(), opacity: pick([1, 1, .5]) }));
    const [a, b, c] = groups, paths = [[], [a], [a], [a, b], [a, b], [c], []];
    let layers = paths.map(path => rect({ x: number(20, 80), y: number(20, 80), color: color(), effects: effects(), clipping: random() < .3,
      opacity: path.reduce((alpha, g) => alpha * g.opacity, 100), ...(random() < .15 && { type: 'adjustment', adjustment: { type: 'invert' }, effects: undefined }) }, path));
    for (let step = 0; step < 12; step++) {
      assert.deepEqual(draw(layers, { keep: true }), fresh(layers), `run ${run}, step ${step}`);
      const i = number(0, layers.length - 1), change = (at, properties) => layers.map((layer, j) => j === at ? { ...layer, ...properties } : layer);
      layers = pick([
        () => change(i, { x: number(20, 80), y: number(20, 80) }),
        () => change(i, { opacity: number(10, 100) }),
        () => change(i, { visible: !layers[i].visible }),
        () => change(i, { rotation: number(0, 90) }),
        () => layers[i].type === 'adjustment' ? layers : change(i, { effects: effects() }),
        () => change(i, { color: color() }),
        () => change(i, { blend: pick(['source-over', 'multiply']) }),
        () => change(i, { clipping: !layers[i].clipping }),
        () => { const next = [...layers]; next.splice(number(0, next.length - 1), 0, ...next.splice(i, 1)); return next; },
        () => layers.filter((_, j) => j !== i || layers.length < 4),
      ])();
    }
  }
});

test('kept styles let go of the pictures of a closed document, at once or two minutes after their last use', t => {
  useSoftCanvas(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  const old = rect({ effects: line() }), other = rect({ effects: line(2) });
  draw([old], { keep: true });
  assert.equal(work([old], { keep: true }), 0);
  forgetStyles();
  assert.ok(work([old], { keep: true }) > 0);
  // Work on something else does not make them last longer.
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(30_000);
    draw([other], { keep: true });
  }
  assert.equal(work([other], { keep: true }), 0);
  assert.ok(work([old], { keep: true }) > 0);
  t.mock.timers.tick(121_000);
  assert.ok(work([other], { keep: true }) > 0);
  forgetStyles();
});
