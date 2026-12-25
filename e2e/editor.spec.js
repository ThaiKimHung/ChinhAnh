import { readFile, stat } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { p3Heic } from './heicFixture.js';
import { changedShare, draftSaved, dropCanvas, openSample, settle, stagePixels } from './helpers.js';

// These fixtures rely on a specific downsampling ratio. The default varies by device.
async function select1600px(page) {
  await page.getByRole('button', { name: 'Cài đặt và phím tắt' }).click();
  await page.getByLabel('Độ phân giải tối đa khi nạp ảnh mới').selectOption('1600');
  await page.getByRole('button', { name: 'Đóng cài đặt' }).click();
}

test('welcome screen lets you compare the sample before opening a photo', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle(/Lên Màu/);
  await expect(page.getByRole('navigation')).toHaveCount(0);
  const comparison = page.getByRole('slider', { name: /So sánh ảnh/ });
  await comparison.press('Home');
  await expect(comparison).toHaveValue('0');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Chọn ảnh từ máy' }).click(),
  ]);
  await chooser.setFiles('src/assets/studio-portrait-sample.jpg');
  await expect(page.getByRole('navigation')).toBeVisible();
  await expect(comparison).toHaveCount(0);
});

test('a preset changes the photo and undo brings it back', async ({ page }) => {
  await openSample(page);
  const before = await stagePixels(page);
  await page.getByTitle('Studio Trong Trẻo').click();
  await expect.poll(async () => changedShare(before, await stagePixels(page))).toBeGreaterThan(0.2);
  await page.getByTitle('Hoàn tác (Ctrl+Z)').click();
  await expect.poll(async () => changedShare(before, await stagePixels(page))).toBe(0);
});

test('export downloads the edited photo', async ({ page }) => {
  await openSample(page);
  await page.getByTitle('Studio Trong Trẻo').click();
  await settle(page);
  await page.getByRole('button', { name: /Xuất ảnh/ }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Xuất ảnh' });
  await expect(dialog).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dialog.getByRole('button', { name: 'Tải ảnh về' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.(jpe?g|png|webp)$/);
  const { size } = await stat(await download.path());
  expect(size).toBeGreaterThan(20_000);
});

test('original PNG keeps a faint line erased after draft reload', async ({ page }) => {
  await page.goto('/');
  await select1600px(page);
  await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 6400;
    c.height = 800;
    const ctx = c.getContext('2d');
    ctx.fillStyle = 'rgb(150,150,150)';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = 'rgb(134,134,134)';
    ctx.fillRect(3200, 0, 1, c.height);
    const blob = await new Promise((resolve) => c.toBlob(resolve, 'image/png'));
    const dt = new DataTransfer();
    dt.items.add(new File([blob], 'faint-line.png', { type: 'image/png' }));
    document.querySelector('main').dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: dt }));
  });
  const center = () => page.evaluate(() => {
    const c = document.querySelector('main canvas');
    return c.getContext('2d').getImageData(c.width / 2, c.height / 2, 1, 1).data[0];
  });
  await expect.poll(() => page.evaluate(() => document.querySelector('main canvas')?.width)).toBe(1600);
  await settle(page);
  const before = await center();
  expect(before).toBeLessThan(150);
  await page.getByRole('button', { name: 'Xóa vật thể', exact: true }).click();
  const box = await page.locator('main canvas').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.getByRole('button', { name: 'Xóa vật thể đã tô', exact: true }).click();
  await expect.poll(center).toBe(150);
  await page.getByRole('button', { name: /Hoàn tác/ }).click();
  await expect.poll(center).toBe(before);
  await page.getByRole('button', { name: /Làm lại/ }).click();
  await expect.poll(center).toBe(150);
  await draftSaved(page);
  await page.reload();
  await expect(page.locator('main canvas')).toBeVisible();
  await page.getByRole('button', { name: 'Xuất ảnh', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Xuất ảnh' });
  await dialog.getByRole('button', { name: /^PNG/ }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dialog.getByRole('button', { name: 'Tải ảnh về' }).click(),
  ]);
  const bytes = await readFile(await download.path());
  const result = await page.evaluate(async (base64) => {
    const blob = await (await fetch('data:image/png;base64,' + base64)).blob();
    const image = await createImageBitmap(blob);
    const c = document.createElement('canvas');
    c.width = image.width;
    c.height = image.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(image, 0, 0);
    const pixel = [...ctx.getImageData(c.width / 2, c.height / 2, 1, 1).data];
    image.close();
    return { width: c.width, height: c.height, pixel };
  }, bytes.toString('base64'));
  expect(result).toEqual({ width: 6400, height: 800, pixel: [150, 150, 150, 255] });
});

