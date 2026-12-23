import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeColor, brightPull } from '../src/engine/autoColor.js';
import {
  computeAutoEnhance, computeAlbumColor, computeMatchColor, prepareAlbumColor,
  DEFAULT_ADJUSTMENTS, DEFAULT_BEAUTY, processImagePipeline,
} from '../src/engine/imagePipeline.js';

globalThis.ImageData ??= class ImageData {
  constructor(data, width, height) { this.data = data; this.width = width; this.height = height; }
};

function image(pixel, width = 96, height = 64) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set(pixel(x, y), (y * width + x) * 4);
  }
  return { data, width, height };
}
const solid = (r, g = r, b = r, alpha = 255) => image(() => [r, g, b, alpha]);
const render = (source, values) => processImagePipeline(source, values, DEFAULT_BEAUTY);
function meanRGB(source) {
  const mean = [0, 0, 0];
  for (let i = 0; i < source.data.length; i += 4) {
    for (let c = 0; c < 3; c++) mean[c] += source.data[i + c] / (source.data.length / 4);
  }
  return mean;
}
const distance = (a, b) => a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0);

test('auto ignores invisible RGB and returns independent full adjustment values', () => {
  const transparent = solid(255, 0, 255, 0);
  const result = computeAutoEnhance(transparent);
  assert.deepEqual(result, DEFAULT_ADJUSTMENTS);
  result.hsl.red[0] = 99;
  assert.equal(DEFAULT_ADJUSTMENTS.hsl.red[0], 0);
  const dirty = image((x) => x < 48 ? [80, 80, 80, 255] : [255, 0, 0, 0]);
  assert.deepEqual(computeAutoEnhance(dirty), computeAutoEnhance(solid(80)));
});

test('white balance uses neutral evidence instead of neutralizing saturated scenery', () => {
  const mixed = image((x) => x < 40 ? [130, 115, 100, 255] : [10, 180, 20, 255]);
  const auto = computeAutoEnhance(mixed);
  assert.ok(auto.temperature < 0, JSON.stringify(auto));
  assert.ok(Math.abs(auto.tint) <= 1, JSON.stringify(auto));
  const saturated = computeAutoEnhance(solid(220, 35, 8));
  assert.equal(saturated.temperature, 0);
  assert.equal(saturated.tint, 0);
});

test('night highlights and dark saturated stage lighting retain a dark mood', () => {
  const night = image((x) => x < 86 ? [15, 15, 15, 255] : [220, 220, 220, 255]);
  const stage = solid(80, 5, 10);
  assert.ok(computeAutoEnhance(night).exposure <= 30);
  assert.ok(computeAutoEnhance(stage).exposure <= 30);
  assert.ok(computeAutoEnhance(solid(45)).exposure > 40);
});

test('reliable bright faces limit exposure driven by a dark background', () => {
  const faces = [{ x: 0.4, y: 0.25, w: 0.2, h: 0.5, score: 0.95 }];
  const portrait = image((x, y) => x >= 38 && x < 58 && y >= 16 && y < 48
    ? [220, 175, 140, 255] : [25, 25, 25, 255]);
  const protectedValues = computeAutoEnhance(portrait, faces);
  assert.ok(protectedValues.exposure < computeAutoEnhance(portrait).exposure - 12);
  assert.deepEqual(computeAutoEnhance(portrait, [{ ...faces[0], score: 0.2 }]), computeAutoEnhance(portrait));
  const protectedPixel = render(portrait, protectedValues).data[(32 * 96 + 48) * 4];
  assert.ok(protectedPixel < 250, `${protectedPixel}`);
});

test('album transfer preserves the source look and never adds its auto correction twice', () => {
  const source = solid(110, 115, 120);
  const style = { ...DEFAULT_ADJUSTMENTS, exposure: 18, contrast: 17, temperature: 9, saturation: -18,
    fade: 14, grain: 8, vignette: 23, hsl: { ...DEFAULT_ADJUSTMENTS.hsl, orange: [5, -8, 3] } };
  const transferred = computeAlbumColor(source, null, style, source);
  assert.deepEqual(transferred, style);
  const equivalentSource = { ...source, data: source.data.slice() };
  assert.deepEqual(computeAlbumColor(equivalentSource, null, style, source), style);
  transferred.hsl.orange[0] = 60;
  assert.equal(style.hsl.orange[0], 5);
});

test('album transfer corrects per-image illumination while preserving creative settings', () => {
  const source = image((x) => { const v = 65 + x; return [v, v, v, 255]; });
  const darkWarm = image((x) => { const v = (65 + x) * 0.55; return [v + 12, v, v - 10, 255]; });
  const style = { ...DEFAULT_ADJUSTMENTS, exposure: 6, temperature: 7, contrast: 10,
    saturation: -12, fade: 9, hsl: { ...DEFAULT_ADJUSTMENTS.hsl, orange: [4, 3, 2] } };
  const adapted = computeAlbumColor(darkWarm, null, style, source);
  assert.ok(adapted.exposure > style.exposure + 20);
  assert.ok(adapted.temperature < style.temperature);
  for (const key of ['contrast', 'saturation', 'fade', 'hsl']) assert.deepEqual(adapted[key], style[key]);
  const expected = meanRGB(render(source, style));
  assert.ok(distance(meanRGB(render(darkWarm, adapted)), expected) < distance(meanRGB(render(darkWarm, style)), expected));
});

