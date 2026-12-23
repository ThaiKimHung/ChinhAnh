import assert from 'node:assert/strict';
import test from 'node:test';
import { getTransformedSize } from '../src/engine/exportImage.js';
import { createLiquifySession } from '../src/engine/liquify.js';
import * as engine from '../src/engine/faces.js';
const { biggestFace, eyeEnlargeDabs, faceSlimDabs, idCropFromFace, mergeFaces, normalizeDetections, readingOrder, tileRects } = engine;

const face = {
  x: 0.35, y: 0.25, w: 0.3, h: 0.3, score: 0.95,
  rightEye: { x: 0.44, y: 0.35 }, leftEye: { x: 0.56, y: 0.35 }, nose: { x: 0.5, y: 0.42 }, mouth: { x: 0.5, y: 0.48 },
};

test('detections are normalised, also from a tile of the photo', () => {
  const result = {
    detections: [
      { boundingBox: { originX: 100, originY: 50, width: 80, height: 90 }, keypoints: [{ x: 0.3, y: 0.2 }, { x: 0.4, y: 0.2 }], categories: [{ score: 0.9 }] },
    ],
  };
  const [whole] = normalizeDetections(result, 400, 300);
  assert.deepEqual([whole.x, whole.y, whole.w, whole.h], [0.25, 50 / 300, 0.2, 0.3]);
  assert.deepEqual(whole.rightEye, { x: 0.3, y: 0.2 });
  assert.equal(whole.mouth, null);
  // The same input showing a 800 × 600 tile at (1000, 600) of a 2000 × 1200 photo (scaled by 2).
  const [tiled] = normalizeDetections(result, 400, 300, { x: 1000, y: 600, w: 800, h: 600 }, 2000, 1200);
  assert.deepEqual([tiled.x, tiled.y, tiled.w, tiled.h], [0.6, 0.5 + 100 / 1200, 0.08, 0.15]);
  assert.deepEqual(tiled.rightEye, { x: (1000 + 0.3 * 800) / 2000, y: (600 + 0.2 * 600) / 1200 });
});

test('tiles cover a large photo with overlap; small photos need none', () => {
  assert.deepEqual(tileRects(700, 500), []);
  const rects = tileRects(2400, 1200);
  assert.ok(rects.length > 1);
  for (const r of rects) assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= 2400 && r.y + r.h <= 1200);
  // Every point is inside some tile.
  for (const [x, y] of [[0, 0], [2399, 1199], [1200, 600], [1799, 10]]) {
    assert.ok(rects.some((r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h), `${x},${y}`);
  }
});

test('duplicate detections are merged and people are numbered left to right', () => {
  const box = (x, y, w, h, score) => ({ x, y, w, h, score });
  const merged = mergeFaces([
    box(0.6, 0.2, 0.1, 0.1, 0.9),
    box(0.61, 0.21, 0.1, 0.1, 0.7), // same face from another pass
    box(0.6, 0.2, 0.04, 0.1, 0.6), // partial box from a tile edge
    box(0.1, 0.19, 0.12, 0.12, 0.8),
  ]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].x, 0.1);
  assert.equal(merged[1].score, 0.9);
  assert.equal(biggestFace(merged), 0);
  assert.equal(biggestFace([]), -1);
});

test('two boxes on one profile face are one person, side-by-side faces stay two', () => {
  const box = (x, y, w, h, score) => ({ x, y, w, h, score });
  // DSC_7501: the bride's face found twice, shifted by about a third of its size.
  const profile = mergeFaces([box(0.411, 0.336, 0.067, 0.044, 0.8), box(0.43, 0.35, 0.073, 0.049, 0.7), box(0.259, 0.294, 0.097, 0.064, 0.9)]);
  assert.equal(profile.length, 2);
  assert.equal(profile[1].score, 0.8);
  // Two close faces that touch but do not hold each other's centre.
  assert.equal(mergeFaces([box(0.4, 0.3, 0.1, 0.1, 0.9), box(0.48, 0.3, 0.1, 0.1, 0.9)]).length, 2);
});

test('people in two rows are numbered row by row', () => {
  const at = (x, y) => ({ x, y, w: 0.08, h: 0.1, score: 0.9 });
  // Back row slightly uneven, front row lower.
  const order = readingOrder([at(0.5, 0.55), at(0.1, 0.22), at(0.2, 0.55), at(0.4, 0.2), at(0.7, 0.24)]);
  assert.deepEqual(order.map((f) => [f.x, f.y]), [[0.1, 0.22], [0.4, 0.2], [0.7, 0.24], [0.2, 0.55], [0.5, 0.55]]);
});

