import { expect, test } from '@playwright/test';
import { openSample, settle, stagePixels } from './helpers.js';

test('the export dialog is fetched once there is a photo, and works without the network after that', async ({ page, context }) => {
  const asked = [];
  // Not what the browser fetches ahead of time once it has nothing else to do.
  page.on('request', request => request.headers()['sec-purpose'] !== 'prefetch' && asked.push(request.url()));
  const dialog = () => asked.filter(url => /ExportModal/.test(url)).length;
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Dùng ảnh mẫu' })).toBeVisible();
  expect(dialog()).toBe(0);
  await openSample(page);
  await expect.poll(dialog).toBeGreaterThan(0);
  await page.waitForLoadState('networkidle');
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Xuất ảnh' }).first().click();
  await expect(page.getByRole('dialog')).toContainText('JPG');
});

test.describe('with the service worker', () => {
  test.use({ serviceWorkers: 'allow' });
  test('parts that were not used yet still work once their files are gone from the server', async ({ page, context }) => {
    await page.goto('/');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await openSample(page); // the worker keeps what a page asks for from the second visit on
    await expect.poll(() => page.evaluate(async () => {
      const parts = [...document.querySelectorAll('link[rel=prefetch]')];
      const kept = await Promise.all(parts.map(({ href }) => caches.match(href, { ignoreVary: true })));
      return parts.length > 20 && kept.every(Boolean);
    })).toBe(true);
    await context.setOffline(true); // as after a new version, whose server does not have them any more
    await page.getByRole('button', { name: 'Thiết kế' }).first().click();
    await page.getByRole('button', { name: 'Khối', exact: true }).click();
    await exportButton(page).click();
    await page.getByRole('button', { name: 'PSD giữ lớp' }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Tải PSD về' }).click();
    expect((await download).suggestedFilename()).toMatch(/\.psd$/);
  });
});

const exportButton = page => page.getByRole('button', { name: 'Xuất ảnh' }).first();

test('an export dialog that cannot be fetched can be tried again, without a reload', async ({ page }) => {
  let online = false;
  await page.route(/ExportModal[^/]*\.js/, route => (online ? route.continue() : route.abort()));
  await openSample(page);
  const before = await stagePixels(page);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await exportButton(page).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Không tải được phần Xuất ảnh');
  await dialog.getByRole('button', { name: 'Đóng' }).click();
  await expect(dialog).toHaveCount(0);
  expect(await stagePixels(page)).toEqual(before);

  await exportButton(page).click();
  await expect(dialog).toContainText('Không tải được phần Xuất ảnh');
  online = true;
  await dialog.getByRole('button', { name: 'Thử lại' }).click();
  await expect(dialog).toContainText('JPG');
});

test('a dialog that is still loading can be left, and keeps shortcuts away from the photo', async ({ page }) => {
  await page.route(/ExportModal[^/]*\.js/, () => {}); // never answered
  await openSample(page);
  await page.getByRole('slider').first().press('PageUp');
  await settle(page);
  const edited = await stagePixels(page);
  await exportButton(page).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Đang mở…');
  await page.keyboard.press('ControlOrMeta+z');
  await page.waitForTimeout(500);
  expect(await stagePixels(page)).toEqual(edited);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => JSON.stringify(await stagePixels(page)) !== JSON.stringify(edited)).toBe(true);
});

test('export settings stay after the last photo is removed', async ({ page }) => {
  const png = page.getByRole('dialog').getByRole('button', { name: /^PNG/ });
  await openSample(page);
  await exportButton(page).click();
  await png.click();
  await expect(png).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^Xóa .* khỏi danh sách$/ }).first().click();
  await page.getByRole('button', { name: 'Dùng ảnh mẫu' }).click(); // without a reload
  await expect(page.locator('main canvas')).toBeVisible();
  await exportButton(page).click();
  await expect(png).toHaveAttribute('aria-pressed', 'true');
});
