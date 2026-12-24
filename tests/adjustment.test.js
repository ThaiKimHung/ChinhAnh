import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initializeCanvas, readPsd, writePsdUint8Array } from 'ag-psd';
import { adjustmentNames, adjustWords, applyAdjustment, canPreview, colorHex, defaultAdjustment, lutAdjustment } from '../src/engine/adjustment.js';

function render(adjustment, rgb, opacity, mask) {
  const data = new Uint8ClampedArray(rgb);
  const ctx = {
    canvas: { width: data.length / 4, height: 1 },
    getImageData: () => ({ data }),
    putImageData: () => {},
  };
  applyAdjustment(ctx, adjustment, opacity, mask && { getContext: () => ({ getImageData: () => ({ data: mask }) }) });
  return [...data];
}

test('an adjustment changes visible color only and honors mask and opacity', () => {
  assert.deepEqual(render({ type: 'invert' }, [0, 10, 20, 40, 1, 2, 3, 255], .5, [0, 0, 0, 255, 0, 0, 0, 0]),
    [128, 128, 128, 40, 1, 2, 3, 255]);
  const sample = [60, 121, 210, 127];
  for (const type of ['brightness/contrast', 'curves', 'levels', 'hue/saturation', 'color balance', 'exposure', 'vibrance', 'color lookup']) {
    assert.deepEqual(render(defaultAdjustment(type), sample), sample, type);
  }
});

test('color controls affect the intended ranges and channels', () => {
  const pixel = [255, 0, 0, 255];
  assert.deepEqual(render({ type: 'hue/saturation', master: { hue: 120, saturation: 0, lightness: 0 } }, pixel), [0, 255, 0, 255]);
  assert.deepEqual(render(defaultAdjustment('black & white'), pixel), [102, 102, 102, 255]);
  const levels = defaultAdjustment('levels');
  levels.channels.push({ ...levels.channels[0], highlightOutput: 120 });
  assert.deepEqual(render(levels, [255, 255, 255, 255]), [120, 255, 255, 255]);
  const curves = defaultAdjustment('curves');
  curves.channels[0][2].output = 144;
  assert.deepEqual(render(curves, [64, 96, 128, 100]), [64, 104, 144, 100]);
});

test('all adjustment presets serialize to native PSD layers without raster content', () => {
  const pixels = (width, height) => ({ width, height, data: new Uint8ClampedArray(4 * width * height).fill(255) });
  initializeCanvas(() => { throw new Error('Unexpected canvas'); }, pixels);
  const children = Object.keys(adjustmentNames).map(type => ({ name: type, adjustment: defaultAdjustment(type) }));
  children[0].adjustment.brightness = 34;
  const data = writePsdUint8Array({ width: 2, height: 2, imageData: pixels(2, 2), children }, { noBackground: true });
  const result = readPsd(data, { useImageData: true }).children;
  assert.equal(result.length, children.length);
  for (const [i, layer] of result.entries()) {
    assert.equal(layer.adjustment.type, children[i].name);
    assert.equal(layer.imageData, undefined);
    const sample = [48, 129, 253, 255];
    assert.deepEqual(render(layer.adjustment, sample), render(children[i].adjustment, sample), layer.name);
  }
  assert.equal(result[0].adjustment.brightness, 34);
});

// Opaque 16-bit pixels in, adjusted RGB words out.
function words(adjustment, rgb, opacity = 1, coverage) {
  const data = new Uint16Array(rgb.length / 3 * 4).fill(65535);
  for (let i = 0; i < rgb.length; i++) data[Math.floor(i / 3) * 4 + i % 3] = rgb[i];
  assert.equal(adjustWords(data, adjustment, opacity, coverage), true);
  return [...data].filter((_, i) => i % 4 !== 3);
}
const eight = (adjustment, rgb) => render(adjustment, [...rgb, 255]).slice(0, 3);
const odd = [1, 30001, 65534];

function preservedOnly(adjustment, label) {
  assert.equal(canPreview(adjustment), false, label);
  assert.deepEqual(eight(adjustment, [10, 100, 200]), [10, 100, 200], label);
  const data = new Uint16Array([...odd, 65535]);
  assert.equal(adjustWords(data, adjustment, 1), false, label);
  assert.deepEqual([...data], [...odd, 65535], label);
}