test('eye enlarging places bloat dabs on both eyes, more for a stronger setting', () => {
  const light = eyeEnlargeDabs(face, 1000, 1000, 0.1);
  const strong = eyeEnlargeDabs(face, 1000, 1000, 1);
  assert.ok(strong.length > light.length);
  assert.ok(light.every((d) => d.mode === 'bloat'));
  const xs = new Set(light.map((d) => Math.round(d.x1)));
  assert.deepEqual([...xs].sort(), [440, 560]);
});

test('face slimming pushes both sides of the lower face toward the middle', () => {
  const dabs = faceSlimDabs(face, 1000, 1000, 0.5);
  const centre = 500;
  for (const d of dabs) {
    assert.equal(d.mode, 'push');
    assert.ok(Math.abs(d.x1 - centre) < Math.abs(d.x0 - centre), 'moves inward');
    assert.ok(d.y0 > 250 + 300 * 0.5, 'below the eyes');
  }
  assert.ok(dabs.some((d) => d.x0 < centre) && dabs.some((d) => d.x0 > centre));
});

test('ID crop frames the head at about 70% of the photo height with room above', () => {
  const crop = idCropFromFace(1000, 1400, 0.75, face);
  const headTop = 0.25 * 1400 - 0.3 * 1400 * 0.45;
  const headH = 0.3 * 1400 * 1.45;
  assert.ok(Math.abs(headH / crop.h - 0.7) < 0.02, `head share ${headH / crop.h}`);
  assert.ok(crop.y < headTop && headTop - crop.y < crop.h * 0.15, 'small margin above the hair');
  assert.ok(Math.abs(crop.w / crop.h - 0.75) < 0.01);
  assert.ok(Math.abs(crop.x + crop.w / 2 - 500) <= 1, 'centred on the face');
  // A face filling the whole photo cannot be framed like that.
  assert.equal(idCropFromFace(1000, 1000, 0.75, { ...face, y: 0, h: 0.95, w: 0.9, x: 0.05 }), null);
});

test('ID crop retains the visible width of a face cut by an earlier crop', () => {
  const result = engine.transformFaceEdits(
    { faces: [face], beauty: {}, selectedFace: 0 },
    { width: 1000, height: 1000 },
    { type: 'crop', rect: { x: 0, y: 40, w: 100, h: 60 } },
  );
  const crop = idCropFromFace(1000, 600, 0.75, result.faces[0]);
  assert.ok(crop);
  assert.ok(crop.x <= 350 && crop.x + crop.w >= 650, 'both visible sides remain in the ID photo');
});

test('ID face crop declines an oversized frame that would cut off the visible face', () => {
  const crop = idCropFromFace(1000, 1000, 0.75, { x: 0.05, y: 0.4, w: 0.9, h: 0.2 });
  assert.equal(crop, null);
});

const group = [
  { x: 0.15, y: 0.25, w: 0.2, h: 0.3, leftEye: { x: 0.3, y: 0.36 }, score: 0.99 },
  { x: 0.65, y: 0.25, w: 0.2, h: 0.3, leftEye: { x: 0.8, y: 0.36 }, score: 0.92 },
];
const groupSize = { width: 400, height: 300 };
const personal = { skinSmooth: 10, skinBrighten: 42, skinRosy: 0 };

test('horizontal flip preserves the selected person and their retouch while reversing reading order', () => {
  const beauty = { skinSmooth: 5, skinBrighten: 0, skinRosy: 0, perFace: { 0: personal } };
  const flipped = engine.transformFaceEdits({ faces: group, beauty, selectedFace: 0 }, groupSize, { type: 'flip', direction: 'h' });
  assert.deepEqual(flipped.faces.map(({ score }) => score), [0.92, 0.99]);
  assert.ok(Math.abs(flipped.faces[1].leftEye.x - 0.7) < 1e-9);
  assert.deepEqual(flipped.beauty.perFace, { 1: personal });
  assert.equal(flipped.selectedFace, 1);
  assert.deepEqual(
    engine.transformFaceEdits(flipped, groupSize, { type: 'flip', direction: 'h' }).beauty.perFace,
    { 0: personal },
  );
});

test('crop drops an out-of-frame person without assigning their edits to the survivor', () => {
  const crop = { type: 'crop', rect: { x: 50, y: 0, w: 50, h: 100 } };
  const badTransfer = engine.transformFaceEdits(
    { faces: group, beauty: { perFace: { 0: personal } }, selectedFace: 0 }, groupSize, crop,
  );
  assert.equal(badTransfer.faces.length, 1);
  assert.equal(badTransfer.faces[0].score, 0.92);
  assert.equal(badTransfer.beauty.perFace, undefined);
  assert.equal(badTransfer.selectedFace, null);
  assert.deepEqual(engine.transformFaceEdits(
    { faces: group, beauty: { perFace: { 1: personal } }, selectedFace: 1 }, groupSize, crop,
  ).beauty.perFace, { 0: personal });
});

