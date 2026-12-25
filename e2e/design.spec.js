import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { openSample, draftSaved, settle, stagePixels, changedShare } from './helpers.js';

const button = (page, name) => page.getByRole('button', { name, exact: true });
async function blank(page) {
  await page.goto('/');
  await page.getByText('Tạo thiết kế hoặc ghép ảnh').click();
  await page.getByRole('button', { name: /Vuông/ }).click();
  await expect(page.locator('main canvas')).toHaveAttribute('width', '1080');
}
async function color(page, x = 0.5, y = 0.5) {
  return page.locator('main canvas').evaluate((canvas, [a, b]) => {
    const pixel = canvas.getContext('2d').getImageData(canvas.width * a, canvas.height * b, 1, 1);
    return Array.from(pixel.data).slice(0, 3);
  }, [x, y]);
}
async function upload(page, label, files) {
  const pending = page.waitForEvent('filechooser');
  await button(page, label).click();
  await (await pending).setFiles(files);
}

test('layer moves and mask strokes each undo as one change', async ({ page }) => {
  await blank(page);
  await button(page, 'Khối').click();
  const amber = [255, 191, 36];
  const white = [255, 255, 255];
  await expect.poll(() => color(page)).toEqual(amber);
  const thumbnail = page.locator('section[aria-label="Danh sách ảnh"] canvas').first();
  await expect.poll(() => thumbnail.evaluate(c =>
    Array.from(c.getContext('2d').getImageData(c.width / 2, c.height / 2, 1, 1).data).slice(0, 3)
  )).toEqual(amber);
  const box = await page.locator('main canvas').boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + box.width * 0.25, y, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => color(page)).toEqual(white);
  await expect.poll(() => color(page, 0.75)).toEqual(amber);
  await page.getByTitle('Hoàn tác (Ctrl+Z)').click();
  await expect.poll(() => color(page)).toEqual(amber);
  await button(page, 'Tô ẩn').click();
  await page.mouse.click(x, y);
  await expect.poll(() => color(page)).toEqual(white);
  await button(page, 'Tô hiện').click();
  await page.mouse.click(x, y);
  await expect.poll(() => color(page)).toEqual(amber);
  await page.getByTitle('Hoàn tác (Ctrl+Z)').click();
  await expect.poll(() => color(page)).toEqual(white);
});

test('collage keeps a replaced photo and its mask through reload and PNG export', async ({ page }) => {
  await blank(page);
  const sample = 'src/assets/studio-portrait-sample.jpg';
  await upload(page, 'Thêm ảnh vào thiết kế', [sample, sample]);
  await expect(button(page, 'Ẩn lớp')).toHaveCount(2);
  await page.getByLabel('Hình mặt nạ').selectOption('ellipse');
  await upload(page, 'Thay ảnh', 'public/icon-192.png');
  await expect(page.getByRole('button', { name: 'icon-192.png' })).toBeVisible();
  const white = [255, 255, 255];
  await expect.poll(() => color(page, 0.98, 0.02)).toEqual(white);
  await expect.poll(() => color(page, 0.75, 0.4)).not.toEqual(white);
  await draftSaved(page);
  await page.reload();
  await button(page, 'Thiết kế').click();
  await expect(page.getByRole('button', { name: 'icon-192.png' })).toBeVisible();
  await expect.poll(() => color(page, 0.98, 0.02)).toEqual(white);
  await button(page, 'Xuất ảnh').click();
  const dialog = page.getByRole('dialog', { name: 'Xuất ảnh' });
  await dialog.getByRole('button', { name: /^PNG/ }).click();
  const wait = page.waitForEvent('download');
  await button(dialog, 'Tải ảnh về').click();
  const bytes = await readFile(await (await wait).path());
  const pixels = await page.evaluate(async data => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + data;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    return [[0.75, 0.4], [0.98, 0.02], [0.25, 0.5]].map(([x, y]) =>
      Array.from(ctx.getImageData(img.width * x, img.height * y, 1, 1).data).slice(0, 3));
  }, bytes.toString('base64'));
  expect(pixels[0]).toEqual([255, 191, 36]);
  expect(pixels[1]).toEqual(white);
  expect(pixels[2]).not.toEqual(white);
});

test('quick portrait changes color and skin with one undo', async ({ page }) => {
  await page.route('https://**/*', route => route.abort());
  await openSample(page);
  const before = await stagePixels(page);
  await page.getByRole('button', { name: /Da tự nhiên/ }).click();
  await expect.poll(async () => changedShare(before, await stagePixels(page))).toBeGreaterThan(0.05);
  await page.getByTitle('Hoàn tác (Ctrl+Z)').click();
  await expect.poll(async () => changedShare(before, await stagePixels(page))).toBe(0);
});