for (const width of [768, 1024]) {
  test(`header fits at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await openSample(page);
    const layout = await page.evaluate(() => {
      const header = document.querySelector('header');
      const exportButton = [...header.querySelectorAll('button')].find((b) => /Xuất ảnh/.test(b.innerText + b.title + b.getAttribute('aria-label')));
      return {
        pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
        headerOverflow: header.scrollWidth - header.clientWidth,
        exportRight: exportButton?.getBoundingClientRect().right ?? Infinity,
      };
    });
    expect(layout.pageOverflow).toBeLessThanOrEqual(0);
    expect(layout.headerOverflow).toBeLessThanOrEqual(0);
    expect(layout.exportRight).toBeLessThanOrEqual(width);
  });
}

test('inspection mode zooms without scrolling the page', async ({ page }) => {
  await openSample(page);
  await page.getByRole('button', { name: 'Soi ảnh' }).click();
  await page.getByRole('button', { name: '100%', exact: true }).click();
  for (let i = 0; i < 8; i++) await page.keyboard.press('Tab');
  const scroll = await page.evaluate(() => ({
    page: window.scrollY + document.scrollingElement.scrollTop,
    main: document.querySelector('main').scrollTop + document.querySelector('main').scrollLeft,
    rootTop: document.getElementById('root').getBoundingClientRect().top,
  }));
  expect(scroll).toEqual({ page: 0, main: 0, rootTop: 0 });
});

test('cut & paste preview matches applying the patch and can be undone', async ({ page }) => {
  await openSample(page);
  await page.getByTitle('Studio Trong Trẻo').click();
  await page.getByRole('button', { name: 'Xóa vật thể' }).click();
  await page.getByRole('button', { name: 'Cắt & dán' }).click();
  const before = await settle(page);
  const patchPixels = () => page.locator('main canvas').evaluate((canvas) => {
    const centre = Math.floor(canvas.width * 0.125);
    const featheredBorder = Math.floor(canvas.width * 0.060);
    const y = Math.floor(canvas.height * 0.36);
    const ctx = canvas.getContext('2d');
    return [
      ...ctx.getImageData(centre - 12, y - 12, 24, 24).data,
      ...ctx.getImageData(featheredBorder - 2, y - 12, 5, 24).data,
    ];
  });
  const beforePatch = await patchPixels();
  const box = await page.locator('main canvas').boundingBox();
  const at = (fx, fy) => [box.x + box.width * fx, box.y + box.height * fy];
  // Select a patch on the face, then drag it onto the background.
  await page.mouse.move(...at(0.4, 0.3));
  await page.mouse.down();
  await page.mouse.move(...at(0.48, 0.36), { steps: 4 });
  await page.mouse.move(...at(0.55, 0.42), { steps: 4 });
  await page.mouse.up();
  await page.mouse.move(...at(0.47, 0.36));
  await page.mouse.down();
  await page.mouse.move(...at(0.3, 0.36), { steps: 4 });
  await page.mouse.move(...at(0.12, 0.36), { steps: 4 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'Lật ngang mảng dán' }).click();
  await expect.poll(patchPixels).not.toEqual(beforePatch);
  const previewPixels = await patchPixels();
  await page.getByRole('button', { name: 'Áp dụng', exact: true }).click();
  await expect.poll(patchPixels).toEqual(previewPixels);
  await expect.poll(async () => changedShare(before, await stagePixels(page))).toBeGreaterThan(0.005);
  await page.getByTitle('Hoàn tác (Ctrl+Z)').click();
  await expect.poll(async () => changedShare(before, await stagePixels(page))).toBe(0);
});

test('undo works while a slider has focus, and merely touching sliders records nothing', async ({ page }) => {
  await openSample(page);
  const exposure = page.getByRole('slider', { name: 'Phơi sáng (Exposure)' });
  const undo = page.getByTitle('Hoàn tác (Ctrl+Z)');
  const redo = page.getByRole('button', { name: /Làm lại/ });
  await exposure.focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press('Tab');
  await exposure.click({ trial: true });
  await expect(undo).toBeDisabled();

  await exposure.focus();
  await page.keyboard.press('PageUp');
  await expect(undo).toBeEnabled();
  const value = await exposure.inputValue();
  await page.keyboard.press('Control+z');
  await expect(exposure).toHaveValue('0');
  await expect(redo).toBeEnabled();
  await page.keyboard.press('Control+Shift+z');
  await expect(exposure).toHaveValue(value);

  // Double-clicking the label resets the slider as one undoable step.
  await page.getByText('Phơi sáng (Exposure)').dblclick();
  await expect(exposure).toHaveValue('0');
  await undo.click();
  await expect(exposure).toHaveValue(value);
  await redo.click();
  await expect(exposure).toHaveValue('0');
});

test('quick rotate clicks all count and undo one by one', async ({ page }) => {
  test.slow();
  await openSample(page);
  const original = await stagePixels(page);
  await page.getByRole('button', { name: 'Cắt & Xoay', exact: true }).click();
  const rotate = page.getByRole('button', { name: 'Xoay phải 90°', exact: true });
  // Three clicks in the same tick, faster than any of them can finish.
  await rotate.evaluate((button) => { for (let i = 0; i < 3; i++) button.click(); });
  const size = () => page.evaluate(() => { const c = document.querySelector('main canvas'); return [c.width, c.height]; });
  const undo = page.getByTitle('Hoàn tác (Ctrl+Z)');
  await expect.poll(size).toEqual([original.height, original.width]);
  await settle(page);
  for (const expected of [[original.width, original.height], [original.height, original.width], [original.width, original.height]]) {
    await expect(undo).toBeEnabled();
    await undo.click();
    await expect.poll(size).toEqual(expected);
  }
  await expect(undo).toBeDisabled();
  await expect.poll(async () => changedShare(original, await stagePixels(page))).toBe(0);
});

test('clicking apply twice crops the photo once', async ({ page }) => {
  await openSample(page);
  const { width, height } = await stagePixels(page);
  await page.getByRole('button', { name: 'Cắt & Xoay', exact: true }).click();
  await page.getByRole('button', { name: 'Bật khung cắt', exact: true }).click();
  await page.getByRole('button', { name: 'Áp dụng cắt', exact: true }).evaluate((button) => { button.click(); button.click(); });
  await expect.poll(() => page.evaluate(() => document.querySelector('main canvas').width)).toBe(Math.round(width * 0.8));
  const after = await settle(page);
  expect([after.width, after.height]).toEqual([Math.round(width * 0.8), Math.round(height * 0.8)]);
  await expect(page.getByRole('button', { name: 'Áp dụng cắt', exact: true })).toHaveCount(0);
});

test('a brush that changes nothing adds no undo step', async ({ page }) => {
  await page.goto('/');
  await dropCanvas(page, 'flat.png', 200, 160, (ctx) => {
    ctx.fillStyle = 'rgb(120,120,120)';
    ctx.fillRect(0, 0, 200, 160);
  });
  const exposure = page.getByRole('slider', { name: 'Phơi sáng (Exposure)' });
  await exposure.focus();
  await page.keyboard.press('PageUp');
  await page.getByTitle('Hoàn tác (Ctrl+Z)').click();
  const redo = page.getByTitle('Làm lại (Ctrl+Y)');
  await expect(redo).toBeEnabled();
  // Smoothing a flat colour leaves it as it is.
  await page.getByRole('button', { name: 'Chân dung', exact: true }).click();
  await page.locator('aside').getByRole('button', { name: 'Mịn da', exact: true }).click();
  const box = await page.locator('main canvas').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await settle(page);
  await expect(redo).toBeEnabled();
  await expect(page.getByTitle('Hoàn tác (Ctrl+Z)')).toBeDisabled();
});

test('what is painted for erasing turns with the photo', async ({ page }) => {
  await page.goto('/');
  await dropCanvas(page, 'line.png', 300, 200, (ctx) => {
    ctx.fillStyle = 'rgb(150,150,150)';
    ctx.fillRect(0, 0, 300, 200);
    ctx.fillStyle = 'rgb(20,20,20)';
    ctx.fillRect(40, 40, 10, 10);
  });
  await page.getByRole('button', { name: 'Xóa vật thể', exact: true }).click();
  const box = await page.locator('main canvas').boundingBox();
  await page.mouse.click(box.x + box.width * 45 / 300, box.y + box.height * 45 / 200);
  await page.getByRole('button', { name: 'Cắt & Xoay', exact: true }).click();
  await page.getByRole('button', { name: 'Xoay phải 90°', exact: true }).click();
  await expect.poll(() => page.evaluate(() => document.querySelector('main canvas').width)).toBe(200);
  await page.getByRole('button', { name: 'Xóa vật thể', exact: true }).click();
  await page.getByRole('button', { name: 'Xóa vật thể đã tô', exact: true }).click();
  // (45, 45) is now at (200 - 45, 45).
  await expect.poll(() => page.evaluate(() => {
    const c = document.querySelector('main canvas');
    return c.getContext('2d').getImageData(155, 45, 1, 1).data[0];
  })).toBeGreaterThan(140);
});

test('Space pans instead of pressing the button that was just clicked', async ({ page }) => {
  await openSample(page);
  const tab = page.getByRole('button', { name: 'Chia đôi' });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.down('Space');
  await expect(page.locator('main')).toHaveClass(/cursor-grab/);
  await page.keyboard.up('Space');
  await expect(page.locator('main')).not.toHaveClass(/cursor-grab/);
  await expect(tab).toHaveAttribute('aria-pressed', 'true');
  // Reached with the keyboard, the button still answers to Space.
  await page.getByRole('button', { name: 'Soi ảnh' }).focus();
  await page.keyboard.press('Space');
  await expect(page.getByRole('button', { name: 'Soi ảnh' })).toHaveAttribute('aria-pressed', 'true');
});

test('a file that is not a picture says so', async ({ page }) => {
  await openSample(page);
  await page.locator('input[type=file]').first().setInputFiles({ name: 'ghi-chu.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
  await expect(page.getByRole('alert')).toContainText('không phải ảnh');
});

test('each photo has its own crop frame', async ({ page }) => {
  await openSample(page);
  await dropCanvas(page, 'b.png', 400, 300, (ctx) => { ctx.fillStyle = 'teal'; ctx.fillRect(0, 0, 400, 300); });
  await expect.poll(() => page.evaluate(() => document.querySelector('main canvas')?.width)).toBe(400);
  await page.getByRole('button', { name: 'Cắt & Xoay', exact: true }).click();
  await page.getByRole('button', { name: '1:1', exact: true }).click();
  const frame = page.locator('main .border-amber-400.cursor-move');
  await expect(frame).toHaveAttribute('style', /left: (?!10%)/);
  await page.getByTitle('Chân dung mẫu.jpg').click({ position: { x: 20, y: 40 } });
  await expect.poll(() => page.evaluate(() => document.querySelector('main canvas')?.width)).not.toBe(400);
  await page.getByRole('button', { name: 'Bật khung cắt', exact: true }).click();
  await expect(frame).toHaveAttribute('style', /left: 10%; top: 10%; width: 80%; height: 80%/);
});

test('Enter saves a preset, and applies a patch after the panel was used', async ({ page }) => {
  await openSample(page);
  await page.getByTitle('Lưu thành Preset cá nhân').click();
  await page.getByPlaceholder('Tên preset của bạn...').fill('Màu cưới');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Màu cưới' })).toBeVisible();

  await page.getByRole('button', { name: 'Xóa vật thể', exact: true }).click();
  await page.getByRole('button', { name: 'Cắt & dán', exact: true }).click();
  const box = await page.locator('main canvas').boundingBox();
  const drag = async (x0, y0, x1, y1) => {
    await page.mouse.move(box.x + box.width * x0, box.y + box.height * y0);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * x1, box.y + box.height * y1, { steps: 4 });
    await page.mouse.up();
  };
  await drag(0.4, 0.3, 0.55, 0.42);
  await drag(0.47, 0.36, 0.15, 0.2);
  const flip = page.getByRole('button', { name: 'Lật ngang mảng dán' });
  await flip.click();
  await page.keyboard.press('Enter');
  await expect(flip).toBeDisabled(); // nothing is selected any more: it was pasted
  await expect(page.getByTitle('Hoàn tác (Ctrl+Z)')).toBeEnabled();
});

test('a message about an unreadable file goes away with the next good one', async ({ page }) => {
  await openSample(page);
  const logo = page.locator('input[type=file]').nth(2);
  await logo.setInputFiles({ name: 'logo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not a picture') });
  await expect(page.getByRole('alert')).toContainText('Không đọc được ảnh đã chọn');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  await logo.setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: png });
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('an album with one photo too large for a full-size export still exports every photo', async ({ page }) => {
  test.slow();
  await openSample(page);
  await select1600px(page);
  await dropCanvas(page, 'rat-lon.png', 8000, 4500, (ctx) => { ctx.fillStyle = 'teal'; ctx.fillRect(0, 0, 8000, 4500); });
  await expect.poll(() => page.evaluate(() => document.querySelector('main canvas')?.width)).toBe(1600);
  await page.getByTitle('Chân dung mẫu.jpg').click({ position: { x: 20, y: 40 } });
  await expect.poll(() => page.evaluate(() => document.querySelector('main canvas')?.width)).not.toBe(1600);
  await page.getByRole('button', { name: 'Xuất ảnh', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Xuất ảnh' });
  await dialog.getByRole('button', { name: /^Tất cả/ }).click();
  await dialog.getByRole('button', { name: 'Tạo ZIP' }).click();
  await expect(dialog.getByText('ZIP đã sẵn sàng.', { exact: true })).toBeVisible({ timeout: 60_000 });
});

test('a JPEG that was not copied completely opens with a warning, also after a reload', async ({ page }) => {
  await page.goto('/');
  const whole = Buffer.from(await page.evaluate(() => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 600, height: 400 }), ctx = canvas.getContext('2d');
    for (let x = 0; x < 600; x += 3) for (let y = 0; y < 400; y += 3) Object.assign(ctx, { fillStyle: `hsl(${x * y % 360} 60% 50%)` }).fillRect(x, y, 3, 3);
    return canvas.toDataURL('image/jpeg').split(',')[1];
  }), 'base64');
  const photo = (name, buffer) => ({ name, mimeType: 'image/jpeg', buffer }), warning = page.getByText(/^Tệp ảnh này có thể bị thiếu dữ liệu/);
  await page.locator('input[type=file]').first().setInputFiles([photo('Du.jpg', whole), photo('Thieu.jpg', whole.subarray(0, whole.length / 2))]);
  await expect(page.locator('main canvas')).toHaveAttribute('width', '600');
  await expect(warning).toHaveCount(0);
  await page.getByTitle('Thieu.jpg').click();
  await expect(warning).toBeVisible();
  await expect(page.locator('main canvas')).toHaveAttribute('width', '600');
  await page.getByTitle('Du.jpg').click();
  await expect(warning).toHaveCount(0);
  await page.getByTitle('Thieu.jpg').click();
  await draftSaved(page);
  await page.reload();
  await expect(warning).toBeVisible();
  // The same for a photo that is added to a design.
  await page.getByRole('button', { name: 'Thiết kế' }).first().click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Thêm ảnh vào thiết kế' }).click();
  await (await chooser).setFiles([photo('Lop-du.jpg', whole), photo('Lop-thieu.jpg', whole.subarray(0, whole.length / 2))]);
  await expect(page.getByRole('alert').filter({ hasText: /^Lop-thieu.jpg — Tệp ảnh này có thể bị thiếu dữ liệu[^—]*$/ })).toBeVisible();
});

test('WebP is only offered where the browser can write it', async ({ page }) => {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.toDataURL;
    HTMLCanvasElement.prototype.toDataURL = function (type, ...rest) {
      return original.call(this, type === 'image/webp' ? 'image/png' : type, ...rest);
    };
  });
  await openSample(page);
  await page.getByRole('button', { name: 'Xuất ảnh', exact: true }).click();
  const formats = page.getByRole('group', { name: 'Định dạng ảnh' });
  await expect(formats.getByRole('button', { name: /^PNG/ })).toBeVisible();
  await expect(formats.getByRole('button', { name: /^WebP/ })).toHaveCount(0);
});

test('copied colours can still be pasted after a reload', async ({ page }) => {
  await openSample(page);
  await page.getByTitle('Studio Trong Trẻo').click();
  await page.getByRole('button', { name: 'Chép màu' }).click();
  await draftSaved(page);
  await page.reload();
  await expect(page.locator('main canvas')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Dán màu' })).toBeEnabled();
});

test('a JPEG of a kind that Chrome cannot read is refused with an explanation', async ({ page }) => {
  await page.goto('/');
  const arithmetic = Buffer.from([0xff, 0xd8, 0xff, 0xc9, 0, 11, 8, 0, 9, 0, 9, 1, 1, 0x11, 0, 0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 0xff, 0xd9]);
  await page.locator('input[type=file]').first().setInputFiles({ name: 'La.jpg', mimeType: 'image/jpeg', buffer: arithmetic });
  await expect(page.getByText(/La\.jpg — Chrome không đọc được kiểu nén/).first()).toBeVisible();
});

test('leaving the page asks first only while edits are not stored', async ({ page }) => {
  await page.addInitScript(() => {
    StorageManager.prototype.persist = async () => { window.asked = (window.asked ?? 0) + 1; return true; };
    const { put } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.put = function (...args) {
      if (window.full) throw new DOMException('full', 'QuotaExceededError');
      return put.apply(this, args);
    };
  });
  await openSample(page);
  await expect.poll(() => page.evaluate(() => window.asked)).toBe(1);
  const exposure = page.getByRole('slider', { name: 'Phơi sáng (Exposure)' });
  const asked = [];
  page.on('dialog', dialog => { asked.push(dialog.type()); void dialog.accept(); });
  await exposure.press('End');
  await draftSaved(page);
  await page.reload();
  await expect(exposure).toHaveValue('100');
  expect(asked).toEqual([]);
  await page.evaluate(() => { window.full = true; });
  await exposure.press('Home');
  await expect(page.getByText('Chưa lưu được bản nháp. Bạn vẫn có thể xuất ảnh.')).toBeVisible();
  await page.reload();
  expect(asked).toEqual(['beforeunload']);
});

test('Escape pressed again and again does not hide the export window while the file is being made', async ({ page }) => {
  await openSample(page);
  const open = page.getByRole('button', { name: 'Xuất ảnh', exact: true });
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Xuất ảnh' });
  await page.evaluate(() => {
    HTMLCanvasElement.prototype.toBlob = function (done) { window.fail = () => done(null); };
  });
  await dialog.getByRole('button', { name: 'Tải ảnh về', exact: true }).click();
  await page.waitForFunction(() => window.fail);
  for (let i = 0; i < 5; i++) await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await page.evaluate(() => window.fail());
  await expect(dialog.getByRole('alert')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await open.click();
  await expect(dialog).toBeVisible();
});

test('a deleted preset of one\'s own can be brought back, and another tab knows of a new one', async ({ page, context }) => {
  await openSample(page);
  await draftSaved(page);
  const other = await context.newPage();
  await other.goto('/');
  await expect(other.locator('main canvas')).toBeVisible();
  const save = async (tab, name) => {
    await tab.getByRole('button', { name: 'Lưu', exact: true }).or(tab.getByRole('button', { name: '+ Lưu' })).first().click();
    await tab.getByPlaceholder('Tên preset của bạn...').fill(name);
    await tab.keyboard.press('Enter');
    await expect(tab.getByRole('button', { name, exact: true })).toBeVisible();
  };
  await save(page, 'Mot');
  await save(other, 'Hai');
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('lkmagic_custom_presets_v1')).map(({ name }) => name));
  expect(await saved()).toEqual(['Mot', 'Hai']);
  await expect(page.getByRole('button', { name: 'Hai', exact: true })).toBeVisible();
  const card = page.locator('div.group', { has: page.getByRole('button', { name: 'Mot', exact: true }) }).last();
  await card.getByRole('button', { name: 'Yêu thích' }).click();
  await card.getByRole('button', { name: 'Xóa preset' }).click();
  expect(await saved()).toEqual(['Hai']);
  await page.getByRole('button', { name: 'Xóa preset' }).click();
  expect(await saved()).toEqual([]);
  for (let i = 0; i < 2; i++) await page.getByRole('button', { name: 'Lấy lại' }).click();
  expect(await saved()).toEqual(['Mot', 'Hai']);
  await expect(card.getByRole('button', { name: 'Bỏ yêu thích' })).toBeVisible();
});

test('the caption is dragged by any part of the frame around it, and stays in sight', async ({ page }) => {
  await openSample(page);
  await page.getByRole('button', { name: 'Chữ & Khung' }).first().click();
  const text = page.getByPlaceholder('Nhập nội dung chữ...');
  await text.fill('Kỷ niệm ngày cưới');
  const frame = page.getByTitle('Kéo để di chuyển chữ trực tiếp');
  await expect(frame).toBeVisible();
  await settle(page);
  const from = await frame.boundingBox();
  const moved = () => frame.boundingBox().then(({ x, y }) => [Math.round((x - from.x) / 3), Math.round((y - from.y) / 3)]);
  await page.mouse.move(from.x + 6, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 9, from.y + from.height / 2 - 90, { steps: 4 });
  await expect.poll(moved).toEqual([1, -30]);
  await page.mouse.up();
  await page.getByTitle('Hoàn tác (Ctrl+Z)').click();
  await expect.poll(moved).toEqual([0, 0]);
  await text.fill('');
  await expect(frame).toHaveCount(0);
});

test('an iPhone photo (HEIC, Display P3) opens with its full colours', async ({ page }) => {
  await page.goto('/');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'IMG_1.HEIC', mimeType: '', buffer: p3Heic });
  await expect(page.locator('main canvas')).toHaveAttribute('width', '600', { timeout: 20000 });
  const { data } = await settle(page); // of every seventh pixel
  // Those in the file are 230, 30, 30 and 240, 160, 60.
  for (const [x, y, color] of [[100, 100, [251, 0, 0]], [100, 300, [254, 155, 19]], [500, 300, [128, 128, 128]]]) {
    color.forEach((value, i) => expect(Math.abs(data[Math.round((y * 600 + x) / 7) * 4 + i] - value)).toBeLessThan(6));
  }
});

test('a HEIC photo that was not copied to its end is opened with a warning', async ({ page }) => {
  await page.goto('/');
  await page.locator('input[type=file]').first().setInputFiles([
    { name: 'IMG_1.HEIC', mimeType: '', buffer: p3Heic }, { name: 'IMG_2.HEIC', mimeType: '', buffer: Buffer.concat([p3Heic, Buffer.from('\0\0\x04\0mdat')]) }, // says 1 kB more
  ]);
  await expect(page.getByRole('alert').filter({ hasText: /^IMG_2.HEIC — Tệp ảnh này có thể bị thiếu dữ liệu[^—]*$/ })).toBeVisible();
  await expect(page.locator('button[aria-label$="khỏi danh sách"]')).toHaveCount(2);
});

test('the first of several photos can be edited while the others are still being read', async ({ page }) => {
  let read;
  const wait = new Promise(resolve => { read = resolve; });
  await page.route(/heic-to/, async route => { await wait; await route.continue(); });
  await page.goto('/');
  const png = { name: 'Truoc.png', mimeType: 'image/png', buffer: await readFile('public/icon-192.png') };
  const heic = { name: 'IMG_1.HEIC', mimeType: '', buffer: p3Heic };
  await page.locator('input[type=file]').first().setInputFiles([png, heic, { ...png, name: 'Sau.png' }]);
  const canvas = page.locator('main canvas'), status = page.getByText('Đang chuyển ảnh HEIC… (2/3)');
  await expect(canvas).toHaveAttribute('width', '192');
  await expect(status).toBeVisible();
  const exposure = page.getByRole('slider', { name: 'Phơi sáng (Exposure)' });
  await exposure.press('PageUp');
  const edited = await exposure.inputValue();
  expect(Number(edited)).toBeGreaterThan(0);
  read();
  await expect(page.getByTitle('Sau.png', { exact: true })).toBeVisible({ timeout: 20000 });
  await expect(status).toHaveCount(0);
  await expect(canvas).toHaveAttribute('width', '192');
  expect(await exposure.inputValue()).toBe(edited);
  await page.getByTitle('IMG_1.jpg', { exact: true }).click();
  await expect(canvas).toHaveAttribute('width', '600');
  await page.getByTitle('Truoc.png', { exact: true }).click();
  await expect(canvas).toHaveAttribute('width', '192');
  expect(await exposure.inputValue()).toBe(edited);
});

test('a photo that is read after all the others were removed is shown', async ({ page }) => {
  let read;
  const wait = new Promise(resolve => { read = resolve; });
  await page.route(/heic-to/, async route => { await wait; await route.continue(); });
  await page.goto('/');
  await page.locator('input[type=file]').first().setInputFiles(['public/icon-192.png']);
  await expect(page.locator('main canvas')).toHaveAttribute('width', '192');
  await page.locator('input[type=file]').first().setInputFiles([
    { name: 'Hai.png', mimeType: 'image/png', buffer: await readFile('public/icon-512.png') }, { name: 'IMG_1.HEIC', mimeType: '', buffer: p3Heic },
  ]);
  await expect(page.locator('main canvas')).toHaveAttribute('width', '512');
  for (const name of ['icon-192.png', 'Hai.png']) await page.getByRole('button', { name: `Xóa ${name} khỏi danh sách` }).click();
  await expect(page.getByRole('button', { name: 'Dùng ảnh mẫu' })).toBeVisible();
  read();
  await expect(page.locator('main canvas')).toHaveAttribute('width', '600', { timeout: 20000 });
});

test('a photo that arrives at the moment another is removed stays in the list', async ({ page }) => {
  // The click comes right after the second photo gets its id and is added, before the list is drawn again.
  await page.addInitScript(() => {
    const random = Math.random;
    Math.random = () => {
      const remove = document.querySelector('button[aria-label="Xóa icon-192.png khỏi danh sách"]');
      if (remove && !window.removed) {
        window.removed = true;
        void Promise.resolve().then(() => remove.click());
      }
      return random();
    };
  });
  await page.goto('/');
  const input = page.locator('input[type=file]').first();
  await input.setInputFiles(['public/icon-192.png']);
  await expect(page.locator('main canvas')).toHaveAttribute('width', '192');
  await page.evaluate(() => { window.removed = false; });
  await input.setInputFiles(['public/icon-512.png']);
  await expect(page.getByTitle('icon-512.png', { exact: true })).toBeVisible();
  await expect(page.getByTitle('icon-192.png', { exact: true })).toHaveCount(0);
  await expect(page.locator('main canvas')).toHaveAttribute('width', '512');
});

test('a file dropped beside the picture is added, and does not open in place of the app', async ({ page }) => {
  await page.goto('/');
  await page.locator('input[type=file]').first().setInputFiles(['public/icon-192.png']);
  await expect(page.locator('main canvas')).toHaveAttribute('width', '192');
  const image = (await readFile('public/icon-512.png')).toString('base64');
  /** Whether the app took it, for each of the events. */
  const drop = selector => page.evaluate(([selector, image]) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([Uint8Array.from(atob(image), c => c.charCodeAt(0))], 'Moi.png', { type: 'image/png' }));
    return ['dragover', 'drop'].map(type => !document.querySelector(selector)
      .dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer })));
  }, [selector, image]);
  expect(await drop('section[aria-label="Danh sách ảnh"]')).toEqual([true, true]);
  await expect(page.getByTitle('Moi.png', { exact: true })).toHaveCount(1);
  await expect(page.locator('main canvas')).toHaveAttribute('width', '512');
  await page.getByRole('button', { name: 'Xuất ảnh', exact: true }).click();
  await expect(page.locator('dialog[open]')).toBeVisible();
  expect(await drop('dialog[open]')).toEqual([true, true]);
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await expect(page.getByTitle('Moi.png', { exact: true })).toHaveCount(1);
});

test('files that Chrome cannot show are named and stay out of the list', async ({ page }) => {
  await page.goto('/');
  await page.locator('input[type=file]').first().setInputFiles([
    { name: 'Quet.tif', mimeType: 'image/tiff', buffer: Buffer.from('II*\0\x08\0\0\0\0\0') },
    { name: 'Hong.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('<html>404</html>') },
    { name: 'Tot.png', mimeType: 'image/png', buffer: await readFile('public/icon-192.png') },
  ]);
  await expect(page.getByText(/^Quet\.tif — Tệp bị hỏng.* Hong\.jpg — Tệp bị hỏng/)).toBeVisible();
  await expect(page.locator('main canvas')).toHaveAttribute('width', '192');
  await expect(page.getByRole('button', { name: /khỏi danh sách$/ })).toHaveCount(1);
});

test('an album is saved into a folder, next to files that have the same name', async ({ page }) => {
  await page.addInitScript(() => {
    window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('Album', { create: true });
  });
  await page.goto('/');
  await page.evaluate(async () => {
    const folder = await window.showDirectoryPicker();
    await folder.getFileHandle('icon-192-edited.jpg', { create: true });
    await folder.getDirectoryHandle('icon-192-edited-2.jpg', { create: true });
  });
  await page.locator('input[type=file]').first().setInputFiles(['public/icon-192.png', 'public/icon-512.png']);
  await expect(page.getByTitle('icon-512.png', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Xuất ảnh', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Xuất ảnh' });
  await dialog.getByRole('button', { name: /^Tất cả/ }).click();
  await dialog.getByRole('button', { name: 'Lưu vào thư mục…' }).click();
  await expect(dialog.getByText('Đã lưu 2 ảnh vào thư mục “Album”.')).toBeVisible();
  const saved = await page.evaluate(async () => {
    const found = {};
    for await (const [name, handle] of (await window.showDirectoryPicker()).entries()) {
      const file = await handle.getFile?.();
      found[name] = file?.size ? (await createImageBitmap(file)).width : 0;
    }
    return found;
  });
  expect(saved).toEqual({ 'icon-192-edited.jpg': 0, 'icon-192-edited-2.jpg': 0, 'icon-192-edited-3.jpg': 192, 'icon-512-edited.jpg': 512 });
});

test('a ZIP that was made before another photo arrived is not offered as the whole album', async ({ page }) => {
  let read;
  const wait = new Promise(resolve => { read = resolve; });
  await page.route(/heic-to/, async route => { await wait; await route.continue(); });
  await page.goto('/');
  await page.locator('input[type=file]').first().setInputFiles(['public/icon-192.png', 'public/icon-512.png']);
  await expect(page.getByTitle('icon-512.png', { exact: true })).toBeVisible();
  await page.locator('input[type=file]').first().setInputFiles([{ name: 'IMG_1.HEIC', mimeType: '', buffer: p3Heic }]);
  await page.getByRole('button', { name: 'Xuất ảnh', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Xuất ảnh' });
  await dialog.getByRole('button', { name: /^Tất cả/ }).click();
  await dialog.getByRole('button', { name: 'Tạo ZIP' }).click();
  await expect(dialog.getByRole('button', { name: 'Tải ZIP' })).toBeVisible();
  read();
  await expect(dialog.getByText('3 ảnh JPG')).toBeVisible({ timeout: 20000 });
  await expect(dialog.getByRole('button', { name: 'Tạo ZIP' })).toBeVisible();
});

test('a photo that arrives while the folder is chosen is saved with the others', async ({ page }) => {
  await page.addInitScript(() => {
    window.showDirectoryPicker = async () => {
      await new Promise(resolve => { window.choose = resolve; });
      return navigator.storage.getDirectory();
    };
  });
  await page.goto('/');
  const input = page.locator('input[type=file]').first();
  await input.setInputFiles(['public/icon-192.png', 'public/icon-512.png']);
  await expect(page.getByTitle('icon-512.png', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Xuất ảnh', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Xuất ảnh' });
  await dialog.getByRole('button', { name: /^Tất cả/ }).click();
  await dialog.getByRole('button', { name: 'Lưu vào thư mục…' }).click();
  await input.setInputFiles([{ name: 'Sau.png', mimeType: 'image/png', buffer: await readFile('public/icon-192.png') }]);
  await expect(dialog.getByText('3 ảnh JPG')).toBeVisible();
  await page.evaluate(() => window.choose());
  await expect(dialog.getByText(/^Đã lưu 3 ảnh/)).toBeVisible();
});

test('undo right after a colour was chosen takes back the colour alone', async ({ page }) => {
  await page.goto('/');
  await page.locator('input[type=file]').first().setInputFiles(['public/icon-192.png']);
  await page.getByRole('button', { name: 'Chữ & Khung', exact: true }).click();
  await page.getByRole('button', { name: 'Bo góc', exact: true }).click();
  const frame = page.getByRole('checkbox', { name: 'Bật khung' }), color = page.locator('aside input[type=color]').last();
  await expect(frame).toBeChecked();
  await color.focus();
  await color.fill('#ff0000');
  await color.press('ControlOrMeta+z');
  await expect(color).toHaveValue('#ffffff');
  await expect(frame).toBeChecked();
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(color).toHaveValue('#ff0000');
});

test('photos that were still being read do not close what was opened meanwhile', async ({ page }) => {
  const holds = [];
  await page.route(/heic-to/, async route => { await new Promise(resolve => holds.push(resolve)); await route.continue(); });
  await page.goto('/');
  const input = page.locator('input[type=file]').first(), canvas = page.locator('main canvas');
  await input.setInputFiles([{ name: 'IMG_1.HEIC', mimeType: '', buffer: p3Heic }]);
  await expect(page.getByText('Đang chuyển ảnh HEIC…')).toBeVisible();
  await page.getByText('Tạo thiết kế hoặc ghép ảnh').click();
  await page.getByRole('button', { name: /^Vuông/ }).click();
  await expect(canvas).toHaveAttribute('width', '1080');
  const chosen = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Thêm ảnh vào thiết kế' }).click();
  await (await chosen).setFiles('public/icon-192.png');
  await page.getByRole('button', { name: 'Mở nội dung' }).click();
  const inside = page.getByRole('dialog', { name: 'Nội dung Smart Object' });
  await inside.getByRole('button', { name: 'Khối', exact: true }).click();
  await expect(inside.getByRole('button', { name: 'Áp dụng nội dung' })).toBeEnabled();
  await input.setInputFiles([{ name: 'IMG_2.HEIC', mimeType: '', buffer: p3Heic }]);
  await expect.poll(() => holds.length).toBeGreaterThan(0);
  for (const go of holds) go();
  await expect(page.getByTitle('IMG_2.jpg', { exact: true })).toHaveCount(1, { timeout: 20000 });
  await expect(page.getByTitle('IMG_1.jpg', { exact: true })).toHaveCount(1);
  await expect(page.getByText(/Không đọc được/)).toHaveCount(0);
  await expect(inside).toBeVisible();
  await inside.getByRole('button', { name: 'Áp dụng nội dung' }).click();
  await expect(inside).toHaveCount(0);
  await expect(canvas).toHaveAttribute('width', '1080');
});

test('the photo or design that was opened last is the one shown, whichever is read first', async ({ page }) => {
  let read;
  const wait = new Promise(resolve => { read = resolve; });
  await page.route(/heic-to/, async route => { await wait; await route.continue(); });
  await page.goto('/');
  const input = page.locator('input[type=file]').first(), canvas = page.locator('main canvas'), alert = page.getByRole('alert');
  await input.setInputFiles(['public/icon-192.png']);
  await expect(canvas).toHaveAttribute('width', '192');
  await input.setInputFiles(['public/icon-512.png']);
  await expect(canvas).toHaveAttribute('width', '512');
  await expect(alert).toHaveCount(0);
  await input.setInputFiles([{ name: 'IMG_1.HEIC', mimeType: '', buffer: p3Heic }]);
  await page.getByRole('button', { name: 'Thiết kế', exact: true }).click();
  await page.getByRole('button', { name: '+ Trang vuông' }).click();
  await expect(canvas).toHaveAttribute('width', '1080');
  read();
  await expect(page.getByTitle('IMG_1.jpg', { exact: true })).toHaveCount(1, { timeout: 20000 });
  await expect(page.getByText('Đang chuyển ảnh HEIC…')).toHaveCount(0);
  await expect(canvas).toHaveAttribute('width', '1080');
  await expect(alert).toHaveCount(0);
});

test('the reload of a first visit does not take away photos that are being read', async ({ page }) => {
  let read;
  const wait = new Promise(resolve => { read = resolve; });
  await page.route(/heic-to/, async route => { await wait; await route.continue(); });
  await page.goto('/');
  await page.evaluate(() => { window.same = true; });
  await page.locator('input[type=file]').first().setInputFiles([{ name: 'IMG_1.HEIC', mimeType: '', buffer: p3Heic }]);
  await expect(page.getByText('Đang chuyển ảnh HEIC…')).toBeVisible();
  const asked = await page.evaluate(() => {
    const before = !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    navigator.serviceWorker?.dispatchEvent(new Event('controllerchange'));
    return before;
  });
  expect(asked).toBe(true);
  read();
  await expect(page.locator('main canvas')).toHaveAttribute('width', '600', { timeout: 20000 });
  expect(await page.evaluate(() => window.same)).toBe(true);
});

test('a page that is ready after another photo was chosen leaves that photo and its tool alone', async ({ page }) => {
  await page.addInitScript(() => {
    const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
    Object.defineProperty(HTMLImageElement.prototype, 'src', { ...src, set(url) {
      if (window.held) window.held.push(() => src.set.call(this, url));
      else src.set.call(this, url);
    } });
  });
  await page.goto('/');
  const canvas = page.locator('main canvas');
  await page.locator('input[type=file]').first().setInputFiles(['public/icon-192.png', 'public/icon-512.png']);
  await expect(page.getByTitle('icon-512.png', { exact: true })).toHaveCount(1);
  await page.getByRole('button', { name: 'Thiết kế', exact: true }).click();
  await page.evaluate(() => { window.held = []; });
  await page.getByRole('button', { name: '+ Trang vuông' }).click();
  await expect.poll(() => page.evaluate(() => window.held.length)).toBe(1);
  await page.evaluate(() => { window.go = window.held[0]; window.held = null; });
  await page.keyboard.press('.');
  await expect(canvas).toHaveAttribute('width', '512');
  await page.getByRole('button', { name: 'Cắt & Xoay', exact: true }).click();
  await page.evaluate(() => window.go());
  await expect(page.getByTitle('Thiet-ke-1080x1080.png', { exact: true })).toHaveCount(1);
  await expect(canvas).toHaveAttribute('width', '512');
  await expect(page.getByRole('button', { name: 'Bật khung cắt' })).toBeVisible();
});

test('a photo that is ready while a stroke is being painted waits for its end', async ({ page }) => {
  let read;
  const wait = new Promise(resolve => { read = resolve; });
  await page.route(/heic-to/, async route => { await wait; await route.continue(); });
  await page.goto('/');
  const input = page.locator('input[type=file]').first(), canvas = page.locator('main canvas').first();
  await input.setInputFiles(['public/icon-192.png']);
  await expect(canvas).toHaveAttribute('width', '192');
  const before = await stagePixels(page);
  await page.getByRole('button', { name: 'Nắn bóp', exact: true }).click();
  await input.setInputFiles([{ name: 'IMG_1.HEIC', mimeType: '', buffer: p3Heic }]);
  await expect(page.getByText('Đang chuyển ảnh HEIC…')).toBeVisible();
  const box = await canvas.boundingBox();
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5, { steps: 6 });
  read();
  await expect(page.getByTitle('IMG_1.jpg', { exact: true })).toHaveCount(1, { timeout: 20000 });
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.7, { steps: 6 });
  await page.mouse.up();
  await expect(canvas).toHaveAttribute('width', '600');
  await page.getByTitle('icon-192.png', { exact: true }).click();
  await expect(canvas).toHaveAttribute('width', '192');
  expect(changedShare(before, await settle(page))).toBeGreaterThan(0);
  await page.getByTitle('Hoàn tác (Ctrl+Z)').click();
  expect(changedShare(before, await settle(page))).toBe(0);
});

test('what was painted to be erased while another photo was read is still there afterwards', async ({ page }) => {
  let read;
  const wait = new Promise(resolve => { read = resolve; });
  await page.route(/heic-to/, async route => { await wait; await route.continue(); });
  await page.goto('/');
  const input = page.locator('input[type=file]').first(), canvas = page.locator('main canvas').first();
  await input.setInputFiles(['public/icon-512.png']);
  await expect(canvas).toHaveAttribute('width', '512');
  await page.getByRole('button', { name: 'Xóa vật thể', exact: true }).click();
  await input.setInputFiles([{ name: 'IMG_1.HEIC', mimeType: '', buffer: p3Heic }]);
  await expect(page.getByText('Đang chuyển ảnh HEIC…')).toBeVisible();
  const box = await canvas.boundingBox(), erase = page.getByRole('button', { name: 'Xóa vật thể đã tô' });
  await expect(erase).toBeDisabled();
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5, { steps: 6 });
  await page.mouse.up();
  await expect(erase).toBeEnabled();
  read();
  await expect(canvas).toHaveAttribute('width', '600', { timeout: 20000 });
  await expect(erase).toBeDisabled();
  await page.getByTitle('icon-512.png', { exact: true }).click();
  await expect(erase).toBeEnabled();
});

test('a photo that is taken off the list before it could be shown stays away', async ({ page }) => {
  await page.goto('/');
  const input = page.locator('input[type=file]').first(), canvas = page.locator('main canvas').first();
  await input.setInputFiles(['public/icon-192.png']);
  await expect(canvas).toHaveAttribute('width', '192');
  const box = await canvas.boundingBox();
  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.down();
  await input.setInputFiles(['public/icon-512.png', 'src/assets/studio-portrait-sample.jpg']);
  const arrived = page.getByTitle('icon-512.png', { exact: true });
  await expect(arrived).toHaveCount(1);
  await expect(page.getByTitle('studio-portrait-sample.jpg', { exact: true })).toHaveCount(1); // the rest does not wait
  await page.getByRole('button', { name: 'Xóa icon-512.png khỏi danh sách' }).evaluate(button => button.click());
  await expect(arrived).toHaveCount(0);
  await page.mouse.up();
  await page.waitForTimeout(400);
  await expect(canvas).toHaveAttribute('width', '192');
  await expect(page.locator('[aria-current=true]')).toHaveAttribute('title', 'icon-192.png');
});

test('a photo that is ready while a caption is being typed waits for a pause', async ({ page }) => {
  let read;
  const wait = new Promise(resolve => { read = resolve; });
  await page.route(/heic-to/, async route => { await wait; await route.continue(); });
  await page.goto('/');
  const input = page.locator('input[type=file]').first(), canvas = page.locator('main canvas').first();
  await input.setInputFiles(['public/icon-192.png', 'public/icon-512.png']);
  await page.getByTitle('icon-512.png', { exact: true }).click();
  await page.getByRole('button', { name: 'Chữ & Khung', exact: true }).click();
  await page.getByRole('button', { name: 'Bo góc', exact: true }).click();
  const frame = page.getByRole('checkbox', { name: 'Bật khung' }), text = page.getByPlaceholder('Nhập nội dung chữ...');
  const was = await text.inputValue();
  await input.setInputFiles([{ name: 'IMG_1.HEIC', mimeType: '', buffer: p3Heic }]);
  await expect(page.getByText('Đang chuyển ảnh HEIC…')).toBeVisible();
  await text.focus();
  await text.press('End');
  read();
  await text.pressSequentially(', mùa thu, lá vàng, trời xanh', { delay: 100 });
  await expect(canvas).toHaveAttribute('width', '600');
  await page.getByTitle('icon-512.png', { exact: true }).click();
  await expect(text).toHaveValue(was + ', mùa thu, lá vàng, trời xanh');
  await page.getByTitle('Hoàn tác (Ctrl+Z)').click();
  await expect(text).toHaveValue(was);
  await expect(frame).toBeChecked();
});
