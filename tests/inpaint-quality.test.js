import test from 'node:test';
import assert from 'node:assert/strict';
import { advanceBrushStroke, createBrushStroke } from '../src/engine/brushStroke.js';
import { applyCloneStampStroke, inpaintMaskedRegion } from '../src/engine/inpaint.js';

function makeFixture(width, height, color, includes) {
  const truth = new Uint8ClampedArray(width * height * 4);
  const mask = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      truth.set(color(x, y), p * 4);
      mask[p] = Number(includes(x, y));
    }
  }
  const data = truth.slice();
  for (let p = 0; p < mask.length; p++) {
    if (mask[p]) data.set([235, 85, 152, 255], p * 4);
  }
  return { image: { width, height, data }, truth, mask };
}

function measure(fixture) {
  const { image, mask, truth } = fixture;
  let count = 0;
  let exact = 0;
  let absoluteError = 0;
  for (let p = 0; p < mask.length; p++) {
    const i = p * 4;
    if (!mask[p]) {
      assert.deepEqual(image.data.subarray(i, i + 4), truth.subarray(i, i + 4));
      continue;
    }
    count++;
    let error = 0;
    for (let c = 0; c < 3; c++) error += Math.abs(image.data[i + c] - truth[i + c]);
    if (error === 0) exact++;
    absoluteError += error;
    assert.equal(image.data[i + 3], truth[i + 3]);
  }
  return { exact: exact / count, meanError: absoluteError / (count * 3) };
}

test('object removal declines a mask without visible source pixels and leaves the image intact', () => {
  const fixture = makeFixture(24, 24, () => [31, 73, 121, 255], () => true);
  const before = fixture.image.data.slice();
  assert.equal(inpaintMaskedRegion(fixture.image, fixture.mask), false);
  assert.deepEqual(fixture.image.data, before);
  fixture.mask[0] = 0;
  fixture.image.data[3] = 0;
  before[3] = 0;
  assert.equal(inpaintMaskedRegion(fixture.image, fixture.mask), false);
  assert.deepEqual(fixture.image.data, before);
});

test('object removal reconstructs a smooth gradient at the image edge without a seam', () => {
  const fixture = makeFixture(
    96, 80,
    (x, y) => [60 + x, 30 + y, 20 + x + y, 255],
    (x, y) => (x - 92) ** 2 + (y - 40) ** 2 <= 20 ** 2,
  );
  assert.equal(inpaintMaskedRegion(fixture.image, fixture.mask), true);
  assert.ok(measure(fixture).meanError <= 1);
});

test('object removal keeps the alignment of repeated texture across a broad mask', () => {
  const fixture = makeFixture(
    192, 192,
    (x, y) => (Math.floor(x / 8) + Math.floor(y / 8)) % 2
      ? [230, 195, 130, 255]
      : [35, 60, 90, 255],
    (x, y) => (x - 96) ** 2 + (y - 96) ** 2 <= 60 ** 2,
  );
  assert.equal(inpaintMaskedRegion(fixture.image, fixture.mask), true);
  assert.ok(measure(fixture).exact >= 0.95);
});

test('object removal keeps a coarse 27-pixel checkerboard aligned', () => {
  const fixture = makeFixture(
    192, 168,
    (x, y) => (Math.floor(x / 27) + Math.floor(y / 27)) % 2
      ? [230, 195, 130, 255]
      : [35, 60, 90, 255],
    (x, y) => (x - 96) ** 2 + (y - 84) ** 2 <= 32 ** 2,
  );
  assert.equal(inpaintMaskedRegion(fixture.image, fixture.mask), true);
  assert.equal(measure(fixture).exact, 1);
});

test('inpainting distant spots uses local pixels around each spot on a large photo', () => {
  const fixture = makeFixture(
    2600, 1800,
    (x) => x < 1300 ? [81, 118, 148, 255] : [201, 182, 150, 255],
    (x, y) => (x < 10 && y < 10) || (x >= 2590 && y >= 1790),
  );
  assert.equal(inpaintMaskedRegion(fixture.image, fixture.mask), true);
  assert.deepEqual(fixture.image.data, fixture.truth);
});