test('mobile poster text is editable and undoable', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 760 });
  await blank(page);
  await button(page, 'Áp phích').click();
  const title = page.getByLabel('Nội dung chữ');
  await expect(title).toHaveValue('Chiều hạ');
  await title.fill('Tháng tám');
  await title.blur();
  await expect(button(page, 'Tháng tám')).toBeVisible();
  await expect.poll(() => page.locator('aside').evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  await page.getByTitle('Hoàn tác (Ctrl+Z)').click();
  await expect(title).toHaveValue('Chiều hạ');
});

test('a dragged layer snaps to the middle of the page, unless Alt is held', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await blank(page);
  await button(page, 'Khối').click();
  const box = await page.locator('main canvas').first().boundingBox();
  const frame = page.locator('main .border-dashed').first();
  const middle = async () => {
    const at = await frame.boundingBox();
    return [at.x + at.width / 2 - box.x - box.width / 2, at.y + at.height / 2 - box.y - box.height / 2];
  };
  const drag = async (dx, dy) => {
    const [x, y] = await middle();
    const from = [box.x + box.width / 2 + x, box.y + box.height / 2 + y];
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(from[0] + dx, from[1] + dy, { steps: 5 });
  };
  await drag(60, 40);
  await expect(page.locator('[data-snap]')).toHaveCount(0);
  await page.mouse.up();
  await drag(-56, 0);
  await expect(page.locator('[data-snap=x]')).toBeVisible();
  await expect(page.locator('[data-snap=y]')).toHaveCount(0);
  await page.mouse.up();
  await expect(page.locator('[data-snap]')).toHaveCount(0);
  let [x, y] = await middle();
  expect(Math.abs(x)).toBeLessThan(0.6);
  expect(Math.abs(y - 40)).toBeLessThan(0.6);
  await page.keyboard.down('Alt');
  await drag(4, 0);
  await expect(page.locator('[data-snap]')).toHaveCount(0);
  await page.mouse.up();
  await page.keyboard.up('Alt');
  [x, y] = await middle();
  expect(Math.abs(x - 4)).toBeLessThan(0.6);
  // A plain click leaves it beside the line.
  await page.mouse.click(box.x + box.width / 2 + x, box.y + box.height / 2 + y);
  expect(Math.abs((await middle())[0] - 4)).toBeLessThan(0.6);

  // A second layer lines up with the first one, away from the middle of the page.
  await drag(80, 0);
  await page.mouse.up();
  const first = (await middle())[0];
  await button(page, 'Khối').click();
  await expect.poll(async () => Math.abs((await middle())[0])).toBeLessThan(0.6);
  await drag(first + 3, 100);
  await expect(page.locator('[data-snap=x]')).toBeVisible();
  await page.mouse.up();
  expect(Math.abs((await middle())[0] - first)).toBeLessThan(0.6);
});

test('moving a layer slider past its end does not keep the draft from being saved', async ({ page }) => {
  await blank(page);
  await upload(page, 'Thêm ảnh vào thiết kế', 'public/icon-192.png');
  const height = page.getByRole('slider', { name: 'Chiều cao' });
  await height.press('End');
  await height.press('End');
  await draftSaved(page);
  await page.reload();
  await button(page, 'Thiết kế').click();
  await expect(height).toHaveValue('200');
});

