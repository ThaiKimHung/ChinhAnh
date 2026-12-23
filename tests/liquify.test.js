import assert from 'node:assert/strict';
import test from 'node:test';
import { applyCutoutMatte } from '../src/engine/cutout.js';
import { createLiquifySession, liquifyDab, liquifyDabsSteps } from '../src/engine/liquify.js';
import { computeSkinMask, getSkinMask } from '../src/engine/skinMask.js';

// Photo-like texture: random values softened by a 3×3 average.
function noiseImage(w, h, seed = 3) {
  const v = new Float32Array(w * h);
  let s = seed;
  for (let p = 0; p < w * h; p++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    v[p] = 40 + (s % 170);
  }
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let t = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) t += v[Math.min(h - 1, Math.max(0, y + dy)) * w + Math.min(w - 1, Math.max(0, x + dx))];
      }
      data.set([t / 9, t / 9, t / 9, 255], (y * w + x) * 4);
    }
  }
  return { width: w, height: h, data };
}

function detail(img, x0, y0, x1, y1) {
  let sum = 0, n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * img.width + x) * 4;
      sum += Math.abs(4 * img.data[i] - img.data[i - 4] - img.data[i + 4] - img.data[i - img.width * 4] - img.data[i + img.width * 4]);
      n++;
    }
  }
  return sum / n;
}

test('pushing back and forth over the same spot does not accumulate blur', () => {
  const img = noiseImage(120, 120);
  const before = detail(img, 40, 40, 80, 80);
  const session = createLiquifySession(img);
  for (let k = 0; k < 20; k++) {
    liquifyDab(session, img, 54, 60, 60, 60, 30, 0.7, 'push'); // drag right
    liquifyDab(session, img, 66, 60, 60, 60, 30, 0.7, 'push'); // and back
  }
  // Warping the warped pixels again each time would lose most of the detail.
  assert.ok(detail(img, 40, 40, 80, 80) >= before * 0.85, `detail ${detail(img, 40, 40, 80, 80)} vs ${before}`);
});

test('repeated bloat saturates instead of collapsing into a flat disc', () => {
  const img = noiseImage(120, 120);
  const session = createLiquifySession(img);
  for (let k = 0; k < 30; k++) liquifyDab(session, img, 60, 60, 60, 60, 35, 1, 'bloat');
  // The centre is magnified but still has texture (a collapsed warp is flat).
  assert.ok(detail(img, 50, 50, 70, 70) > 4, `centre detail ${detail(img, 50, 50, 70, 70)}`);
  let maxShift = 0;
  for (let p = 0; p < session.fx.length; p++) maxShift = Math.max(maxShift, Math.hypot(session.fx[p], session.fy[p]));
  assert.ok(maxShift < 35, `max displacement ${maxShift}`);
});

test('a push moves content in the stroke direction', () => {
  const w = 80, h = 40;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(x < 40 ? [0, 0, 0, 255] : [255, 255, 255, 255], (y * w + x) * 4);
  const img = { width: w, height: h, data };
  const session = createLiquifySession(img);
  liquifyDab(session, img, 40, 20, 50, 20, 20, 1, 'push');
  // Dark content was pushed right past the original edge.
  assert.ok(img.data[(20 * w + 43) * 4] < 128);
});

test('liquify refreshes a warmed skin mask when only blue or alpha changes', () => {
  const width = 128, height = 96;
  const faces = [{ x: 0.25, y: 0.1, w: 0.5, h: 0.7 }];
  for (const channel of [2, 3]) {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let p = 0; p < width * height; p++) {
      data.set([180, 120, 90, 255], p * 4);
      if (p % width < 64) data[p * 4 + channel] = channel === 2 ? 200 : 0;
    }
    const image = { width, height, data };
    const previous = getSkinMask(image, faces);
    const session = createLiquifySession(image);
    liquifyDab(session, image, 55, 60, 73, 60, 26, 1, 'push');
    const expected = computeSkinMask(image, faces);
    assert.notDeepEqual(expected.mask, previous.mask, `channel ${channel} changes the skin region`);
    assert.deepEqual(getSkinMask(image, faces).mask, expected.mask, `channel ${channel} refreshes the cache`);
  }
});

