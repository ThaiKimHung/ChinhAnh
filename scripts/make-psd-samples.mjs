// Shareable PSD samples built only from synthetic pixels, plus manifest.json.
// Usage: npm run samples [-- output-folder]. The same input gives the same bytes.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writePsdUint8Array } from 'ag-psd';
import { iccProfile } from '../src/engine/colorProfiles.js';

const W = 256, H = 192;
const RGB = 3, GRAY = 1, CMYK = 4;
const modeNames = { [RGB]: 'rgb', [GRAY]: 'gray', [CMYK]: 'cmyk' };
const maxFor = bits => bits === 16 ? 65535 : 255;
// Colors are written as 8-bit values and widened for 16-bit files.
const rgb = (bits, r, g, b, a = 255) => [r, g, b, a].map(v => v * maxFor(bits) / 255);

function pixels(bits, width, height, color) {
  const data = new (bits === 16 ? Uint16Array : Uint8ClampedArray)(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set(color(x, y), (y * width + x) * 4);
  }
  return { width, height, data };
}

function layer(name, [left, top, width, height], imageData, extra = {}) {
  return { name, left, top, right: left + width, bottom: top + height, imageData, ...extra };
}

const solid = (name, rect, color, extra, bits = 8) =>
  layer(name, rect, pixels(bits, rect[2], rect[3], () => rgb(bits, ...color)), extra);

const full = [0, 0, W, H];
const background = () => layer('Nền', full, pixels(8, W, H, (x, y) => [x, y * 255 / (H - 1), 128, 255]));
// Every pixel is a different 16-bit gray, so a histogram has no gaps unless precision was lost.
const ramp = () => layer('Nền dải xám 16 bit', full, pixels(16, W, H, (x, y) => {
  const v = Math.round((y * W + x) * 65535 / (W * H - 1));
  return [v, v, v, 65535];
}));

// inks are [C, M, Y, K] amounts, 0 to 255. RGB is only a rough display value.
function ink(name, rect, bits, inks, extra) {
  const [c, m, y, k] = inks;
  const color = [c, m, y].map(v => Math.round((255 - v) * (255 - k) / 255));
  const imageData = pixels(bits, rect[2], rect[3], () => rgb(bits, ...color));
  imageData.inkData = pixels(bits, rect[2], rect[3], () => inks.map(v => v * maxFor(bits) / 255)).data;
  return layer(name, rect, imageData, extra);
}

function mask([left, top, width, height], value, extra = {}) {
  return { left, top, right: left + width, bottom: top + height, ...extra,
    imageData: pixels(8, width, height, (x, y) => [...Array(3).fill(value(x, y)), 255]) };
}

const inside = (box, x, y) => x >= box.left && x < box.right && y >= box.top && y < box.bottom;

function shown(node, x, y) {
  if (!inside(node, x, y)) return false;
  const m = node.mask;
  if (!m || m.disabled) return true;
  if (!inside(m, x, y)) return m.defaultColor === 255;
  return m.imageData.data[((y - m.top) * m.imageData.width + x - m.left) * 4] > 0;
}

// Exact only for opaque pixels, normal blending, black or white masks and clipping.
function flatten([base, ...rest]) {
  const out = { width: W, height: H, data: base.imageData.data.slice() };
  if (base.imageData.inkData) out.inkData = base.imageData.inkData.slice();
  let clipBase = base;
  for (const node of rest) {
    if (!node.clipping) clipBase = node;
    if (node.hidden || clipBase.hidden) continue;
    for (let y = node.top; y < node.bottom; y++) {
      for (let x = node.left; x < node.right; x++) {
        if (!shown(node, x, y) || (node.clipping && !shown(clipBase, x, y))) continue;
        const from = ((y - node.top) * node.imageData.width + x - node.left) * 4, to = (y * W + x) * 4;
        for (const key of ['data', 'inkData']) {
          if (out[key]) out[key].set(node.imageData[key].subarray(from, from + 4), to);
        }
      }
    }
  }
  return out;
}

const paths = (children, prefix = '') => children.flatMap(node => node.children
  ? [prefix + node.name, ...paths(node.children, prefix + node.name + '/')] : [prefix + node.name]);

