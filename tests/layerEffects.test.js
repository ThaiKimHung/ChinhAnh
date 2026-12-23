import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initializeCanvas, readPsd, writePsdUint8Array } from 'ag-psd';
import { defaultEffect, editEffect, effectNames, pixels, drawEffects } from '../src/engine/layerEffects.js';

const pixelsFor = (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) });

test('layer style settings survive native PSD serialization without app metadata', () => {
  initializeCanvas(() => { throw new Error('No canvas required'); }, pixelsFor);
  let effects;
  for (const kind of Object.keys(effectNames)) effects = editEffect(effects, kind, { enabled: true });
  const imageData = pixelsFor(4, 4);
  const bytes = writePsdUint8Array({ width: 4, height: 4, imageData, children: [{ imageData, effects }] }, { noBackground: true });
  const saved = readPsd(bytes, { useImageData: true }).children[0].effects;
  assert.deepEqual(saved.stroke[0].size, pixels(5));
  assert.equal(saved.stroke[0].position, 'outside');
  assert.equal(saved.dropShadow[0].angle, 120);
  assert.equal(saved.dropShadow[0].opacity, 0.55);
  assert.equal(saved.outerGlow.enabled, true);
  assert.deepEqual(saved.solidFill[0].color, { r: 245, g: 163, b: 35 });
  assert.deepEqual(saved.gradientOverlay, effects.gradientOverlay);
  assert.deepEqual(saved.innerShadow, effects.innerShadow);
  assert.deepEqual(saved.innerGlow, effects.innerGlow);
  assert.deepEqual(saved.bevel, effects.bevel);
});

test('edits preserve other gradients, custom stops and bevel options across PSD saves', () => {
  const overlay = defaultEffect('gradientOverlay');
  overlay.gradient.opacityStops[0].opacity = 0.25;
  const original = { gradientOverlay: [overlay, defaultEffect('gradientOverlay')],
    bevel: { ...defaultEffect('bevel'), style: 'emboss', technique: 'chisel hard' } };
  const changed = editEffect(original, 'gradientOverlay', { reverse: true, type: 'radial', scale: 1.25 }, 1);
  const effects = editEffect(changed, 'bevel', { direction: 'down', strength: 1.55 });
  const data = writePsdUint8Array({ width: 8, height: 8, children: [{ effects }] }, { noBackground: true });
  const saved = readPsd(data, { skipCompositeImageData: true, skipLayerImageData: true }).children[0].effects;
  assert.deepEqual(saved.gradientOverlay[0], overlay);
  assert.deepEqual(saved.gradientOverlay[1], effects.gradientOverlay[1]);
  assert.deepEqual(saved.bevel, { ...original.bevel, direction: 'down', strength: 1.55 });
  assert.equal(original.gradientOverlay[1].type, 'linear');
  assert.equal(original.bevel.direction, 'up');
});

test('editing one effect keeps unrelated styles and imported contour settings', () => {
  const contour = { name: 'Linear', curve: [] };
  const first = { ...defaultEffect('dropShadow'), contour };
  const second = defaultEffect('dropShadow');
  const original = { disabled: true, scale: 2, bevel: { enabled: true }, dropShadow: [first, second] };
  const edited = editEffect(original, 'dropShadow', { opacity: 0.2 });
  assert.equal(edited.disabled, false);
  assert.equal(edited.dropShadow[0].opacity, 0.2);
  assert.equal(edited.dropShadow[0].contour, contour);
  assert.equal(edited.dropShadow[1], second);
  assert.equal(edited.bevel, original.bevel);
  assert.equal(original.dropShadow[0].opacity, 0.55);
});

test('disabled styles draw only unmodified pixels', () => {
  const draws = [];
  const surface = {};
  const effects = { disabled: true, outerGlow: defaultEffect('outerGlow') };
  drawEffects({ drawImage: (...args) => draws.push(args) }, { effects }, surface, 12, 8);
  assert.deepEqual(draws, [[surface, 0, 0, 12, 8]]);
});