test('a push after cutting out a subject moves its edge without showing the old background', () => {
  const width = 96, height = 64;
  for (const fromX of [36, 60]) {
    const data = new Uint8ClampedArray(width * height * 4);
    const matte = new Uint8ClampedArray(width * height);
    for (let p = 0; p < matte.length; p++) {
      const subject = p % width < 48;
      data.set(subject ? [230, 35, 35, 255] : [25, 190, 210, 255], p * 4);
      matte[p] = subject ? 255 : 0;
    }
    const img = { width, height, data };
    const session = createLiquifySession(img, matte);
    liquifyDab(session, img, fromX, 32, 48, 32, 14, 1, 'push', matte);
    applyCutoutMatte(img, matte);

    if (fromX < 48) {
      const i = (32 * width + 50) * 4;
      assert.equal(data[i], 230, 'red subject moved past its old edge');
      assert.ok(data[i + 3] >= 245, 'the extended subject stays opaque');
    } else {
      const i = (32 * width + 45) * 4;
      assert.equal(data[i + 3], 0, 'the old cyan backdrop stays transparent');
    }
    assert.equal(matte[4 * width + 47], 255, 'the matte outside the brush stays in place');
  }
});

test('every liquify mode preserves the combined coverage of a soft cutout', () => {
  const width = 64, height = 48;
  const data = new Uint8ClampedArray(width * height * 4);
  const matte = new Uint8ClampedArray(width * height);
  for (let p = 0; p < matte.length; p++) {
    const x = p % width;
    matte[p] = x < 22 ? 255 : x < 31 ? 110 : 0;
    data[p * 4 + 3] = matte[p];
  }
  const img = { width, height, data };
  const session = createLiquifySession(img, matte);
  for (const [mode, fromX] of [['push', 20], ['bloat', 30], ['pinch', 30], ['restore', 30]]) {
    const before = matte.slice();
    liquifyDab(session, img, fromX, 24, 30, 24, 18, 1, mode, matte);
    assert.ok(matte.some((alpha, p) => alpha !== before[p]), mode + ' changes the matte');
    for (let p = 0; p < matte.length; p++) {
      // The source coverage is alpha × matte: 255, 110²/255, or 0.
      // Interpolate that coverage at the displacement's source position.
      const sourceX = Math.max(0, Math.min(width - 1, p % width + session.fx[p]));
      const left = Math.floor(sourceX), fraction = sourceX - left;
      const coverage = (x) => x < 22 ? 255 : x < 31 ? 110 * 110 / 255 : 0;
      const expected = coverage(left) * (1 - fraction) + coverage(Math.min(width - 1, left + 1)) * fraction;
      const actual = matte[p] * data[p * 4 + 3] / 255;
      assert.ok(Math.abs(actual - expected) <= 1.5, mode + ' keeps coverage at pixel ' + p);
    }
  }
});

test('restore brings the area back to the state when the session began', () => {
  const img = noiseImage(80, 80);
  const original = img.data.slice();
  const session = createLiquifySession(img);
  for (let k = 0; k < 5; k++) liquifyDab(session, img, 40, 40, 40, 40, 25, 1, 'pinch');
  for (let k = 0; k < 12; k++) liquifyDab(session, img, 40, 40, 40, 40, 30, 1, 'restore');
  let diff = 0;
  for (let i = 0; i < original.length; i += 4) diff = Math.max(diff, Math.abs(original[i] - img.data[i]));
  assert.ok(diff <= 10, `max difference ${diff}`);
  let shift = 0;
  for (let p = 0; p < session.fx.length; p++) shift = Math.max(shift, Math.hypot(session.fx[p], session.fy[p]));
  assert.ok(shift < 0.3, `remaining warp ${shift}`);
});

test('a saturated warp stays smooth (no streaks between neighbouring pixels)', () => {
  const img = noiseImage(140, 140);
  const session = createLiquifySession(img);
  for (let k = 0; k < 25; k++) liquifyDab(session, img, 70, 70, 70, 70, 45, 1, 'bloat');
  for (let k = 0; k < 25; k++) liquifyDab(session, img, 70, 95, 70, 95, 35, 1, 'pinch');
  // Second differences of the field are tiny for a smooth warp; streaks make them jump.
  let worst = 0;
  const { fx, fy, width } = session;
  for (let y = 30; y < 120; y++) {
    for (let x = 30; x < 110; x++) {
      const p = y * width + x;
      worst = Math.max(worst,
        Math.abs(fx[p - 1] - 2 * fx[p] + fx[p + 1]), Math.abs(fy[p - width] - 2 * fy[p] + fy[p + width]));
    }
  }
  assert.ok(worst < 0.35, `field roughness ${worst.toFixed(2)}`);
});

