import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_ADJUSTMENTS, DEFAULT_BEAUTY, DEFAULT_BG_STATE } from '../src/engine/imagePipeline.js';
import { renderCompositeCanvas } from '../src/engine/renderComposite.js';
import { getTransformedSize, resampleEdits } from '../src/engine/exportImage.js';
import { convertProfile, unclippedConversion } from '../src/engine/colorProfiles.js';
import * as edit16 from '../src/engine/edit16.js';

const { preparePhoto16 } = edit16;

globalThis.ImageData ??= class ImageData {
  constructor(data, width, height) {
    this.data = typeof data === 'number' ? new Uint8ClampedArray(data * width * 4) : data;
    this.width = typeof data === 'number' ? data : width;
    this.height = typeof data === 'number' ? width : height;
  }
};

/** A 16-bit photo; `at` gives the three colour words (and alpha) of a pixel. */
function photo16(width, height, at) {
  const data = new Uint16Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a = 65535] = at(x, y);
      data.set([r, g, b, a], (y * width + x) * 4);
    }
  }
  return { width, height, data, colorSpace: 'srgb' };
}

const gradient = (x, y) => [9001 + x * 37 + y * 11, 20011 + y * 41, 31013 + x * 23];

/** Blobs and waves that the matcher can follow, on top of steps finer than 8 bit. */
function texture(x, y) {
  const value = 30000 + 7000 * Math.sin(x / 5.3 + y / 9.1) + 6000 * Math.sin(y / 6.7 - x / 13.7)
    + 4000 * Math.sin((x * x + 3 * y * y) / 900) + x * 13;
  return [value, value * 0.8 + y * 7, value * 0.6 + 3001].map(Math.round);
}

/** The 8-bit working copy: each pixel is the mean of a scale × scale square. */
function working({ width: w, height: h, data }, scale = 1) {
  const width = w / scale, height = h / scale;
  const out = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < out.length; i++) {
    const c = i % 4, x = (i >> 2) % width, y = Math.floor((i >> 2) / width);
    let sum = 0;
    for (let v = 0; v < scale; v++) for (let u = 0; u < scale; u++) sum += data[((y * scale + v) * w + x * scale + u) * 4 + c];
    out[i] = sum / scale ** 2 / 257;
  }
  return new ImageData(out, width, height);
}

const copy = ({ data, width, height }) => new ImageData(data.slice(), width, height);
const pixel = ({ data, width }, x, y) => [...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)];

/** Exports `workData` at the size of the base, the way the PSD export calls it. */
function retouched(base, origData, workData, replaceMask, colorInfo = { bits: 16, base }) {
  const { workData: rendered } = resampleEdits(working(base), origData, workData, null, replaceMask);
  return preparePhoto16(colorInfo, { workData: rendered, retouch: { origData, workData, replaceMask } });
}

