import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { initializeCanvas, readPsd, writePsdBuffer } from 'ag-psd';

initializeCanvas(() => { throw new Error('Unexpected canvas'); }, (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));

const button = (page, name) => page.getByRole('button', { name, exact: true });
const space = page => page.getByLabel('Không gian màu PSD');
const proof = page => page.getByRole('region', { name: 'Xem thử màu in' });
const status = page => proof(page).getByRole('status');

async function openExport(page, buffer) {
  await page.goto('/');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Mau.psd', mimeType: 'application/octet-stream', buffer });
  await expect(page.locator('main canvas').first()).toBeVisible();
  await button(page, 'Xuất ảnh').click();
  await button(page, 'PSD giữ lớp').click();
}

function rgbDocument() {
  const imageData = { width: 160, height: 100, data: new Uint8ClampedArray(160 * 100 * 4).fill(180) };
  return writePsdBuffer({ width: 160, height: 100, imageData, children: [{ name: 'Nền', imageData }] });
}

test('the file limits disclosure works by keyboard on a 390 px screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const summary = page.locator('summary').filter({ hasText: 'Giới hạn tệp' });
  await expect(summary).toBeVisible();
  for (let i = 0; i < 20 && !await summary.evaluate(node => node === document.activeElement); i++) await page.keyboard.press('Tab');
  await expect(summary).toBeFocused();
  const item = page.getByText(/^PSD, PSB: tối đa 128 MiB/);
  await expect(item).toBeHidden();
  await page.keyboard.press('Enter');
  await expect(item).toBeVisible();
  await expect(page.getByText(/^RAW: tối đa 160 MiB/)).toBeVisible();
  // Nothing may stick out sideways, neither the page nor any box that scrolls it.
  const overflow = await summary.evaluate(node => {
    const wide = [];
    for (let box = node.parentElement; box; box = box.parentElement) if (box.scrollWidth > box.clientWidth) wide.push(box.tagName);
    const right = Math.max(...[...node.parentElement.querySelectorAll('li')].map(li => li.getBoundingClientRect().right));
    return { wide, right };
  });
  expect(overflow.wide).toEqual([]);
  expect(overflow.right).toBeLessThanOrEqual(390);
  await page.keyboard.press('Enter');
  await expect(item).toBeHidden();
});

test('Space opens the file limits disclosure', async ({ page }) => {
  await page.goto('/');
  await page.locator('summary').filter({ hasText: 'Giới hạn tệp' }).focus();
  await page.keyboard.press('Space');
  await expect(page.getByText(/^PSD, PSB: tối đa 128 MiB/)).toBeVisible({ timeout: 3000 });
});

test('the print profile status follows RGB, CMYK and a picked profile', async ({ page }) => {
  const profile = process.env.PRINT_ICC && await readFile(process.env.PRINT_ICC);
  test.skip(!profile, 'Set PRINT_ICC to a CMYK profile.');
  await openExport(page, rgbDocument());
  const none = 'Chưa chọn hồ sơ ICC: tệp xuất sẽ không gắn ICC, màu chỉ là ước lượng.';
  const chosen = 'Sẽ dùng và nhúng hồ sơ nhà in: NhaIn.icm.';
  await expect(proof(page)).toHaveCount(0);
  await space(page).selectOption('cmyk');
  await expect(status(page)).toHaveText(none);
  const picker = page.getByLabel('Hồ sơ ICC của nhà in');
  await expect(picker).toBeEnabled();
  await picker.setInputFiles({ name: 'NhaIn.icm', mimeType: 'application/octet-stream', buffer: profile });
  await expect(status(page)).toHaveText(chosen);
  await space(page).selectOption('srgb');
  await expect(proof(page)).toHaveCount(0);
  await space(page).selectOption('cmyk');
  await expect(status(page)).toHaveText(chosen);
  await button(page, 'Bỏ hồ sơ đã chọn').click();
  await expect(status(page)).toHaveText(none);
  await expect(proof(page).getByRole('alert')).toHaveCount(0);
});