test('liquify preserves raw image pixels when an auxiliary cutout matte is present', () => {
  const width = 64, height = 48;
  const data = new Uint8ClampedArray(width * height * 4);
  const matte = new Uint8ClampedArray(width * height);
  for (let p = 0; p < matte.length; p++) {
    const subject = p % width < 32;
    data.set(subject ? [180, 100, 80, 255] : [25, 190, 210, 255], p * 4);
    matte[p] = subject ? 255 : 0;
  }
  const withMatte = { width, height, data: data.slice() };
  const withoutMatte = { width, height, data: data.slice() };
  liquifyDab(createLiquifySession(withMatte, matte), withMatte, 24, 24, 32, 24, 14, 1, 'push', matte);
  liquifyDab(createLiquifySession(withoutMatte), withoutMatte, 24, 24, 32, 24, 14, 1, 'push');
  assert.deepEqual(withMatte.data, withoutMatte.data);
});

test('cutout decontamination after liquify does not oversaturate subject edges', () => {
  const width = 64, height = 48;
  const data = new Uint8ClampedArray(width * height * 4);
  const matte = new Uint8ClampedArray(width * height);
  for (let p = 0; p < matte.length; p++) {
    const subject = p % width < 32;
    data.set(subject ? [180, 100, 80, 255] : [25, 190, 210, 255], p * 4);
    matte[p] = subject ? 255 : 0;
  }
  const image = { width, height, data };
  liquifyDab(createLiquifySession(image, matte), image, 24, 24, 32, 24, 14, 1, 'push', matte);
  const edge = Array.from({ length: width * height }, (_, p) => p)
    .find((p) => matte[p] >= 60 && matte[p] <= 200);
  assert.notEqual(edge, undefined);
  applyCutoutMatte(image, matte, { feather: 0 });
  assert.ok(data[edge * 4] <= 185, `red channel ${data[edge * 4]}`);
});

test('liquify preserves visible coverage when both image alpha and cutout matte cross an edge', () => {
  const width = 64, height = 48;
  const data = new Uint8ClampedArray(width * height * 4);
  const matte = new Uint8ClampedArray(width * height);
  for (let p = 0; p < matte.length; p++) {
    const subject = p % width < 32;
    data.set(subject ? [230, 35, 35, 255] : [25, 190, 210, 0], p * 4);
    matte[p] = subject ? 255 : 0;
  }
  const image = { width, height, data };
  const session = createLiquifySession(image, matte);
  liquifyDab(session, image, 24, 24, 32, 24, 14, 1, 'push', matte);
  const edge = Array.from({ length: width * height }, (_, p) => p * 4)
    .find((i) => data[i + 3] > 0 && data[i + 3] < 255);
  assert.notEqual(edge, undefined);
  const expectedAlpha = data[edge + 3];
  applyCutoutMatte(image, matte, { feather: 0, decontaminate: false });
  // At either source pixel alpha × matte is 255 or 0, so the final
  // coverage is the interpolated image alpha, not that value squared.
  assert.equal(data[edge + 3], expectedAlpha);
});

test('liquify moves manual added and removed skin regions with image content and restores them', () => {
  const width = 64, height = 48;
  for (const [left, right] of [[255, 128], [0, 128]]) {
    const img = noiseImage(width, height);
    const override = { width: 16, height: 12, data: new Uint8ClampedArray(16 * 12) };
    for (let y = 0; y < 12; y++) for (let x = 0; x < 16; x++) override.data[y * 16 + x] = x < 8 ? left : right;
    const original = override.data.slice();
    const session = createLiquifySession(img, null, null, override);
    liquifyDab(session, img, 22, 24, 34, 24, 20, 1, 'push', null, null, null, override);
    const p = 6 * 16 + 8;
    assert.ok(Math.abs(override.data[p] - left) < Math.abs(right - left), 'paint follows pushed content');
    const warped = Math.abs(override.data[p] - original[p]);
    for (let k = 0; k < 15; k++) liquifyDab(session, img, 34, 24, 34, 24, 22, 1, 'restore', null, null, null, override);
    assert.ok(Math.abs(override.data[p] - original[p]) < warped, 'restore moves paint toward session base');
  }
});