test('the inks of a CMYK base stay beside their pixels through brushes, crops, flips and quarter turns', () => {
  // Every pixel names its place in the photo and in its inks.
  const place = (x, y) => [1000 + x * 257, 1000 + y * 257, 5000];
  for (const depth of [16, 8]) {
    const base = photo16(8, 6, place);
    base.inkData = new Uint16Array(8 * 6 * 4);
    for (let p = 0; p < 48; p++) base.inkData.set([p % 8, Math.floor(p / 8), 7, 9], p * 4);
    if (depth === 8) {
      base.data = Uint8ClampedArray.from(base.data, v => v / 257);
      base.inkData = Uint8ClampedArray.from(base.inkData);
    }
    const info = { bits: depth, cmyk: true, base };
    const orig = depth === 16 ? working(base) : new ImageData(base.data, 8, 6);
    const run = (change, workData = orig) => preparePhoto16(info, { workData, ...change }).colorInfo.base;
    assert.equal(run({}).inkData, base.inkData);
    const painted = copy(orig);
    painted.data[0] += 20;
    const brushed = run({ retouch: { origData: orig, workData: painted } }, painted);
    assert.equal(brushed.inkData, base.inkData, 'one dab');
    assert.notEqual(brushed.data[0], base.data[0]);
    assert.deepEqual(brushed.data.slice(4), base.data.slice(4));

    const crop = { type: 'crop', rect: { x: 25, y: 0, w: 50, h: 100 } }, turn = { type: 'rotate', degrees: 90 };
    const operations = [[crop], [turn], [{ type: 'rotate', degrees: -90 }], [turn, turn], [turn, turn, turn],
      [{ type: 'flip', direction: 'h' }], [{ type: 'flip', direction: 'v' }], [turn, crop, { type: 'flip', direction: 'v' }]];
    const firsts = [[2, 0], [0, 5], [7, 0], [7, 5], [7, 0], [7, 0], [0, 5]];
    operations.forEach((geometry, k) => {
      const { width, height } = getTransformedSize(base, geometry);
      // The 8-bit picture is rendered elsewhere; here only its size counts.
      const { data, inkData, ...size } = run({ geometry }, new ImageData(width, height));
      assert.deepEqual([size.width, size.height], [width, height]);
      assert.equal(inkData.length, data.length);
      if (firsts[k]) assert.deepEqual([...inkData.slice(0, 2)], firsts[k], JSON.stringify(geometry));
      if (depth === 16) for (let i = 0; i < data.length; i += 4) assert.deepEqual([...data.slice(i, i + 3)], place(inkData[i], inkData[i + 1]));
    });
    const bgState = { ...DEFAULT_BG_STATE, mode: 'color' };
    const gone = {
      tone: run({ adjustments: { exposure: 5 } }),
      cutout: run({ cutoutAlpha: new Uint8ClampedArray(48).fill(255), bgState }),
      straighten: run({ geometry: [{ type: 'straighten', angle: 5 }] }, new ImageData(...Object.values(getTransformedSize(base, [{ type: 'straighten', angle: 5 }])))),
      perspective: run({ geometry: [{ type: 'perspective', vertical: 50 }] }, new ImageData(base.width, base.height)),
      resampled: run({ geometry: [crop] }, new ImageData(8, 12)),
    };
    for (const [why, result] of Object.entries(gone)) assert.equal(result?.inkData, undefined, why);
    assert.equal(preparePhoto16({ ...info, base: { ...base, inkData: base.inkData.slice(8) } }, { workData: orig, geometry: [turn, turn] }).colorInfo.base?.inkData, undefined);
  }
});

for (const scale of [1, 3]) {
  test(`a tone edit keeps steps finer than 8 bit and every word outside it, ${scale}x`, () => {
    const base = photo16(96, 60, gradient);
    const orig = working(base, scale);
    const work = copy(orig);
    const { width, height } = work;
    for (let y = 0; y < height / 2; y++) for (let x = 0; x < width / 2; x++) work.data[(y * width + x) * 4] += 10;
    const { colorInfo, warning } = retouched(base, orig, work, new Uint8ClampedArray(width * height));
    const result = colorInfo.base;
    assert.equal(warning, undefined);
    for (let y = 0; y < 60; y++) {
      for (let x = 0; x < 96; x++) {
        const want = pixel(base, x, y);
        if (x < 48 - scale && y < 30 - scale) want[0] += 2570;
        else if (x < 48 + scale && y < 30 + scale) continue;
        assert.deepEqual(pixel(result, x, y), want, `${x},${y}`);
      }
    }
  });

  test(`a cloned area has the 16-bit words of its source, ${scale}x`, () => {
    const base = photo16(96 * scale, 96 * scale, (x, y) => texture(x / scale, y / scale));
    const orig = working(base, scale);
    const work = copy(orig);
    const mask = new Uint8ClampedArray(96 * 96);
    for (let y = 30; y < 54; y++) {
      for (let x = 10; x < 34; x++) {
        work.data.set(pixel(orig, x + 40, y + 9), (y * 96 + x) * 4);
        mask[y * 96 + x] = 255;
      }
    }
    const { colorInfo, warning } = retouched(base, orig, work, mask);
    for (let y = 31 * scale; y < 53 * scale; y++) {
      for (let x = 11 * scale; x < 33 * scale; x++) {
        assert.deepEqual(pixel(colorInfo.base, x, y), pixel(base, x + 40 * scale, y + 9 * scale), `${x},${y}`);
      }
    }
    assert.deepEqual(pixel(colorInfo.base, 70 * scale, 80 * scale), pixel(base, 70 * scale, 80 * scale));
    if (scale === 1) assert.equal(warning, undefined);
  });
}