test('distant spots do not borrow a different backdrop on a standard working-size photo', () => {
  const fixture = makeFixture(
    1600, 1200,
    (x, y) => x < 220 && y < 220 ? [80, 80, 80, 255] : [140, 140, 140, 255],
    (x, y) => (x >= 100 && x < 110 && y >= 100 && y < 110) || (x >= 1450 && x < 1463 && y >= 1040 && y < 1053),
  );
  assert.equal(inpaintMaskedRegion(fixture.image, fixture.mask), true);
  assert.deepEqual(fixture.image.data.slice((100 * 1600 + 100) * 4, (100 * 1600 + 101) * 4), new Uint8ClampedArray([80, 80, 80, 255]));
  assert.deepEqual(fixture.image.data, fixture.truth);
});

test('an unfillable distant spot leaves the entire image as it was', () => {
  const fixture = makeFixture(
    2600, 1800,
    (x, y) => x >= 2540 && y >= 1740 ? [0, 0, 0, 0] : [81, 118, 148, 255],
    (x, y) => (x < 10 && y < 10) || (x >= 2590 && y >= 1790),
  );
  const before = fixture.image.data.slice();
  assert.equal(inpaintMaskedRegion(fixture.image, fixture.mask), false);
  assert.deepEqual(fixture.image.data, before);
});

test('object removal keeps a strong diagonal crossing the rim of the selection', () => {
  const fixture = makeFixture(
    128, 108,
    (x, y) => y * 2 < x + 50 ? [227, 232, 242, 255] : [42, 52, 70, 255],
    (x, y) => (x - 118) ** 2 + (y - 82) ** 2 <= 19 ** 2,
  );
  assert.equal(inpaintMaskedRegion(fixture.image, fixture.mask), true);
  assert.ok(measure(fixture).exact >= 0.9);
});

test('object removal favors observed structure on an irregular striped background', () => {
  const fixture = makeFixture(
    160, 120,
    (x, y) => Math.floor((x + 0.018 * y * y) / 11) % 2
      ? [190 + x / 4, 118 + y / 3, 105, 255]
      : [75, 91, 68, 255],
    (x, y) => (x - 82) ** 2 + (y - 63) ** 2 <= 35 ** 2,
  );
  assert.equal(inpaintMaskedRegion(fixture.image, fixture.mask), true);
  assert.ok(measure(fixture).meanError <= 20);
});

test('clone stamp blends sampled transparency without spreading invisible RGB', () => {
  const { image } = makeFixture(24, 24, (x) => x < 8 ? [250, 250, 250, 0] : [60, 120, 180, 255], () => false);
  applyCloneStampStroke(image, 14, 12, -10, 0, 4, 0.5);
  const center = (12 * image.width + 14) * 4;
  assert.deepEqual([...image.data.subarray(center, center + 4)], [60, 120, 180, 128]);
});

test('mask dilation grows the brush mask by the requested radius only', async () => {
  const { dilateMask } = await import('../src/engine/inpaint.js');
  const mask = new Uint8Array(15 * 15);
  mask[7 * 15 + 7] = 1;
  const grown = dilateMask(mask, 15, 15, 2);
  assert.equal(grown[7 * 15 + 9], 1);
  assert.equal(grown[9 * 15 + 7], 1);
  assert.equal(grown[7 * 15 + 10], 0);
  assert.equal(grown[9 * 15 + 9], 0);
  assert.equal(mask[7 * 15 + 9], 0, 'input is not modified');
});

test('clone stamp with tone matching adopts the brightness around the destination', () => {
  const make = () => makeFixture(80, 40, (x) => (x < 40 ? [200, 200, 200, 255] : [150, 150, 150, 255]), () => false).image;
  const centre = (img) => img.data[(20 * 80 + 60) * 4];
  const plain = make();
  applyCloneStampStroke(plain, 60, 20, -40, 0, 8, 1);
  assert.ok(centre(plain) > 190, 'without tone matching the source brightness is copied');
  const matched = make();
  applyCloneStampStroke(matched, 60, 20, -40, 0, 8, 1, true);
  assert.ok(Math.abs(centre(matched) - 150) <= 6, `tone-matched centre is ${centre(matched)}`);
});