function find(children, path) {
  const [name, ...rest] = path.split('/');
  const node = children.find(item => item.name === name);
  return rest.length ? find(node.children, rest.join('/')) : node;
}

// A point is [where, x, y] in document pixels. "where" is "merged", a layer path or "path#mask".
function expected(doc, [at, x, y]) {
  const [path, isMask] = at.split('#');
  const node = at === 'merged' ? { left: 0, top: 0, imageData: doc.imageData } : find(doc.children, path);
  const box = isMask ? node.mask : node;
  const image = box.imageData;
  const i = ((y - box.top) * image.width + x - box.left) * 4;
  const source = !isMask && image.inkData ? image.inkData : image.data;
  return { at, x, y, value: Array.from(source.slice(i, i + (isMask ? 1 : 4))) };
}

/** merged "exact": the merged image is what the layers render to. "base only": it is just the bottom layer. */
function sample(file, { bits = 8, mode = RGB, profile = mode === RGB ? 'srgb' : null, covers, children,
  merged = 'exact', points, note, linkedFiles, options }) {
  const imageData = merged === 'exact' ? flatten(children) : children[0].imageData;
  const doc = { width: W, height: H, bitsPerChannel: bits, colorMode: mode, imageData, children,
    ...(linkedFiles && { linkedFiles }), ...(profile && { imageResources: { iccProfile: iccProfile(profile) } }) };
  return { doc, options, entry: { file, width: W, height: H, bitsPerChannel: bits, colorMode: modeNames[mode], profile,
    covers, ...(note && { note }), merged, layers: paths(children), points: points.map(point => expected(doc, point)) } };
}

function rgbSample(file, bits, profile) {
  const hiddenMask = { left: 0, top: 0, right: W, bottom: H,
    imageData: pixels(16, W, H, x => [...Array(3).fill(x * 257), 65535]) };
  return sample(file, {
    bits, profile, covers: [bits + '-bit RGB', 'ICC profile ' + profile, ...(bits === 16 ? ['16-bit layer mask'] : [])],
    children: [
      bits === 16 ? ramp() : background(),
      solid('Ô đỏ', [32, 32, 64, 64], [220, 30, 40], {}, bits),
      ...(bits === 16 ? [solid('Mặt nạ chuyển sắc', full, [30, 60, 200], { hidden: true, mask: hiddenMask }, 16)] : []),
    ],
    points: [['merged', 0, 0], ['merged', 64, 64], ['merged', 255, 191], ['Ô đỏ', 40, 40],
      ...(bits === 16 ? [['merged', 1, 0], ['Mặt nạ chuyển sắc#mask', 100, 10]] : [])],
  });
}

function cmykSample(bits) {
  const patches = [['Cyan 100', [255, 0, 0, 0]], ['Magenta 100', [0, 255, 0, 0]], ['Yellow 100', [0, 0, 255, 0]],
    ['Black 100', [0, 0, 0, 255]], ['Đen đậm 60-50-50-100', [153, 128, 128, 255]], ['Black 50', [0, 0, 0, 128]]];
  const rect = i => [8 + (i % 3) * 82, 16 + Math.floor(i / 3) * 90, 72, 72];
  return sample(`cmyk-${bits}bit.psd`, {
    bits, mode: CMYK, covers: [bits + '-bit CMYK', 'ink values', 'no embedded profile'],
    children: [ink('Giấy trắng', full, bits, [0, 0, 0, 0]),
      ...patches.map(([name, inks], i) => ink(name, rect(i), bits, inks))],
    points: [['merged', 0, 0], ...patches.map((_, i) => ['merged', rect(i)[0] + 36, rect(i)[1] + 36]),
      ['Black 50', rect(5)[0] + 1, rect(5)[1] + 1]],
  });
}

function graySample() {
  const gray = (name, rect, value) => layer(name, rect, pixels(8, rect[2], rect[3], (x, y) => {
    const v = value(x, y);
    return [v, v, v, 255];
  }));
  return sample('gray-8bit.psd', {
    mode: GRAY, covers: ['8-bit grayscale'],
    children: [gray('Nền dải xám', full, x => x), gray('Ô xám giữa', [96, 64, 64, 64], () => 128)],
    points: [['merged', 0, 0], ['merged', 255, 0], ['merged', 128, 96]],
  });
}