test('the smooth part of a liquified area follows the 16-bit base closer than its 8-bit samples', () => {
  const base = photo16(96, 96, (x, y) => {
    const detail = Math.min(1, Math.max(0, (52 - x) / 8));
    return texture(x, y).map(v => Math.round(30000 + (v - 30000) * detail + x * 60 + y * 51));
  });
  const orig = working(base);
  const work = copy(orig);
  const mask = new Uint8ClampedArray(96 * 96);
  const ideal = new Float64Array(96 * 96);
  for (let y = 0; y < 96; y++) {
    for (let x = 0; x < 96; x++) {
      const bump = Math.exp(-((x - 48) ** 2 + (y - 48) ** 2) / 162);
      const u = x - 4 * bump, v = y + 3 * bump;
      if (7 * bump <= 0.5) continue;
      const x0 = Math.floor(u), y0 = Math.floor(v), tx = u - x0, ty = v - y0;
      const at = (data, c) => (data[(y0 * 96 + x0) * 4 + c] * (1 - tx) + data[(y0 * 96 + x0 + 1) * 4 + c] * tx) * (1 - ty)
        + (data[(y0 * 96 + 96 + x0) * 4 + c] * (1 - tx) + data[(y0 * 96 + 97 + x0) * 4 + c] * tx) * ty;
      for (let c = 0; c < 3; c++) work.data[(y * 96 + x) * 4 + c] = at(orig.data, c);
      ideal[y * 96 + x] = at(base.data, 0);
      mask[y * 96 + x] = 255;
    }
  }
  const { data } = retouched(base, orig, work, mask).colorInfo.base;
  let deep = 0, plain = 0, worst = 0, n = 0;
  for (let p = 0; p < mask.length; p++) {
    if (!mask[p]) continue;
    worst = Math.max(worst, Math.abs(data[p * 4] - work.data[p * 4] * 257));
    if (p % 96 < 54) continue;
    deep += Math.abs(data[p * 4] - ideal[p]);
    plain += Math.abs(work.data[p * 4] * 257 - ideal[p]);
    n++;
  }
  assert.ok(deep < plain * 0.8, `16-bit ${(deep / n).toFixed(1)}, 8-bit ${(plain / n).toFixed(1)} words off`);
  assert.ok(worst < 2.5 * 257, `${worst} words from the picture on screen`);
});

test('an erased object leaves no ghost, and the warning names the cause', () => {
  const scale = 4;
  const object = (x, y) => Math.hypot(x - 64, y - 64) < 9;
  const base = photo16(128, 128, (x, y) => object(x, y) ? [2003, 1999, 2101] : gradient(x, y));
  const orig = working(base, scale);
  const work = working(photo16(128, 128, gradient), scale);
  const mask = new Uint8ClampedArray(32 * 32);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) if (Math.hypot(x - 15.5, y - 15.5) < 5) mask[y * 32 + x] = 255;
  const { colorInfo, warning } = retouched(base, orig, work, mask);
  for (let y = 40; y < 88; y++) {
    for (let x = 40; x < 88; x++) {
      const [r, g, b] = pixel(colorInfo.base, x, y), want = gradient(x, y);
      assert.ok(Math.max(Math.abs(r - want[0]), Math.abs(g - want[1]), Math.abs(b - want[2])) < 300, `${x},${y}: ${[r, g, b]} for ${want}`);
    }
  }
  assert.deepEqual(pixel(colorInfo.base, 5, 100), pixel(base, 5, 100));
  assert.match(warning, /xóa/i);
});

