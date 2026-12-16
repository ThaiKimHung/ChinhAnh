import { expect, test } from '@playwright/test';
import { dropCanvas } from './helpers.js';

test('rapid exposure edits settle on the last value even if the GPU fence never signals', async ({ page }) => {
  await page.goto('/');
  await dropCanvas(page, 'gray.png', 320, 240, (ctx) => {
    ctx.fillStyle = 'rgb(80,80,80)';
    ctx.fillRect(0, 0, 320, 240);
  });
  const chart = page.getByText('Histogram', { exact: true }).locator('../..').locator('path').last();
  await expect(chart).toHaveAttribute('d', /.+/);
  const initial = await chart.getAttribute('d');
  const slider = page.getByRole('slider', { name: 'Phơi sáng (Exposure)' });
  await slider.evaluate(async (input) => {
    // Keep all preview fences pending. Rendering must still make progress.
    WebGL2RenderingContext.prototype.clientWaitSync = function () { return this.TIMEOUT_EXPIRED; };
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    for (const value of [10, -50, 40, -20, 55]) {
      set.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(requestAnimationFrame);
    }
  });
  await expect(slider).toHaveValue('55');
  // +55 doubles exposure. A stale preview would show a different gray.
  await expect.poll(() => page.locator('main canvas').evaluate((canvas) =>
    canvas.getContext('2d').getImageData(100, 100, 1, 1).data[0])).toBe(160);
  await expect(chart).not.toHaveAttribute('d', initial);
});

test('burst colour edits show intermediate frames and export exact narrow details', async ({ page }) => {
  await page.goto('/');
  await dropCanvas(page, 'fine.png', 1600, 1000, ctx => {
    ctx.fillStyle = '#505050';
    ctx.fillRect(0, 0, 1600, 1000);
    ctx.fillStyle = '#141414';
    ctx.fillRect(800, 0, 1, 1000);
  });
  const stage = page.locator('main canvas');
  await expect(stage).toHaveAttribute('width', '1600');
  const slider = page.getByRole('slider', { name: 'Phơi sáng (Exposure)' });
  await slider.evaluate(async input => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    for (let i = 0; i < 20; i++) {
      set.call(input, 36 + i);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(requestAnimationFrame);
    }
  });
  await expect(slider).toHaveValue('55');
  await page.getByRole('button', { name: 'Xuất ảnh', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Xuất ảnh' });
  await dialog.getByRole('button', { name: /^PNG/ }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dialog.getByRole('button', { name: 'Tải ảnh về' }).click(),
  ]);
  const bytes = await (await import('node:fs/promises')).readFile(await download.path());
  const pixels = await page.evaluate(async encoded => {
    const bitmap = await createImageBitmap(await (await fetch('data:image/png;base64,' + encoded)).blob());
    const c = document.createElement('canvas');
    const ctx = c.getContext('2d');
    ctx.drawImage(bitmap, -800, 0);
    const data = ctx.getImageData(0, 0, 2, 1).data;
    bitmap.close();
    return [data[0], data[4]];
  }, bytes.toString('base64'));
  expect(pixels).toEqual([40, 160]);
  await expect(stage).toHaveAttribute('width', '1600');
  await expect.poll(() => stage.evaluate(c => c.getContext('2d').getImageData(800, 100, 1, 1).data[0])).toBe(40);
});
