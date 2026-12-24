import assert from 'node:assert/strict';
import test from 'node:test';
import { convertProfile, unclippedConversion } from '../src/engine/colorProfiles.js';
import { preparePhoto16, preparePhoto16Async, reducedDepthTools } from '../src/engine/edit16.js';
import { hydrateSession, serializeSession, snapshotBuffers, snapshotLiveSession } from '../src/engine/drafts.js';
import { getTransformedSize } from '../src/engine/exportImage.js';
import { applySkinBrushStroke, DEFAULT_ADJUSTMENTS, processImage16 } from '../src/engine/imagePipeline.js';
import { applyCloneStampStroke, cloneOffset } from '../src/engine/inpaint.js';
import { createLiquifySession, liquifyDab, liquifyDabsSteps } from '../src/engine/liquify.js';
import { brushOrigins, createOriginMap, forgetOrigins, keptShare, movedShare, transformOrigins } from '../src/engine/originMap.js';
import { pastePatch } from '../src/engine/patch.js';
import { invalidateSkinMask } from '../src/engine/skinMask.js';

globalThis.ImageData ??= class ImageData {
  constructor(data, width, height) {
    this.data = typeof data === 'number' ? new Uint8ClampedArray(data * width * 4) : data;
    this.width = typeof data === 'number' ? data : width;
    this.height = typeof data === 'number' ? width : height;
  }
};

const S = 160; // side of the working copy
/** A sky: steps far finer than the 257 words of an 8-bit level. */
const sky = (x, y) => [20001 + x * 41 + y * 13, 30011 + y * 37, 41013 + x * 17 + y * 9];
const texture = (x, y) => [30000 + 9000 * Math.sin(x / 3.1 + y / 7) + 5000 * Math.sin(y / 2.3), 28000 + 8000 * Math.sin(x / 4 - y / 5), 25000 + x * 40].map(Math.round);

function photo16(width, height, at) {
  const data = new Uint16Array(width * height * 4);
  for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i += 4) data.set([...at(x, y), 65535], i);
  return { width, height, data, colorSpace: 'srgb' };
}

/** The 8-bit copy: each pixel is the mean of a scale × scale square. */
function shrink({ width: w, height: h, data }, scale = 1) {
  const width = w / scale, height = h / scale;
  const out = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < out.length; i++) {
    const x = (i >> 2) % width, y = Math.floor((i >> 2) / width);
    let sum = 0;
    for (let v = 0; v < scale; v++) for (let u = 0; u < scale; u++) sum += data[((y * scale + v) * w + x * scale + u) * 4 + i % 4];
    out[i] = sum / scale ** 2 / 257;
  }
  return new ImageData(out, width, height);
}
const blank = ({ width, height }) => new ImageData(width, height);
const copy = ({ data, width, height }) => new ImageData(data.slice(), width, height);

/** An open 16-bit photo of `scale` times the working size, with the state the editor keeps for it. */
function open(at = sky, scale = 1, tracked = true, colorSpace = 'srgb') {
  const base = photo16(S * scale, S * scale, (x, y) => at((x + 0.5) / scale - 0.5, (y + 0.5) / scale - 0.5));
  base.colorSpace = colorSpace;
  const origData = shrink({ ...base, data: convertProfile(base.data, colorSpace, 'srgb') }, scale);
  return { base, scale, origData, workData: copy(origData), replaceMask: new Uint8ClampedArray(S * S),
    originMap: tracked ? createOriginMap(S * S) : null, geometry: [] };
}

function clone(doc, { x, y, dx, dy, radius = 14, strength = 1, tone = true, steps = 12 }) {
  for (let k = 0; k <= steps; k++) {
    applyCloneStampStroke(doc.workData, x + k * 2, y, dx, dy, radius, strength, tone, null, doc.replaceMask, doc.originMap);
  }
}

function push(doc, x, y, dabs = 8, radius = 30) {
  const session = createLiquifySession(doc.workData, null, doc.replaceMask, null, doc.originMap);
  for (let k = 0; k < dabs; k++) liquifyDab(session, doc.workData, x + k * 3, y, x + k * 3 + 3, y + 1, radius, 0.8, 'push', null, null, doc.replaceMask);
  return session;
}

function erase(doc, x0, y0, side) {
  const mask = new Uint8Array(S * S);
  for (let y = y0; y < y0 + side; y++) for (let x = x0; x < x0 + side; x++) {
    const p = y * S + x;
    mask[p] = 1;
    doc.replaceMask[p] = 255;
    doc.workData.data.set([90, 100, 110], p * 4);
  }
  if (doc.originMap) forgetOrigins(doc.originMap, mask);
  invalidateSkinMask(doc.workData); // as every edit does
}

