import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { initializeCanvas, readPsd, writePsdBuffer } from 'ag-psd';
import { draftSaved, settle } from './helpers.js';

initializeCanvas(() => { throw new Error('Unexpected canvas'); }, (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));

const W = 240, H = 160;
const button = (page, name) => page.getByRole('button', { name, exact: true });
const stageCanvas = page => page.locator('main canvas').first();
const screen = (page, x, y) => stageCanvas(page).evaluate((c, [px, py]) =>
  Array.from(c.getContext('2d').getImageData(Math.floor(px * c.width), Math.floor(py * c.height), 1, 1).data.slice(0, 3)), [(x + .5) / W, (y + .5) / H]);
const near = (actual, expected, by = 2) => expected.every((v, i) => Math.abs(actual[i] - v) <= by);
const paint = at => ({ width: W, height: H, data: Uint8ClampedArray.from({ length: W * H * 4 }, (_, i) => at((i >> 2) % W, Math.floor((i >> 2) / W))[i % 4]) });

test('a PSD group shows through its mask on screen, after a reload and in the saved picture', async ({ page }) => {
  const white = paint(() => [255, 255, 255, 255]);
  // The mask is black on the left, half in the middle, white on the right. An adjustment inside the group obeys it as well.
  const mask = { left: 0, top: 0, defaultColor: 0, imageData: paint(x => { const v = x < 80 ? 0 : x < 160 ? 128 : 255; return [v, v, v, 255]; }) };
  const children = [{ name: 'Ảnh nền', imageData: white }, { name: 'Đỏ', imageData: paint(() => [200, 40, 20, 255]) },
    { name: 'Nhóm che', mask, children: [{ name: 'Đảo màu', adjustment: { type: 'invert' } },
      { name: 'Xanh', imageData: paint((x, y) => y < 80 ? [0, 0, 255, 255] : [0, 0, 0, 0]) }] }];
  await page.goto('/');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Nhom.psd', mimeType: 'application/octet-stream',
    buffer: writePsdBuffer({ width: W, height: H, imageData: white, children }, { noBackground: true }) });
  await expect(stageCanvas(page)).toBeVisible();
  // Top: blue over red. Bottom: inverted red over red.
  const expected = [[40, 40, [200, 40, 20]], [120, 40, [100, 20, 138]], [200, 40, [0, 0, 255]], [40, 120, [200, 40, 20]], [120, 120, [127, 128, 128]], [200, 120, [55, 215, 235]]];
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
    expect(group.mask).toBeTruthy();
    expect(group.children).toHaveLength(2);
  }
});