/** The 8-bit copy of a photo in another colour space, as it is opened. */
const opened = (base) => working({ ...base, data: convertProfile(base.data, base.colorSpace, 'srgb') });
const toSrgb = { adobeRGB: unclippedConversion('adobeRGB', 'srgb'), displayP3: unclippedConversion('displayP3', 'srgb') };
/** A pixel as sRGB without its limits. */
function unlimited(image, x, y) {
  const value = Float64Array.from(pixel(image, x, y));
  toSrgb[image.colorSpace](value);
  return value;
}

test('a brush edit moves a wide-gamut pixel by what it changed in sRGB, and no other pixel', () => {
  for (const [colorSpace, at] of [['adobeRGB', x => [3001, 60001, 1901 + x * 37]], ['displayP3', x => [60001, 1201 + x * 37, 901]]]) {
    const base = { ...photo16(16, 8, at), colorSpace };
    const orig = opened(base);
    const work = copy(orig);
    const channel = colorSpace === 'adobeRGB' ? 1 : 0;
    assert.equal(orig.data[1 - channel], 0, 'outside sRGB');
    work.data[channel] -= 30;
    const { colorInfo } = retouched(base, orig, work, new Uint8ClampedArray(16 * 8));
    assert.equal(colorInfo.base.colorSpace, colorSpace);
    const now = unlimited(colorInfo.base, 0, 0), want = unlimited(base, 0, 0);
    want[channel] -= 30 * 257;
    // The words of the target end at 0, where a colour can be cut.
    const [first] = [now, want].map(v => { unclippedConversion('srgb', colorSpace)(v); return v; });
    want.forEach((v, c) => assert.ok(Math.abs(first[c] - Math.min(65535, Math.max(0, v))) <= 2, `${colorSpace}: ${first} for ${want}`));
    assert.deepEqual(colorInfo.base.data.slice(4), base.data.slice(4));
  }
});

test('the 8-bit picture stands in when the original has another size', () => {
  const base = photo16(4, 4, gradient);
  const workData = new ImageData(new Uint8ClampedArray(64).fill(90), 4, 4);
  const { colorInfo, warning } = preparePhoto16({ bits: 16, base }, { workData, retouch: { workData, origData: new ImageData(2, 2) } });
  assert.ok(colorInfo.base.data.every(v => v === 90 * 257));
  assert.match(warning, /8 bit/);
});

/** Canvases that scale like a browser: averaging down, bilinear up. */
function fakeCanvases(t) {
  const previous = globalThis.document;
  t.after(() => { globalThis.document = previous; });
  globalThis.document = { createElement() {
    const canvas = { width: 0, height: 0 };
    let image;
    const read = () => (image?.width === canvas.width && image.height === canvas.height ? image
      : (image = new ImageData(canvas.width, canvas.height)));
    const context = {
      clearRect() { read().data.fill(0); },
      fillRect() {
        const rgb = parseInt(context.fillStyle.slice(1), 16);
        for (let i = 0; i < read().data.length; i += 4) image.data.set([rgb >> 16, (rgb >> 8) & 255, rgb & 255, 255], i);
      },
      putImageData(source) { image = copy(source); },
      getImageData: () => copy(read()),
      drawImage(source, left, top, dw = source.width, dh = source.height) {
        const { data, width, height } = source.getContext('2d').getImageData();
        const out = read().data;
        const taps = (at, size, drawn) => {
          const centre = (at + 0.5) * size / drawn - 0.5, reach = Math.max(1, size / drawn), list = [];
          for (let k = Math.ceil(centre - reach); k <= centre + reach; k++) {
            const weight = 1 - Math.abs(k - centre) / reach;
            if (weight > 0) list.push([Math.min(size - 1, Math.max(0, k)), weight / reach]);
          }
          return list;
        };
        for (let y = 0; y < canvas.height; y++) {
          for (let x = 0; x < canvas.width; x++) {
            if (x < left || y < top || x >= left + dw || y >= top + dh) continue;
            const sum = [0, 0, 0, 0];
            let total = 0;
            for (const [v, wy] of taps(y - top, height, dh)) for (const [u, wx] of taps(x - left, width, dw)) {
              const i = (v * width + u) * 4;
              for (let c = 0; c < 3; c++) sum[c] += data[i + c] * data[i + 3] * wx * wy;
              sum[3] += data[i + 3] * wx * wy;
              total += wx * wy;
            }
            const i = (y * canvas.width + x) * 4, front = sum[3] / total / 255, behind = out[i + 3] / 255 * (1 - front);
            if (!sum[3]) continue;
            for (let c = 0; c < 3; c++) out[i + c] = (sum[c] / sum[3] * front + out[i + c] * behind) / (front + behind);
            out[i + 3] = (front + behind) * 255;
          }
        }
      },
    };
    canvas.getContext = type => type === '2d' ? context : null;
    return canvas;
  } };
}