test('zero displacement preserves every override cell on small and partial grids', () => {
  for (const [width, height] of [[1, 1], [5, 7], [17, 10]]) {
    const img = noiseImage(width, height);
    const sw = Math.ceil(width / 4), sh = Math.ceil(height / 4);
    const override = { width: sw, height: sh, data: Uint8ClampedArray.from({ length: sw * sh }, (_, p) => (p * 71) % 256) };
    const before = override.data.slice();
    const session = createLiquifySession(img, null, null, override);
    liquifyDab(session, img, 0, 0, 0, 0, 10, 0, 'bloat', null, null, null, override);
    assert.deepEqual(override.data, before);
  }
});

test('a batch of dabs renders the same bytes as applying them one by one', () => {
  const width = 96, height = 72;
  const dab = (mode, x, y, radius) => ({ mode, x0: x - 7, y0: y, x1: x, y1: y, radius, strength: 0.8 });
  const groups = [
    { influence: null, dabs: [dab('push', 30, 30, 24), dab('bloat', 36, 34, 20), dab('push', 200, 30, 10)] },
    // The second group's protected half overlaps pixels the first one moved.
    { influence: (x) => (x < 40 ? 0 : 1), dabs: [dab('pinch', 42, 36, 26), dab('restore', 50, 30, 18), dab('push', 2, 70, 20)] },
  ];
  const start = () => {
    const image = noiseImage(width, height);
    // Transparent pixels lose their hidden colour only where a dab renders them.
    for (let p = 0; p < width * height; p += 3) image.data[p * 4 + 3] = 0;
    const matte = Uint8ClampedArray.from({ length: width * height }, (_, p) => (p * 13) % 256);
    const replace = new Uint8ClampedArray(width * height);
    const skin = { width: 24, height: 18, data: Uint8ClampedArray.from({ length: 24 * 18 }, (_, p) => (p * 19) % 256) };
    return { image, matte, replace, skin, session: createLiquifySession(image, matte, replace, skin) };
  };
  const result = ({ image, matte, replace, skin, session }) => [image.data, matte, replace, skin.data, session.fx, session.fy];
  const single = start(), batch = start();
  for (const { dabs, influence } of groups) {
    for (const d of dabs) {
      liquifyDab(single.session, single.image, d.x0, d.y0, d.x1, d.y1, d.radius, d.strength, d.mode,
        single.matte, influence, single.replace, single.skin);
    }
  }
  const steps = liquifyDabsSteps(batch.session, batch.image, groups, batch.matte, batch.replace, batch.skin);
  while (!steps.next().done);
  assert.deepEqual(result(batch), result(single));
});

test('zero influence protects the manual skin override', () => {
  const img = noiseImage(64, 48);
  const override = { width: 16, height: 12, data: Uint8ClampedArray.from({ length: 192 }, (_, p) => (p * 19) % 256) };
  const before = override.data.slice();
  const session = createLiquifySession(img, null, null, override);
  liquifyDab(session, img, 20, 24, 34, 24, 20, 1, 'push', null, () => 0, null, override);
  assert.deepEqual(override.data, before);
});

test('only pixels that really moved are marked for the full-size export', () => {
  const image = noiseImage(80, 80);
  const replace = new Uint8ClampedArray(80 * 80);
  const session = createLiquifySession(image, null, replace);
  liquifyDab(session, image, 36, 40, 44, 40, 20, 0.6, 'push', null, null, replace);
  const marked = replace.filter(Boolean).length;
  assert.ok(marked > 100, 'the middle of the dab is marked');
  let touched = 0;
  for (let p = 0; p < replace.length; p++) {
    if (Math.abs(session.fx[p]) + Math.abs(session.fy[p]) > 0.001) touched++;
    if (replace[p]) assert.ok(Math.abs(session.fx[p]) + Math.abs(session.fy[p]) > 0.5, 'a pixel taken from less than half a pixel away is not marked');
  }
  assert.ok(touched > marked, 'the soft rim moved a little without being marked');
});
