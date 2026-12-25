import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { initializeCanvas, readPsd, writePsdBuffer } from 'ag-psd';
import { draftSaved, settle } from './helpers.js';

initializeCanvas(() => { throw new Error('Unexpected canvas'); }, (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));

const W = 240, H = 160, WHITE = [255, 255, 255], RED = [200, 40, 20], BLUE = [20, 60, 200];
const button = (page, name) => page.getByRole('button', { name, exact: true });
const stageCanvas = page => page.locator('main canvas').first();
const screen = (page, x, y) => stageCanvas(page).evaluate((c, [px, py]) =>
  Array.from(c.getContext('2d').getImageData(Math.floor(px * c.width), Math.floor(py * c.height), 1, 1).data.slice(0, 3)), [(x + .5) / W, (y + .5) / H]);
const fill = (width, height, color) => ({ width, height, data: Uint8ClampedArray.from({ length: width * height * 4 }, (_, i) => [...color, 255][i % 4]) });
// The colors at the first and second place of the red layer, and in the blue one.
const shows = (page, ...expected) => expect.poll(async () => {
  const colors = await Promise.all([[40, 40], [200, 40], [120, 120]].map(([x, y]) => screen(page, x, y)));
  return colors.every((color, i) => color.every((v, c) => Math.abs(v - expected[i][c]) <= 2));
}, { message: JSON.stringify(expected) }).toBe(true);

test('layer comps of a PSD are applied, changed, kept in the draft and saved again', async ({ page }) => {
  const effects = { solidFill: [{ enabled: true, present: true, showInDialog: true, opacity: 1, blendMode: 'normal', color: { r: 9, g: 8, b: 7 } }] };
  const comps = (...settings) => ({ settings: settings.map((setting, i) => ({ compList: [[21, 22, 0][i]], ...setting })) });
  const children = [{ name: 'Nền', imageData: fill(W, H, WHITE), comps: comps({}, {}, {}) },
    { name: 'Đỏ', left: 20, top: 20, imageData: fill(40, 40, RED), comps: comps({}, { offset: { x: 160, y: 0 }, effects }, {}) },
    { name: 'Nhóm', hidden: true, comps: comps({ enabled: false }, { enabled: true }, { enabled: false }), children: [
      { name: 'Xanh', left: 100, top: 100, imageData: fill(40, 40, BLUE), comps: comps({}, {}, {}) }] }];
  await page.goto('/');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Phuong an.psd', mimeType: 'application/octet-stream',
    buffer: writePsdBuffer({ width: W, height: H, imageData: fill(W, H, WHITE), children,
      imageResources: { layerComps: { list: [{ id: 21, name: 'Trái', capturedInfo: 3 }, { id: 22, name: 'Phải', capturedInfo: 7, comment: 'Có xanh' }] } } }, { noBackground: true }) });
  await expect(stageCanvas(page)).toBeVisible();
  await button(page, 'Thiết kế').click();
  await shows(page, RED, WHITE, WHITE);
  await expect(button(page, 'Trái')).toHaveAttribute('aria-pressed', 'true');
  await button(page, 'Phải').click();
  await shows(page, WHITE, RED, BLUE);
  await expect(button(page, 'Phải')).toHaveAttribute('aria-pressed', 'true');
  await expect(button(page, 'Trái')).toHaveAttribute('aria-pressed', 'false');

  // Undo takes back the whole step. A new comp, renamed.
  await page.getByRole('button', { name: /^Hoàn tác/ }).first().click();
  await shows(page, RED, WHITE, WHITE);
  await button(page, 'Phải').click();
  await page.getByRole('button', { name: 'Ẩn lớp' }).last().click(); // the red one is at the bottom of the list
  await shows(page, WHITE, WHITE, BLUE);
  await expect(button(page, 'Phải')).toHaveAttribute('aria-pressed', 'false');
  await button(page, 'Lưu thành phương án mới').click();
  await button(page, 'Đổi tên: Phương án 3').click();
  await page.getByLabel('Tên phương án').fill('Chỉ xanh');
  await page.getByLabel('Tên phương án').press('Enter');
  await expect(button(page, 'Chỉ xanh')).toHaveAttribute('aria-pressed', 'true');
  await button(page, 'Xóa phương án: Trái').click();
  await expect(button(page, 'Trái')).toHaveCount(0);

  await draftSaved(page);
  await page.reload();
  await expect(stageCanvas(page)).toBeVisible();
  await button(page, 'Thiết kế').click();
  await button(page, 'Phải').click();
  await shows(page, WHITE, RED, BLUE);
  await settle(page);
  await button(page, 'Xuất ảnh').click();
  await button(page, 'PSD giữ lớp').click();
  const pending = page.waitForEvent('download');
  await button(page, 'Tải PSD về').click();
  const saved = readPsd(await readFile(await (await pending).path()), { useImageData: true });
  const { list, lastApplied } = saved.imageResources.layerComps;
  expect(list.map(({ name, comment, capturedInfo }) => [name, comment, capturedInfo])).toEqual([['Phải', 'Có xanh', 7], ['Chỉ xanh', undefined, 3]]);
  expect(lastApplied).toBe(22);
  const [, red, group] = saved.children;
  expect([group.hidden, group.children.length, red.left]).toEqual([false, 1, 180]);
  expect(red.comps.settings.map(({ enabled }) => enabled)).toEqual([true, false, true]);
  expect(red.comps.settings[0].effects.solidFill[0].color).toEqual({ r: 9, g: 8, b: 7 });
});

test('a draft keeps the styles in comps of a photo that was not opened yet', async ({ page }) => {
  const effects = { solidFill: [{ enabled: true, present: true, showInDialog: true, opacity: 1, blendMode: 'normal', color: { r: 9, g: 8, b: 7 } }] };
  const psd = name => ({ name, mimeType: 'application/octet-stream', buffer: writePsdBuffer({ width: W, height: H, imageData: fill(W, H, WHITE),
    children: [{ name: 'Nền', imageData: fill(W, H, WHITE) }, { name: 'Đỏ', left: 20, top: 20, imageData: fill(40, 40, RED), comps: { settings: [{ compList: [21], effects }, { compList: [0] }] } }],
    imageResources: { layerComps: { list: [{ id: 21, name: 'Một', capturedInfo: 7 }] } } }, { noBackground: true }) });
  await page.goto('/');
  await page.locator('input[type=file]').first().setInputFiles([psd('a.psd'), psd('b.psd')]);
  await expect(stageCanvas(page)).toBeVisible();
  await draftSaved(page);
  await page.reload();
  await expect(stageCanvas(page)).toBeVisible();
  await page.getByRole('img', { name: 'b.psd' }).click();
  await expect(stageCanvas(page)).toBeVisible();
  await settle(page);
  await button(page, 'Xuất ảnh').click();
  await button(page, 'PSD giữ lớp').click();
  const pending = page.waitForEvent('download');
  await button(page, 'Tải PSD về').click();
  const saved = readPsd(await readFile(await (await pending).path()), { useImageData: true });
  expect(saved.children[1].comps.settings[0].effects.solidFill[0].color).toEqual({ r: 9, g: 8, b: 7 });
});
