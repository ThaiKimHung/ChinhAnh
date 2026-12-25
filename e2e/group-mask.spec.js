import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { initializeCanvas, readPsd, writePsdBuffer } from 'ag-psd';
import { defaultEffect } from '../src/engine/layerEffects.js';
import { draftSaved, settle } from './helpers.js';

initializeCanvas(() => { throw new Error('Unexpected canvas'); }, (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));

const W = 240, H = 160;
const button = (page, name) => page.getByRole('button', { name, exact: true });
const stageCanvas = page => page.locator('main canvas').first();
const screen = (page, x, y) => stageCanvas(page).evaluate((c, [px, py]) =>
  Array.from(c.getContext('2d').getImageData(Math.floor(px * c.width), Math.floor(py * c.height), 1, 1).data.slice(0, 3)), [(x + .5) / W, (y + .5) / H]);
const near = (actual, expected, by = 2) => expected.every((v, i) => Math.abs(actual[i] - v) <= by);
const paint = at => ({ width: W, height: H, data: Uint8ClampedArray.from({ length: W * H * 4 }, (_, i) => at((i >> 2) % W, Math.floor((i >> 2) / W))[i % 4]) });

async function check(page, children, expected) {
  const white = paint(() => [255, 255, 255, 255]);
  children = [{ name: 'Ảnh nền', imageData: white }, ...children];
  await page.goto('/');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Nhom.psd', mimeType: 'application/octet-stream',
    buffer: writePsdBuffer({ width: W, height: H, imageData: white, children }, { noBackground: true }) });
  await expect(stageCanvas(page)).toBeVisible();
  const looksRight = async () => {
    for (const [x, y, color] of expected) await expect.poll(async () => near(await screen(page, x, y), color), { message: `${x}, ${y}` }).toBe(true);
  };
  await looksRight();
  await draftSaved(page);
  await page.reload();
  await expect(stageCanvas(page)).toBeVisible();
  await looksRight();
  await settle(page);
  for (const bits of ['8', '16']) {
    await button(page, 'Xuất ảnh').click();
    await button(page, 'PSD giữ lớp').click();
    await page.getByLabel('Độ sâu màu PSD').selectOption(bits);
    const pending = page.waitForEvent('download');
    await button(page, 'Tải PSD về').click();
    const saved = readPsd(await readFile(await (await pending).path()), { useImageData: true });
    const scale = bits === '16' ? 257 : 1;
    for (const [x, y, color] of expected) {
      const i = (y * W + x) * 4;
      expect(near([...saved.imageData.data.slice(i, i + 3)].map(v => v / scale), color), `${bits} bit at ${x}, ${y}`).toBe(true);
    }
    const group = saved.children.find(child => child.children);
    if (group) expect(group.children).toHaveLength(children.at(-1).children.length);
    if (group) expect([!!group.mask, !!group.effects]).toEqual([!!children.at(-1).mask, !!children.at(-1).effects]);
  }
}

test('a PSD group shows through its mask on screen, after a reload and in the saved picture', async ({ page }) => {
  // The mask is black on the left, half in the middle, white on the right. An adjustment inside the group obeys it as well.
  const mask = { left: 0, top: 0, defaultColor: 0, imageData: paint(x => { const v = x < 80 ? 0 : x < 160 ? 128 : 255; return [v, v, v, 255]; }) };
  await check(page, [{ name: 'Đỏ', imageData: paint(() => [200, 40, 20, 255]) },
    { name: 'Nhóm che', mask, children: [{ name: 'Đảo màu', adjustment: { type: 'invert' } },
      { name: 'Xanh', imageData: paint((x, y) => y < 80 ? [0, 0, 255, 255] : [0, 0, 0, 0]) }] }],
  // Top: blue over red. Bottom: inverted red over red.
  [[40, 40, [200, 40, 20]], [120, 40, [100, 20, 138]], [200, 40, [0, 0, 255]], [40, 120, [200, 40, 20]], [120, 120, [127, 128, 128]], [200, 120, [55, 215, 235]]]);
});