function exported({ base, origData, workData, replaceMask, originMap, geometry = [], scale }, untracked = false) {
  const { width, height } = workData;
  const full = new ImageData(width * scale, height * scale);
  return preparePhoto16({ bits: 16, base }, { workData: full, geometry,
    retouch: { origData, workData, replaceMask, originMap: untracked ? null : originMap } });
}

const words = ({ data, width }, x, y) => [...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 3)];

/**
 * How far steps between neighbours are from those of the source, at most, and the number of levels.
 * `slope` is what the change of tone itself adds per pixel (a mirrored copy is fitted to its surroundings).
 */
function steps(image, box, sourceAt, slope = [0, 0, 0]) {
  let worst = 0;
  const levels = new Set();
  for (let y = box.y0; y < box.y1; y++) {
    for (let x = box.x0; x < box.x1; x++) {
      const now = words(image, x, y), next = words(image, x + 1, y);
      const was = sourceAt(x, y), wasNext = sourceAt(x + 1, y);
      for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(next[c] - now[c] - (wasNext[c] - was[c]) - slope[c]));
      levels.add(now[0]);
    }
  }
  return { worst, levels: levels.size };
}

for (const scale of [1, 3]) {
  test(`a tone-matched clone keeps the 16-bit steps of its source, ${scale}x`, () => {
    const doc = open(sky, scale);
    clone(doc, { x: 40, y: 50, dx: 60, dy: 50 });
    const { colorInfo, warning } = exported(doc);
    const box = { x0: 42 * scale, x1: 62 * scale, y0: 45 * scale, y1: 55 * scale };
    const source = (x, y) => words(doc.base, x + 60 * scale, y + 50 * scale);
    const { worst, levels } = steps(colorInfo.base, box, source);
    assert.ok(worst <= 40, `${worst} words off between neighbours, an 8-bit step is 257`);
    assert.ok(levels > 150, `${levels} levels`);
    assert.equal(warning, undefined);
    for (let y = box.y0; y < box.y1; y++) for (let x = box.x0; x < box.x1; x++) {
      const p = Math.floor(y / scale) * S + Math.floor(x / scale);
      const got = words(colorInfo.base, x, y);
      for (let c = 0; c < 3; c++) assert.ok(Math.abs(got[c] - doc.workData.data[p * 4 + c] * 257) < 2.5 * 257, 'as on screen');
    }
  });

  for (const flip of [false, true]) {
    test(`a tone-matched ${flip ? 'mirrored ' : ''}patch keeps the 16-bit steps of its source, ${scale}x`, () => {
      const doc = open(sky, scale);
      pastePatch(doc.workData, { x: 90, y: 90, w: 50, h: 40 }, -70, -60, { feather: 6, toneMatch: true, flip, replaceMask: doc.replaceMask, originMap: doc.originMap });
      const { colorInfo, warning } = exported(doc);
      const box = { x0: 32 * scale, x1: 57 * scale, y0: 42 * scale, y1: 58 * scale };
      const source = (x, y) => words(doc.base, flip ? 160 * scale - 1 - x : x + 70 * scale, y + 60 * scale);
      const { worst, levels } = steps(colorInfo.base, box, source, flip ? [82 / scale, 0, 34 / scale] : undefined);
      assert.ok(worst <= 40, `${worst} words off between neighbours`);
      assert.ok(levels > 150, `${levels} levels`);
      assert.equal(warning, undefined);
    });
  }
}

/** Mean distance to `ideal` of the export and of the 8-bit samples, in words, where the picture was moved. */
function errors(doc, image, ideal) {
  let deep = 0, plain = 0, n = 0, worst = 0;
  for (let y = 4; y < S - 4; y++) for (let x = 4; x < S - 4; x++) {
    const p = y * S + x;
    if (!doc.replaceMask[p]) continue;
    const want = ideal(x, y, p);
    if (!want) continue;
    const got = words(image, x, y);
    for (let c = 0; c < 3; c++) {
      deep += Math.abs(got[c] - want[c]);
      worst = Math.max(worst, Math.abs(got[c] - want[c]));
      plain += Math.abs(doc.workData.data[p * 4 + c] * 257 - want[c]);
    }
    n += 3;
  }
  assert.ok(n > 300);
  return { deep: deep / n, plain: plain / n, worst };
}

