import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { draftSaved } from './helpers.js';

async function album(page, colors = [80, 45, 182]) {
  await page.goto('/');
  await expect(page.getByText('Đang mở bản nháp…')).toHaveCount(0);
  await page.evaluate(async levels => {
    const dt = new DataTransfer();
    const c = document.createElement('canvas');
    c.width = 320;
    c.height = 200;
    const ctx = c.getContext('2d');
    for (const [index, value] of levels.entries()) {
      ctx.fillStyle = 'rgb(' + [value, value, value].join(',') + ')';
      ctx.fillRect(0, 0, c.width, c.height);
      const blob = await new Promise(resolve => c.toBlob(resolve));
      dt.items.add(new File([blob], 'photo-' + index + '.png', { type: 'image/png' }));
    }
    document.querySelector('main').dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: dt }));
  }, colors);
  await expect(page.getByTitle(`photo-${colors.length - 1}.png`, { exact: true })).toHaveCount(1, { timeout: 30000 });
  await expect(page.locator('main canvas')).toBeVisible();
}
const exposure = page => page.getByRole('slider', { name: 'Phơi sáng (Exposure)' });
const pixel = page => page.locator('main canvas').evaluate(c => c.getContext('2d').getImageData(40, 40, 1, 1).data[0]);
const select = (page, index) => page.getByTitle('photo-' + index + '.png', { exact: true }).click({ position: { x: 28, y: 28 } });
const sync = page => page.getByRole('button', { name: /^Đồng bộ \(/ }).click();
async function prepare(page) {
  const dialog = page.getByRole('dialog', { name: 'Cân màu album' });
  await dialog.getByRole('button', { name: /^Xem thử/ }).click();
  const apply = dialog.getByRole('button', { name: /^Áp dụng/ });
  await expect(apply).toBeEnabled();
  return apply;
}

test('previews follow the current photo, strength and cancel preserve a single undo step', async ({ page }) => {
  await album(page);
  const thumb = page.locator('[data-preset-preview="original"]');
  await thumb.scrollIntoViewIfNeeded();
  const sample = () => thumb.evaluate(c => c.getContext('2d').getImageData(10, 10, 1, 1).data[0]);
  await expect.poll(sample).toBe(80);
  await select(page, 1);
  await thumb.scrollIntoViewIfNeeded();
  await expect.poll(sample).toBe(45);
  await page.getByTitle('Studio Trong Trẻo').click();
  const strength = page.getByRole('slider', { name: 'Cường độ preset' });
  await strength.press('Home');
  await expect(exposure(page)).toHaveValue('0');
  await strength.press('End');
  await expect(exposure(page)).toHaveValue('10');
  await page.getByTitle('Cưới Hàn Quốc').click();
  await page.getByText('Hủy thử màu').click();
  await expect(exposure(page)).toHaveValue('0');
  await expect(page.getByTitle('Hoàn tác (Ctrl+Z)')).toBeDisabled();
  await page.getByTitle('Studio Trong Trẻo').click();
  await strength.press('PageDown');
  await page.getByText('Áp dụng màu').click();
  await expect(exposure(page)).toHaveValue('9');
  await page.getByTitle('Hoàn tác (Ctrl+Z)').click();
  await expect(exposure(page)).toHaveValue('0');
});

test('import, search without accents, export, and reference matching with CPU fallback', async ({ page }) => {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      return type === 'webgl2' ? null : original.call(this, type, ...args);
    };
  });
  await album(page, [80]);
  const preset = { name: 'Đồi núi', values: { exposure: 22 } };
  const contents = JSON.stringify({ format: 'lk-magic-presets', version: 1, presets: [preset] });
  await page.getByLabel('Tệp preset JSON').setInputFiles({ name: 'test.json', mimeType: 'application/json', buffer: Buffer.from(contents) });
  await page.getByLabel('Tìm preset').fill('doi nui');
  await page.getByTitle('Đồi núi', { exact: true }).click();
  await expect(exposure(page)).toHaveValue('22');
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByLabel('Xuất preset cá nhân JSON').click()]);
  expect(JSON.parse(await readFile(await file.path(), 'utf8')).presets[0]).toMatchObject(preset);
  await page.getByText('Áp dụng màu').click();
  const sample = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.getContext('2d').fillStyle = 'rgb(160,160,160)';
    c.getContext('2d').fillRect(0, 0, 300, 150);
    return c.toDataURL().split(',')[1];
  });
  await page.getByLabel('Ảnh tham chiếu màu').setInputFiles({ name: 'reference.png', mimeType: 'image/png', buffer: Buffer.from(sample, 'base64') });
  await expect(exposure(page)).toHaveValue('55');
  await expect.poll(() => pixel(page)).toBe(160);
  await page.getByText('Hủy thử màu').click();
  await expect(exposure(page)).toHaveValue('22');
});

