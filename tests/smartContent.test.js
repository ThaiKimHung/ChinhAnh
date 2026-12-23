import assert from 'node:assert/strict';
import test from 'node:test';
import { createLayer } from '../src/engine/layers.js';
import { drawPhoto, duplicateLayer, editContent, filterPixels } from '../src/engine/smartContent.js';

test('linked artwork follows replacement while masks and frame transforms stay independent', () => {
  const source = createLayer('photo', { source: 'old', mask: { shape: 'ellipse' } });
  const linked = duplicateLayer([source], source, 'linked', true);
  const moved = { ...linked[1], rotation: 25, flipX: true, mask: { ...source.mask, shape: 'rect' } };
  const withCopy = duplicateLayer([linked[0], moved], moved, 'copy');
  const replaced = editContent(withCopy, moved, { source: 'new', filters: { saturation: -100 } });
  assert.deepEqual(replaced.map(l => l.source), ['new', 'new', 'old']);
  assert.deepEqual(replaced.map(l => l.filters?.saturation), [-100, -100, undefined]);
  assert.deepEqual(replaced.map(l => l.rotation), [0, 25, 25]);
  assert.deepEqual(replaced.map(l => l.mask.shape), ['ellipse', 'rect', 'rect']);
  assert.equal(withCopy[0].source, 'old');
  assert.equal(source.smartId, undefined);
  const detached = { ...moved, smartId: null };
  assert.equal(editContent([linked[0], detached], detached, { source: 'independent' })[0].source, 'old');
});

test('instance transforms reflect the image within its local frame and scale filter blur', () => {
  const calls = [];
  const ctx = {
    filter: 'none',
    translate: (...args) => calls.push(args),
    scale: (...args) => calls.push(args),
    drawImage: (...args) => calls.push(args),
  };
  const layer = createLayer('photo', { flipX: true, filters: { brightness: 10, saturation: -100, blur: 50 } });
  drawPhoto(ctx, 'source', layer, 200, 100, 300, 100);
  assert.deepEqual(calls, [[200, 0], [-1, 1], ['source', -50, 0, 300, 100]]);
  assert.equal(ctx.filter, 'brightness(110%) contrast(100%) saturate(0%) blur(2px)');
});

test('CPU fallback desaturates without changing alpha', () => {
  const data = new Uint8ClampedArray([255, 0, 0, 64, 50, 50, 50, 0]);
  filterPixels(data, { saturation: -100 });
  assert.deepEqual(Array.from(data), [54, 54, 54, 64, 50, 50, 50, 0]);
});
