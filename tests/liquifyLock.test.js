import assert from 'node:assert/strict';
import test from 'node:test';
import { createLiquifySession, liquifyDab, liquifyDabsSteps } from '../src/engine/liquify.js';
import { createLiquifyLock, paintLiquifyLock } from '../src/engine/liquifyLock.js';

function fixture() {
  const width = 64, height = 48;
  const image = { width, height, data: new Uint8ClampedArray(width * height * 4) };
  const matte = new Uint8ClampedArray(width * height);
  const replace = new Uint8ClampedArray(width * height);
  for (let p = 0; p < matte.length; p++) {
    image.data.set([p * 13 % 256, p * 31 % 256, p * 7 % 256, 80 + p % 176], p * 4);
    matte[p] = p * 11 % 256;
    replace[p] = p % 2 ? 255 : 0;
  }
  const session = createLiquifySession(image, matte, replace);
  liquifyDab(session, image, 28, 24, 32, 24, 20, 0.7, 'push', matte, null, replace);
  const lock = createLiquifyLock(width, height);
  paintLiquifyLock(lock, width, height, 32, 24, 10);
  return { image, matte, replace, session, lock };
}

test('freeze brush has a solid core, smooth feather, and stable repeated dabs', () => {
  const mask = createLiquifyLock(41, 41);
  assert.ok(mask instanceof Uint8Array);
  assert.equal(paintLiquifyLock(mask, 41, 41, 20, 20, 10), true);
  assert.equal(mask[20 * 41 + 20], 255);
  assert.equal(mask[20 * 41 + 27], 255);
  assert.ok(mask[20 * 41 + 28] > mask[20 * 41 + 29]);
  assert.ok(mask[20 * 41 + 29] > 0);
  assert.equal(mask[20 * 41 + 30], 0);
  const previous = mask.slice();
  assert.equal(paintLiquifyLock(mask, 41, 41, 20, 20, 10), false);
  assert.deepEqual(mask, previous);
  assert.equal(paintLiquifyLock(mask, 41, 41, 20, 20, 10, 'erase'), true);
  assert.equal(mask[20 * 41 + 20], 0);
  assert.ok(mask[20 * 41 + 28] > 0, 'eraser keeps a feathered edge');
});

test('freeze brush clips at image edges and ignores invalid or off-image dabs', () => {
  const mask = createLiquifyLock(12, 8);
  assert.equal(paintLiquifyLock(mask, 12, 8, 0, 0, 5), true);
  assert.equal(mask[0], 255);
  assert.equal(mask[mask.length - 1], 0);
  const previous = mask.slice();
  for (const [x, y, radius] of [[-20, -20, 3], [NaN, 0, 5], [0, 0, 0], [0, 0, Infinity]]) {
    assert.equal(paintLiquifyLock(mask, 12, 8, x, y, radius), false);
  }
  assert.deepEqual(mask, previous);
});

for (const mode of ['push', 'bloat', 'pinch', 'restore']) {
  test(`${mode} preserves the current frozen pixels, matte, replacement mask, and field`, () => {
    const { image, matte, replace, session, lock } = fixture();
    const before = { data: image.data.slice(), matte: matte.slice(), replace: replace.slice(), fx: session.fx.slice(), fy: session.fy.slice() };
    for (let k = 0; k < 3; k++) liquifyDab(session, image, 25, 24, 32, 24, 22, 0.7, mode, matte, null, replace, null, lock);
    let changed = false;
    for (let p = 0; p < lock.length; p++) {
      if (lock[p] !== 255) {
        changed ||= session.fx[p] !== before.fx[p] || session.fy[p] !== before.fy[p];
        continue;
      }
      assert.deepEqual(image.data.subarray(p * 4, p * 4 + 4), before.data.subarray(p * 4, p * 4 + 4));
      assert.equal(matte[p], before.matte[p]);
      assert.equal(replace[p], before.replace[p]);
      assert.equal(session.fx[p], before.fx[p]);
      assert.equal(session.fy[p], before.fy[p]);
    }
    assert.ok(changed, 'unlocked region can still be edited');
  });
}

test('batched replay uses the same freeze and feather as interactive dabs', () => {
  const a = fixture(), b = fixture();
  const influence = (x) => x < 20 ? 0 : 0.8;
  const dabs = ['push', 'bloat', 'pinch', 'restore'].map((mode) => ({ x0: 25, y0: 24, x1: 32, y1: 24, radius: 22, strength: 0.7, mode }));
  for (const dab of dabs) {
    liquifyDab(a.session, a.image, dab.x0, dab.y0, dab.x1, dab.y1, dab.radius, dab.strength, dab.mode, a.matte, influence, a.replace, null, a.lock);
  }
  for (const _ of liquifyDabsSteps(b.session, b.image, [{ dabs, influence }], b.matte, b.replace, null, b.lock)) { /* finish replay */ }
  assert.deepEqual(b.session.fx, a.session.fx);
  assert.deepEqual(b.session.fy, a.session.fy);
  assert.deepEqual(b.image.data, a.image.data);
  assert.deepEqual(b.matte, a.matte);
  assert.deepEqual(b.replace, a.replace);
});

test('feather bytes attenuate displacement and a fully frozen replay leaves every output untouched', () => {
  const a = fixture(), b = fixture();
  a.session.fx.fill(0); a.session.fy.fill(0);
  b.session.fx.fill(0); b.session.fy.fill(0);
  b.lock.fill(128);
  liquifyDab(a.session, a.image, 31, 24, 32, 24, 22, 0.5, 'push');
  liquifyDab(b.session, b.image, 31, 24, 32, 24, 22, 0.5, 'push', null, null, null, null, b.lock);
  const p = 24 * 64 + 32;
  assert.ok(Math.abs(b.session.fx[p] / a.session.fx[p] - 127 / 255) < 1e-6);

  const c = fixture();
  c.lock.fill(255);
  const before = { image: c.image.data.slice(), matte: c.matte.slice(), replace: c.replace.slice(), fx: c.session.fx.slice(), fy: c.session.fy.slice() };
  const dabs = [{ x0: 20, y0: 24, x1: 32, y1: 24, radius: 30, strength: 1, mode: 'push' }];
  for (const _ of liquifyDabsSteps(c.session, c.image, [{ dabs }], c.matte, c.replace, null, c.lock)) { /* finish replay */ }
  assert.deepEqual(c.image.data, before.image);
  assert.deepEqual(c.matte, before.matte);
  assert.deepEqual(c.replace, before.replace);
  assert.deepEqual(c.session.fx, before.fx);
  assert.deepEqual(c.session.fy, before.fy);
});