// Red changes fastest in a .cube table. This one inverts.
const cube = () => ['LUT_3D_SIZE 2', ...Array.from({ length: 8 }, (_, i) =>
  [i & 1, i >> 1 & 1, i >> 2 & 1].map(v => 1 - v).join(' '))].join('\n') + '\n';

function adjustmentSample() {
  const identity = { shadowInput: 0, highlightInput: 255, shadowOutput: 0, highlightOutput: 255, midtoneInput: 1 };
  const tone = { cyanRed: 0, magentaGreen: 0, yellowBlue: 0 };
  const mix = (red, green, blue) => ({ red, green, blue, constant: 0 });
  const adjustments = [
    { type: 'brightness/contrast', brightness: 30, contrast: 20, useLegacy: false },
    { type: 'levels', channels: [{ ...identity, shadowInput: 20, highlightInput: 230 }] },
    { type: 'curves', channels: [[{ input: 0, output: 0 }, { input: 128, output: 170 }, { input: 255, output: 255 }]] },
    { type: 'exposure', exposure: 0.5, offset: 0, gamma: 1 },
    { type: 'vibrance', vibrance: 50, saturation: 0 },
    { type: 'hue/saturation', master: { hue: 60, saturation: 0, lightness: 0 } },
    { type: 'color balance', shadows: tone, midtones: { ...tone, cyanRed: 40 }, highlights: tone, preserveLuminosity: true },
    { type: 'black & white', reds: 40, yellows: 60, greens: 40, cyans: 60, blues: 20, magentas: 80 },
    { type: 'photo filter', color: { r: 236, g: 138, b: 0 }, density: 0.5, preserveLuminosity: true },
    { type: 'channel mixer', monochrome: false, red: mix(0, 0, 100), green: mix(0, 100, 0), blue: mix(100, 0, 0) },
    { type: 'color lookup', lookupType: '3dlut', name: 'invert.cube', lutFormat: 'cube', dataOrder: 'rgb',
      lut3DFileName: 'invert.cube', lut3DFileData: new TextEncoder().encode(cube()) },
    { type: 'invert' },
    { type: 'posterize', levels: 4 },
    { type: 'threshold', level: 128 },
    { type: 'gradient map', gradientType: 'solid', smoothness: 1,
      colorStops: [{ location: 0, midpoint: 0.5, color: { r: 20, g: 0, b: 80 } },
        { location: 1, midpoint: 0.5, color: { r: 255, g: 220, b: 120 } }],
      opacityStops: [0, 1].map(location => ({ location, midpoint: 0.5, opacity: 1 })) },
    { type: 'selective color', mode: 'relative', reds: { c: -50, m: 0, y: 0, k: 0 } },
  ];
  return sample('adjustments.psd', {
    covers: adjustments.map(a => 'adjustment: ' + a.type),
    note: 'Every adjustment layer is hidden. Turn on one at a time.',
    children: [background(), ...adjustments.map(adjustment => ({ name: adjustment.type, adjustment, hidden: true }))],
    points: [['merged', 0, 0], ['merged', 200, 100]],
  });
}

function blendSample() {
  const modes = ('normal,dissolve,darken,multiply,color burn,linear burn,darker color,lighten,screen,color dodge,' +
    'linear dodge,lighter color,overlay,soft light,hard light,vivid light,linear light,pin light,hard mix,' +
    'difference,exclusion,subtract,divide,hue,saturation,color,luminosity').split(',');
  return sample('blend-modes.psd', {
    covers: modes.map(mode => 'blend: ' + mode), merged: 'base only',
    children: [background(), ...modes.map((mode, i) =>
      solid(mode, [8 + (i % 7) * 35, 8 + Math.floor(i / 7) * 46, 32, 40], [200, 100, 50], { blendMode: mode }))],
    points: [['merged', 24, 28], ['normal', 24, 28], ['multiply', 129, 28]],
  });
}

function clippingSample() {
  return sample('clipping.psd', {
    covers: ['clipping mask'],
    children: [background(), solid('Đáy cắt', [48, 48, 96, 96], [240, 240, 240]),
      solid('Dải bị cắt', [0, 80, W, 32], [20, 150, 90], { clipping: true })],
    points: [['merged', 96, 96], ['merged', 96, 60], ['merged', 200, 96], ['Dải bị cắt', 200, 96]],
  });
}