const W = 90, H = 70;
const portrait = () => photo16(W, H, (x, y) => Math.hypot(x - 45, y - 40) < 22
  ? [41003 + x * 31, 30011 + y * 29, 22013] : [12007 + x * 61, 33001 + y * 97, 47001 - x * 53]);
/** Solid inside, with a soft rim that mixes in the old background. */
function matte(width, height, radius, soft) {
  return Uint8ClampedArray.from({ length: width * height }, (_, p) =>
    255 * (radius + soft - Math.hypot(p % width - width / 2, Math.floor(p / width) - height * 4 / 7)) / (2 * soft));
}

function backdropPhoto() {
  const canvas = document.createElement('canvas');
  canvas.width = 60;
  canvas.height = 60;
  canvas.getContext('2d').putImageData(working(photo16(60, 60, (x, y) => [x * 900, y * 800, 30000])));
  return canvas;
}

for (const mode of ['transparent', 'color', 'bokeh', 'image']) {
  test(`cutout on ${mode} looks like the 8-bit picture and keeps the subject's words`, (t) => {
    fakeCanvases(t);
    const base = portrait();
    const workData = working(base);
    const cutoutAlpha = matte(W, H, 20, 4);
    const bgState = { ...DEFAULT_BG_STATE, mode, color: '#2468ac', customBgImg: mode === 'image' ? backdropPhoto() : null };
    const photo = { workData, cutoutAlpha, bgState, resolutionScale: 1, adjustments: DEFAULT_ADJUSTMENTS, beauty: DEFAULT_BEAUTY };
    const shown = renderCompositeCanvas(photo).getContext('2d').getImageData().data;
    const { colorInfo, warning } = preparePhoto16({ bits: 16, base }, photo);
    const { data } = colorInfo.base;
    let worst = 0, solid = 0;
    for (let i = 0; i < data.length; i += 4) {
      const alpha = data[i + 3] / 65535;
      worst = Math.max(worst, Math.abs(data[i + 3] / 257 - shown[i + 3]));
      for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(data[i + c] * alpha / 257 - shown[i + c] * shown[i + 3] / 255));
      if (cutoutAlpha[i / 4] !== 255 || Math.hypot(i / 4 % W - 45, Math.floor(i / 4 / W) - 40) > 13) continue;
      solid++;
      assert.deepEqual(data.slice(i, i + 4), base.data.slice(i, i + 4));
    }
    assert.ok(solid > 400);
    assert.ok(worst <= 2, `${worst.toFixed(2)} levels from the 8-bit picture`);
    if (mode === 'image') assert.match(warning, /ảnh nền/i);
    else assert.equal(warning, undefined);
    if (mode === 'transparent') assert.deepEqual([...data.slice(0, 4)], [0, 0, 0, 0]);
  });
}

