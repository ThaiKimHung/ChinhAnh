import assert from 'node:assert/strict';
import test from 'node:test';
import { computeSkinMask, getSkinMask, sampleSkinMask, toneFromFaces } from '../src/engine/skinMask.js';

// Colours measured on the sample portrait: skin, a warm bokeh blob, a cream shirt.
const SKIN = [205, 146, 128];
const BOKEH = [180, 158, 150]; // Cb ≈ 120, Cr ≈ 140
const SHIRT = [222, 205, 185];

function scene() {
  const w = 120, h = 90;
  const data = new Uint8ClampedArray(w * h * 4);
  let s = 11;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      const n = (s % 13) - 6; // fabric/skin texture noise
      const base = x < 40 ? BOKEH : x < 80 ? SKIN : SHIRT;
      data.set([base[0] + n, base[1] + n, base[2] + n, 255], (y * w + x) * 4);
    }
  }
  return { width: w, height: h, data };
}

test('skin is selected while a warm backdrop and a cream shirt are not', () => {
  const skin = computeSkinMask(scene());
  assert.ok(sampleSkinMask(skin, 60, 45) > 0.8, `skin ${sampleSkinMask(skin, 60, 45)}`);
  assert.ok(sampleSkinMask(skin, 15, 45) < 0.15, `bokeh ${sampleSkinMask(skin, 15, 45)}`);
  assert.ok(sampleSkinMask(skin, 105, 45) < 0.05, `shirt ${sampleSkinMask(skin, 105, 45)}`);
});

test('the mask is smooth: textured areas do not flicker on and off', () => {
  const skin = computeSkinMask(scene());
  let lo = 1, hi = 0;
  for (let y = 20; y < 70; y++) {
    for (let x = 90; x < 115; x++) {
      const v = sampleSkinMask(skin, x, y);
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
  }
  assert.ok(hi - lo < 0.05, `shirt mask range ${lo}..${hi}`);
});

function paint(w, h, colourAt) {
  const data = new Uint8ClampedArray(w * h * 4);
  let s = 7;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      const n = (s % 9) - 4;
      const c = colourAt(x, y);
      data.set([c[0] + n, c[1] + n, c[2] + n, 255], (y * w + x) * 4);
    }
  }
  return { width: w, height: h, data };
}

test('dark photos still get a skin mask', () => {
  const dark = (c) => c.map((v) => v * 0.33);
  const img = paint(120, 160, (x, y) => ((x - 60) ** 2 / 30 ** 2 + (y - 60) ** 2 / 40 ** 2 < 1 ? dark(SKIN) : dark([90, 100, 115])));
  const skin = computeSkinMask(img);
  assert.ok(sampleSkinMask(skin, 60, 60) > 0.6, `face ${sampleSkinMask(skin, 60, 60)}`);
});

test('a face is preferred over a larger beige top lower in the picture', () => {
  const face = [110, 75, 60]; // deeper skin tone
  const top = [150, 120, 95]; // beige top, similar hue but less red
  const img = paint(120, 160, (x, y) => {
    if ((x - 60) ** 2 / 22 ** 2 + (y - 50) ** 2 / 30 ** 2 < 1) return face;
    if (y > 95) return top;
    return [70, 75, 85];
  });
  const skin = computeSkinMask(img);
  assert.ok(sampleSkinMask(skin, 60, 50) > 0.6, `face ${sampleSkinMask(skin, 60, 50)}`);
  assert.ok(sampleSkinMask(skin, 60, 135) < 0.3, `top ${sampleSkinMask(skin, 60, 135)}`);
});

test('a photo that is skin-coloured all over (wood, sand) is not treated as skin', () => {
  const img = paint(120, 160, (x, y) => [196 + ((x * 7 + y * 3) % 20), 150 + ((x * 5) % 16), 120]);
  const skin = computeSkinMask(img);
  assert.ok(sampleSkinMask(skin, 60, 80) < 0.15, `wood ${sampleSkinMask(skin, 60, 80)}`);
});