test('channel mixer mixes channels with a constant, in colour and monochrome', () => {
  const row = (red, green, blue, constant = 0) => ({ red, green, blue, constant });
  const mixer = { type: 'channel mixer', red: row(0, 100, 0, 20), green: row(50, 50, 0), blue: row(0, 0, 100) };
  assert.deepEqual(eight(mixer, [100, 200, 40]), [251, 150, 40]);
  assert.deepEqual(words(mixer, [25700, 51402, 10281]), [64509, 38551, 10281]);
  const mono = { type: 'channel mixer', monochrome: true, gray: row(40, 40, 20) };
  assert.deepEqual(eight(mono, [100, 200, 40]), [128, 128, 128]);
  assert.deepEqual(words(mono, [25700, 51400, 10281]), [32896, 32896, 32896]);
  assert.deepEqual(words(defaultAdjustment('channel mixer'), odd), odd);
  assert.deepEqual(eight({ type: 'channel mixer', red: row(100, NaN, 0, NaN) }, [10, 100, 200]), [10, 100, 200]);
});

test('adjustWords applies the new types through opacity and coverage', () => {
  const mono = { type: 'channel mixer', monochrome: true, gray: { red: 100, green: 0, blue: 0, constant: 0 } };
  assert.deepEqual(words(mono, [40000, 20000, 10001, 40000, 20000, 10001], .5, i => i ? 0 : 1),
    [40000, 30000, 25001, 40000, 20000, 10001]);
});

test('gradient map follows luminance, stops, midpoints and reverse', () => {
  const map = defaultAdjustment('gradient map');
  assert.deepEqual(eight(map, [255, 0, 0]), [76, 76, 76]);
  assert.deepEqual(words(map, [65535, 0, 0]), [19595, 19595, 19595]);
  assert.deepEqual(eight({ ...map, reverse: true }, [255, 0, 0]), [179, 179, 179]);
  assert.deepEqual(words({ ...map, reverse: true }, [65535, 0, 0]), [45940, 45940, 45940]);
  const skewed = { ...map, colorStops: [{ ...map.colorStops[0], midpoint: .25 }, map.colorStops[1]] };
  assert.deepEqual(eight(skewed, [128, 128, 128]), [170, 170, 170]);
  assert.deepEqual(words(skewed, [32896, 32896, 32896]), [43776, 43776, 43776]);
  const other = { ...map, colorStops: [
    { location: 0, midpoint: NaN, color: { h: 1 / 3, s: 1, b: 1 } },
    { location: 1, midpoint: .5, color: { fr: 0, fg: 0, fb: 1 } },
  ] };
  assert.deepEqual(eight(other, [0, 0, 0]), [0, 255, 0]);
  assert.deepEqual(eight(other, [255, 255, 255]), [0, 0, 255]);
  preservedOnly({ ...map, gradientType: 'noise' }, 'noise');
  preservedOnly({ ...map, colorStops: [] }, 'no stops');
  preservedOnly({ ...map, colorStops: [{ location: NaN, color: { r: 0, g: 0, b: 0 } }] }, 'NaN location');
  preservedOnly({ ...map, colorStops: [{ location: 0 }] }, 'no colour');
});

test('selective color changes each of the nine ranges', () => {
  const only = (range, values, mode = 'absolute') =>
    ({ ...defaultAdjustment('selective color'), mode, [range]: { c: 0, m: 0, y: 0, k: 0, ...values } });
  assert.deepEqual(eight(only('reds', { c: 50 }), [200, 50, 50]), [125, 50, 50]);
  assert.deepEqual(eight(only('reds', { c: 50 }, 'relative'), [200, 50, 50]), [184, 50, 50]);
  assert.deepEqual(words(only('reds', { c: 50 }), [51402, 12850, 12850]), [32126, 12850, 12850]);
  assert.deepEqual(eight(only('yellows', { y: 100 }), [200, 200, 50]), [200, 200, 21]);
  for (const [range, pixel, expected] of [
    ['greens', [50, 200, 50], [21, 82, 21]], ['blues', [50, 50, 200], [21, 21, 82]],
    ['cyans', [50, 200, 200], [21, 82, 82]], ['magentas', [200, 50, 200], [82, 21, 82]],
  ]) assert.deepEqual(eight(only(range, { k: 100 }), pixel), expected, range);
  assert.deepEqual(eight(only('whites', { k: 20 }), [255, 255, 255]), [204, 204, 204]);
  assert.deepEqual(eight(only('blacks', { k: -20 }), [0, 0, 0]), [51, 51, 51]);
  assert.deepEqual(eight(only('neutrals', { k: 20 }), [128, 128, 128]), [77, 77, 77]);
  assert.deepEqual(words(only('whites', { k: 20 }), [65535, 65535, 65535]), [52428, 52428, 52428]);
  assert.deepEqual(words(defaultAdjustment('selective color'), odd), odd);
  assert.deepEqual(words(only('reds', { c: NaN }), [51402, 12850, 12850]), [51402, 12850, 12850]);
});

