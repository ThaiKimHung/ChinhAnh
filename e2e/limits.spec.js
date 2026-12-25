import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { initializeCanvas, readPsd, writePsdBuffer } from 'ag-psd';
import { dropCanvas, printProfile, settle } from './helpers.js';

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
  const item = page.getByText(/^PSD, PSB: tối đa 320 MiB/);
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
  await expect(page.getByText(/^PSD, PSB: tối đa 320 MiB/)).toBeVisible({ timeout: 3000 });
});

test('the print profile status follows RGB, CMYK and a picked profile', async ({ page }) => {
  const profile = await printProfile();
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
  const profile = await printProfile();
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
  const profile = await printProfile();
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

test('a photo too large for a PSD is saved as large as fits, written outside the page', async ({ page }) => {
  await page.goto('/');
  await dropCanvas(page, 'Lon.png', 6240, 4160, ctx => {
    ctx.fillStyle = '#c04020';
    ctx.fillRect(0, 0, 3120, 4160);
    ctx.fillStyle = '#2040c0';
    ctx.fillRect(3120, 0, 3120, 4160);
  });
  await button(page, 'Xuất ảnh').click();
  const source = page.getByRole('group', { name: 'Nguồn ảnh xuất' }).getByRole('button', { name: /Từ ảnh gốc/ });
  await expect(source).toContainText('6240 × 4160 px');
  await button(page, 'PSD giữ lớp').click();
  await expect(source).toHaveAttribute('aria-pressed', 'true');
  await expect(source).toContainText('6000 × 4000 px');
  await expect(page.getByText(/^Ảnh gốc 6240 × 4160 px vượt giới hạn của PSD/)).toBeVisible();
  const writer = page.waitForEvent('worker', worker => /psdWrite/.test(worker.url()));
  const pending = page.waitForEvent('download');
  await button(page, 'Tải PSD về').click();
  await writer;
  const saved = readPsd(await readFile(await (await pending).path()), { useImageData: true, skipLayerImageData: true });
  expect([saved.width, saved.height]).toEqual([6000, 4000]);
  const at = x => Array.from(saved.imageData.data.slice((2000 * 6000 + x) * 4, (2000 * 6000 + x) * 4 + 4));
  expect([at(100), at(5900)]).toEqual([[192, 64, 32, 255], [32, 64, 192, 255]]);

  // A caption this large takes as much room as the page: less is left for the page itself.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Chữ & Khung' }).first().click();
  await page.getByPlaceholder('Nhập nội dung chữ...').fill('Kỷ niệm chuyến đi Đà Lạt mùa hè năm nay cùng cả gia đình');
  await page.getByRole('slider', { name: 'Cỡ chữ' }).press('End');
  await page.getByTitle('Kéo để di chuyển chữ trực tiếp').waitFor();
  await button(page, 'Xuất ảnh').click();
  await button(page, 'PSD giữ lớp').click();
  const second = page.waitForEvent('download');
  await button(page, 'Tải PSD về').click();
  expect((await second).suggestedFilename()).toMatch(/\.psd$/);
});

test('the author and copyright line go into every kind of file and are kept for next time', async ({ page }) => {
  await page.goto('/');
  await dropCanvas(page, 'Ten.png', 320, 200, ctx => { ctx.fillStyle = '#c04020'; ctx.fillRect(0, 0, 320, 200); });
  await button(page, 'Xuất ảnh').click();
  await page.getByText('Tác giả và bản quyền').click();
  await page.getByLabel('Tác giả', { exact: true }).fill('Nguyễn An');
  await page.getByLabel('Bản quyền', { exact: true }).fill('© An & Bình');
  const save = async name => {
    const pending = page.waitForEvent('download');
    await button(page, name).click();
    return readFile(await (await pending).path());
  };
  for (const [kind, type] of [['JPG', 'image/jpeg'], ['PNG', 'image/png'], ['WebP', 'image/webp']]) {
    if (kind !== 'JPG') await button(page, 'Xuất ảnh').click();
    await page.getByRole('button', { name: new RegExp('^' + kind) }).click();
    const file = await save('Tải ảnh về');
    const text = file.toString('utf8');
    expect(text).toContain('<rdf:li>Nguyễn An</rdf:li>');
    expect(text).toContain('© An &amp; Bình');
    // The browser still reads the picture.
    expect(await page.evaluate(async ([data, type]) => {
      const { width, height } = await createImageBitmap(new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))], { type }));
      return [width, height];
    }, [file.toString('base64'), type])).toEqual([320, 200]);
  }
  await page.reload();
  await expect(page.locator('main canvas').first()).toBeVisible();
  await button(page, 'Xuất ảnh').click();
  await expect(page.getByText('· Nguyễn An')).toBeVisible();
  await button(page, 'PSD giữ lớp').click();
  const { imageResources } = readPsd(await save('Tải PSD về'), { useImageData: true });
  expect(imageResources.xmpMetadata).toContain('<rdf:li>Nguyễn An</rdf:li>');
});