test('the outline and shadow of a PSD group follow its layers together', async ({ page }) => {
  const units = 'Pixels', on = { enabled: true, present: true, blendMode: 'normal', opacity: 1 };
  const block = (left, width, color) => ({ left, top: 40, imageData: { width, height: 80, data: Uint8ClampedArray.from({ length: width * 80 * 4 }, (_, i) => [...color, 255][i % 4]) } });
  await check(page, [{ name: 'Nhóm viền', blendMode: 'pass through', opacity: 1, effects: {
    stroke: [{ ...on, position: 'inside', size: { units, value: 8 }, fillType: 'color', color: { r: 0, g: 0, b: 255 } }],
    dropShadow: [{ ...on, angle: 90, distance: { units, value: 20 }, size: { units, value: 0 }, choke: { units, value: 0 }, color: { r: 0, g: 0, b: 0 } }] },
  children: [{ name: 'Trái', ...block(-40, 120, [200, 40, 20]) }, { name: 'Phải', ...block(80, 80, [40, 160, 40]) }] }],
  // No line where the two touch, nor at the page border, beyond which the left one goes on. The shadow is below both.
  [[100, 43, [0, 0, 255]], [156, 80, [0, 0, 255]], [77, 80, [200, 40, 20]], [83, 80, [40, 160, 40]], [2, 80, [200, 40, 20]], [100, 130, [0, 0, 0]], [2, 130, [0, 0, 0]], [200, 80, [255, 255, 255]]]);
});

const block = (left, top, width, height, color) => ({ left, top, imageData: { width, height, data: Uint8ClampedArray.from({ length: width * height * 4 }, (_, i) => [...color, 255][i % 4]) } });
const effect = (kind, properties) => ({ ...defaultEffect(kind), opacity: 1, blendMode: 'normal', ...properties });
const shadow = effect('dropShadow', { angle: 90, distance: { units: 'Pixels', value: 20 }, size: { units: 'Pixels', value: 0 }, color: { r: 0, g: 0, b: 0 } });
const fill = effect('solidFill', { color: { r: 0, g: 0, b: 255 } });

test('a fill covers the artwork and not its shadow, on a layer and on a group', async ({ page }) => {
  const layer = { name: 'Lớp', ...block(20, 40, 60, 60, [200, 40, 20]), effects: { dropShadow: [shadow], solidFill: [fill] } };
  const group = { name: 'Nhóm', blendMode: 'normal', opacity: 1, effects: { dropShadow: [shadow], solidFill: [fill] },
    children: [{ name: 'Trái', ...block(120, 40, 40, 60, [200, 40, 20]) }, { name: 'Phải', ...block(160, 40, 40, 60, [40, 160, 40]) }] };
  await check(page, [layer, group], [[50, 70, [0, 0, 255]], [50, 110, [0, 0, 0]], [50, 125, [255, 255, 255]], [140, 70, [0, 0, 255]], [180, 70, [0, 0, 255]], [160, 110, [0, 0, 0]]]);
});

test('a gradient fill keeps its transparent end', async ({ page }) => {
  const { gradient, ...overlay } = defaultEffect('gradientOverlay');
  const stops = [0, 1].map(location => ({ color: { r: 0, g: 0, b: 255 }, location, midpoint: .5 }));
  const gradientOverlay = [{ ...overlay, opacity: 1, blendMode: 'normal', type: 'linear', angle: 0, scale: 1, reverse: false,
    gradient: { ...gradient, colorStops: stops, opacityStops: [{ opacity: 0, location: 0, midpoint: .5 }, { opacity: 1, location: 1, midpoint: .5 }] } }];
  await check(page, [{ name: 'Lớp', ...block(20, 40, 200, 60, [200, 40, 20]), effects: { gradientOverlay } }],
    [[21, 70, [199, 40, 22]], [120, 70, [100, 20, 138]], [218, 70, [1, 0, 254]]]);
});