for (const colorSpace of ['adobeRGB', 'displayP3']) for (const mode of ['transparent', 'color', 'bokeh']) {
  test(`cutout on ${mode} of a ${colorSpace} photo: as on screen inside sRGB, and no change of colour outside it`, (t) => {
    fakeCanvases(t);
    const cutoutAlpha = matte(W, H, 20, 4);
    const bgState = { ...DEFAULT_BG_STATE, mode, color: '#2468ac' };
    const cut = (base) => {
      const photo = { workData: opened(base), cutoutAlpha, bgState, resolutionScale: 1, adjustments: DEFAULT_ADJUSTMENTS, beauty: DEFAULT_BEAUTY };
      const { base: result } = preparePhoto16({ bits: 16, base }, photo).colorInfo;
      assert.equal(result.colorSpace, colorSpace);
      return { result, photo };
    };
    const muted = { ...portrait(), colorSpace };
    for (let i = 0; i < muted.data.length; i++) if (i % 4 < 3) muted.data[i] = 26000 + muted.data[i] * 0.2;
    const { result, photo } = cut(muted);
    const shown = renderCompositeCanvas(photo).getContext('2d').getImageData().data;
    const seen = convertProfile(result.data, colorSpace, 'srgb');
    let worst = 0;
    for (let i = 0; i < seen.length; i += 4) for (let c = 0; c < 4; c++) {
      const share = c < 3 ? [seen[i + 3] / 65535, shown[i + 3] / 255] : [1, 1];
      worst = Math.max(worst, Math.abs(seen[i + c] * share[0] / 257 - shown[i + c] * share[1]));
    }
    assert.ok(worst <= 2.5, `${worst.toFixed(2)} levels from the 8-bit picture`);

    // One colour that sRGB does not have, all over: the rim must not turn into its nearest sRGB colour.
    const vivid = colorSpace === 'adobeRGB' ? [5000, 60000, 6000] : [60000, 5000, 6000];
    const { result: rim } = cut({ ...photo16(W, H, () => vivid), colorSpace });
    const subject = unlimited({ data: Uint16Array.of(...vivid, 65535), width: 1, colorSpace }, 0, 0);
    let soft = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const p = pixel(rim, x, y);
      if (!p[3]) continue;
      if (p[3] < 65535) soft++;
      if (mode === 'color') {
        // Between the subject and the background, in the order of the coverage.
        const value = unlimited(rim, x, y);
        const ground = [0x24, 0x68, 0xac].map(v => v * 257), strong = colorSpace === 'adobeRGB' ? 1 : 0;
        const share = (value[strong] - ground[strong]) / (subject[strong] - ground[strong]);
        for (let c = 0; c < 3; c++) if (p.every(v => v > 0 && v <= 65535)) assert.ok(Math.abs(value[c] - ground[c] - share * (subject[c] - ground[c])) < 40, `${x},${y}: ${p}`);
      } else p.slice(0, 3).forEach((v, c) => assert.ok(Math.abs(v - vivid[c]) <= 257, `${x},${y}: ${p}`));
    }
    if (mode === 'transparent') assert.ok(soft > 100);
  });
}

test('a brush edit far from the subject leaves the edge of a wide-gamut cutout alone, and the photo itself', (t) => {
  fakeCanvases(t);
  for (const colorSpace of ['adobeRGB', 'displayP3']) for (const mode of ['transparent', 'color', 'bokeh']) {
    const strong = colorSpace === 'adobeRGB' ? 1 : 0;
    const base = { ...photo16(W, H, (x, y) => [0, 1, 2].map(c => Math.hypot(x - 45, y - 40) < 22
      ? (c === strong ? 60000 : 3000 + x * 60) : 20000 + c * 9000 + y * 90)), colorSpace };
    const before = base.data.slice();
    const cut = (edit) => {
      const origData = opened(base), workData = copy(origData);
      if (edit) for (let c = 0; c < 3; c++) workData.data[c] += 10;
      return preparePhoto16({ bits: 16, base }, {
        workData, cutoutAlpha: matte(W, H, 20, 4), bgState: { ...DEFAULT_BG_STATE, mode, color: '#2468ac' }, resolutionScale: 1,
        retouch: { origData, workData, replaceMask: new Uint8ClampedArray(W * H) },
      }).colorInfo.base.data;
    };
    const plain = cut(false), edited = cut(true);
    let worst = 0;
    for (let i = 4; i < plain.length; i++) worst = Math.max(worst, Math.abs(plain[i] - edited[i]));
    // The blurred background takes in a little of every pixel around it.
    assert.ok(worst <= (mode === 'bokeh' ? 257 : 0), `${colorSpace} on ${mode}: ${worst} words`);
    assert.deepEqual(base.data, before);
    if (mode !== 'transparent') continue;
    // Both the subject and its surroundings hold a lot of this colour, so what is between them does too.
    for (let i = 0; i < plain.length; i += 4) if (plain[i + 3]) assert.ok(plain[i + strong] > 18000, `${colorSpace}: ${plain[i + strong]} at ${i / 4}`);
  }
});