test('photo filter tints by density and can keep luminosity', () => {
  const filter = { type: 'photo filter', color: { r: 255, g: 0, b: 0 }, density: 1, preserveLuminosity: false };
  assert.deepEqual(eight(filter, [128, 128, 128]), [128, 0, 0]);
  assert.deepEqual(words({ ...filter, density: .25 }, [32897, 32897, 32897]), [32897, 24673, 24673]);
  const kept = { ...filter, preserveLuminosity: true };
  assert.deepEqual(eight(kept, [128, 128, 128]), [218, 90, 90]);
  assert.deepEqual(words(kept, [32897, 32897, 32897]), [55958, 23061, 23061]);
  for (const density of [0, NaN]) assert.deepEqual(words({ ...kept, density }, odd), odd);
  assert.equal(colorHex({ l: .5429, a: 80.8 / 127, b: 69.89 / 127 }), '#ff0000');
  preservedOnly({ ...filter, color: { c: 0, m: 0, y: 0, k: 0 } }, 'CMYK colour');
  preservedOnly({ ...filter, color: { r: NaN, g: 0, b: 0 } }, 'NaN colour');
});

const bytes = text => new TextEncoder().encode(text);
const corners = output => [0, 1].flatMap(b => [0, 1].flatMap(g => [0, 1].map(r => output(r, g, b).join(' '))));
const cube = (output, size = 2) => ['# test', 'TITLE "t"', `LUT_3D_SIZE ${size}`, 'DOMAIN_MIN 0 0 0', 'DOMAIN_MAX 1 1 1',
  ...corners(output)].join('\r\n');
const lookup = (text, lutFormat = 'cube') => ({ type: 'color lookup', lookupType: '3dlut', name: 'test', lutFormat,
  lut3DFileData: bytes(text), lut3DFileName: 'test.' + lutFormat });

test('color lookup reads .cube and .3dl tables and interpolates tetrahedrally', () => {
  const swap = lookup(cube((r, g, b) => [b, g, r]));
  assert.deepEqual(eight(swap, [10, 100, 200]), [200, 100, 10]);
  assert.deepEqual(words(swap, [1001, 20000, 40001]), [40001, 20000, 1001]);
  assert.deepEqual(words(lookup(cube((r, g, b) => [r, g, b])), odd), odd);
  const darkest = lookup(cube((r, g, b) => Array(3).fill(r & g & b)));
  assert.deepEqual(eight(darkest, [200, 100, 50]), [50, 50, 50]);
  // .3dl stores blue fastest, so a wrong order would swap red and blue here.
  const rows = [0, 1].flatMap(r => [0, 1].flatMap(g => [0, 1].map(b => `${r * 4095} ${g * 4095} ${b * 4095}`)));
  for (const header of [[], ['3DMESH', 'Mesh 0 12']]) {
    assert.deepEqual(words(lookup([...header, '0 1023', ...rows].join('\n'), '3dl'), odd), odd);
  }
});