test('overexposed (washed-out) photos still get a skin mask', () => {
  const wash = (c) => c.map((v) => v * 0.65 + 0.35 * 255);
  const img = paint(120, 160, (x, y) => {
    if ((x - 60) ** 2 / 30 ** 2 + (y - 60) ** 2 / 40 ** 2 < 1) return wash(SKIN);
    if (x < 8) return wash([20, 20, 25]); // some dark detail (hair) lifted by the wash
    return wash([90, 100, 115]);
  });
  const skin = computeSkinMask(img);
  assert.ok(sampleSkinMask(skin, 60, 60) > 0.6, `face ${sampleSkinMask(skin, 60, 60)}`);
  assert.ok(sampleSkinMask(skin, 100, 140) < 0.15, `backdrop ${sampleSkinMask(skin, 100, 140)}`);
});

test('the manual skin brush adds and removes regions on top of the automatic mask', async () => {
  const { createSkinOverride, paintSkinOverride, applySkinOverride, isSkinOverrideEmpty } = await import('../src/engine/skinMask.js');
  const img = scene(); // bokeh | skin | shirt, 120 × 90
  const skin = computeSkinMask(img);
  const override = createSkinOverride(120, 90);
  assert.equal(isSkinOverrideEmpty(override), true);
  assert.equal(applySkinOverride(skin, override), skin, 'an empty override changes nothing');
  for (let k = 0; k < 4; k++) {
    paintSkinOverride(override, 105, 45, 10, 1, 'add'); // the shirt is skin after all
    paintSkinOverride(override, 60, 45, 10, 1, 'remove'); // and this part of the skin is not
  }
  const edited = applySkinOverride(skin, override);
  assert.ok(sampleSkinMask(edited, 105, 45) > 0.9, `added ${sampleSkinMask(edited, 105, 45)}`);
  assert.ok(sampleSkinMask(edited, 60, 45) < 0.1, `removed ${sampleSkinMask(edited, 60, 45)}`);
  assert.ok(Math.abs(sampleSkinMask(edited, 75, 20) - sampleSkinMask(skin, 75, 20)) < 0.02, 'unpainted areas stay automatic');
});

test('an override painted on the working copy also applies at a larger export size', async () => {
  const { createSkinOverride, paintSkinOverride, applySkinOverride } = await import('../src/engine/skinMask.js');
  const small = createSkinOverride(120, 90);
  for (let k = 0; k < 4; k++) paintSkinOverride(small, 105, 45, 10, 1, 'add');
  const big = computeSkinMask(paint(360, 270, (x) => (x < 120 ? [180, 158, 150] : x < 240 ? SKIN : SHIRT)));
  const edited = applySkinOverride(big, small);
  assert.ok(sampleSkinMask(edited, 315, 135) > 0.9);
});

test('with a detected face the skin tone comes from the face, even when warmer areas dominate', async () => {
  const { computeSkinMask: compute } = await import('../src/engine/skinMask.js');
  // A small face high in the frame and a large warm-beige backdrop that wins without a face.
  const face = [205, 146, 128];
  const backdrop = [200, 165, 150]; // beige wall, Cr ≈ 147 vs 159 on the face
  const img = paint(160, 120, (x, y) => ((x - 30) ** 2 / 14 ** 2 + (y - 30) ** 2 / 18 ** 2 < 1 ? face : backdrop));
  const box = { x: (30 - 14) / 160, y: (30 - 18) / 120, w: 28 / 160, h: 36 / 120 };
  const withFace = compute(img, [box]);
  assert.ok(sampleSkinMask(withFace, 30, 34) > 0.8, `face ${sampleSkinMask(withFace, 30, 34)}`);
  assert.ok(sampleSkinMask(withFace, 120, 90) < 0.3, `backdrop ${sampleSkinMask(withFace, 120, 90)}`);
});

test('a quarter-turn preserves the skin prior on the neck and the cheek reference', () => {
  const W = 240, H = 180;
  const img = paint(W, H, (x, y) => {
    if (x >= 93 && x < 147 && y >= 42 && y < 62) return SKIN;
    if (x >= 107 && x < 135 && y >= 62 && y <= 141) return SKIN;
    return [90, 100, 115];
  });
  const rotated = { width: H, height: W, data: new Uint8ClampedArray(img.data.length) };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      rotated.data.set(img.data.subarray(i, i + 4), (x * H + H - 1 - y) * 4);
    }
  }
  const { x, y, w, h } = { x: 93 / W, y: 18 / H, w: 54 / W, h: 44 / H };
  const face = { x, y, w, h };
  const turnedBox = { x: 1 - y - h, y: x, w: h, h: w };
  const turned = {
    ...turnedBox,
    frame: [{ x: 1 - y, y: x }, { x: 1 - y, y: x + w }, { x: 1 - y - h, y: x }],
  };
  const screenMask = getSkinMask(rotated, [turnedBox]);
  const turnedMask = getSkinMask(rotated, [turned]);
  const neck = sampleSkinMask(getSkinMask(img, [face]), 121, 120);
  const rotatedNeck = sampleSkinMask(turnedMask, H - 1 - 120, 121);

  assert.ok(neck > 0.8 && Math.abs(neck - rotatedNeck) < 0.03, `neck before ${neck}, after ${rotatedNeck}`);
  assert.deepEqual(toneFromFaces(rotated, [turned]), toneFromFaces(img, [face]));
  assert.notEqual(screenMask, turnedMask);
});