test('one broken file among the added photos is named and does not keep the others out', async ({ page }) => {
  await blank(page);
  const broken = { name: 'Hong.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('chữ') };
  const good = { name: 'Lanh.png', mimeType: 'image/png', buffer: await readFile('public/icon-192.png') };
  await upload(page, 'Thêm ảnh vào thiết kế', [good, broken, { ...good, name: 'Lanh-2.png' }]);
  await expect(button(page, 'Ẩn lớp')).toHaveCount(2);
  await expect(page.getByRole('alert').filter({ hasText: 'Hong.jpg — ' })).toBeVisible();
  await upload(page, 'Thêm ảnh vào thiết kế', [broken]);
  await expect(page.getByRole('alert').filter({ hasText: 'Hong.jpg — ' })).toBeVisible();
  await upload(page, 'Thêm ảnh vào thiết kế', [good]);
  await expect(button(page, 'Ẩn lớp')).toHaveCount(3);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('the arrow keys move the chosen layer in one undo step, and Delete removes it', async ({ page }) => {
  await blank(page);
  await button(page, 'Khối').click();
  const amber = [255, 191, 36], white = [255, 255, 255];
  await expect.poll(() => color(page)).toEqual(amber);
  const left = () => page.locator('main canvas').evaluate(canvas => {
    const { data } = canvas.getContext('2d').getImageData(0, canvas.height / 2, canvas.width, 1);
    for (let x = 0; x < canvas.width; x++) if (data[4 * x + 2] < 100) return x;
  });
  const start = await left();
  await page.keyboard.down('ArrowRight');
  await page.keyboard.down('ArrowRight');
  await page.keyboard.up('ArrowRight');
  await expect.poll(left).toBe(start + 2);
  await page.keyboard.press('Shift+ArrowLeft');
  await expect.poll(left).toBe(start - 8);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(left).toBe(start + 2);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(left).toBe(start);
  // A slider keeps its own arrow keys.
  const width = page.getByRole('slider', { name: 'Chiều rộng' });
  const before = Number(await width.inputValue());
  await width.press('ArrowRight');
  await expect(width).toHaveValue(String(before + 1));
  await page.keyboard.press('Delete');
  await expect(button(page, 'Ẩn lớp')).toHaveCount(1);
  await width.blur();
  // Undo while the key is still down takes back the move, not the edit before it.
  await expect.poll(left).toBeLessThan(start);
  const moved = await left();
  await page.keyboard.down('ArrowRight');
  await expect.poll(left).toBe(moved + 1);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(left).toBe(moved);
  await page.keyboard.up('ArrowRight');
  await expect(width).toHaveValue(String(before + 1));
  // Nor do the keys reach the page behind a dialog, wherever the focus is.
  await button(page, 'Cài đặt và phím tắt').click();
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press('Delete');
  await page.keyboard.press('ArrowRight');
  await button(page, 'Đóng cài đặt').click();
  await expect(button(page, 'Ẩn lớp')).toHaveCount(1);
  expect(await left()).toBe(moved);
  await button(page, 'Khóa lớp').click();
  await page.keyboard.press('Delete');
  await expect(button(page, 'Ẩn lớp')).toHaveCount(1);
  await button(page, 'Mở khóa lớp').click();
  await page.keyboard.press('Backspace');
  await expect(button(page, 'Ẩn lớp')).toHaveCount(0);
  await expect.poll(() => color(page)).toEqual(white);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => color(page)).toEqual(amber);
});

test('leaving the editor of a layer with edits asks once more', async ({ page }) => {
  await blank(page);
  await upload(page, 'Thêm ảnh vào thiết kế', 'public/icon-192.png');
  await button(page, 'Mở nội dung').click();
  const dialog = page.getByRole('dialog', { name: 'Nội dung Smart Object' });
  await dialog.getByRole('button', { name: 'Khối', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(dialog.getByText('Nội dung vừa sửa chưa được áp dụng.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Hoàn tác' }).click();
  await expect(dialog.getByText('Nội dung vừa sửa chưa được áp dụng.')).toHaveCount(0);
  // Closing the file picker is not leaving.
  const cancelPicker = () => dialog.locator('input[type=file]').first().dispatchEvent('cancel', { bubbles: true });
  await cancelPicker();
  await expect(dialog.getByText('Nội dung vừa sửa chưa được áp dụng.')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Chữ', exact: true }).click();
  await dialog.getByRole('button', { name: 'Áp dụng nội dung' }).click();
  await expect(dialog).toHaveCount(0);
  await button(page, 'Mở nội dung').click();
  // Nor does Escape, even held down, drop what is still being typed.
  await dialog.getByLabel('Nội dung chữ').fill('Dang go');
  for (let i = 0; i < 4; i++) await page.keyboard.press('Escape');
  await expect(dialog.getByText('Nội dung vừa sửa chưa được áp dụng.')).toBeVisible();
  await expect(dialog.getByLabel('Nội dung chữ')).toHaveValue('Dang go');
  await cancelPicker();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Bỏ chỉnh sửa' }).click();
  await expect(dialog).toHaveCount(0);
  await button(page, 'Mở nội dung').click();
  await expect(dialog.getByLabel('Nội dung chữ')).toHaveValue('Lên Màu');
  // One press and one click are enough while the cursor is still in the text.
  await dialog.getByLabel('Nội dung chữ').fill('Dang go');
  await page.keyboard.press('Escape');
  await dialog.getByRole('button', { name: 'Bỏ chỉnh sửa' }).click();
  await expect(dialog).toHaveCount(0);
  await button(page, 'Mở nội dung').click();
  // More edits than can be undone still count as edits.
  for (let i = 0; i < 21; i++) await dialog.getByRole('button', { name: 'Tròn', exact: true }).click();
  const undo = dialog.getByRole('button', { name: 'Hoàn tác' });
  for (let i = 0; i < 19; i++) await undo.click();
  await expect(undo).toBeDisabled();
  await page.keyboard.press('Escape');
  await dialog.getByRole('button', { name: 'Bỏ chỉnh sửa' }).click();
  await expect(dialog).toHaveCount(0);
  // Looking at the text is not an edit.
  await button(page, 'Mở nội dung').click();
  await dialog.getByLabel('Nội dung chữ').click();
  await dialog.getByRole('button', { name: 'Hủy' }).click();
  await expect(dialog).toHaveCount(0);
});

test('text is drawn again when its font arrives after the picture', async ({ page }) => {
  await blank(page);
  await button(page, 'Chữ').click();
  const right = await settle(page);
  await draftSaved(page);
  let arrive;
  const late = new Promise(resolve => { arrive = resolve; });
  await page.route(/\.woff2/, async route => { await late; await route.continue(); });
  await page.reload();
  await expect(page.locator('main canvas')).toBeVisible();
  expect(changedShare(right, await settle(page))).toBeGreaterThan(0);
  arrive();
  await expect.poll(async () => changedShare(right, await stagePixels(page))).toBe(0);
});
