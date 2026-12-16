import { expect, test } from '@playwright/test';
import { openSample } from './helpers.js';

/** Drags a finger through `points` with real touch input. */
async function swipe(page, points) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  await send('touchStart', [points[0]]);
  for (const point of points.slice(1)) {
    await send('touchMove', [point]);
    await page.waitForTimeout(16);
  }
  await send('touchEnd', []);
}

const line = (x0, y0, x1, y1, steps = 15) =>
  Array.from({ length: steps + 1 }, (_, i) => ({ x: x0 + ((x1 - x0) * i) / steps, y: y0 + ((y1 - y0) * i) / steps }));

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });

  test('scrolling the panel over a slider leaves it alone, sliding it works', async ({ page }) => {
    await openSample(page);
    await page.getByRole('button', { name: 'Chỉnh màu', exact: true }).click();
    const slider = page.getByRole('slider', { name: 'Phơi sáng (Exposure)' });
    await slider.scrollIntoViewIfNeeded();
    const panel = page.locator('aside .overflow-y-auto');
    const before = await panel.evaluate((el) => el.scrollTop);
    let box = await slider.boundingBox();
    const x = box.x + box.width * 0.85, y = box.y + box.height / 2;
    await swipe(page, line(x, y, x, y - 120));
    await expect.poll(() => panel.evaluate((el) => el.scrollTop)).toBeGreaterThan(before + 20);
    await expect(slider).toHaveValue('0');
    const undo = page.getByTitle('Hoàn tác (Ctrl+Z)');
    await expect(undo).toBeDisabled();

    await slider.scrollIntoViewIfNeeded();
    box = await slider.boundingBox();
    await swipe(page, line(box.x + box.width / 2, box.y + box.height / 2, box.x + box.width * 0.8, box.y + box.height / 2));
    await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(20);
    await expect(undo).toBeEnabled();
  });

  test('the photo stays usable while a tool panel is open', async ({ page }) => {
    await openSample(page);
    await page.getByRole('button', { name: 'Nắn bóp', exact: true }).click();
    await expect.poll(async () => (await page.locator('main canvas').boundingBox()).height).toBeGreaterThan(170);
    // Closing the panel brings the list of photos back.
    await page.getByRole('button', { name: 'Đóng bảng điều chỉnh' }).click();
    await expect(page.getByTitle('Chân dung mẫu.jpg')).toBeVisible();
  });
});

test.describe('tablet', () => {
  test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true });

  test('the button that removes a photo can be seen', async ({ page }) => {
    await openSample(page);
    await expect(page.getByTitle('Xóa ảnh khỏi danh sách')).toHaveCSS('opacity', '1');
  });
});

test('with a mouse, the button that removes a photo shows on hover', async ({ page }) => {
  await openSample(page);
  const remove = page.getByTitle('Xóa ảnh khỏi danh sách');
  await page.mouse.move(700, 300);
  await expect(remove).toHaveCSS('opacity', '0');
  await page.getByTitle('Chân dung mẫu.jpg').hover();
  await expect(remove).toHaveCSS('opacity', '1');
});
