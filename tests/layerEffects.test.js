import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initializeCanvas, readPsd, writePsdUint8Array } from 'ag-psd';
import { softCanvas, useSoftCanvas } from './softCanvas.js';
import { defaultEffect, editEffect, effectNames, pixels, styledSurface } from '../src/engine/layerEffects.js';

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
  const surface = {};
  const effects = { disabled: true, outerGlow: defaultEffect('outerGlow') };
  assert.deepEqual(styledSurface({ effects }, surface, 12), { canvas: surface, padding: 0 });
});

test('steep edges of solid artwork keep the outline of solid artwork, soft and see-through parts get their own', t => {
  useSoftCanvas(t);
  /** How many canvases the outline takes, on a surface with this alpha. */
  const canvases = alpha => {
    const surface = softCanvas(16, 16), context = surface.getContext('2d'), image = context.createImageData(16, 16);
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) image.data[(y * 16 + x) * 4 + 3] = alpha(x, y);
    context.putImageData(image, 0, 0);
    const { createElement } = document;
    let count = 0;
    document.createElement = (...args) => { count++; return createElement(...args); };
    styledSurface({ effects: { stroke: [{ ...defaultEffect('stroke'), size: pixels(2) }] } }, surface, 16);
    document.createElement = createElement;
    return count;
  };
  const solid = canvases(() => 255);
  assert.equal(canvases((x, y) => Math.min(255, Math.max(0, 128 + 42 * (6 - Math.hypot(x - 7.5, y - 7.5))))), solid); // a disc shown at six times its size
  assert.equal(canvases((x, y) => [0, 90, 170, 60, 200, 130][(x * 5 + y * 3) % 6]), solid); // small letters
  assert.equal(canvases(x => x % 5 < 2 ? 128 : 0), solid); // thin lines
  assert.equal(canvases(x => [255, 252, 248, 244, 240, 234, 180, 90, 30, 16, 12, 9, 6, 4, 2, 0][x]), solid); // an enlarged edge
  assert.ok(canvases(() => 128) > solid);
  assert.ok(canvases((x, y) => x > 9 && x < 13 && y > 9 && y < 13 ? 200 : 255) > solid);
  assert.ok(canvases(x => x * 8 + 20) > solid); // a gradient
});
