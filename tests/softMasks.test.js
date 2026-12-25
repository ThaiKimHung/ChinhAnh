import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readPsd } from 'ag-psd';
import { importPsd } from '../src/engine/psdImport.js';
import { exportPsd } from '../src/engine/psdExport.js';
import { importVector } from '../src/engine/psdVector.js';
import { createLayer, prepareLayers, renderLayers } from '../src/engine/layers.js';
import { softMask } from '../src/engine/mask16.js';
import { build, save, solid, usePsdCanvas } from './psdCanvas.js';
import { softCanvas } from './softCanvas.js';

const W = 80, H = 60, page = color => solid(W, H, [...color, 255]);
const erf = x => { // Abramowitz and Stegun 7.1.26
  const t = 1 / (1 + .3275911 * Math.abs(x)), y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - .284496736) * t + .254829592) * t * Math.exp(-x * x);
  return x < 0 ? -y : y;
};
// How much of a box shows as Photoshop feathers it: measured on files saved by Photoshop, with feather 4, 21 and 48 and density 50%.
const shows = ([left, top, right, bottom], feather, density) => (x, y) => {
  const side = (p, a, b) => feather ? (erf((p - a) / feather / Math.SQRT2) - erf((p - b) / feather / Math.SQRT2)) / 2 : +(p > a && p < b);
  return 1 - density * (1 - side(x + .5, left, right) * side(y + .5, top, bottom));
};
const knot = (x, y) => ({ linked: false, points: [x, y, x, y, x, y] });
const path = ([a, b, c, d]) => ({ paths: [{ open: false, operation: 'combine', fillRule: 'non-zero', knots: [knot(a, b), knot(c, b), knot(c, d), knot(a, d)] }] });
const box = [20, 15, 60, 45], white = { left: box[0], top: box[1], defaultColor: 0, imageData: solid(40, 30, [255, 255, 255, 255]) };
const black = { ...white, defaultColor: 255, imageData: solid(40, 30, [0, 0, 0, 255]) };

async function check(name, node, expected, { edit = layer => layer, kept, by = 4 } = {}) {
  const ground = { name: 'Nền', imageData: page([255, 255, 255]) };
  const doc = await importPsd(build({ width: W, height: H, imageData: page([255, 255, 255]), children: [ground, node] }));
  assert.doesNotMatch(doc.warnings.join(' '), /mềm/, name);
  const layers = doc.layers.map(edit), base = softCanvas(W, H, '#ffffff');
  const screen = async list => {
    await prepareLayers(list);
    const canvas = softCanvas(W, H, '#ffffff');
    renderLayers(canvas.getContext('2d'), list);
    return canvas;
  };
  const composite = await screen(layers), read = canvas => canvas.getContext('2d').getImageData(0, 0, W, H).data;
  const same = (data, scale, what) => {
    for (let y = 0; y < H; y += 3) for (let x = 0; x < W; x += 3) {
      const value = data[(y * W + x) * 4] / scale, right = 255 * (1 - expected(x, y));
      assert.ok(Math.abs(value - right) <= by, `${name}, ${what} at ${x}, ${y}: ${value} is not ${right}`);
    }
  };
  same(read(composite), 1, 'screen');
  same((await exportPsd({ base, composite, layers, bits: 16, pixelsOnly: true })).data, 257, 'merge');
  for (const bits of [8, 16]) {
    const { blob } = await exportPsd({ base, composite, layers, bits });
    if (kept) {
      const { mask } = readPsd(await blob.arrayBuffer(), { useImageData: true }).children[1];
      for (const [key, value] of Object.entries(kept)) assert.ok(Math.abs(mask[key] - value) < .003, `${name}, ${bits} bits, ${key}: ${mask[key]}`);
    }
    same(read(await screen((await importPsd(new File([blob], 'a.psd'))).layers)), 1, bits + ' bits, reopened');
  }
}