test('liquify on a smooth sky follows a true 16-bit warp, not its 8-bit samples', (t) => {
  const doc = open();
  const { fx, fy } = push(doc, 60, 80);
  const { colorInfo, warning } = exported(doc);
  const { deep, plain, worst } = errors(doc, colorInfo.base, (x, y, p) => sky(x + fx[p], y + fy[p]));
  t.diagnostic(`export ${deep.toFixed(1)}, worst ${worst.toFixed(1)}, 8-bit samples ${plain.toFixed(1)} words off`);
  assert.ok(deep < plain / 8, `${deep} against ${plain}`);
  assert.ok(worst < 40, `${worst}`);
  assert.equal(warning, undefined);
});

test('liquify after a clone, and a clone of a clone, still read the first source', () => {
  const doc = open();
  clone(doc, { x: 40, y: 50, dx: 60, dy: 50, tone: false });
  const { fx, fy } = push(doc, 45, 50, 4, 16);
  const box = { x0: 44, x1: 62, y0: 45, y1: 56 };
  const source = (x, y) => sky(x + fx[y * S + x] + 60, y + fy[y * S + x] + 50);
  assert.ok(fx[50 * S + 52] < -2, 'moved');
  const { worst } = steps(exported(doc).colorInfo.base, box, source);
  assert.ok(worst < 40, `${worst} words off between neighbours`);

  const twice = open();
  clone(twice, { x: 40, y: 50, dx: 60, dy: 50, tone: false });
  clone(twice, { x: 40, y: 120, dx: 0, dy: -70, radius: 8, tone: false });
  const middle = (120 * S + 52) * 3;
  assert.deepEqual([...twice.originMap.slice(middle, middle + 2)], [60 * 8, -20 * 8]);
  const image = exported(twice).colorInfo.base;
  for (let x = 45; x < 60; x++) assert.ok(Math.abs(words(image, x, 120)[0] - sky(x + 60, 100)[0]) < 20);
});

test('a batch of liquify dabs records the same origins as the dabs one by one', () => {
  const single = open(), batch = open();
  clone(single, { x: 40, y: 50, dx: 60, dy: 50 });
  clone(batch, { x: 40, y: 50, dx: 60, dy: 50 });
  const dabs = [0, 1, 2].map(k => ({ x0: 50 + k * 4, y0: 50, x1: 54 + k * 4, y1: 52, radius: 20, strength: 0.7, mode: 'push' }));
  const session = createLiquifySession(single.workData, null, single.replaceMask, null, single.originMap);
  for (const d of dabs) liquifyDab(session, single.workData, d.x0, d.y0, d.x1, d.y1, d.radius, d.strength, d.mode, null, null, single.replaceMask);
  const steps = liquifyDabsSteps(createLiquifySession(batch.workData, null, batch.replaceMask, null, batch.originMap),
    batch.workData, [{ dabs }], null, batch.replaceMask);
  while (!steps.next().done);
  assert.deepEqual(batch.originMap, single.originMap);
  assert.deepEqual(batch.workData.data, single.workData.data);
});

test('the soft rim of a clone shows neither a seam nor a ghost of what it covers, 3x', () => {
  const thing = (x, y) => (Math.hypot(x - 52, y - 50) < 5 ? [3001, 4001, 5001] : sky(x, y));
  const doc = open(thing, 3);
  clone(doc, { x: 40, y: 50, dx: 0, dy: 60, tone: true });
  const { data, width } = exported(doc).colorInfo.base;
  let worst = 0;
  for (let y = 25 * 3; y < 75 * 3; y++) for (let x = 20 * 3; x < 85 * 3; x++) for (const step of [4, width * 4]) {
    const i = (y * width + x) * 4;
    for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(data[i + step + c] - data[i + c]));
  }
  assert.ok(worst < 300, `a step of ${worst} words`);
});

test('an erase after a clone has no origin; a small one beside a large liquify is reported', () => {
  const doc = open();
  clone(doc, { x: 40, y: 50, dx: 60, dy: 50 });
  assert.equal(exported(doc).warning, undefined);
  assert.deepEqual(reducedDepthTools(doc), []);
  push(doc, 80, 100, 10, 60);
  assert.equal(exported(doc).warning, undefined);
  erase(doc, 48, 48, 6);
  const { colorInfo, warning } = exported(doc);
  assert.deepEqual(words(colorInfo.base, 50, 50), [90 * 257, 100 * 257, 110 * 257]);
  assert.match(warning, /xóa/i);
  assert.doesNotMatch(warning, /nắn|sao chép/i);
  assert.equal(reducedDepthTools(doc).length, 1);
  assert.match(reducedDepthTools(doc)[0], /xóa/);
});

test('soft rims of two copies that meet are not taken for generated content', () => {
  for (const scale of [1, 3]) {
    const doc = open(sky, scale);
    clone(doc, { x: 40, y: 50, dx: 60, dy: 50 });
    clone(doc, { x: 44, y: 66, dx: 50, dy: -40 });
    assert.equal(exported(doc).warning, undefined);
    assert.deepEqual(reducedDepthTools(doc), []);
  }
});