test('multiple faces retain their own tones across different face sizes', () => {
  const img = paint(256, 128, (x) => x < 128 ? [200, 150, 135] : [100, 55, 35]);
  const faces = [{ x: 0.1, y: 0.15, w: 0.3, h: 0.7 }, { x: 0.6, y: 0.2, w: 0.25, h: 0.55 }];
  const group = computeSkinMask(img, faces);
  for (const [x, face] of [[64, faces[0]], [185, faces[1]]]) {
    const single = computeSkinMask(img, [face]);
    assert.ok(Math.abs(sampleSkinMask(group, x, 65) - sampleSkinMask(single, x, 65)) < 0.12);
  }
});

test('explicit invalidation refreshes cached blue and alpha edits', async () => {
  const { invalidateSkinMask } = await import('../src/engine/skinMask.js');
  const img = scene();
  const before = getSkinMask(img);
  assert.equal(getSkinMask(img), before);
  for (let i = 0; i < img.data.length; i += 4) {
    img.data[i + 2] = 255;
    img.data[i + 3] = 0;
  }
  invalidateSkinMask(img);
  const after = getSkinMask(img);
  assert.notEqual(after, before);
  assert.deepEqual(after.mask, computeSkinMask(img).mask);
  assert.ok(sampleSkinMask(after, 60, 45) < 0.05);
});

test('rotated groups preserve each person’s mask and body reach', () => {
  const width = 256, height = 128;
  const img = paint(width, height, (x) => x < 128 ? [200, 150, 135] : [100, 55, 35]);
  const faces = [{ x: 0.1, y: 0.15, w: 0.3, h: 0.7 }, { x: 0.6, y: 0.2, w: 0.25, h: 0.55 }];
  const rotated = { width: height, height: width, data: new Uint8ClampedArray(img.data.length) };
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    rotated.data.set(img.data.subarray(i, i + 4), (x * height + height - 1 - y) * 4);
  }
  const turnedFaces = faces.map(({ x, y, w, h }) => ({
    x: 1 - y - h, y: x, w: h, h: w,
    frame: [{ x: 1 - y, y: x }, { x: 1 - y, y: x + w }, { x: 1 - y - h, y: x }],
  }));
  const original = computeSkinMask(img, faces), turned = computeSkinMask(rotated, turnedFaces);
  for (const [x, y] of [[64, 65], [185, 65], [64, 105], [185, 105]]) {
    assert.ok(Math.abs(sampleSkinMask(original, x, y) - sampleSkinMask(turned, height - 1 - y, x)) < 0.06);
  }
});

test('an unreadable face falls back without corrupting another face tone', () => {
  const img = paint(256, 128, (x) => x < 128 ? [200, 150, 135] : [100, 55, 35]);
  const faces = [{ x: 0.1, y: 0.15, w: 0.3, h: 0.7 }, { x: 0.6, y: 0.2, w: 0.25, h: 0.55 }];
  for (let y = 45; y < 100; y++) for (let x = 155; x < 215; x++) img.data[(y * img.width + x) * 4 + 3] = 0;
  assert.equal(toneFromFaces(img, [faces[1]]), null);
  const group = computeSkinMask(img, faces), single = computeSkinMask(img, [faces[0]]);
  assert.ok(Math.abs(sampleSkinMask(group, 64, 65) - sampleSkinMask(single, 64, 65)) < 0.03);
  assert.ok(Number.isFinite(sampleSkinMask(group, 185, 105)));
});