test('feather and density of a mask show as in Photoshop and stay in the file, on layers and groups', async t => {
  usePsdCanvas(t);
  const ink = { name: 'A', imageData: page([0, 0, 0]) };
  const cases = [
    ['feather', { ...white, userMaskFeather: 5 }, shows(box, 5, 1), { userMaskFeather: 5 }],
    ['density', { ...white, userMaskDensity: .6 }, shows(box, 0, .6), { userMaskDensity: .6 }],
    ['both', { ...white, userMaskFeather: 2, userMaskDensity: .6 }, shows(box, 2, .6), { userMaskFeather: 2, userMaskDensity: .6 }],
    ['a hole', { ...black, userMaskFeather: 5 }, (x, y) => 1 - shows(box, 5, 1)(x, y), { userMaskFeather: 5, defaultColor: 255 }],
    ['half of a white mask', { left: 0, top: 0, right: 0, bottom: 0, defaultColor: 255, userMaskDensity: .6 }, () => 1, { userMaskDensity: .6 }],
    ['half of a black mask', { left: 0, top: 0, right: 0, bottom: 0, defaultColor: 0, userMaskDensity: .6 }, () => .4, { userMaskDensity: .6 }],
  ];
  for (const [name, mask, expected, kept] of cases) {
    await check(name + ' on a layer', { ...ink, mask: { ...mask } }, expected, { kept });
    await check(name + ' on a group', { name: 'G', mask: { ...mask }, children: [{ ...ink }] }, expected, { kept });
  }
  await check('a vector mask', { ...ink, vectorMask: path(box), mask: { ...white, fromVectorData: true, vectorMaskFeather: 5, vectorMaskDensity: .6 } },
    shows(box, 5, .6), { kept: { vectorMaskFeather: 5, vectorMaskDensity: .6 } });
  await check('a vector mask on a group', { name: 'G', vectorMask: path(box), mask: { ...white, fromVectorData: true, vectorMaskFeather: 5 }, children: [{ ...ink }] }, shows(box, 5, 1), { kept: { vectorMaskFeather: 5 } });
  // Photoshop then keeps the painted mask apart, and the product of the two in its place.
  const left = [20, 15, 40, 45], realMask = { left: 0, top: 0, defaultColor: 0, imageData: solid(40, H, [255, 255, 255, 255]) };
  const product = (x, y) => shows(box, 3, 1)(x, y) * shows([0, 0, 40, H], 0, .5)(x, y);
  await check('both masks', { ...ink, vectorMask: path(box), realMask, mask: { ...white, imageData: solid(20, 30, [255, 255, 255, 255]), right: left[2], fromVectorData: true, vectorMaskFeather: 3, userMaskDensity: .5 } },
    product, { kept: { vectorMaskFeather: 3, userMaskDensity: .5 } });
});

test('a soft mask that was moved or painted on keeps its look', async t => {
  usePsdCanvas(t);
  const node = { name: 'A', imageData: page([0, 0, 0]), mask: { ...white, userMaskFeather: 4, userMaskDensity: .6 } };
  const moved = shows([30, 15, 70, 45], 4, .6);
  await check('moved', node, (x, y) => x < 10 ? 0 : moved(x, y), { edit: layer => ({ ...layer, x: layer.x + 12.5 }) });
});

test('a mask that hides all still does together with a soft vector mask', async t => {
  usePsdCanvas(t);
  const ink = { name: 'A', imageData: page([0, 0, 0]) }, empty = { left: 0, top: 0, right: 0, bottom: 0 };
  const combined = { ...white, imageData: solid(40, 30, [0, 0, 0, 255]), fromVectorData: true };
  for (const [defaultColor, own, expected] of [
    [0, { vectorMaskFeather: 5 }, () => 0], [255, { vectorMaskFeather: 5 }, shows(box, 5, 1)],
    [0, { userMaskDensity: .6 }, (x, y) => .4 * shows(box, 0, 1)(x, y)],
  ]) {
    const masks = () => ({ vectorMask: path(box), realMask: { ...empty, defaultColor }, mask: { ...combined, ...own } });
    await check(`${defaultColor} on a layer`, { ...ink, ...masks() }, expected, { kept: own });
    await check(`${defaultColor} on a group`, { name: 'G', ...masks(), children: [{ ...ink }] }, expected, { kept: own });
  }
});

test('the screen feathers without the filter of the browser, which leaves narrow blurs out', async t => {
  usePsdCanvas(t);
  // As in a browser that has filters: here one that does nothing.
  const context = Object.getPrototypeOf(softCanvas(1, 1).getContext('2d'));
  context.filter = 'none';
  t.after(() => { delete context.filter; });
  const mask = { ...white, fromVectorData: true, vectorMaskFeather: .7 };
  await check('narrow on a layer', { name: 'A', imageData: page([0, 0, 0]), vectorMask: path(box), mask }, shows(box, .7, 1), { by: 8 });
  await check('narrow on a group', { name: 'G', mask: { ...white, userMaskFeather: .7 }, children: [{ name: 'A', imageData: page([0, 0, 0]) }] }, shows(box, .7, 1), { by: 8 });
});