test('album without a raw source adds autonomous technical correction to the style once', () => {
  const dark = solid(45);
  const style = { ...DEFAULT_ADJUSTMENTS, exposure: 8, vibrance: 3, sharpen: 2 };
  const result = computeAlbumColor(dark, null, style);
  assert.equal(result.exposure, Math.min(100, computeAutoEnhance(dark).exposure + 8));
  assert.equal(result.vibrance, 3);
  assert.equal(result.sharpen, 2);
});

test('prepared album analysis matches individual transfers and reads the reference once per run', () => {
  const source = image((x) => [80 + x, 90 + x, 100 + x, 255]);
  const faces = [{ x: 0.2, y: 0.1, w: 0.4, h: 0.6, score: 0.95 }];
  const targets = [solid(35), solid(160, 140, 120), solid(0, 0, 0, 0)];
  const style = { ...DEFAULT_ADJUSTMENTS, exposure: 15, temperature: -5,
    hsl: { ...DEFAULT_ADJUSTMENTS.hsl, orange: [2, 3, 4] } };
  const expected = targets.map((target) => computeAlbumColor(target, faces, style, source, faces));
  let reads = 0;
  source.data = new Proxy(source.data, {
    get(data, key) {
      if (/^\d+$/.test(String(key))) reads++;
      return Reflect.get(data, key, data);
    },
  });
  const adapt = prepareAlbumColor(style, source, faces);
  assert.deepEqual(adapt(source, faces), style);
  assert.equal(reads, 0, 'the exact reference retains its original fast path');
  assert.deepEqual(adapt(targets[0], faces), expected[0]);
  const referenceReads = reads;
  assert.ok(referenceReads > 0);
  assert.deepEqual(adapt(targets[1], faces), expected[1]);
  assert.deepEqual(adapt(targets[2], faces), expected[2]);
  assert.equal(reads, referenceReads, 'other targets reuse the reference correction');
  const first = adapt(targets[0], faces);
  first.hsl.orange[0] = 99;
  assert.equal(adapt(targets[0], faces).hsl.orange[0], 2);
  assert.equal(style.hsl.orange[0], 2);
  prepareAlbumColor(style, source, faces)(targets[0], faces);
  assert.equal(reads, referenceReads * 2, 'a fresh run analyzes the reference again');
});

test('prepared album correction preserves missing and transparent reference behavior', () => {
  const target = solid(45);
  for (const source of [null, solid(0, 0, 0, 0)]) {
    const adapt = prepareAlbumColor(DEFAULT_ADJUSTMENTS, source);
    assert.deepEqual(adapt(target), computeAlbumColor(target, null, DEFAULT_ADJUSTMENTS, source));
    assert.deepEqual(adapt(solid(160)), computeAlbumColor(solid(160), null, DEFAULT_ADJUSTMENTS, source));
  }
});

test('match color moves rendered brightness and cast toward the reference', () => {
  const source = solid(80);
  const reference = solid(150, 140, 130);
  const match = computeMatchColor(source, reference);
  assert.ok(match.exposure > 20);
  assert.ok(match.temperature > 0);
  const before = distance(meanRGB(source), meanRGB(reference));
  const after = distance(meanRGB(render(source, match)), meanRGB(reference));
  assert.ok(after < before * 0.2, `${before} -> ${after}`);
  assert.deepEqual(computeMatchColor(source, source), DEFAULT_ADJUSTMENTS);
  assert.deepEqual(computeMatchColor(source, solid(0, 0, 0, 0)), DEFAULT_ADJUSTMENTS);
});

test('match color limits portrait casts and highlight exposure', () => {
  const target = solid(215, 180, 150);
  const face = [{ x: 0, y: 0, w: 1, h: 1, score: 0.95 }];
  const result = computeMatchColor(target, solid(235, 245, 255), face);
  assert.ok(result.exposure <= 8, JSON.stringify(result));
  assert.ok(Math.abs(result.temperature) <= 18);
  assert.ok(Math.abs(result.tint) <= 12);
});

test('full-resolution analysis has a fixed read budget and leaves source pixels untouched', () => {
  let reads = 0;
  const width = 12000, height = 8000;
  const data = new Proxy({ length: width * height * 4 }, {
    get(target, key) {
      if (key === 'length') return target.length;
      reads++;
      return Number(key) % 4 === 3 ? 255 : 100;
    },
    set() { assert.fail('analysis must not mutate the source'); },
  });
  const stats = analyzeColor({ width, height, data });
  assert.equal(stats.median, 100);
  assert.ok(reads <= 60000, `${reads} channel reads`);
});