// A closed path with straight sides or, for an ellipse, four Bezier quarters. Knots are in document pixels.
function path([left, top, width, height], round) {
  const k = (Math.SQRT2 - 1) * 2 / 3;
  const unit = round
    ? [[.5 - k, 0, .5, 0, .5 + k, 0], [1, .5 - k, 1, .5, 1, .5 + k], [.5 + k, 1, .5, 1, .5 - k, 1], [0, .5 + k, 0, .5, 0, .5 - k]]
    : [[0, 0], [1, 0], [1, 1], [0, 1]].map(p => [...p, ...p, ...p]);
  return { paths: [{ open: false, operation: 'combine', fillRule: 'non-zero', knots: unit.map(points => ({
    linked: round, points: points.map((v, i) => i % 2 ? top + v * height : left + v * width) })) }] };
}

function maskSample() {
  const half = [16, 16, 96, 96], holed = [144, 16, 96, 96], off = [16, 128, 96, 48], oval = [144, 128, 96, 48];
  return sample('masks.psd', {
    covers: ['layer mask', 'mask default color white', 'disabled mask', 'vector mask'],
    note: 'The layer with the vector mask is hidden. Turn it on to check it.',
    children: [background(),
      solid('Mặt nạ nửa trái', half, [220, 30, 40], { mask: mask(half, x => x < 48 ? 255 : 0) }),
      solid('Mặt nạ lỗ giữa', holed, [20, 150, 90], { mask: mask([176, 48, 32, 32], () => 0, { defaultColor: 255 }) }),
      solid('Mặt nạ đang tắt', off, [30, 60, 200], { mask: mask(off, () => 0, { disabled: true }) }),
      solid('Mặt nạ vector', oval, [240, 200, 20], { vectorMask: path(oval, true), hidden: true }),
    ],
    points: [['merged', 40, 40], ['merged', 90, 40], ['merged', 192, 64], ['merged', 150, 20], ['merged', 40, 150],
      ['Mặt nạ nửa trái#mask', 40, 40], ['Mặt nạ nửa trái#mask', 90, 40], ['Mặt nạ lỗ giữa#mask', 192, 64]],
  });
}

function groupSample() {
  const group = (name, children, extra) => ({ name, opened: true, blendMode: 'pass through', children, ...extra });
  return sample('groups.psd', {
    covers: ['group', 'hidden group', 'translucent group', 'clipped group'], merged: 'base only',
    children: [background(),
      group('Nhóm ẩn', [solid('Đỏ', [16, 16, 64, 64], [220, 30, 40])], { hidden: true }),
      group('Nhóm 50%', [solid('Xanh', [96, 16, 64, 64], [30, 60, 200])], { opacity: 0.5 }),
      solid('Đáy cắt', [48, 96, 96, 80], [240, 240, 240]),
      group('Nhóm cắt', [solid('Lục', [0, 120, W, 32], [20, 150, 90])], { clipping: true, blendMode: 'normal' }),
    ],
    points: [['merged', 0, 0], ['Nhóm ẩn/Đỏ', 40, 40], ['Nhóm 50%/Xanh', 120, 40], ['Nhóm cắt/Lục', 200, 130]],
  });
}

const px = value => ({ units: 'Pixels', value });
const black = { r: 0, g: 0, b: 0 }, white = { r: 255, g: 255, b: 255 }, amber = { r: 255, g: 180, b: 0 };
const gradient = { name: 'Black to white', type: 'solid', smoothness: 1,
  colorStops: [black, white].map((color, location) => ({ color, location, midpoint: 0.5 })),
  opacityStops: [0, 1].map(location => ({ opacity: 1, location, midpoint: 0.5 })) };