test('pixel revision advances when an image is invalidated', async () => {
  const { getImageRevision, invalidateSkinMask } = await import('../src/engine/skinMask.js');
  const a = scene();
  const b = scene();
  assert.equal(getImageRevision(a), 0);
  invalidateSkinMask(a);
  invalidateSkinMask(a);
  assert.equal(getImageRevision(a), 2);
  assert.equal(getImageRevision(b), 0);
});

test('a brush stroke refreshes only the mask under it, and the whole mask afterwards', async () => {
  const { beginLiveStroke, endLiveStroke, invalidateSkinMask, rebuildSkinMask, settleSkinMask } = await import('../src/engine/skinMask.js');
  const img = scene();
  const before = getSkinMask(img);
  beginLiveStroke(img);
  // Paint a patch of shirt over the middle of the photo.
  const rect = { x0: 48, y0: 32, x1: 67, y1: 51 };
  const paintRect = (r) => {
    for (let y = r.y0; y <= r.y1; y++) {
      for (let x = r.x0; x <= r.x1; x++) img.data.set([40, 60, 120, 255], (y * img.width + x) * 4);
    }
    invalidateSkinMask(img, r);
  };
  paintRect(rect);
  const during = getSkinMask(img);
  assert.notEqual(during, before);
  assert.equal(getSkinMask(img), during, 'unchanged pixels reuse the mask');
  assert.ok(sampleSkinMask(during, 58, 42) < 0.1 && sampleSkinMask(before, 58, 42) > 0.8, 'painted pixels are no longer skin');
  const changed = [];
  during.mask.forEach((v, l) => { if (v !== before.mask[l]) changed.push([l % during.width, Math.floor(l / during.width)]); });
  for (const [x, y] of changed) {
    assert.ok(x >= 12 - 2 && x <= 16 + 2 && y >= 8 - 2 && y <= 12 + 2, `cell ${x},${y} is under the brush`);
  }
  // Two dabs before the next frame.
  paintRect({ x0: 0, y0: 0, x1: 9, y1: 9 });
  paintRect({ x0: img.width - 5, y0: img.height - 5, x1: img.width - 1, y1: img.height - 1 });
  const approximate = getSkinMask(img);
  endLiveStroke(img);
  assert.equal(getSkinMask(img), approximate, 'no pause when the stroke ends');
  assert.equal(await rebuildSkinMask(img), true);
  assert.deepEqual(getSkinMask(img).mask, computeSkinMask(img).mask);
  assert.equal(await rebuildSkinMask(img), false, 'nothing left to do');
  assert.equal(settleSkinMask(img), false);

  // A new dab while the mask is being rebuilt wins over the rebuild.
  beginLiveStroke(img);
  paintRect({ x0: 70, y0: 40, x1: 75, y1: 45 });
  const rebuilding = rebuildSkinMask(img);
  paintRect({ x0: 60, y0: 60, x1: 70, y1: 70 });
  assert.equal(await rebuilding, false);
  endLiveStroke(img);
  // Exporting right away does not wait for the background.
  assert.equal(settleSkinMask(img), true);
  assert.deepEqual(getSkinMask(img).mask, computeSkinMask(img).mask);
});

test('the effective mask is reused until the painted region changes', async () => {
  const { createSkinOverride, paintSkinOverride, getEffectiveSkinMask } = await import('../src/engine/skinMask.js');
  const img = scene();
  const override = createSkinOverride(img.width, img.height);
  paintSkinOverride(override, 30, 30, 20, 1, 'add');
  const first = getEffectiveSkinMask(img, override);
  assert.equal(getEffectiveSkinMask(img, override), first);
  paintSkinOverride(override, 30, 30, 20, 1, 'remove');
  const second = getEffectiveSkinMask(img, override);
  assert.notDeepEqual(second.mask, first.mask);
  assert.equal(getEffectiveSkinMask(img, null), getSkinMask(img));
});

test('a mask being prepared survives an older one that finishes first', async () => {
  const { isSkinMaskReady, prepareSkinMask } = await import('../src/engine/skinMask.js');
  const image = scene();
  const faces = [{ x: 0.35, y: 0.2, w: 0.3, h: 0.5 }];
  const before = prepareSkinMask(image);
  const after = prepareSkinMask(image, faces);
  await Promise.all([before, after]);
  assert.ok(isSkinMaskReady(image, faces));
  assert.deepEqual(getSkinMask(image, faces).mask, computeSkinMask(image, faces).mask);
});