test('face marks and one-tap slimming follow the source axes after a quarter turn', () => {
  const rotated = engine.transformFaceEdits(
    { faces: [face], beauty: {}, selectedFace: null }, groupSize, { type: 'rotate', degrees: 90 },
  ).faces[0];
  assert.ok(Math.abs(rotated.leftEye.x - (1 - face.leftEye.y)) < 1e-9);
  assert.ok(Math.abs(rotated.leftEye.y - face.leftEye.x) < 1e-9);
  const dabs = faceSlimDabs(rotated, 300, 400, 1);
  assert.ok(dabs.every(({ x0, x1 }) => Math.abs(x0 - x1) < 1e-9));
  assert.ok(dabs.some(({ y0, y1 }) => Math.abs(y0 - y1) > 1));
});

test('opposite straighten edits do not enlarge the bounds of a fully visible face', () => {
  const forward = { type: 'straighten', angle: 15 };
  const backward = { type: 'straighten', angle: -15 };
  const firstSize = getTransformedSize(groupSize, [forward]);
  const finalSize = getTransformedSize(firstSize, [backward]);
  const upright = { faces: [face], beauty: {}, selectedFace: 0 };
  const angled = engine.transformFaceEdits(upright, groupSize, forward);
  const restored = engine.transformFaceEdits(angled, firstSize, backward);
  assert.equal(restored.selectedFace, 0);
  assert.ok(Math.abs(restored.faces[0].w * finalSize.width - face.w * groupSize.width) < 1e-6);
  assert.ok(Math.abs(restored.faces[0].h * finalSize.height - face.h * groupSize.height) < 1e-6);
});

test('one-person eye and jaw retouch preserve pixels inside an adjacent face', () => {
  const faces = [
    { ...group[0], x: 0.25, y: 0.23, w: 0.25, h: 0.46, leftEye: { x: 0.48, y: 0.39 } },
    { ...group[1], x: 0.50, y: 0.23, w: 0.25, h: 0.46 },
  ];
  const { width, height } = groupSize;
  for (const kind of ['eyes', 'slim']) {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const value = 20 + (Math.floor(x / 4) % 2) * 180;
        data.set([value, value, value, 255], (y * width + x) * 4);
      }
    }
    const target = { data, width, height };
    const field = createLiquifySession(target);
    engine.retouchFaces(field, target, null, faces, 0, kind, 1);
    assert.notDeepEqual(data, field.base);
    for (let y = 70; y < 206; y++) {
      const from = (y * width + 200) * 4;
      const to = (y * width + 300) * 4;
      assert.deepEqual(data.subarray(from, to), field.base.subarray(from, to), `other face in ${kind} at row ${y}`);
    }
  }
});

test('stepwise retouching writes nothing before its last step and ends like retouchFaces', () => {
  const { width, height } = groupSize;
  const faces = [{ ...face, x: 0.2 }, { ...face, x: 0.45 }];
  const start = () => {
    const data = Uint8ClampedArray.from({ length: width * height * 4 }, (_, i) => (i % 4 === 3 ? 255 : (i * 37) % 251));
    const matte = Uint8ClampedArray.from({ length: width * height }, (_, p) => (p * 13) % 256);
    const replace = new Uint8ClampedArray(width * height);
    const skin = { width: width / 4, height: height / 4, data: Uint8ClampedArray.from({ length: width * height / 16 }, (_, p) => (p * 19) % 256) };
    const target = { data, width, height };
    return { target, matte, replace, skin, field: createLiquifySession(target, matte, replace, skin) };
  };
  const pixels = (s) => [s.target.data, s.matte, s.replace, s.skin.data];
  for (const kind of ['eyes', 'slim']) {
    const whole = start(), stepped = start();
    engine.retouchFaces(whole.field, whole.target, whole.matte, faces, null, kind, 1, whole.replace, whole.skin);
    const original = pixels(stepped).map((a) => a.slice());
    const steps = engine.retouchFacesSteps(stepped.field, stepped.target, stepped.matte, faces, null, kind, 1, stepped.replace, stepped.skin);
    let yields = 0;
    while (!steps.next().done) {
      yields++;
      assert.deepEqual(pixels(stepped), original, `${kind} step ${yields}`);
    }
    assert.ok(yields > 1, `${kind} is split into steps`);
    assert.notDeepEqual(pixels(stepped), original);
    assert.deepEqual(pixels(stepped), pixels(whole));
    assert.deepEqual([stepped.field.fx, stepped.field.fy], [whole.field.fx, whole.field.fy]);
  }
});