test('a document with an embedded CMYK profile returns to it after another one was picked', async ({ page }) => {
  const profile = process.env.PRINT_ICC && await readFile(process.env.PRINT_ICC);
  test.skip(!profile, 'Set PRINT_ICC to a CMYK profile.');
  const data = new Uint8ClampedArray(160 * 100 * 4).fill(255);
  const imageData = { width: 160, height: 100, data, inkData: data.map((_, i) => [20, 40, 60, 30][i % 4]) };
  await openExport(page, writePsdBuffer({ width: 160, height: 100, colorMode: 4, imageData,
    imageResources: { iccProfile: new Uint8Array(profile) }, children: [{ name: 'Nền', imageData }] }, { noBackground: true }));
  const embedded = 'Sẽ dùng và nhúng hồ sơ CMYK có sẵn trong ảnh.';
  const chosen = 'Sẽ dùng và nhúng hồ sơ nhà in: NhaIn.icm.';
  await expect(status(page)).toHaveText(embedded); // "keep the original colours" is CMYK here
  await space(page).selectOption('cmyk');
  await expect(status(page)).toHaveText(embedded);
  const picker = page.getByLabel('Hồ sơ ICC của nhà in');
  await expect(picker).toBeEnabled();
  await picker.setInputFiles({ name: 'NhaIn.icm', mimeType: 'application/octet-stream', buffer: profile });
  await expect(status(page)).toHaveText(chosen);
  await space(page).selectOption('srgb');
  await expect(proof(page)).toHaveCount(0);
  await space(page).selectOption('cmyk');
  await expect(status(page)).toHaveText(chosen);
  await button(page, 'Dùng lại hồ sơ nhúng').click();
  await expect(status(page)).toHaveText(embedded);
  await space(page).selectOption('original');
  await expect(status(page)).toHaveText(embedded);
  await expect(picker).toBeEnabled();
  const pending = page.waitForEvent('download');
  await button(page, 'Tải PSD về').click();
  const saved = readPsd(await readFile(await (await pending).path()), { useImageData: true });
  expect(saved.colorMode).toBe(4);
  expect(Buffer.from(saved.imageResources.iccProfile).equals(profile)).toBe(true);
});

test('the CMYK export dialog fits an 800 px high window by scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openExport(page, rgbDocument());
  await space(page).selectOption('cmyk');
  await expect(status(page)).toBeVisible();
  const dialog = page.getByRole('dialog');
  const box = await dialog.boundingBox();
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(800);
  const submit = button(page, 'Tải PSD về');
  await expect(submit).toBeInViewport({ ratio: 1 });
  const last = page.getByRole('group', { name: 'Nguồn ảnh xuất' });
  await expect(last).not.toBeInViewport();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect(async () => {
    await page.mouse.wheel(0, 600);
    await expect(last).toBeInViewport({ ratio: 1, timeout: 500 });
  }).toPass();
  await expect(submit).toBeInViewport({ ratio: 1 });
  await expect(button(page, 'Đóng hộp thoại xuất ảnh')).toBeInViewport({ ratio: 1 });
});

test('the print proof can mark the colors that the chosen profile cannot print', async ({ page }) => {
  const profile = process.env.PRINT_ICC && await readFile(process.env.PRINT_ICC);
  test.skip(!profile, 'Set PRINT_ICC to a CMYK profile.');
  // Left half a pure blue, right half gray.
  const imageData = { width: 160, height: 100, data: new Uint8ClampedArray(160 * 100 * 4).map((_, i) =>
    (i >> 2) % 160 < 80 ? [0, 0, 255, 255][i % 4] : [130, 130, 130, 255][i % 4]) };
  await openExport(page, writePsdBuffer({ width: 160, height: 100, imageData, children: [{ name: 'Nền', imageData }] }));
  await space(page).selectOption('cmyk');
  const mark = page.getByRole('checkbox', { name: /Tô hồng vùng màu/ });
  await expect(mark).toHaveCount(0);
  await page.getByLabel('Hồ sơ ICC của nhà in').setInputFiles({ name: 'Print.icm', mimeType: 'application/octet-stream', buffer: profile });
  await mark.check();
  await expect(proof(page).getByText(/^Khoảng (49|50|51)% ảnh có màu sẽ khác rõ khi in/)).toBeVisible();
  const at = x => page.getByLabel('Mô phỏng bản in').evaluate((c, u) => Array.from(c.getContext('2d').getImageData(c.width * u, c.height / 2, 1, 1).data), x);
  expect(await at(0.25)).toEqual([255, 0, 200, 255]);
  const [r, g, b] = await at(0.75);
  expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThan(40);
  await mark.uncheck();
  await expect.poll(() => at(0.25)).not.toEqual([255, 0, 200, 255]);
});