test('liquify that starts at the edge of the photo keeps its 16-bit steps and blames no crop', () => {
  for (const [scale, x, y, dx, dy] of [[1, 2, 80, 6, 1], [1, 157, 80, -6, 1], [1, 80, 2, 1, 6], [3, 2, 80, 6, 1], [3, 80, 157, 1, -6]]) {
    const doc = open(sky, scale);
    const session = createLiquifySession(doc.workData, null, doc.replaceMask, null, doc.originMap);
    for (let k = 0; k < 6; k++) liquifyDab(session, doc.workData, x + k * dx, y + k * dy, x + (k + 1) * dx, y + (k + 1) * dy, 30, 0.8, 'push', null, null, doc.replaceMask);
    const { colorInfo, warning } = exported(doc);
    assert.equal(warning, undefined, `${scale}x from ${x},${y}`);
    assert.deepEqual(reducedDepthTools(doc), []);
    let worst = 0, n = 0;
    for (let v = 0; v < S; v++) for (let u = 0; u < S; u++) {
      const p = v * S + u;
      if (!doc.replaceMask[p]) continue;
      const at = (value) => Math.min(S - 1, Math.max(0, value));
      const want = sky(at(u + session.fx[p]), at(v + session.fy[p]));
      const middle = (scale - 1) / 2;
      const got = words(colorInfo.base, u * scale + middle, v * scale + middle);
      n++;
      for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(got[c] - want[c]));
    }
    assert.ok(n > 300);
    assert.ok(worst < 64, `${worst} words off, ${scale}x from ${x},${y}`);
  }
});

test('a clone onto a much brighter or darker area keeps its 16-bit steps, and nothing warns', () => {
  // Levels of the source and of the place it is copied to.
  for (const [from, to] of [[40, 100], [40, 140], [200, 60]]) {
    const at = (x, y) => sky(x, y).map((v, c) => v - sky(0, 0)[c] + (x < 80 ? to : from) * 257);
    const doc = open(at);
    clone(doc, { x: 30, y: 50, dx: 70, dy: 50 });
    const { colorInfo, warning } = exported(doc);
    const { worst, levels } = steps(colorInfo.base, { x0: 32, x1: 52, y0: 45, y1: 55 }, (x, y) => words(doc.base, x + 70, y + 50));
    assert.ok(worst <= 40, `${from} to ${to}: ${worst} words off between neighbours`);
    assert.ok(levels > 150, `${from} to ${to}: ${levels} levels`);
    assert.equal(warning, undefined, `${from} to ${to}`);
    assert.deepEqual(reducedDepthTools(doc), []);
    // The copy took on the tone of its new place.
    assert.ok(Math.abs(words(colorInfo.base, 42, 50)[0] / 257 - to) < 12);
  }
});

// Colours that sRGB does not have: the green of Adobe RGB and the red of Display P3.
const vivid = {
  adobeRGB: (x, y) => [3000 + x * 40, 60000 - x * 8 + y * 9, 2500 + y * 30],
  displayP3: (x, y) => [60000 - x * 8 + y * 9, 3000 + x * 40, 2500 + y * 30],
};

/** The words of a picture as sRGB without its limits, in which equal distances look alike. */
function unlimited({ data, width, height, colorSpace }) {
  const values = Float64Array.from(data);
  unclippedConversion(colorSpace, 'srgb')(values);
  return { data: values, width, height };
}