test('an edited photo that is exported at 8 bits says when it loses colours', (t) => {
  fakeCanvases(t);
  const cutout = { cutoutAlpha: matte(W, H, 20, 4), bgState: { ...DEFAULT_BG_STATE, mode: 'transparent' } };
  for (const [colour, lost] of [[[3000, 60000, 3000], true], [[30000, 33000, 28000], false]]) {
    const deep = { ...photo16(W, H, () => colour), colorSpace: 'adobeRGB' };
    const flat = { ...deep, data: Uint8ClampedArray.from(deep.data, v => v / 257) };
    const workData = opened(deep);
    const said = (base, edit) => preparePhoto16({ bits: base === deep ? 16 : 8, base }, { workData, ...edit }, 8).warning;
    const edited = copy(workData);
    edited.data[1] -= 30;
    const dab = { retouch: { origData: workData, workData: edited, replaceMask: new Uint8ClampedArray(W * H) } };
    for (const warning of [said(flat, dab), said(flat, cutout), said(deep, cutout)]) {
      if (lost) assert.match(warning, /màu rất rực bị giảm/);
      else assert.equal(warning, undefined);
    }
    assert.equal(said(flat, {}), undefined);
  }
});

test('the edge of an enlarged cutout is finer than 8 bit', () => {
  const base = photo16(1200, 4, gradient);
  const small = { width: 30, height: 1, data: Uint8ClampedArray.from({ length: 30 }, (_, x) => x * 9 - 3) };
  const cutoutAlpha = Uint8ClampedArray.from({ length: 4800 }, (_, p) => {
    const u = Math.min(29, Math.max(0, (p % 1200 + 0.5) / 40 - 0.5)), x = Math.floor(u);
    return small.data[x] + (small.data[Math.min(29, x + 1)] - small.data[x]) * (u - x);
  });
  const { colorInfo } = preparePhoto16({ bits: 16, base }, {
    workData: working(base), cutoutAlpha, workMask: small, resolutionScale: 1,
    bgState: { ...DEFAULT_BG_STATE, mode: 'transparent', feather: 0, decontaminate: false },
  });
  const alpha = Array.from({ length: 1200 }, (_, x) => colorInfo.base.data[x * 4 + 3]);
  assert.ok(new Set(alpha).size > 800, `${new Set(alpha).size} levels`);
  for (let x = 1; x < 1200; x++) assert.ok(alpha[x] >= alpha[x - 1] && alpha[x] - alpha[x - 1] < 100, `${x}`);
  assert.equal(alpha.at(-1), 65535);
});

test('a softened and cleaned cutout edge has no 8-bit steps, though its mask does', () => {
  const width = 600, height = 9, side = 300;
  // A wide soft edge from a red subject to a green backdrop.
  const share = x => Math.min(1, Math.max(0, (side + 100 - x) / 200));
  const base = photo16(width, height, x => [10000 + 40000 * share(x), 45000 - 30000 * share(x), 9000 + 1000 * share(x)].map(Math.round));
  const cutoutAlpha = Uint8ClampedArray.from({ length: width * height }, (_, p) => 255 * share(p % width));
  const { colorInfo } = preparePhoto16({ bits: 16, base }, {
    workData: working(base), cutoutAlpha, resolutionScale: 1,
    bgState: { ...DEFAULT_BG_STATE, mode: 'transparent', feather: 4, decontaminate: true },
  });
  // An 8-bit opacity goes up and down by whole levels of 257 words.
  const opacity = Array.from({ length: 140 }, (_, k) => pixel(colorInfo.base, 230 + k, 4)[3]);
  const bends = opacity.slice(2).map((v, k) => Math.abs(v - 2 * opacity[k + 1] + opacity[k]));
  assert.ok(Math.max(...bends) < 100, `bends of up to ${Math.max(...bends)} words`);
  assert.ok(opacity[0] > 50000 && opacity.at(-1) < 15000);
});