function effectSample() {
  const on = { present: true, showInDialog: true, enabled: true };
  const shadow = { ...on, size: px(6), distance: px(6), angle: 120, color: black, opacity: 0.75,
    blendMode: 'multiply', useGlobalLight: false };
  const glow = { ...on, size: px(8), color: amber, opacity: 0.8, blendMode: 'screen' };
  const effects = {
    dropShadow: [shadow], innerShadow: [shadow], outerGlow: glow, innerGlow: { ...glow, source: 'edge' },
    bevel: { ...on, style: 'inner bevel', technique: 'smooth', direction: 'up', size: px(6), angle: 120, altitude: 30,
      strength: 100, useGlobalLight: false, highlightColor: white, highlightBlendMode: 'screen', highlightOpacity: 0.75,
      shadowColor: black, shadowBlendMode: 'multiply', shadowOpacity: 0.75 },
    satin: { ...on, size: px(8), distance: px(8), angle: 20, color: black, opacity: 0.5, blendMode: 'multiply' },
    solidFill: [{ ...on, color: amber, opacity: 1, blendMode: 'normal' }],
    gradientOverlay: [{ ...on, type: 'linear', angle: 90, scale: 100, opacity: 1, blendMode: 'normal', gradient }],
    stroke: [{ ...on, size: px(4), position: 'outside', fillType: 'color', color: black, opacity: 1, blendMode: 'normal' }],
  };
  return sample('effects.psd', {
    covers: Object.keys(effects).map(name => 'layer effect: ' + name), merged: 'base only',
    note: 'No pattern overlay: it needs a pattern resource.',
    children: [background(), ...Object.entries(effects).map(([name, effect], i) =>
      solid(name, [16 + (i % 4) * 60, 16 + Math.floor(i / 4) * 60, 40, 40], [40, 120, 200], { effects: { [name]: effect } }))],
    points: [['merged', 36, 36], ['dropShadow', 36, 36], ['stroke', 36, 156]],
  });
}

function textSample() {
  return sample('text.psd', {
    covers: ['text layer', 'Vietnamese diacritics'], merged: 'base only',
    note: 'The stored picture of the text is a solid bar. The text engine must redraw it; font ArialMT is not embedded.',
    options: { invalidateTextLayers: true },
    children: [background(), solid('Chữ mẫu', [24, 80, 208, 32], [20, 20, 20], { text: {
      text: 'Lên Màu: ỄỮỢ đường', transform: [1, 0, 0, 1, 24, 104], antiAlias: 'smooth',
      style: { font: { name: 'ArialMT' }, fontSize: 22, fillColor: { r: 20, g: 20, b: 20 } },
      paragraphStyle: { justification: 'left' },
    } })],
    points: [['merged', 0, 0], ['Chữ mẫu', 100, 96]],
  });
}

function shapeSample() {
  const color = { r: 220, g: 30, b: 40 }, edge = { r: 20, g: 20, b: 20 };
  const shape = (name, rect, round) => {
    const [, , width, height] = rect;
    const picture = pixels(8, width, height, (x, y) => !round ||
      ((x + .5) / width * 2 - 1) ** 2 + ((y + .5) / height * 2 - 1) ** 2 <= 1 ? [color.r, color.g, color.b, 255] : [0, 0, 0, 0]);
    return layer(name, rect, picture, {
      vectorMask: path(rect, round), vectorFill: { type: 'color', color },
      vectorStroke: { strokeEnabled: true, fillEnabled: true, lineWidth: px(4), lineAlignment: 'center',
        lineCapType: 'butt', lineJoinType: 'miter', content: { type: 'color', color: edge }, opacity: 1, blendMode: 'normal' },
    });
  };
  return sample('shapes.psd', {
    covers: ['shape layer', 'rectangle', 'ellipse', 'vector fill', 'vector stroke'], merged: 'base only',
    note: 'The stored picture of each shape has no stroke.',
    children: [background(), shape('Chữ nhật', [24, 48, 88, 88], false), shape('Elip', [144, 48, 88, 88], true)],
    points: [['merged', 0, 0], ['Chữ nhật', 68, 92], ['Elip', 188, 92], ['Elip', 145, 49]],
  });
}

const SOURCE_ID = '5f0b1c52-4a3e-4d8b-9a57-0c6e2f1d9a10';
const PLACED_ID = '7c9d2e81-6b14-4f3a-8d25-1a4b9e7c3f62';
const placedRect = [96, 64, 64, 64];
const sourcePicture = () => pixels(8, 64, 64, x => x < 32 ? [220, 30, 40, 255] : [30, 60, 200, 255]);
const placed = (name, extra) => layer(name, placedRect, sourcePicture(), { placedLayer: {
  id: SOURCE_ID, placed: PLACED_ID, type: 'raster', width: 64, height: 64, resolution: { value: 72, units: 'Density' },
  transform: [96, 64, 160, 64, 160, 128, 96, 128],
  // Without this ag-psd writes a "custom" identity warp, which the editor will not treat as flat.
  warp: { style: 'none', value: 0, perspective: 0, perspectiveOther: 0, rotate: 'horizontal', uOrder: 4, vOrder: 4,
    bounds: { top: px(0), left: px(0), bottom: px(64), right: px(64) } },
  ...extra,
} });