for (const [space, at] of Object.entries(vivid)) for (const scale of [1, 3]) for (const tracked of [true, false]) {
  const name = `${space}, ${scale}x${tracked ? '' : ', without a map'}`;
  const near = (got, want, slack, where) => got.forEach((v, c) => assert.ok(Math.abs(v - want[c]) <= slack, `${where}: ${got} for ${want}`));

  test(`a clone of a colour outside sRGB equals its source: ${name}`, () => {
    // The matcher needs something to follow: the brightest channel gets a texture.
    const wave = (x, y) => (texture(x, y)[0] - 45000) * 0.8;
    const doc = open(tracked ? at : (x, y) => at(x, y).map((v) => Math.round(v > 50000 ? v + wave(x, y) : v)), scale, tracked, space);
    clone(doc, { x: 40, y: 50, dx: 60, dy: 50, tone: false });
    const { base } = exported(doc).colorInfo;
    assert.equal(base.colorSpace, space);
    const now = unlimited(base), was = unlimited(doc.base);
    for (let y = 47 * scale; y < 54 * scale; y++) for (let x = 46 * scale; x < 58 * scale; x++) {
      const u = x + 60 * scale, v = y + 50 * scale;
      // The matcher has to guess the shares from what sRGB shows; a mapped share is one of 255 steps.
      near(words(now, x, y), words(was, u, v), tracked ? 32 : 5500, `${x},${y}`);
      if (tracked && y >= 49 * scale && y < 52 * scale) near(words(now, x, y), words(was, u, v), 8, `${x},${y}`);
    }
    assert.deepEqual(base.data.slice(0, 20 * scale * S * scale * 4), doc.base.data.slice(0, 20 * scale * S * scale * 4));
  });

  test(`smoothing and small changes of tone leave a colour outside sRGB what it is: ${name}`, () => {
    const doc = open(at, scale, tracked, space);
    for (let k = 0; k < 12; k++) applySkinBrushStroke(doc.workData, doc.origData, 50 + k * 2, 50, 14, 0.8, 'smooth', null, doc.replaceMask);
    for (let y = 90; y < 110; y++) for (let x = 90; x < 110; x++) for (let c = 0; c < 3; c++) doc.workData.data[(y * S + x) * 4 + c] += 2;
    assert.notDeepEqual(doc.workData.data, doc.origData.data);
    const now = unlimited(exported(doc).colorInfo.base), was = unlimited(doc.base);
    for (let y = 0; y < S * scale; y++) for (let x = 0; x < S * scale; x++) near(words(now, x, y), words(was, x, y), 2 * 257 + 3, `${x},${y}`);
    const p = (100 * S + 100) * 4; // a channel that is full on screen cannot get brighter
    const want = words(was, 100 * scale, 100 * scale).map((v, c) => v + (doc.workData.data[p + c] - doc.origData.data[p + c]) * 257);
    near(words(now, 100 * scale, 100 * scale), want, 3, 'brighter');
  });
}

for (const [space, at] of Object.entries(vivid)) {
  test(`tone match, liquify and soft rims keep a colour outside sRGB without a step: ${space}`, () => {
    for (const scale of [1, 3]) {
      const doc = open(at, scale, true, space);
      clone(doc, { x: 40, y: 50, dx: 60, dy: 50 });
      const { fx, fy } = push(doc, 60, 110);
      const { colorInfo: { base }, warning } = exported(doc);
      assert.equal(warning, undefined);
      const middle = (scale - 1) / 2;
      for (let y = 85; y < 135; y++) for (let x = 35; x < 115; x++) {
        const p = y * S + x, want = at(x + fx[p], y + fy[p]);
        words(base, x * scale + middle, y * scale + middle).forEach((v, c) => assert.ok(Math.abs(v - want[c]) < 64, `${scale}x ${x},${y}: ${v} for ${want[c]}`));
      }
      let worst = 0;
      const row = base.width * 4, { data } = unlimited(base);
      for (let y = 0; y < base.height - 1; y++) for (let x = 0; x < base.width - 1; x++) for (const step of [4, row]) for (let c = 0; c < 3; c++) {
        const i = y * row + x * 4 + c;
        worst = Math.max(worst, Math.abs(data[i + step] - data[i]));
      }
      assert.ok(worst < 600, `a step of ${worst} words, ${scale}x`);
    }
  });

  test(`made up content is sRGB and is converted to the photo's space: ${space}`, () => {
    const doc = open(at, 1, true, space);
    erase(doc, 48, 48, 12);
    const { colorInfo, warning } = exported(doc);
    assert.match(warning, /xóa/i);
    const want = convertProfile(Uint16Array.of(90 * 257, 100 * 257, 110 * 257, 65535), 'srgb', space);
    words(colorInfo.base, 53, 53).forEach((v, c) => assert.ok(Math.abs(v - want[c]) <= 1));
    assert.deepEqual(words(colorInfo.base, 20, 20), words(doc.base, 20, 20));
  });

  test(`a change of tone for the whole photo goes to sRGB, and says so when that costs colour: ${space}`, () => {
    for (const [picture, lost] of [[at, true], [(x, y) => [30000 + x * 9, 28000 + y * 9, 26000], false]]) {
      const doc = open(picture, 1, true, space);
      const { colorInfo, warning } = preparePhoto16({ bits: 16, base: doc.base }, { workData: doc.workData, adjustments: { ...DEFAULT_ADJUSTMENTS, exposure: 10 } });
      assert.equal(colorInfo.base.colorSpace, 'srgb');
      const plain = { ...doc.base, data: convertProfile(doc.base.data, space, 'srgb') };
      const want = processImage16(plain, { ...DEFAULT_ADJUSTMENTS, exposure: 10 }).data;
      assert.ok(colorInfo.base.data.every((v, i) => Math.abs(v - want[i]) <= 3));
      if (lost) assert.match(warning, /sRGB/);
      else assert.equal(warning, undefined);
    }
  });
}