test('adaptive color skips unselected images and undo leaves later manual edits alone', async ({ page }) => {
  await album(page);
  await page.getByLabel('Chọn photo-1.png để cân màu album').check();
  await sync(page);
  await (await prepare(page)).click();
  await expect(page.getByText('Hoàn tác đồng bộ (1)')).toBeVisible();
  await select(page, 1);
  await expect(exposure(page)).not.toHaveValue('0');
  await select(page, 2);
  await expect(exposure(page)).toHaveValue('0');
  await page.getByText('Hoàn tác đồng bộ (1)').click();
  await select(page, 1);
  await expect(exposure(page)).toHaveValue('0');
  await sync(page);
  await page.getByRole('radio', { name: /Tự động từng ảnh/ }).check();
  await (await prepare(page)).click();
  await exposure(page).press('End');
  await page.getByText('Hoàn tác đồng bộ (1)').click();
  await expect(exposure(page)).toHaveValue('100');
});

test('30-photo analysis can be cancelled before commit', async ({ page }) => {
  await album(page, Array.from({ length: 30 }, (_, i) => 50 + i * 3));
  await sync(page);
  // Hold one decode in flight so a fast machine cannot finish before the click.
  await page.evaluate(() => {
    const decode = window.createImageBitmap;
    window.createImageBitmap = async (...args) => {
      if (args[1]?.resizeWidth === 320) await new Promise(resolve => { window.resumeDecode = resolve; });
      return decode(...args);
    };
  });
  const modal = page.getByRole('dialog');
  await modal.getByRole('button', { name: /^Xem thử/ }).click();
  await page.waitForFunction(() => !!window.resumeDecode);
  await modal.getByText('Hủy xử lý').click();
  await page.evaluate(() => window.resumeDecode());
  await expect(modal.getByText(/Chưa thay đổi ảnh nào/)).toBeVisible();
  await expect(modal.getByRole('button', { name: /^Áp dụng/ })).toBeDisabled();
  await modal.getByText('Đóng', { exact: true }).click();
  await select(page, 29);
  await expect.poll(() => pixel(page)).toBe(137);
});