// Reference for the original rule: every median is pulled 85% of the way to 118.
const legacyExposure = (median) => {
  let gain = Math.min(3.2, Math.max(0.45, (median + (118 - median) * 0.85) / Math.max(4, median)));
  if (median <= 8) gain = Math.min(gain, 1.45); // dark-scene mood cap
  return Math.max(-60, Math.min(90, Math.round(55 * Math.log2(gain))));
};
const ramp = (from, to) => image((x) => { const v = Math.round(from + (to - from) * x / 95); return [v, v, v, 255]; });

test('bright high-key photos without clipping are only nudged, not darkened to grey', () => {
  const highKey = ramp(150, 235); // light backdrop, median ~190, hi ~232
  const stats = analyzeColor(highKey);
  assert.ok(stats.median > 185 && stats.hi < 240 && stats.clipped === 0, JSON.stringify(stats));
  const auto = computeAutoEnhance(highKey);
  assert.ok(auto.exposure >= -14, JSON.stringify(auto));
  assert.ok(auto.exposure > legacyExposure(stats.median) + 15, `${auto.exposure} vs ${legacyExposure(stats.median)}`);
  const mean = meanRGB(render(highKey, auto))[0];
  assert.ok(mean > 0.85 * meanRGB(highKey)[0], `${mean} vs ${meanRGB(highKey)[0]}`);
  // a very bright, but not clipped, backdrop (median 217, hi 230) stays bright too
  const backdrop = solid(217, 215, 205);
  assert.ok(computeAutoEnhance(backdrop).exposure >= -14);
});

test('genuinely over-exposed photos with a large clipped share are still pulled down', () => {
  const blown = image((x) => x < 40 ? [255, 255, 255, 255] : [200, 200, 200, 255]); // 42% clipped
  assert.ok(analyzeColor(blown).clipped > 0.4);
  const auto = computeAutoEnhance(blown);
  assert.ok(auto.exposure <= legacyExposure(analyzeColor(blown).median) + 1, JSON.stringify(auto));
  assert.ok(auto.exposure <= -25, JSON.stringify(auto));
  assert.ok(auto.exposure < computeAutoEnhance(ramp(150, 235)).exposure - 15);
  assert.equal(brightPull(200, 0.4), 0.85);
});

test('photos with median at or below 118 keep exactly the original darkening and brightening', () => {
  for (let median = 0; median <= 118; median += 2) {
    for (const clipped of [0, 0.1, 0.5]) assert.equal(brightPull(median, clipped), 0.85);
  }
  for (const v of [5, 20, 45, 80, 110, 118]) {
    assert.equal(computeAutoEnhance(solid(v)).exposure, legacyExposure(v), `median ${v}`);
  }
  assert.equal(brightPull(150), brightPull(150, undefined));
});

test('the bright-photo rule is smooth: no cliff in median or clipped share, and monotonic', () => {
  let previous = brightPull(100, 0);
  for (let median = 100.5; median <= 255; median += 0.5) {
    const pull = brightPull(median, 0);
    assert.ok(pull <= previous + 1e-12 && previous - pull < 0.02, `median ${median}`);
    previous = pull;
  }
  assert.ok(Math.abs(brightPull(255, 0) - 0.3) < 1e-9);
  for (const median of [120, 140, 160, 200]) {
    let last = brightPull(median, 0);
    for (let clipped = 0.005; clipped <= 0.4; clipped += 0.005) {
      const pull = brightPull(median, clipped);
      assert.ok(pull >= last - 1e-12 && pull - last < 0.03, `median ${median}, clipped ${clipped}`);
      last = pull;
    }
  }
  // resulting exposure also moves in small steps along a brightness sweep
  let prevExposure = computeAutoEnhance(solid(100)).exposure;
  for (let v = 101; v <= 240; v++) {
    const exposure = computeAutoEnhance(solid(v)).exposure;
    assert.ok(Math.abs(exposure - prevExposure) <= 3, `median ${v}: ${prevExposure} -> ${exposure}`);
    prevExposure = exposure;
  }
});

test('album mode applies the same bright-photo rule to the target and the reference', () => {
  const highKey = ramp(150, 235), reference = solid(118);
  const auto = computeAutoEnhance(highKey).exposure;
  const adapted = computeAlbumColor(highKey, null, DEFAULT_ADJUSTMENTS, reference);
  assert.equal(adapted.exposure, auto - computeAutoEnhance(reference).exposure);
  assert.ok(adapted.exposure >= -14, JSON.stringify(adapted));
  const noReference = computeAlbumColor(highKey, null, DEFAULT_ADJUSTMENTS);
  assert.equal(noReference.exposure, auto);
});