test('content that is not what its origin holds stays as on screen', () => {
  const doc = open(texture, 3);
  clone(doc, { x: 40, y: 50, dx: 60, dy: 50, tone: false });
  for (let y = 44; y < 56; y++) for (let x = 44; x < 60; x++) doc.workData.data.set([(x * 97 + y * 41) % 256, 230, 5], (y * S + x) * 4);
  const { colorInfo, warning } = exported(doc);
  for (let y = 47 * 3 + 1; y < 53 * 3; y += 3) for (let x = 47 * 3 + 1; x < 57 * 3; x += 3) {
    const p = ((y - 1) / 3 * S + (x - 1) / 3) * 4;
    words(colorInfo.base, x, y).forEach((v, c) => assert.ok(Math.abs(v - doc.workData.data[p + c] * 257) <= 257, `${x},${y}`));
  }
  assert.match(warning, /8 bit/);
});

test('heal and restore brushes change the origins as they change the pixels', () => {
  for (const mode of ['heal', 'restore']) {
    const doc = open(texture);
    if (mode === 'restore') doc.replaceMask.fill(255);
    const map = createOriginMap(S * S);
    if (mode === 'restore') forgetOrigins(map, new Uint8Array(S * S).fill(1));
    applySkinBrushStroke(doc.workData, doc.origData, 50, 60, 20, 0.8, mode, null, doc.replaceMask);
    brushOrigins(map, S, S, 50, 60, 20, 0.8, mode);
    for (let p = 0; p < S * S; p++) {
      assert.equal(movedShare(map, p), 0);
      assert.ok(Math.abs(1 - keptShare(map, p) - doc.replaceMask[p] / 255) < 0.006, `${mode} ${p}`);
    }
  }
});

test('undo steps, drafts and photo switches carry the map; one that does not fit is dropped', async () => {
  const doc = { ...open(), cutoutAlpha: null, skinOverride: null };
  const entry = (previous) => ({ ...snapshotBuffers(doc, previous), origData: doc.origData, designLayers: [] });
  const history = [entry()];
  assert.equal(history[0].originMap, undefined, 'an empty map is not kept');
  clone(doc, { x: 40, y: 50, dx: 60, dy: 50 });
  history.push(entry(history[0]));
  const cloned = doc.originMap.slice();
  const before = exported(doc);
  erase(doc, 45, 45, 10);
  history.push(entry(history[1]));
  assert.notDeepEqual(doc.originMap, cloned);
  assert.deepEqual(history[1].originMap, cloned, 'undo');
  assert.deepEqual(history[2].originMap, doc.originMap, 'redo');
  assert.deepEqual(exported({ ...doc, ...history[1] }).colorInfo.base, before.colorInfo.base);
  assert.equal(entry(history[2]).originMap, history[2].originMap, 'an unchanged map is shared');

  const session = snapshotLiveSession({ ...doc, history, historyIdx: 2 });
  assert.equal(session.originMap, history[2].originMap);
  globalThis.document ??= { createElement: () => ({ getContext: () => null }) };
  const load = (saved) => hydrateSession(structuredClone(serializeSession(saved)));
  const loaded = await load(session);
  assert.deepEqual(loaded.originMap, doc.originMap);
  assert.deepEqual(loaded.history[1].originMap, cloned);
  assert.equal((await load({ ...session, originMap: new Int16Array(9) })).originMap, undefined);

  const old = await load({ ...session, originMap: undefined, history: [] });
  assert.equal(old.originMap, undefined);
  assert.deepEqual(exported({ ...doc, ...old }), exported(doc, true), 'an old draft uses the matcher');
  assert.deepEqual(exported({ ...doc, originMap: new Int16Array(9) }), exported(doc, true));
});

test('the export that lets the page react gives the same picture', async () => {
  const { base, workData, origData, replaceMask, originMap } = open();
  clone({ workData, replaceMask, originMap }, { x: 40, y: 50, dx: 60, dy: 50 });
  const args = [{ bits: 16, base }, { workData, retouch: { workData, origData, replaceMask, originMap } }];
  assert.deepEqual(await preparePhoto16Async(...args), preparePhoto16(...args));
});