test('redetection keeps the surviving person’s edits when a new face precedes them', () => {
  const result = engine.reconcileFaceEdits({ faces: group, beauty: { skinSmooth: 5, perFace: { 0: personal, 1: { skinSmooth: 80 } } }, selectedFace: 1 }, [
    { x: 0.02, y: 0.25, w: 0.08, h: 0.12 }, { ...group[1], x: 0.64 },
  ]);
  assert.deepEqual(result.beauty, { skinSmooth: 5, perFace: { 1: { skinSmooth: 80 } } });
  assert.equal(result.selectedFace, 1);
});

test('invalidating cached faces detects new pixels and drops obsolete asynchronous results', async () => {
  const pending = [];
  const seen = [];
  const controller = engine.createFaceDetectionController({
    detect: (pixels) => new Promise((resolve, reject) => pending.push({ pixels, resolve, reject })),
    onChange: (value) => seen.push(value),
  });
  controller.setContext('photo');
  controller.install('photo', group, 1);
  controller.invalidate();
  const first = controller.ensure({ version: 1 });
  assert.equal(controller.snapshot().status, 'detecting');
  controller.invalidate();
  const second = controller.ensure({ version: 2 });
  pending[0].resolve([group[0]]);
  await first;
  assert.equal(controller.snapshot().status, 'detecting');
  pending[1].resolve([group[1]]);
  await second;
  assert.equal(pending[1].pixels.version, 2);
  assert.deepEqual(controller.snapshot().faces, [group[1]]);
  assert.equal(controller.snapshot().selected, 0);
  assert.equal(controller.snapshot().status, 'found');
  controller.invalidate();
  const third = controller.ensure({ version: 3 });
  controller.setContext('other');
  pending[2].resolve(group);
  await third;
  assert.equal(controller.snapshot().faces, null);
  assert.ok(seen.length > 0);
});

test('detection errors are explicit and do not restore stale faces', async () => {
  const controller = engine.createFaceDetectionController({ detect: async () => { throw Error('offline'); }, onChange: () => {} });
  controller.setContext('photo');
  controller.install('photo', group, 0);
  controller.invalidate();
  await assert.rejects(controller.ensure({ version: 2 }), /offline/);
  assert.equal(controller.snapshot().status, 'error');
  assert.equal(controller.snapshot().faces, null);
});

test('pending refresh survives session restoration and remaps edits before export', async () => {
  const session = { workData: { version: 2 }, faces: null, faceRefresh: { faces: group, selected: 1 }, beauty: { perFace: { 1: personal } }, selectedFace: null };
  const resolved = await engine.resolveFaceSession(session, async (pixels) => {
    assert.equal(pixels.version, 2);
    return [group[1]];
  });
  assert.deepEqual(resolved.faces, [group[1]]);
  assert.deepEqual(resolved.beauty.perFace, { 0: personal });
  assert.equal(resolved.selectedFace, 0);
  assert.equal(resolved.faceRefresh, null);
});

test('restored pending refresh retains the original person mapping', async () => {
  let remapped;
  const controller = engine.createFaceDetectionController({
    detect: async () => [group[1]],
    onChange: () => {},
    onRemap: (oldFaces, newFaces, selectedFace) => {
      remapped = engine.reconcileFaceEdits({ faces: oldFaces, beauty: { perFace: { 1: personal } }, selectedFace }, newFaces);
    },
  });
  controller.install('photo', null, null, null, { faces: group, selected: 1 });
  assert.deepEqual(controller.snapshot().faceRefresh, { faces: group, selected: 1 });
  await controller.ensure({ version: 2 });
  assert.deepEqual(remapped.beauty.perFace, { 0: personal });
  assert.equal(controller.snapshot().selected, 0);
  assert.equal(controller.snapshot().faceRefresh, null);
});

test('new one-tap edits move real pixels and leave the other portrait intact', () => {
  const width = 400, height = 200;
  const people = [0, 0.5].map(offset => ({
    x: offset + 0.05, y: 0.1, w: 0.4, h: 0.8,
    rightEye: { x: offset + 0.17, y: 0.35 }, leftEye: { x: offset + 0.33, y: 0.35 },
    mouth: { x: offset + 0.25, y: 0.64 }, nose: { x: offset + 0.25, y: 0.52 },
  }));
  for (const kind of ['nose', 'chin', 'smile', 'lips']) {
    const data = Uint8ClampedArray.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 ? 255 : (i * 37) % 251);
    const target = { data, width, height };
    const field = createLiquifySession(target);
    engine.retouchFaces(field, target, null, people, 0, kind, 0.5);
    assert.notDeepEqual(data, field.base, kind);
    for (let y = 0; y < height; y++) {
      const start = (y * width + 200) * 4;
      assert.deepEqual(data.subarray(start, start + 800), field.base.subarray(start, start + 800), kind);
    }
  }
});
