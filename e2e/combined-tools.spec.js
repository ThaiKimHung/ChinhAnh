import { expect, test } from '@playwright/test';
import { changedShare, openSample, settle, stagePixels } from './helpers.js';

test('undo during a liquify stroke cancels the stroke and preserves redo', async ({ page }) => {
  await openSample(page);
  const original = await stagePixels(page);
  await page.getByTitle('Studio Trong Trẻo').click();
  await settle(page);
  await page.getByRole('button', { name: 'Nắn bóp', exact: true }).click();
  const box = await page.locator('main canvas').boundingBox();
  await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.5, { steps: 5 });
  await page.keyboard.press('Control+z');
  await expect(page.getByTitle('Làm lại (Ctrl+Y)')).toBeEnabled();
  await page.mouse.up();
  await expect(page.getByTitle('Làm lại (Ctrl+Y)')).toBeEnabled();
  await expect.poll(async () => changedShare(original, await stagePixels(page))).toBe(0);
  await page.getByTitle('Làm lại (Ctrl+Y)').click();
  await expect.poll(async () => changedShare(original, await stagePixels(page))).toBeGreaterThan(0.2);
});

test('painted skin region follows liquify and survives undo, redo and draft reload', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 160;
    c.height = 100;
    const ctx = c.getContext('2d');
    ctx.fillStyle = 'rgb(80,80,80)';
    ctx.fillRect(0, 0, 160, 100);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(79, 10, 2, 80);
    const blob = await new Promise((resolve) => c.toBlob(resolve, 'image/png'));
    const dt = new DataTransfer();
    dt.items.add(new File([blob], 'skin-warp.png', { type: 'image/png' }));
    document.querySelector('main').dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: dt }));
  });
  await expect(page.locator('main canvas')).toBeVisible();
  await page.getByRole('button', { name: 'Chân dung', exact: true }).click();
  await page.getByRole('slider', { name: 'Làm sáng da (Brighten)', exact: true }).press('End');
  await page.getByRole('button', { name: 'Thêm vùng da', exact: true }).click();
  const box = await page.locator('main canvas').boundingBox();
  const at = (x, y) => [box.x + box.width * x, box.y + box.height * y];
  await page.mouse.click(...at(0.5, 0.5));
  await page.getByRole('button', { name: 'Nắn bóp', exact: true }).click();
  await page.getByRole('slider', { name: 'Cường độ nắn', exact: true }).press('End');
  await settle(page);
  const center = () => page.locator('main canvas').evaluate((c) => {
    const { data, width, height } = c.getContext('2d').getImageData(0, 0, c.width, c.height);
    let sum = 0, weight = 0;
    for (let y = 10; y < height - 10; y++) for (let x = 10; x < width - 10; x++) {
      const r = data[(y * width + x) * 4];
      if (r > 150) continue;
      const w = Math.max(0, r - 80);
      sum += x * w;
      weight += w;
    }
    return { x: sum / weight, weight };
  });
  const before = await center();
  expect(before.weight).toBeGreaterThan(1000);
  await page.mouse.move(...at(0.5, 0.5));
  await page.mouse.down();
  await page.mouse.move(...at(0.7, 0.5), { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await center()).x - before.x).toBeGreaterThan(2);
  const moved = await center();
  await page.getByTitle('Hoàn tác (Ctrl+Z)').click();
  await expect.poll(async () => Math.abs((await center()).x - before.x)).toBeLessThan(0.2);
  await page.getByTitle('Làm lại (Ctrl+Y)').click();
  await expect.poll(async () => Math.abs((await center()).x - moved.x)).toBeLessThan(0.2);
  await expect(page.getByText('Đang lưu bản nháp…', { exact: true })).toBeVisible();
  await expect(page.getByText('Đã lưu bản nháp trên thiết bị', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.locator('main canvas')).toBeVisible();
  await settle(page);
  await expect.poll(async () => Math.abs((await center()).x - moved.x)).toBeLessThan(0.2);
});