test('an 8-bit photo gets no map from any tool or snapshot, and the same pixels', () => {
  const plain = { ...open(sky, 1, false), cutoutAlpha: null, skinOverride: null }, tracked = open();
  for (const doc of [plain, tracked]) {
    clone(doc, { x: 40, y: 50, dx: 60, dy: 50 });
    pastePatch(doc.workData, { x: 90, y: 90, w: 50, h: 40 }, -70, 10, { replaceMask: doc.replaceMask, originMap: doc.originMap });
    push(doc, 60, 80);
  }
  assert.deepEqual(plain.workData.data, tracked.workData.data);
  assert.deepEqual(plain.replaceMask, tracked.replaceMask);
  assert.ok(!('originMap' in snapshotBuffers(plain)));
  const session = createLiquifySession(plain.workData, null, plain.replaceMask, null, plain.originMap);
  assert.ok(!session.originMap && !session.baseOrigins);
});

test('crop, flip and turns move the map with the picture', () => {
  const W = 160, H = 100;
  const operations = [
    { type: 'crop', rect: { x: 10, y: 20, w: 75, h: 70 } },
    { type: 'flip', direction: 'h' },
    { type: 'flip', direction: 'v' },
    { type: 'rotate', degrees: 90 },
    { type: 'rotate', degrees: -90 },
    { type: 'straighten', angle: 7 },
  ];
  // A picture whose pixels name their own place, so that content + offset can be checked anywhere.
  const place = photo16(W, H, (x, y) => [1000 + x * 100, 1000 + y * 100, 500]);
  for (const operation of operations) {
    const map = createOriginMap(W * H);
    for (let y = 30; y < 70; y++) for (let x = 40; x < 80; x++) map.set([30 * 8, 12 * 8 + 4, 0xffff], (y * W + x) * 3);
    const moved = preparePhoto16({ bits: 16, base: place }, { workData: blank(getTransformedSize(place, [operation])), geometry: [operation] }).colorInfo.base;
    const out = transformOrigins(map, place, operation);
    assert.equal(out.length, moved.width * moved.height * 3);
    let n = 0;
    for (let y = 1; y < moved.height - 1; y++) for (let x = 1; x < moved.width - 1; x++) {
      const p = y * moved.width + x;
      const [px, py] = words(moved, x, y).map(v => (v - 1000) / 100);
      if (px < 42 || px > 77 || py < 32 || py > 67) {
        if (px < 38 || px > 81 || py < 28 || py > 71) assert.equal(out[p * 3 + 2], 0);
        continue;
      }
      const u = x + out[p * 3] / 8, v = y + out[p * 3 + 1] / 8;
      if (u < 0 || v < 0 || u > moved.width - 2 || v > moved.height - 2) continue;
      n++;
      const u0 = Math.floor(u), v0 = Math.floor(v);
      const mix = c => [0, 1, 2, 3].reduce((sum, k) => sum + words(moved, u0 + (k & 1), v0 + (k >> 1))[c]
        * (k & 1 ? u - u0 : 1 - u + u0) * (k & 2 ? v - v0 : 1 - v + v0), 0);
      assert.ok(Math.abs((mix(0) - 1000) / 100 - px - 30) < 0.15, `${operation.type} ${x},${y}`);
      assert.ok(Math.abs((mix(1) - 1000) / 100 - py - 12.5) < 0.15, `${operation.type} ${x},${y}`);
    }
    assert.ok(n > 500, `${operation.type} ${n}`);
  }
});

test('a clone exports from its 16-bit source after a crop, unless the crop removed that source', () => {
  const doc = open();
  clone(doc, { x: 40, y: 50, dx: 60, dy: 50 });
  const cropped = (rect) => {
    const operation = { type: 'crop', rect };
    const cut = (image) => {
      const { x, y, width, height } = { x: rect.x * 1.6, y: rect.y * 1.6, width: rect.w * 1.6, height: rect.h * 1.6 };
      const data = new Uint8ClampedArray(width * height * 4);
      for (let j = 0; j < height; j++) data.set(image.data.subarray(((y + j) * S + x) * 4, ((y + j) * S + x + width) * 4), j * width * 4);
      return new ImageData(data, width, height);
    };
    return { ...doc, workData: cut(doc.workData), origData: cut(doc.origData), replaceMask: null,
      originMap: transformOrigins(doc.originMap, doc.workData, operation), geometry: [operation] };
  };
  const whole = exported(doc).colorInfo.base;
  const kept = cropped({ x: 10, y: 10, w: 90, h: 90 });
  const result = exported(kept);
  assert.equal(result.warning, undefined);
  assert.deepEqual(reducedDepthTools(kept), []);
  for (let y = 20; y < 50; y++) for (let x = 10; x < 60; x++) assert.deepEqual(words(result.colorInfo.base, x, y), words(whole, x + 16, y + 16));

  const lost = cropped({ x: 0, y: 0, w: 50, h: 50 });
  const { colorInfo, warning } = exported(lost);
  assert.deepEqual(words(colorInfo.base, 50, 50), [...lost.workData.data.subarray((50 * 80 + 50) * 4, (50 * 80 + 50) * 4 + 3)].map(v => v * 257));
  assert.match(warning, /sao chép/);
  assert.doesNotMatch(warning, /xóa/i);
  assert.equal(reducedDepthTools(lost).length, 1);
});