test('a LUT file becomes a color lookup, a broken one says why', async () => {
  const swap = cube((r, g, b) => [b, g, r]);
  const made = await lutAdjustment(new File([swap], 'Phim cũ.CUBE'));
  assert.deepEqual({ ...made, lut3DFileData: null }, { type: 'color lookup', lookupType: '3dlut', name: 'Phim cũ', lutFormat: 'cube',
    dataOrder: 'rgb', lut3DFileName: 'Phim cũ.CUBE', lut3DFileData: null });
  assert.deepEqual(eight(made, [10, 100, 200]), [200, 100, 10]);
  const resolve = swap.replace('DOMAIN_MIN 0 0 0', 'LUT_3D_INPUT_RANGE 0.0 1.0').replace('DOMAIN_MAX 1 1 1', '');
  assert.deepEqual(eight(await lutAdjustment(new File([resolve], 'a.cube')), [10, 100, 200]), [200, 100, 10]);
  await assert.rejects(lutAdjustment(new File([swap], 'a.png')), /đuôi \.cube/);
  await assert.rejects(lutAdjustment(new File([swap.slice(0, -6)], 'a.cube')), /Không đọc được bảng màu.*65/);
  await assert.rejects(lutAdjustment(new File([cube((r, g, b) => [r, g, b], 66)], 'a.cube')), /65/);
  await assert.rejects(lutAdjustment(new File([new Uint8Array(16e6 + 1)], 'a.cube')), /16 MB/);
});

test('broken or unsupported lookup tables are preserved only', () => {
  const good = lookup(cube((r, g, b) => [r, g, b]));
  const text = new TextDecoder().decode(good.lut3DFileData);
  for (const [label, adjustment] of Object.entries({
    'no data': { type: 'color lookup' },
    'short table': lookup(text.slice(0, -6)),
    'NaN entry': lookup(text.replace('1 1 1', '1 NaN 1')),
    'huge size': lookup(cube((r, g, b) => [r, g, b], 100000)),
    '1D table': lookup(text.replace('LUT_3D_SIZE', 'LUT_1D_SIZE')),
    'input range of one value': lookup(text.replace('DOMAIN_MIN 0 0 0', 'LUT_3D_INPUT_RANGE 1.0')),
    'input range without values': lookup(text.replace('DOMAIN_MAX 1 1 1', 'LUT_3D_INPUT_RANGE')),
    'empty domain': lookup(text.replace('DOMAIN_MAX 1 1 1', 'DOMAIN_MAX 0 1 1')),
    'oversized file': { ...good, lut3DFileData: new Uint8Array(17e6) },
    'look format': { ...good, lutFormat: 'look' },
    'device link': { ...good, lookupType: 'deviceLinkProfile' },
    'bgr data': { ...good, dataOrder: 'bgr' },
    'uneven shaper': lookup('0 10 1023\n' + Array(27).fill('0 0 0').join('\n'), '3dl'),
  })) preservedOnly(adjustment, label);
});

test('edited settings of the five new types survive a PSD round trip', () => {
  const pixels = (width, height) => ({ width, height, data: new Uint8ClampedArray(4 * width * height).fill(255) });
  initializeCanvas(() => { throw new Error('Unexpected canvas'); }, pixels);
  const row = (red, green, blue, constant) => ({ red, green, blue, constant });
  const map = defaultAdjustment('gradient map');
  const settings = [
    { type: 'photo filter', color: { r: 10, g: 20, b: 200 }, density: .4, preserveLuminosity: false },
    { type: 'channel mixer', monochrome: false, red: row(0, 110, -10, 5), green: row(20, 80, 0, 0),
      blue: row(0, 0, 100, -7), gray: row(40, 40, 20, 0) },
    { ...map, reverse: true, colorStops: [{ ...map.colorStops[0], color: { r: 30, g: 0, b: 90 }, midpoint: .3 },
      { ...map.colorStops[1], location: .75 }] },
    { ...defaultAdjustment('selective color'), mode: 'absolute', neutrals: { c: 10, m: -20, y: 30, k: -5 } },
    lookup(cube((r, g, b) => [b, g, r])),
  ];
  const children = settings.map(adjustment => ({ name: adjustment.type, adjustment }));
  const data = writePsdUint8Array({ width: 2, height: 2, imageData: pixels(2, 2), children }, { noBackground: true });
  for (const [i, { adjustment }] of readPsd(data, { useImageData: true }).children.entries()) {
    for (const [key, value] of Object.entries(settings[i])) {
      if (key !== 'colorStops' && key !== 'opacityStops') assert.deepEqual(adjustment[key], value, `${adjustment.type} ${key}`);
    }
    assert.equal(canPreview(adjustment), true, adjustment.type);
    assert.deepEqual(words(adjustment, [1001, 20000, 40001]), words(settings[i], [1001, 20000, 40001]), adjustment.type);
  }
});