function smartSample() {
  const inner = layer('Hai màu', [0, 0, 64, 64], sourcePicture());
  const source = writePsdUint8Array({ width: 64, height: 64, imageData: inner.imageData, children: [inner] });
  const base = { enabled: true, hasOptions: true, opacity: 1, blendMode: 'normal', foregroundColor: black, backgroundColor: white };
  const list = [
    { ...base, type: 'gaussian blur', name: 'Gaussian Blur', filter: { radius: px(3) } },
    { ...base, type: 'brightness/contrast', name: 'Brightness/Contrast', filter: { brightness: 40, contrast: 0, useLegacy: false } },
  ];
  return sample('smart-object.psd', {
    covers: ['embedded Smart Object', 'Smart Filter: gaussian blur', 'Smart Filter: brightness/contrast'], merged: 'base only',
    note: 'The stored picture of the layer is the source before the filters.',
    linkedFiles: [{ id: SOURCE_ID, name: 'source.psd', type: '8BPS', creator: '8BIM', data: source }],
    children: [background(), placed('Smart Object có bộ lọc', { filter: {
      enabled: true, validAtPosition: true, maskEnabled: false, maskLinked: true, maskExtendWithWhite: true, list,
    } })],
    points: [['merged', 0, 0], ['Smart Object có bộ lọc', 100, 96], ['Smart Object có bộ lọc', 150, 96]],
  });
}

function missingSample() {
  return sample('smart-object-missing.psd', {
    covers: ['linked Smart Object', 'missing source file'], merged: 'base only',
    note: 'missing.psd does not exist, on purpose.',
    // A fixed time: ag-psd otherwise writes the current one.
    linkedFiles: [{ id: SOURCE_ID, name: 'missing.psd', type: '8BPS', creator: '8BIM', time: '2026-01-01T00:00:00.000Z',
      linkedFile: { fileSize: 1024, name: 'missing.psd', fullPath: 'file:///missing/missing.psd',
        originalPath: '/missing/missing.psd', relativePath: 'missing.psd' } }],
    children: [background(), placed('Smart Object thiếu nguồn', { external: true })],
    points: [['merged', 0, 0], ['Smart Object thiếu nguồn', 100, 96]],
  });
}

function psbSample() {
  return sample('small.psb', {
    covers: ['PSB (version 2)'], options: { psb: true },
    children: [background(), solid('Ô đỏ', [32, 32, 64, 64], [220, 30, 40])],
    points: [['merged', 0, 0], ['merged', 64, 64]],
  });
}

export async function makeSamples(folder) {
  const samples = [
    rgbSample('rgb-8bit.psd', 8, 'srgb'), rgbSample('rgb-16bit.psd', 16, 'srgb'),
    rgbSample('rgb-16bit-adobergb.psd', 16, 'adobeRGB'), cmykSample(8), cmykSample(16), graySample(),
    adjustmentSample(), blendSample(), clippingSample(), maskSample(), groupSample(), effectSample(),
    textSample(), shapeSample(), smartSample(), missingSample(), psbSample(),
  ];
  await mkdir(folder, { recursive: true });
  for (const { doc, options, entry } of samples) {
    await writeFile(join(folder, entry.file), writePsdUint8Array(doc, { noBackground: true, ...options }));
  }
  const manifest = {
    about: 'Synthetic pixels only, generated by scripts/make-psd-samples.mjs. Points are [x, y] in document pixels; ' +
      'values are stored samples (RGBA, CMYK ink amounts for cmyk files, one value for masks).',
    files: samples.map(s => s.entry),
  };
  await writeFile(join(folder, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const folder = process.argv[2] ?? 'samples';
  const { files } = await makeSamples(folder);
  console.log(`${files.length} files and manifest.json written to ${folder}/`);
}