test('unopened album colors survive draft reload and match the exported PNGs', async ({ page }) => {
  await album(page);
  await page.getByTitle('Studio Trong Trẻo').click();
  await sync(page);
  const apply = await prepare(page);
  await expect(page.locator('dialog figure')).toHaveCount(3);
  await apply.click();
  await draftSaved(page);
  await page.reload();
  await expect(page.locator('main canvas')).toBeVisible();
  await page.getByRole('button', { name: 'Xuất ảnh', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Xuất ảnh' });
  await dialog.getByRole('button', { name: /^Tất cả/ }).click();
  await dialog.getByRole('button', { name: /^PNG/ }).click();
  await dialog.getByRole('button', { name: 'Tạo ZIP' }).click();
  const [file] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Tải ZIP' }).click()]);
  const zip = await readFile(await file.path());
  const entries = [];
  for (let offset = 0; zip.readUInt32LE(offset) === 0x04034b50;) {
    const size = zip.readUInt32LE(offset + 18);
    const start = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28);
    entries.push(zip.subarray(start, start + size).toString('base64'));
    offset = start + size;
  }
  expect(entries).toHaveLength(3);
  const pixels = await page.evaluate(async files => Promise.all(files.map(async base64 => {
    const image = await createImageBitmap(await (await fetch('data:image/png;base64,' + base64)).blob());
    const c = document.createElement('canvas');
    c.getContext('2d').drawImage(image, 0, 0);
    image.close();
    return c.getContext('2d').getImageData(40, 40, 1, 1).data[0];
  })), entries);
  await page.keyboard.press('Escape');
  expect(pixels[1]).toBeGreaterThan(45);
  expect(pixels[2]).toBeLessThan(182);
  for (const i of [1, 2]) {
    await select(page, i);
    await expect.poll(() => pixel(page)).toBe(pixels[i]);
  }
});

test('a 30-photo album finishes with three previews and keeps one undo for the group', async ({ page }) => {
  await album(page, Array.from({ length: 30 }, (_, i) => 50 + i * 3));
  await sync(page);
  await page.getByRole('radio', { name: /Tự động từng ảnh/ }).check();
  const apply = await prepare(page);
  await expect(page.locator('dialog figure')).toHaveCount(3);
  await apply.click();
  await expect(exposure(page)).not.toHaveValue('0');
  await select(page, 29);
  await expect(exposure(page)).not.toHaveValue('0');
  await page.getByText('Hoàn tác đồng bộ (30)').click();
  await expect(exposure(page)).toHaveValue('0');
  await select(page, 0);
  await expect(exposure(page)).toHaveValue('0');
});

test('repeated album previews leave no decoded images behind', async ({ page }) => {
  await album(page, Array.from({ length: 30 }, (_, i) => 50 + i * 3));
  const cdp = await page.context().newCDPSession(page);
  const countNodes = async () => {
    for (let i = 0; i < 4; i++) {
      await cdp.send('HeapProfiler.collectGarbage');
      await page.waitForTimeout(100);
    }
    return (await cdp.send('Memory.getDOMCounters')).nodes;
  };
  const run = async () => {
    await sync(page);
    await prepare(page);
    await page.getByLabel('Đóng cân màu album').click();
  };
  await run();
  const before = await countNodes();
  for (let i = 0; i < 4; i++) await run();
  // A leaked probe per photo would add about 700 nodes here.
  expect(await countNodes() - before).toBeLessThan(200);
});

test('favorites persist, mobile previews scroll horizontally and comparison works', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 720 });
  await album(page, [65]);
  await page.getByRole('button', { name: 'Chỉnh màu', exact: true }).click();
  const grid = page.getByLabel('Thư viện preset', { exact: true });
  await expect.poll(() => grid.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  await page.getByTitle('Studio Trong Trẻo').locator('..').getByRole('button', { name: 'Yêu thích' }).click();
  await page.getByRole('button', { name: 'Đóng bảng điều chỉnh' }).click();
  await draftSaved(page);
  await page.reload();
  await expect(page.locator('main canvas')).toBeVisible();
  await page.getByRole('button', { name: 'Chỉnh màu', exact: true }).click();
  await page.getByLabel('Nhóm preset').selectOption('favorites');
  await expect(grid.locator('canvas')).toHaveCount(1);
  await page.getByTitle('Studio Trong Trẻo').click();
  const split = page.getByRole('button', { name: 'Trước / Sau', exact: true });
  await split.click();
  await expect(split).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test('a library larger than the cache finishes without repaint loops when visibility tracking is unavailable', async ({ page }) => {
  await page.addInitScript(() => {
    window.IntersectionObserver = undefined;
    window.duplicatePreviewJobs = 0;
    const send = Worker.prototype.postMessage;
    const jobs = new WeakMap();
    Worker.prototype.postMessage = function (message, ...args) {
      if (message?.id && message.values) {
        if (!jobs.has(this)) jobs.set(this, new Set());
        const seen = jobs.get(this);
        if (seen.has(message.id)) window.duplicatePreviewJobs++;
        seen.add(message.id);
      }
      return send.call(this, message, ...args);
    };
  });
  await album(page, [80]);
  const presets = Array.from({ length: 60 }, (_, i) => ({ name: 'Test ' + i, values: { exposure: i } }));
  const contents = JSON.stringify({ format: 'lk-magic-presets', version: 1, presets });
  await page.getByLabel('Tệp preset JSON').setInputFiles({
    name: 'large.json', mimeType: 'application/json', buffer: Buffer.from(contents),
  });
  await expect(page.locator('[data-preset-preview]:not([width="1"])')).toHaveCount(60);
  expect(await page.evaluate(() => window.duplicatePreviewJobs)).toBe(0);
});

test('large libraries bound canvas count and search covers every page', async ({ page }) => {
  await album(page, [80]);
  const presets = Array.from({length: 130}, (_, i) => ({ name: 'Tông số ' + i, values: {exposure: i % 40} }));
  const contents = JSON.stringify({format: 'lk-magic-presets', version: 1, presets});
  await page.getByLabel('Tệp preset JSON').setInputFiles({
    name: 'many.json', mimeType: 'application/json', buffer: Buffer.from(contents),
  });
  const thumbs = page.locator('[data-preset-preview]');
  await expect(thumbs).toHaveCount(60);
  const next = page.getByRole('button', {name:'Tiếp ›'});
  await next.click();
  await next.click();
  await expect(thumbs).toHaveCount(10);
  await page.getByLabel('Tìm preset').fill('tong so 74');
  await expect(thumbs).toHaveCount(1);
  await page.getByTitle('Tông số 74', {exact:true}).click();
  await expect(exposure(page)).toHaveValue('34');
  await page.getByLabel('Tìm preset').clear();
  await expect(page.getByTitle('Tông số 0', {exact:true})).toBeVisible();
});

test('an album with a JPEG that was not copied completely, and a file that is no picture, still gets its colours', async ({ page }) => {
  await page.goto('/');
  const whole = Buffer.from(await page.evaluate(() => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 600, height: 400 }), ctx = canvas.getContext('2d');
    for (let x = 0; x < 600; x += 3) for (let y = 0; y < 400; y += 3) Object.assign(ctx, { fillStyle: `hsl(${x * y % 360} 60% 50%)` }).fillRect(x, y, 3, 3);
    return canvas.toDataURL('image/jpeg').split(',')[1];
  }), 'base64');
  await page.locator('input[type=file]').first().setInputFiles([['Du.jpg', whole], ['Hong.jpg', Buffer.from('chữ')], ['Thieu.jpg', whole.subarray(0, whole.length / 2)]]
    .map(([name, buffer]) => ({ name, mimeType: 'image/jpeg', buffer })));
  await expect(page.locator('main canvas')).toHaveAttribute('width', '600');
  await expect(page.getByText(/^Hong\.jpg — Tệp bị hỏng/)).toBeVisible();
  await page.getByTitle('Studio Trong Trẻo').click();
  await sync(page);
  const apply = await prepare(page);
  await expect(page.locator('dialog figure')).toHaveCount(2);
  await expect(apply).toHaveText('Áp dụng 2 ảnh');
  await apply.click();
  await expect(page.getByRole('dialog', { name: 'Cân màu album' })).toHaveCount(0);
  await page.getByTitle('Thieu.jpg').click();
  await expect(page.getByText(/^Tệp ảnh này có thể bị thiếu dữ liệu/)).toBeVisible();
  await expect(exposure(page)).not.toHaveValue('0');
});