test('a wide feather fades out to the end of the page, and leaves nothing behind', () => {
  const mask = { left: 100, top: 0, defaultColor: 0, imageData: solid(900, 8, [255, 255, 255, 255]), userMaskFeather: 500 };
  const { imageData: { width, data }, left, canvas } = softMask(mask, 2400, 8);
  assert.equal(left + width, 2400);
  for (let x = 1; x < width; x++) assert.ok(Math.abs(data[x * 4] - data[x * 4 - 4]) <= 2, 'at ' + x);
  assert.equal(canvas, undefined);
});

test('a 16-bit draft of an older version is exported as it shows', async t => {
  usePsdCanvas(t);
  const deep = value => ({ width: 40, height: 30, data: Uint16Array.from({ length: 4800 }, (_, i) => i % 4 === 3 ? 65535 : value) });
  const image = color => ({ width: W, height: H, data: Uint16Array.from({ length: W * H * 4 }, (_, i) => i % 4 === 3 ? 65535 : color) });
  const doc = await importPsd(build({ width: W, height: H, bitsPerChannel: 16, imageData: image(65535), children: [{ name: 'Nền', imageData: image(65535) },
    { name: 'A', imageData: image(0), mask: { left: 20, top: 15, defaultColor: 0, imageData: deep(65535), userMaskDensity: .2 } }] }));
  const [layer] = doc.layers, hard = softCanvas(W, H);
  hard.getContext('2d').fillStyle = '#ffffff';
  hard.getContext('2d').fillRect(20, 15, 40, 30);
  const mask = { ...layer.mask, source: hard.toDataURL() }, { soft, ...nativeMask } = layer.nativeMask;
  assert.ok(soft);
  const old = { ...layer, mask, nativeMask: { ...nativeMask, initial: mask } };
  for (const x of [old.x, old.x + 10]) {
    const { data } = await save(doc, [{ ...old, x }], { bits: 16, pixelsOnly: true });
    assert.deepEqual([data[(30 * W + 70) * 4], data[(30 * W + 50) * 4]], [65535, 0]);
  }
  const { children } = readPsd(await (await save(doc, [old], { bits: 16 })).blob.arrayBuffer(), { useImageData: true });
  assert.ok(Math.abs(children[1].mask.userMaskDensity - .2) < .003);
});

test('feather of the path of a shape follows the size of the document', async t => {
  usePsdCanvas(t);
  const doc = await importPsd(build({ width: W, height: H, imageData: page([255, 255, 255]), children: [{ name: 'Nền', imageData: page([255, 255, 255]) },
    { name: 'Hình', left: 20, top: 15, imageData: solid(40, 30, [0, 0, 0, 255]), vectorFill: { type: 'color', color: { r: 0, g: 0, b: 0 } }, vectorMask: path(box),
      mask: { ...white, fromVectorData: true, vectorMaskFeather: 8 } }] }));
  const { blob } = await save({ ...doc, width: W / 2, height: H / 2 });
  assert.equal(readPsd(await blob.arrayBuffer(), { useImageData: true }).children[1].mask.vectorMaskFeather, 4);
});

test('a soft mask that is off in the file works once it is on', async t => {
  usePsdCanvas(t);
  const own = { ...white, disabled: true, userMaskFeather: 5 }, ink = { name: 'A', imageData: page([0, 0, 0]) };
  await check('off', { ...ink, mask: { ...own } }, () => 1, { kept: { userMaskFeather: 5, disabled: true } });
  await check('on', { ...ink, mask: { ...own } }, shows(box, 5, 1), { edit: layer => ({ ...layer, mask: { ...layer.mask, disabled: false } }), kept: { userMaskFeather: 5, disabled: false } });
  // Also when it was exported before, while off.
  const doc = await importPsd(build({ width: W, height: H, imageData: page([255, 255, 255]), children: [{ name: 'Nền', imageData: page([255, 255, 255]) }, { ...ink, mask: { ...own } }] }));
  const [layer] = doc.layers, corner = async layers => (await save(doc, layers, { bits: 16, pixelsOnly: true })).data[0];
  assert.equal(await corner([layer]), 0);
  assert.equal(await corner([{ ...layer, mask: { ...layer.mask, disabled: false } }]), 65535);
});

const pathShape = (own, area = box, extra) => ({ name: 'Hình', left: area[0], top: area[1], imageData: solid(area[2] - area[0], area[3] - area[1], [0, 0, 0, 255]),
  vectorFill: { type: 'color', color: { r: 0, g: 0, b: 0 } }, vectorMask: path(area), mask: { left: 0, top: 0, right: 0, bottom: 0, defaultColor: 255, ...own }, ...extra });