test('a large photo at 200% is enlarged as far as memory allows, alone and in an album', async ({ page }) => {
  await page.goto('/');
  for (const [name, width, height] of [['Nho.png', 600, 400], ['To.png', 8000, 6000]]) {
    await dropCanvas(page, name, width, height, ctx => {
      ctx.fillStyle = '#c04020';
      ctx.fillRect(0, 0, 8000, 6000);
    });
    await settle(page);
  }
  await button(page, 'Xuất ảnh').click();
  const dialog = page.getByRole('dialog', { name: 'Xuất ảnh' });
  await button(dialog, '200%').click();
  await expect(dialog.getByText('Cỡ 200% vượt giới hạn bộ nhớ')).toBeVisible();
  const [, width, height] = (await dialog.getByText(/^JPG · /).textContent()).match(/(\d+) × (\d+)/).map(Number);
  expect(width * height).toBeGreaterThan(31_900_000);
  const saving = page.waitForEvent('download');
  await button(dialog, 'Tải ảnh về').click();
  const jpg = await readFile(await (await saving).path());
  const frame = jpg.indexOf(Buffer.from([0xff, 0xc0]));
  expect([jpg.readUInt16BE(frame + 7), jpg.readUInt16BE(frame + 5)]).toEqual([width, height]);

  if (!await dialog.isVisible()) await button(page, 'Xuất ảnh').click();
  await dialog.getByRole('button', { name: /^Tất cả/ }).click();
  await button(dialog, '200%').click();
  await button(dialog, 'Tạo ZIP').click();
  await expect(button(dialog, 'Tải ZIP')).toBeVisible({ timeout: 60000 });
  await expect(dialog.getByText('Bỏ qua')).toHaveCount(0);
  const pending = page.waitForEvent('download');
  await button(dialog, 'Tải ZIP').click();
  const zip = (await readFile(await (await pending).path())).toString('latin1');
  expect(zip).toContain('To-edited');
  expect(zip).toContain('Nho-edited');
});

for (const [name, dress, layers] of [
  ['two photos that their frames cut off', async page => {
    await button(page, 'Thiết kế').click();
    const choosing = page.waitForEvent('filechooser');
    await button(page, 'Thêm ảnh vào thiết kế').click();
    await (await choosing).setFiles(Array(2).fill('src/assets/studio-portrait-sample.jpg'));
    await expect(button(page, 'Ẩn lớp')).toHaveCount(2);
  }, 3],
  ['a frame and a long caption', async page => {
    await button(page, 'Chữ & Khung').click();
    await page.getByPlaceholder('Nhập nội dung chữ...').fill('Một lời chú thích rất dài cho tấm ảnh này '.repeat(4));
    await page.getByRole('checkbox', { name: 'Bật khung' }).check();
  }, 3],
]) {
  test(`the size shown for a PSD fits with ${name}`, async ({ page }) => {
    await page.goto('/');
    await dropCanvas(page, 'Lon.png', 6240, 4160, ctx => {
      ctx.fillStyle = '#c04020';
      ctx.fillRect(0, 0, 6240, 4160);
    });
    await dress(page);
    await button(page, 'Xuất ảnh').click();
    await button(page, 'PSD giữ lớp').click();
    const source = page.getByRole('group', { name: 'Nguồn ảnh xuất' }).getByRole('button', { name: /Từ ảnh gốc/ });
    await expect(source).toHaveAttribute('aria-pressed', 'true');
    const [width, height] = (await source.textContent()).match(/(\d+) × (\d+)/).slice(1).map(Number);
    expect(width).toBeGreaterThan(3000);
    const pending = page.waitForEvent('download');
    await button(page, 'Tải PSD về').click();
    const saved = readPsd(await readFile(await (await pending).path()), { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true });
    expect([saved.width, saved.height, saved.children.length]).toEqual([width, height, layers]);
  });
}

test('a working copy too large for a PSD cannot be chosen, and the photo is saved as large as fits', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Cài đặt và phím tắt' }).click();
  await page.getByLabel('Độ phân giải tối đa khi nạp ảnh mới').selectOption('0');
  await page.getByRole('button', { name: 'Đóng cài đặt' }).click();
  await dropCanvas(page, 'Lon.png', 6240, 4160, ctx => {
    ctx.fillStyle = '#c04020';
    ctx.fillRect(0, 0, 6240, 4160);
  });
  await button(page, 'Xuất ảnh').click();
  const source = page.getByRole('group', { name: 'Nguồn ảnh xuất' });
  await source.getByRole('button', { name: /Bản đang chỉnh/ }).click();
  await button(page, 'PSD giữ lớp').click();
  await expect(source.getByRole('button', { name: /Bản đang chỉnh 6240 × 4160 px · quá lớn cho PSD/ })).toBeDisabled();
  await expect(source.getByRole('button', { name: /Từ ảnh gốc/ })).toHaveAttribute('aria-pressed', 'true');
  await button(page, 'Ảnh đơn').click();
  await expect(source.getByRole('button', { name: /Bản đang chỉnh/ })).toHaveAttribute('aria-pressed', 'true');
});

test('the note that a photo is too large does not hide that its file is cut off, or that another file failed', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Cài đặt và phím tắt' }).click();
  await page.getByLabel('Độ phân giải tối đa khi nạp ảnh mới').selectOption('0');
  await page.getByRole('button', { name: 'Đóng cài đặt' }).click();
  const whole = Buffer.from(await page.evaluate(() => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 16400, height: 40 }), ctx = canvas.getContext('2d');
    for (let x = 0; x < 16400; x += 4) Object.assign(ctx, { fillStyle: `hsl(${x * 7 % 360} 60% 50%)` }).fillRect(x, x % 30, 4, 9);
    return canvas.toDataURL('image/jpeg').split(',')[1];
  }), 'base64');
  await page.locator('input[type=file]').first().setInputFiles([
    { name: 'Thieu.jpg', mimeType: 'image/jpeg', buffer: whole.subarray(0, whole.length / 2) },
    { name: 'Hong.psd', mimeType: 'image/vnd.adobe.photoshop', buffer: Buffer.from('x') },
  ]);
  await expect(page.getByText(/^(?=.*Hong\.psd — )(?=.*Ảnh gốc quá lớn cho canvas)Tệp ảnh này có thể bị thiếu dữ liệu/)).toBeVisible();
});
