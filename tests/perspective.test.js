import test from 'node:test';
import assert from 'node:assert/strict';
import { apply, invert, perspectiveMaps, perspectiveMatrix, perspectivePreview, perspectiveSteps } from '../src/engine/perspective.js';
import { getTransformedSize } from '../src/engine/exportImage.js';
import { transformFaceEdits } from '../src/engine/faces.js';

const near = (a, b, by = 1e-9) => assert.ok(a.every((v, i) => Math.abs(v - b[i]) < by), `${a} is not ${b}`);
const run = (image, operation) => {
  const steps = perspectiveSteps(image, operation);
  let step;
  do step = steps.next(); while (!step.done);
  return step.value;
};

test('a photo keeps its size and is filled to the corners, whatever the correction', () => {
  for (const vertical of [-100, -30, 0, 60, 100]) for (const horizontal of [-100, 0, 45, 100]) for (const lens of [-100, 0, 50, 100]) {
    const operation = { type: 'perspective', vertical, horizontal, lens };
    assert.deepEqual(getTransformedSize({ width: 300, height: 200 }, [operation]), { width: 300, height: 200 });
    const { source, target } = perspectiveMaps(operation, 300, 200);
    for (const x of [0, 150, 300]) for (const y of [0, 100, 200]) {
      const [u, v] = source(x, y);
      assert.ok(u > -1e-9 && u < 300 + 1e-9 && v > -1e-9 && v < 200 + 1e-9, `${vertical} ${horizontal} ${lens}: ${x},${y} reads ${u},${v}`);
      near(target(u, v), [x, y], 1e-6);
    }
  }
});

test('walls that lean towards each other at the top become upright, and at the side with the other slider', () => {
  const m = invert(perspectiveMatrix({ vertical: 50 }, 400, 300));
  // The full strength brings a side of 0.7/1.3 back to full width; half of it 0.85/1.15.
  const narrow = 200 * .85 / 1.15;
  near([apply(m, 200 - narrow, 0)[0], apply(m, 200 + narrow, 0)[0]], [0, 400]);
  near(apply(m, 0, 300), [0, 300]);
  const [topX] = apply(m, 200 - narrow / 2, 0), [bottomX] = apply(m, 100, 300);
  near([topX], [bottomX]);
  const side = invert(perspectiveMatrix({ horizontal: 50 }, 300, 400));
  near([apply(side, 0, 200 - narrow)[1], apply(side, 300, 0)[1]], [0, 0]);
});

test('pixels are read from where the matrix says, in 8 and in 16 bit', () => {
  const width = 90, height = 60;
  for (const lens of [0, 70, -70]) for (const [Data, step] of [[Uint8ClampedArray, 2], [Uint16Array, 500]]) {
    const operation = { vertical: 40, horizontal: -25, lens }, { source } = perspectiveMaps(operation, width, height, .5);
    const data = new Data(width * height * 4);
    for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i += 4) data.set([x * step, y * step, 7, Data === Uint16Array ? 65535 : 255], i);
    const out = run({ data, width, height }, operation);
    assert.equal(out.constructor, Data);
    for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i += 4) {
      const [u, v] = source(x, y).map((at, k) => Math.min([width, height][k] - 1, Math.max(0, at)));
      near(out.subarray(i, i + 3), [u * step, v * step, 7], .51);
    }
  }
});

test('a line that the lens bent becomes straight, and no more of the photo is lost than needed', () => {
  // The lens moves a place at distance r from the centre (1 at the corners) to r - bend r^3, times a scale.
  const reach = Math.hypot(200, 150);
  for (const [lens, bend] of [[60, .12], [-60, -.12]]) {
    const { source, target } = perspectiveMaps({ lens }, 400, 300);
    const bent = x => (x - 200) / reach; // the wall is upright at this distance from the centre
    const scale = source(200 + 1e-6, 150)[0] * 1e6 - 200e6;
    for (const x of [60, 330]) for (const y of [5, 80, 150, 290]) {
      const down = (y - 150) / reach, factor = 1 - bend * (bent(x) ** 2 + down ** 2);
      near(target(200 + bent(x) * factor * scale * reach, 150 + down * factor * scale * reach), [x, y], 1e-3);
    }
    // The nearest edges stay when lines are pulled in, the corners when they are pushed out.
    if (lens > 0) near([source(200, 0)[1], source(200, 300)[1]], [0, 300], 1e-6);
    else near([...source(0, 0), ...source(400, 300)], [0, 0, 400, 300], 1e-6);
  }
  assert.deepEqual(perspectiveMaps({}, 400, 300).source(37, 81).map(v => Math.round(v * 1e6) / 1e6), [37, 81]);
});

test('the preview puts each point where the result has it, and faces move along', () => {
  const operation = { type: 'perspective', vertical: 70, horizontal: 20 };
  const css = perspectivePreview(operation, 400, 300).match(/[-\d.e]+(?=[,)])/g).map(Number);
  const target = invert(perspectiveMatrix(operation, 400, 300));
  for (const [x, y] of [[0, 0], [400, 0], [130, 220]]) {
    const w = css[3] * x + css[7] * y + css[15];
    near([(css[0] * x + css[4] * y + css[12]) / w, (css[1] * x + css[5] * y + css[13]) / w], apply(target, x, y), 1e-6);
  }
  const bent = { ...operation, lens: 80 }, { target: place } = perspectiveMaps(bent, 400, 300);
  const face = { x: .4, y: .3, w: .1, h: .1, leftEye: { x: .43, y: .34 } };
  const { faces: [moved] } = transformFaceEdits({ faces: [face], beauty: {}, selectedFace: 0 }, { width: 400, height: 300 }, bent);
  near([moved.leftEye.x * 400, moved.leftEye.y * 300], place(.43 * 400, .34 * 300), 1e-6);
});