test('a shape shows the feather and density of its path, and its frame does not grow', async t => {
  usePsdCanvas(t);
  const shape = own => pathShape(own);
  await check('feather', shape({ vectorMaskFeather: 4 }), shows(box, 4, 1), { kept: { vectorMaskFeather: 4 } });
  await check('density', shape({ vectorMaskDensity: .6 }), shows(box, 0, .6), { kept: { vectorMaskDensity: .6 } });
  await check('both', shape({ vectorMaskFeather: 4, vectorMaskDensity: .6 }), shows(box, 4, .6), { kept: { vectorMaskFeather: 4, vectorMaskDensity: .6 } });
  const ground = { name: 'Nền', imageData: page([255, 255, 255]) }, open = node => importPsd(build({ width: W, height: H, imageData: page([255, 255, 255]), children: [ground, node] }));
  let doc = await open(shape({ vectorMaskFeather: 1 }));
  const frame = ({ layers: [{ x, y, width, height }] }) => [x, y, width, height].map(v => Math.round(v * 1e6) / 1e6), first = frame(doc);
  assert.deepEqual(first, [50, 50, 60, 38 / .6].map(v => Math.round(v * 1e6) / 1e6));
  for (let i = 0; i < 2; i++) {
    doc = await importPsd(new File([(await save(doc)).blob], 'a.psd'));
    assert.deepEqual(frame(doc), first);
  }
  // What is not one color keeps the values, and says that they are not shown.
  const stroked = await open({ ...shape({ vectorMaskFeather: 4 }), vectorStroke: { strokeEnabled: true, lineWidth: { units: 'Pixels', value: 2 }, content: { type: 'color', color: { r: 9, g: 9, b: 9 } } } });
  assert.match(stroked.warnings.join(' '), /độ mềm và mật độ của đường vector/);
  // Hard paths stay as they were.
  assert.deepEqual(frame(await open(shape({}))), [50, 50, 50, 50]);
});

test('a mask that hides all does so next to a path, when the file has no picture of the two', async t => {
  usePsdCanvas(t);
  const empty = { left: 0, top: 0, right: 0, bottom: 0 }, masks = () => ({ vectorMask: path(box), realMask: { ...empty, defaultColor: 0 }, mask: { ...empty, defaultColor: 0, fromVectorData: true } });
  const ink = { name: 'A', imageData: page([0, 0, 0]) };
  await check('a layer', { ...ink, ...masks() }, () => 0, { kept: { defaultColor: 0 } });
  await check('a group', { name: 'G', ...masks(), children: [{ ...ink }] }, () => 0, { kept: { defaultColor: 0 } });
});

test('a soft shape without a path colors the page', async t => {
  usePsdCanvas(t);
  const empty = [[], [{ open: false, operation: 'combine', fillRule: 'non-zero', knots: [] }]];
  // One without points hides all, as far as its density goes.
  for (const [paths, own, value] of [[empty[0], { vectorMaskFeather: 4 }, 0], [empty[0], { vectorMaskDensity: .6 }, 0], [empty[1], { vectorMaskFeather: 4 }, 255], [empty[1], { vectorMaskDensity: .6 }, 153]]) {
    const doc = await importPsd(build({ width: W, height: H, imageData: page([255, 255, 255]), children: [{ name: 'Nền', imageData: page([255, 255, 255]) }, pathShape(own, box, { vectorMask: { paths } })] }));
    const { x, y, width, height } = doc.layers[0];
    assert.deepEqual([x, y, width, height], [50, 50, 100, 100]);
    const { blob } = await save(doc);
    assert.equal(readPsd(await blob.arrayBuffer(), { useImageData: true }).children.length, 2);
    const { data } = await save(doc, doc.layers, { bits: 16, pixelsOnly: true });
    for (const i of [0, 30 * W + 40]) assert.ok(Math.abs(data[i * 4] / 257 - value) <= 1, `${i}: ${data[i * 4] / 257}`);
  }
});