test('clone stamp carries the cutout into an invisible destination', async () => {
  const { applyCutoutMatte } = await import('../src/engine/cutout.js');
  const width = 24, height = 12;
  const data = new Uint8ClampedArray(width * height * 4);
  const matte = new Uint8ClampedArray(width * height);
  for (let p = 0; p < matte.length; p++) {
    const source = p % width < 8;
    data.set(source ? [200, 20, 10, 128] : [20, 40, 150, 255], p * 4);
    matte[p] = source ? 128 : 0;
  }
  const image = { width, height, data };
  applyCloneStampStroke(image, 16, 6, -12, 0, 4, 1, false, matte);
  applyCutoutMatte(image, matte, { feather: 0 });
  assert.deepEqual([...data.slice((6 * width + 16) * 4, (6 * width + 16) * 4 + 4)], [200, 20, 10, 64]);
});

test('clone stamp invalidates a warm skin mask when only blue changes', async () => {
  const { getSkinMask } = await import('../src/engine/skinMask.js');
  const width = 24, height = 12;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let p = 0; p < width * height; p++) data.set([190, 130, p % width < 8 ? 100 : 160, 255], p * 4);
  const image = { width, height, data };
  const before = getSkinMask(image);
  applyCloneStampStroke(image, 16, 6, -12, 0, 4, 1, false);
  assert.equal(data[(6 * width + 16) * 4 + 2], 100);
  assert.notStrictEqual(getSkinMask(image), before);
});

test('object removal continues a thin line across a masked area', () => {
  const fixture = makeFixture(80, 80,
    (_x, y) => y >= 39 && y <= 41 ? [30, 30, 30, 255] : [200, 200, 200, 255],
    (x, y) => x >= 35 && x <= 44 && y >= 35 && y <= 44);
  assert.equal(inpaintMaskedRegion(fixture.image, fixture.mask), true);
  assert.ok(measure(fixture).meanError < 5);
});

test('a very large area is filled in with the detail of its surroundings', async () => {
  const { inpaintMaskedRegion } = await import('../src/engine/inpaint.js');
  const size = 640;
  const image = { width: size, height: size, data: new Uint8ClampedArray(size * size * 4) };
  const mask = new Uint8Array(size * size);
  let seed = 7;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const grain = (seed >> 8) % 41 - 20;
      const left = x < size / 2;
      const p = y * size + x;
      const inside = x > 120 && x < 520 && y > 120 && y < 520;
      if (inside) mask[p] = 1;
      image.data.set(inside ? [255, 0, 255, 255] : left ? [60 + grain, 120 + grain, 70 + grain, 255] : [190 + grain, 170 + grain, 140 + grain, 255], p * 4);
    }
  }
  assert.ok(mask.reduce((a, b) => a + b) > 150_000);
  const outside = image.data.slice();
  assert.equal(inpaintMaskedRegion(image, mask), true);
  let grainy = 0, total = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const p = y * size + x, i = p * 4;
      if (!mask[p]) {
        for (let c = 0; c < 4; c++) assert.equal(image.data[i + c], outside[i + c]);
        continue;
      }
      const [r, g, b] = image.data.subarray(i, i + 3);
      assert.ok(g > 85 && g < 205 && r < 225 && b < 180, `pixel ${x},${y}: ${r},${g},${b}`);
      total++;
      if (Math.abs(g - image.data[i - 3]) > 3) grainy++;
    }
  }
  assert.ok(grainy / total > 0.5, `only ${grainy / total} of the fill has grain`);
});

test('a clone stroke that leaves the photo and comes back paints no more than one that turns at the edge', () => {
  const run = path => {
    const width = 200, height = 100;
    const image = { width, height, data: new Uint8ClampedArray(width * height * 4).map((_, i) => i % 4 === 3 || (i >> 2) % width < 60 ? 255 : 0) };
    const stroke = createBrushStroke(path[0], 50, 20);
    let dabs = 0;
    for (const x of path.slice(1)) advanceBrushStroke(stroke, x, 50, (fromX, fromY, toX, toY) => {
      dabs++;
      applyCloneStampStroke(image, toX, toY, -130, 0, 20, .3);
    });
    return { dabs, value: image.data[(50 * width + 175) * 4] };
  };
  const out = run([160, 240, 241, 242, 243, 244, 180]), edge = run([160, 199, 180]);
  assert.ok(out.dabs <= 20, `${out.dabs} dabs`);
  assert.ok(Math.abs(out.value - edge.value) <= 40, `${out.value} instead of about ${edge.value}`);
});