test('a photo removed by mistake comes back in its place with its edits and undo steps, also the last one', async ({ page }) => {
  await album(page);
  await select(page, 1);
  await exposure(page).press('End');
  await expect.poll(() => pixel(page)).toBeGreaterThan(100);
  const edited = await pixel(page);
  const remove = name => page.getByRole('button', { name: `Xóa ${name} khỏi danh sách` });
  const names = () => page.locator('section[aria-label="Danh sách ảnh"] button[title^="photo-"]').evaluateAll(all => all.map(({ title }) => title));
  await remove('photo-1.png').click();
  expect(await names()).toEqual(['photo-0.png', 'photo-2.png']);
  await remove('photo-2.png').click();
  await remove('photo-0.png').click();
  await expect(page.getByRole('button', { name: 'Dùng ảnh mẫu' })).toBeVisible();
  const back = page.getByRole('button', { name: 'Lấy lại' });
  for (let i = 0; i < 3; i++) await back.click();
  await expect(back).toHaveCount(0);
  expect(await names()).toEqual(['photo-0.png', 'photo-1.png', 'photo-2.png']);
  await expect(exposure(page)).toHaveValue('100');
  await expect.poll(() => pixel(page)).toBe(edited);
  await draftSaved(page);
  await page.reload();
  await expect(exposure(page)).toHaveValue('100');
  await page.getByTitle('Hoàn tác (Ctrl+Z)').click();
  await expect(exposure(page)).toHaveValue('0');
  await select(page, 2);
  await expect.poll(() => pixel(page)).toBe(182);
});

test('comma and full stop go to the previous and the next photo, but not while typing', async ({ page }) => {
  await album(page);
  const active = page.locator('section[aria-label="Danh sách ảnh"] button[aria-current="true"]');
  await select(page, 1);
  await page.keyboard.press('.');
  await expect(active).toHaveAttribute('title', 'photo-2.png');
  await page.keyboard.press('.');
  await expect(active).toHaveAttribute('title', 'photo-2.png');
  await page.keyboard.press(',');
  await page.keyboard.press(',');
  await expect(active).toHaveAttribute('title', 'photo-0.png');
  await page.getByLabel('Tìm preset').press('.');
  await expect(active).toHaveAttribute('title', 'photo-0.png');
  // Not in the middle of an edit either, which would then have no undo step.
  const undo = page.getByTitle('Hoàn tác (Ctrl+Z)');
  await exposure(page).focus();
  await page.keyboard.down('ArrowRight');
  await page.keyboard.press('.');
  await page.keyboard.up('ArrowRight');
  await expect(active).toHaveAttribute('title', 'photo-0.png');
  await expect(undo).toBeEnabled();
  const box = await exposure(page).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2);
  await page.keyboard.press('.');
  await expect(active).toHaveAttribute('title', 'photo-0.png');
  await page.mouse.up();
  await undo.click();
  await expect(exposure(page)).toHaveValue('1');
  await exposure(page).focus();
  // macOS never reports the release of a key let go while Cmd is down.
  await exposure(page).dispatchEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true });
  await page.keyboard.press('Meta');
  await page.keyboard.press('.');
  await expect(active).toHaveAttribute('title', 'photo-1.png');
});