test('a soft shape that is moved in from the edge of the page keeps its soft edge', async t => {
  usePsdCanvas(t);
  const at = (left, right) => [left, 15, right, 45], move = by => layer => ({ ...layer, x: layer.x + by * 100 / W });
  await check('moved in', pathShape({ vectorMaskFeather: 4 }, at(0, 30)), shows(at(24, 54), 4, 1), { edit: move(24) });
  await check('from across the edge', pathShape({ vectorMaskFeather: 2 }, at(-20, 30)), shows(at(4, 54), 2, 1), { edit: move(24) });
  const around = pathShape({ vectorMaskFeather: 4 }, box, { vectorMask: { ...path(box), invert: true } });
  await check('around a path', around, (x, y) => 1 - shows(box, 4, 1)(x, y), { kept: { vectorMaskFeather: 4 } });
  // What a file has beyond the page fades there, too.
  await check('across the edge', pathShape({ vectorMaskFeather: 4 }, at(-20, 30)), shows(at(-20, 30), 4, 1));
});

test('a shape with density that was moved and painted on opens as it was saved', async t => {
  usePsdCanvas(t);
  const doc = await importPsd(build({ width: W, height: H, imageData: page([255, 255, 255]), children: [{ name: 'Nền', imageData: page([255, 255, 255]) }, pathShape({ vectorMaskDensity: .5 })] }));
  const picture = async list => {
    await prepareLayers(list);
    const canvas = softCanvas(W, H, '#ffffff');
    renderLayers(canvas.getContext('2d'), list);
    return canvas.getContext('2d').getImageData(0, 0, W, H).data;
  };
  const stroke = { size: 10, points: [[50, 50]] }, reopened = async layers => (await importPsd(new File([(await save(doc, layers)).blob], 'a.psd'))).layers;
  const same = (before, after, what, by = 2) => before.forEach((v, i) => assert.ok(Math.abs(v - after[i]) <= by, `${what} at ${(i >> 2) % W}, ${Math.floor((i >> 2) / W)}: ${v} is now ${after[i]}`));
  const paint = (layer, change) => ({ ...layer, ...change, mask: { ...layer.mask, strokes: [stroke] } });
  const moved = [paint(doc.layers[0], { x: 70 })], before = await picture(moved);
  assert.ok(before[(30 * W + 56) * 4] === 255 && before[(30 * W + 70) * 4] < 5);
  same(before, await picture(await reopened(moved)), 'moved');
  // Turned, also hard ones and those made here.
  const { nativeVector, ...hard } = doc.layers[0], { density: _, ...mask } = nativeVector.mask;
  for (const [name, layer] of Object.entries({ soft: doc.layers[0], hard: { ...hard, x: 50, y: 50, width: 50, height: 50, nativeVector: { ...nativeVector, mask, left: 20, top: 15, w: 40, h: 30, frame: { x: 50, y: 50, width: 50, height: 50 } } }, made: createLayer('ellipse', { color: '#000000', width: 60, height: 40 }) })) {
    const turned = [paint(layer, { x: 60, rotation: 30 })], [again] = await reopened(turned);
    assert.deepEqual([again.x, again.y, again.width, again.height, again.rotation].map(v => Math.round(v * 1e4) / 1e4), [60, layer.y, layer.width, layer.height, 30], name);
    same(await picture(turned), await picture([again]), name + ', turned', 6);
  }
});

test('the frame of a soft shape has all of a wide feather inside the page', () => {
  const node = { name: 'Hình', left: 3000, top: 2000, right: 3800, bottom: 2600, vectorFill: { type: 'color', color: { r: 0, g: 0, b: 0 } } };
  const { nativeVector: { left, top, w, h } } = importVector({ ...node, vectorMask: { ...path([3000, 2000, 3800, 2600]), feather: 400 } }, 8000, 5000);
  assert.deepEqual([left, top, left + w, top + h], [1600, 600, 5200, 4000]);
  // Of a path far larger than the page only what is near is drawn, and never more than a canvas can hold.
  const frame = (size, bounds, own) => {
    const [left, top, right, bottom] = bounds, v = importVector({ ...node, left, top, right, bottom, vectorMask: { ...path(bounds), ...own } }, ...size).nativeVector;
    return [v.left, v.top, v.left + v.w, v.top + v.h];
  };
  assert.deepEqual(frame([1200, 800], [-9000, -9000, 9000, 9000], { feather: 5 }), [-512, -512, 1712, 1312]);
  assert.deepEqual(frame([6000, 4000], [-9000, -9000, 9000, 9000], { feather: 5 }), [0, 0, 6000, 4000]);
  assert.deepEqual(frame([6000, 4000], [10, 10, 90, 90], { density: .5 }), [0, 0, 6000, 4000]);
  assert.deepEqual(frame([1200, 800], [-9000, 10, -8000, 90], { feather: 5 }), [-9000, 10, -8000, 90]);
});