test('a backdrop that sRGB does not have fades out of the edge as in the preview', (t) => {
  fakeCanvases(t);
  for (const colorSpace of ['displayP3', 'adobeRGB']) for (const vivid of [[64000, 3000, 3000], [3000, 64000, 3000]]) {
    const base = { ...photo16(W, H, (x, y) => (Math.hypot(x - 45, y - 40) < 18 ? [30000, 30000, 30000] : vivid)), colorSpace };
    const cutoutAlpha = matte(W, H, 24, 10);
    const photo = { workData: opened(base), cutoutAlpha, bgState: { ...DEFAULT_BG_STATE, mode: 'transparent' }, resolutionScale: 1,
      adjustments: DEFAULT_ADJUSTMENTS, beauty: DEFAULT_BEAUTY };
    const shown = renderCompositeCanvas(photo).getContext('2d').getImageData().data;
    const { data } = preparePhoto16({ bits: 16, base }, photo).colorInfo.base;
    for (let i = 3; i < data.length; i += 4) assert.ok(Math.abs(data[i] / 257 - shown[i]) <= 1, `${colorSpace}: ${data[i] / 257} for ${shown[i]}`);
  }
});

test('a mask smaller than a photo with its own transparency does not eat into the edge', () => {
  const scale = 3, width = 90, height = 12;
  // Nothing is cut away; the mask is empty where the photo is.
  const base = photo16(width, height, x => (x < 45 ? [30000, 20000, 10000, 0] : [30000, 20000, 10000, 65535]));
  const small = working(base, scale), original = copy(small);
  const workMask = { width: width / scale, height: height / scale, data: Uint8ClampedArray.from({ length: width * height / scale ** 2 }, (_, p) => small.data[p * 4 + 3]) };
  const { workData, cutoutAlpha } = resampleEdits(working(base), original, small, workMask.data, null);
  const { data } = preparePhoto16({ bits: 16, base }, { workData, cutoutAlpha, workMask, resolutionScale: 1,
    bgState: { ...DEFAULT_BG_STATE, mode: 'transparent', feather: 0, decontaminate: false } }).colorInfo.base;
  for (let x = 0; x < width; x++) assert.equal(data[(4 * width + x) * 4 + 3], x < 45 ? 0 : 65535, `${x}`);
});

test('the export dialog can name the tools that store 8-bit samples', () => {
  const { reducedDepthTools } = edit16;
  const { width, height, data } = working(portrait());
  const origData = new ImageData(data, width, height);
  const workData = copy(origData);
  const replaceMask = new Uint8ClampedArray(W * H);
  const bgState = { ...DEFAULT_BG_STATE };
  assert.deepEqual(reducedDepthTools({ workData, origData, replaceMask, cutoutAlpha: null, bgState }), []);
  replaceMask[99] = 255;
  assert.equal(reducedDepthTools({ workData, origData, replaceMask, bgState }).length, 1);
  const cutoutAlpha = new Uint8ClampedArray(W * H);
  const image = { ...bgState, mode: 'image', customBgImg: { width: 5, height: 5 } };
  assert.equal(reducedDepthTools({ workData, origData, replaceMask, cutoutAlpha, bgState: image }).length, 2);
  assert.deepEqual(reducedDepthTools({ workData, origData, cutoutAlpha, bgState: { ...image, mode: 'bokeh' } }), []);
});