/** One clone stroke with the sample turned and scaled, as App.jsx makes it. */
function cloneTurned(doc, source, start, turning, { tone = false, radius = 14, steps = 10, matte = null } = {}) {
  for (let k = 0; k <= steps; k++) {
    const x = start.x + k * 3, y = start.y;
    const { dx, dy, turn } = cloneOffset(source, start, x, y, turning);
    applyCloneStampStroke(doc.workData, x, y, dx, dy, radius, 1, tone, matte, doc.replaceMask, doc.originMap, turn);
  }
}

for (const [angle, scale] of [[90, 100], [30, 100], [0, 50], [0, 200], [-45, 140], [180, 100]]) {
  test(`a clone turned by ${angle}° at ${scale}% matches the transform, on screen and in 16 bit`, () => {
    const doc = open(texture);
    const source = { x: 45, y: 45 }, start = { x: 95, y: 110 };
    cloneTurned(doc, source, start, { angle, scale });
    const { colorInfo, warning } = exported(doc);
    const c = Math.cos(angle * Math.PI / 180) * 100 / scale, s = Math.sin(angle * Math.PI / 180) * 100 / scale;
    let screen = 0, deep = 0, rough = 0, count = 0;
    for (let y = 106; y < 115; y++) for (let x = 93; x < 125; x++) {
      const dx = x - start.x, dy = y - start.y;
      const u = source.x + c * dx + s * dy, v = source.y - s * dx + c * dy;
      if (u < 1 || v < 1 || u > S - 2 || v > S - 2) continue;
      const x0 = Math.floor(u), y0 = Math.floor(v), tx = u - x0, ty = v - y0;
      const mix = (at) => [0, 1, 2].map(k => (at(x0, y0)[k] * (1 - tx) + at(x0 + 1, y0)[k] * tx) * (1 - ty) + (at(x0, y0 + 1)[k] * (1 - tx) + at(x0 + 1, y0 + 1)[k] * tx) * ty);
      const want = mix((a, b) => words(doc.base, a, b)), got = words(colorInfo.base, x, y);
      for (let k = 0; k < 3; k++) {
        screen = Math.max(screen, Math.abs(doc.workData.data[(y * S + x) * 4 + k] * 257 - want[k]));
        deep += Math.abs(got[k] - want[k]);
        rough += got[k] % 257 === 0;
        count++;
      }
    }
    assert.ok(count > 300);
    // The rim of a dab is soft, so what was there before may show a little.
    assert.ok(screen < 12 * 257, `screen ${screen / 257}`);
    assert.ok(deep / count < 2.5 * 257, `16 bit ${deep / count / 257}`);
    assert.ok(rough / count < 0.1, `${rough / count} of the values are 8-bit`);
    assert.equal(warning, undefined);
  });
}

test('a clone that is not turned stays the plain copy, and one from outside the photo paints nothing', () => {
  assert.deepEqual(cloneOffset({ x: 5, y: 6 }, { x: 10, y: 20 }, 33, 44, { angle: 0, scale: 100 }), { dx: -5, dy: -14, turn: null });
  const doc = open(texture), before = doc.workData.data.slice();
  cloneTurned(doc, { x: -200, y: -200 }, { x: 80, y: 80 }, { angle: 20, scale: 100 });
  assert.deepEqual(doc.workData.data, before);
  cloneTurned(doc, { x: 40, y: 40 }, { x: -60, y: -60 }, { angle: 20, scale: 100 }, { steps: 0 });
  assert.deepEqual(doc.workData.data, before);
});

test('a turned clone carries the cutout along', () => {
  const doc = open(sky), matte = new Uint8ClampedArray(S * S).fill(255);
  for (let y = 0; y < S; y++) for (let x = 0; x < 45; x++) matte[y * S + x] = 0; // the left of the sample is background
  cloneTurned(doc, { x: 45, y: 45 }, { x: 100, y: 100 }, { angle: 90, scale: 100 }, { matte, steps: 0 });
  // Close to the middle, where the dab covers most of what was there.
  assert.ok(matte[97 * S + 100] < 30 && matte[103 * S + 100] > 250, `${matte[97 * S + 100]} ${matte[103 * S + 100]}`);
});