test('an adjustment in a pass-through group with styles still reaches the picture below', async ({ page }) => {
  const children = [{ name: 'Trái', ...block(20, 40, 60, 60, [0, 0, 255]) }, { name: 'Đảo màu', adjustment: { type: 'invert' } }];
  const nodes = children => [{ name: 'Đỏ', imageData: paint(() => [200, 40, 20, 255]) },
    { name: 'Nhóm', blendMode: 'pass through', opacity: 1, effects: { dropShadow: [shadow] }, children }];
  const outside = [[50, 110, [55, 215, 235]], [150, 70, [55, 215, 235]]]; // the first one where the shadow would be
  await check(page, nodes(children), [[50, 70, [255, 255, 0]], ...outside]);
  await check(page, nodes([...children].reverse()), [[50, 70, [0, 0, 255]], ...outside]);
});

test('the outline of a group stays at the edge of a translucent layer', async ({ page }) => {
  const stroke = [effect('stroke', { position: 'inside', size: { units: 'Pixels', value: 12 }, color: { r: 0, g: 0, b: 255 } })];
  await check(page, [{ name: 'Nhóm', blendMode: 'normal', opacity: 1, effects: { stroke }, children: [{ name: 'Lớp', opacity: .9, ...block(20, 20, 100, 100, [200, 40, 20]) }] }],
    [[70, 70, [205, 62, 44]], [24, 70, [43, 29, 234]]]);
});

test('a fill leaves the shadow behind translucent artwork alone, on a layer and on a group', async ({ page }) => {
  const image = ({ imageData, ...rest }) => ({ ...rest, imageData: { ...imageData, data: imageData.data.map((v, i) => i % 4 === 3 ? 128 : v) } });
  const effects = { dropShadow: [shadow], solidFill: [fill] };
  const layer = { name: 'Lớp', ...image(block(20, 40, 60, 60, [200, 40, 20])), effects };
  const group = { name: 'Nhóm', blendMode: 'normal', opacity: 1, effects, children: [{ name: 'Trong', ...image(block(120, 40, 60, 60, [200, 40, 20])) }] };
  // Artwork alone, artwork over the shadow, and the shadow alone.
  const at = x => [[x, 50, [127, 127, 255]], [x, 80, [63, 63, 191]], [x, 110, [127, 127, 127]]];
  await check(page, [layer, group], [...at(50), ...at(150)]);
});

test('the outline of a translucent photo stays at its edge', async ({ page }) => {
  const stroke = [effect('stroke', { position: 'inside', size: { units: 'Pixels', value: 12 }, color: { r: 0, g: 0, b: 255 } })];
  const { imageData, ...place } = block(20, 20, 100, 100, [200, 40, 20]);
  imageData.data = imageData.data.map((v, i) => i % 4 === 3 ? 128 : v);
  await check(page, [{ name: 'Lớp', ...place, imageData, effects: { stroke } }], [[70, 70, [227, 147, 137]], [24, 70, [177, 137, 196]]]);
});

test('a group has its shadow around a normal group with an adjustment', async ({ page }) => {
  const inner = { name: 'Trong', blendMode: 'normal', opacity: 1, children: [{ name: 'Trái', ...block(20, 40, 60, 60, [0, 0, 255]) }, { name: 'Đảo màu', adjustment: { type: 'invert' } }] };
  await check(page, [{ name: 'Đỏ', imageData: paint(() => [200, 40, 20, 255]) }, { name: 'Nhóm', blendMode: 'pass through', opacity: 1, effects: { dropShadow: [shadow] }, children: [inner] }],
    [[50, 70, [255, 255, 0]], [50, 110, [0, 0, 0]], [150, 70, [200, 40, 20]]]);
});
