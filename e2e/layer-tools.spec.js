import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { initializeCanvas, readPsd, writePsdBuffer } from 'ag-psd';
import { draftSaved, settle } from './helpers.js';

initializeCanvas(() => { throw new Error('Unexpected canvas'); }, (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));

const W = 240, H = 160, WHITE = [255, 255, 255], RED = [200, 40, 20], BLUE = [20, 60, 200];
const button = (page, name) => page.getByRole('button', { name, exact: true });
const canvas = page => page.locator('main canvas').first();
const fill = (width, height, color) => ({ width, height, data: Uint8ClampedArray.from({ length: width * height * 4 }, (_, i) => [...color, 255][i % 4]) });
const near = (a, b) => a.every((v, c) => Math.abs(v - b[c]) <= 3);
/** Waits until the stage has these colors at these places of the document. */
const shows = (page, places) => expect.poll(() => canvas(page).evaluate((c, [at, w, h]) => at.map(([x, y]) =>
  Array.from(c.getContext('2d').getImageData(Math.floor((x + .5) / w * c.width), Math.floor((y + .5) / h * c.height), 1, 1).data.slice(0, 3))),
[places.map(([at]) => at), W, H]).then(colors => colors.map((color, i) => near(color, places[i][1]) ? 'ok' : color))).toEqual(places.map(() => 'ok'));

async function openLayers(page) {
  await page.goto('/');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Lop.psd', mimeType: 'application/octet-stream',
    buffer: writePsdBuffer({ width: W, height: H, imageData: fill(W, H, WHITE), children: [{ name: 'Nền', imageData: fill(W, H, WHITE) },
      { name: 'Đỏ', left: 20, top: 20, imageData: fill(40, 40, RED) }, { name: 'Xanh', left: 150, top: 100, imageData: fill(60, 40, BLUE) }] }, { noBackground: true }) });
  await expect(canvas(page)).toBeVisible();
  await button(page, 'Thiết kế').click();
  await shows(page, [[[40, 40], RED], [[180, 120], BLUE]]);
}

test('several layers are lined up in one step that undo takes back', async ({ page }) => {
  await openLayers(page);
  await page.getByText('Căn nhiều lớp').click();
  await expect(button(page, 'Căn mép trên')).toBeDisabled();
  for (const name of ['Đỏ', 'Xanh']) await page.getByRole('checkbox', { name, exact: true }).check();
  await button(page, 'Căn mép trên').click();
  await shows(page, [[[40, 40], RED], [[180, 40], BLUE], [[180, 120], WHITE]]);
  await button(page, 'Căn mép phải').click();
  await shows(page, [[[40, 40], WHITE], [[200, 40], BLUE]]);
  for (const _ of [1, 2]) await page.keyboard.press('ControlOrMeta+z');
  await shows(page, [[[40, 40], RED], [[180, 120], BLUE]]);
});

test('a mask saved under a name is used on another layer after a reload, also inverted', async ({ page }) => {
  await openLayers(page);
  await button(page, 'Đỏ').click();
  await expect(page.getByText('Vùng chọn đã lưu')).toHaveCount(0);
  await page.getByLabel('Hình mặt nạ').selectOption('rect');
  await page.getByLabel('Tên vùng chọn').fill('Áo');
  await button(page, 'Lưu mặt nạ này').click();
  await button(page, 'Xóa lớp').click(); // it does not need its layer
  await shows(page, [[[40, 40], WHITE]]);
  await draftSaved(page);
  await page.reload();
  await expect(canvas(page)).toBeVisible();
  await button(page, 'Thiết kế').click();
  await button(page, 'Xanh').click();
  await button(page, 'Áo').click();
  await shows(page, [[[180, 120], WHITE]]); // the blue layer is outside
  await button(page, 'Dùng đảo ngược: Áo').click();
  await shows(page, [[[180, 120], BLUE]]);
  await button(page, 'Xóa vùng chọn: Áo').click();
  await expect(button(page, 'Áo')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(button(page, 'Áo')).toBeVisible();
});

test('a picture becomes a pattern on a layer and is saved in the PSD', async ({ page }) => {
  await openLayers(page);
  await button(page, 'Xanh').click();
  await page.getByText('Hiệu ứng lớp').click();
  // Left half green, right half yellow, 20 pixels wide.
  const tile = Buffer.from(await page.evaluate(() => {
    const c = Object.assign(document.createElement('canvas'), { width: 20, height: 10 }), ctx = c.getContext('2d');
    for (const [color, x] of [['#10a040', 0], ['#f0d020', 10]]) Object.assign(ctx, { fillStyle: color }).fillRect(x, 0, 10, 10);
    return c.toDataURL().split(',')[1];
  }), 'base64');
  const GREEN = [16, 160, 64], YELLOW = [240, 208, 32];
  await page.getByLabel('Phủ họa tiết từ ảnh').setInputFiles({ name: 'Hỏng.png', mimeType: 'image/png', buffer: Buffer.from('x') });
  await expect(page.getByRole('alert')).toBeVisible();
  // What changes while the picture is read stays changed.
  await page.evaluate(() => {
    const { decode } = HTMLImageElement.prototype;
    const waiting = new Promise(resolve => { window.finishReading = () => { HTMLImageElement.prototype.decode = decode; resolve(); }; });
    HTMLImageElement.prototype.decode = function () { return waiting.then(() => decode.call(this)); };
  });
  await page.getByLabel('Phủ họa tiết từ ảnh').setInputFiles({ name: 'Sọc.png', mimeType: 'image/png', buffer: tile });
  await expect(page.getByText('Đang đọc ảnh…')).toBeVisible();
  await page.getByRole('slider', { name: 'Độ hiện của lớp' }).fill('90');
  await page.locator('.design-layer', { hasText: 'Đỏ' }).getByRole('button', { name: 'Ẩn lớp' }).click();
  await page.evaluate(() => window.finishReading());
  await expect(page.getByLabel('Đổi ảnh họa tiết')).toBeAttached();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('slider', { name: 'Độ hiện của lớp' })).toHaveValue('90');
  await expect(button(page, 'Hiện lớp')).toHaveCount(1);
  await expect.poll(() => canvas(page).evaluate((c, w) => {
    const row = c.getContext('2d').getImageData(Math.floor(155 / w * c.width), Math.floor(c.height * .75), Math.floor(50 / w * c.width), 1).data;
    const seen = new Set();
    for (let i = 0; i < row.length; i += 4) seen.add(row[i] < 60 ? 'green' : row[i] > 200 ? 'yellow' : 'other');
    return ['green', 'yellow'].every(color => seen.has(color));
  }, W)).toBe(true);
  await settle(page);
  await button(page, 'Xuất ảnh').click();
  await button(page, 'PSD giữ lớp').click();
  const pending = page.waitForEvent('download');
  await button(page, 'Tải PSD về').click();
  const saved = readPsd(await readFile(await (await pending).path()), { useImageData: true });
  const { pattern } = saved.children.at(-1).effects.patternOverlay;
  expect(pattern.name).toBe('Sọc');
  const source = saved.patterns.find(({ id }) => id === pattern.id);
  expect([source.bounds.w, source.bounds.h]).toEqual([20, 10]);
  expect([...source.data.slice(0, 3)]).toEqual(GREEN);
  expect([...source.data.slice(19 * 4, 19 * 4 + 3)]).toEqual(YELLOW);
});

test('an outline is as thick on the photo in an export of the original size as on the screen', async ({ page }) => {
  await page.goto('/');
  const wide = Buffer.from(await page.evaluate(() => {
    const c = Object.assign(document.createElement('canvas'), { width: 4800, height: 600 });
    Object.assign(c.getContext('2d'), { fillStyle: '#fff' }).fillRect(0, 0, 4800, 600);
    return c.toDataURL().split(',')[1];
  }), 'base64');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Rong.png', mimeType: 'image/png', buffer: wide });
  await expect(canvas(page)).toBeVisible();
  await button(page, 'Thiết kế').click();
  await button(page, 'Khối').click();
  await page.getByText('Hiệu ứng lớp').click();
  await page.getByRole('checkbox', { name: /^Viền/ }).first().check();
  await page.getByLabel(/^Màu · Viền/).fill('#0040ff');
  await page.getByLabel(/^Độ dày · Viền/).fill('20');
  /** How much of the middle row is blue. */
  const share = source => canvas(page).evaluate(async (shown, url) => {
    let c = shown;
    if (url) {
      const image = Object.assign(new Image(), { src: url });
      await image.decode();
      c = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
      c.getContext('2d').drawImage(image, 0, 0);
    }
    const { data } = c.getContext('2d').getImageData(0, c.height >> 1, c.width, 1);
    let blue = 0;
    for (let i = 0; i < data.length; i += 4) blue += data[i] < 60 && data[i + 2] > 200;
    return [c.width, blue / c.width];
  }, source);
  await expect.poll(async () => (await share())[1]).toBeGreaterThan(.01);
  await settle(page);
  const [screen, thick] = await share();
  expect(screen).toBeLessThan(4800);
  await button(page, 'Xuất ảnh').click();
  await page.getByRole('button', { name: /^PNG/ }).click();
  await page.getByRole('button', { name: /^Từ ảnh gốc/ }).click();
  const pending = page.waitForEvent('download');
  await button(page, 'Tải ảnh về').click();
  const [full, exported] = await share('data:image/png;base64,' + (await readFile(await (await pending).path())).toString('base64'));
  expect(full).toBe(4800);
  expect(Math.abs(exported / thick - 1)).toBeLessThan(.06);
});

test('a filter added to a layer is saved as large as the original in a PSD of the original size', async ({ page }) => {
  await page.goto('/');
  const wide = Buffer.from(await page.evaluate(() => {
    const c = Object.assign(document.createElement('canvas'), { width: 4800, height: 600 });
    Object.assign(c.getContext('2d'), { fillStyle: '#fff' }).fillRect(0, 0, 4800, 600);
    return c.toDataURL().split(',')[1];
  }), 'base64');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Rong.png', mimeType: 'image/png', buffer: wide });
  await expect(canvas(page)).toBeVisible();
  await button(page, 'Thiết kế').click();
  const chooser = page.waitForEvent('filechooser');
  await button(page, 'Thêm ảnh vào thiết kế').click();
  await (await chooser).setFiles('src/assets/studio-portrait-sample.jpg');
  await page.getByText('Bộ lọc thông minh', { exact: true }).click();
  await page.getByLabel('Thêm bộ lọc').selectOption('gaussian blur');
  await settle(page);
  const screen = await canvas(page).evaluate(c => c.width);
  expect(screen).toBeLessThan(4800);
  await button(page, 'Xuất ảnh').click();
  await button(page, 'PSD giữ lớp').click();
  await page.getByRole('button', { name: /^Từ ảnh gốc/ }).click();
  const pending = page.waitForEvent('download');
  await button(page, 'Tải PSD về').click();
  const saved = readPsd(await readFile(await (await pending).path()), { useImageData: true });
  expect(saved.width).toBe(4800);
  expect(saved.children[1].placedLayer.filter.list[0].filter.radius.value).toBeCloseTo(5 * 4800 / screen, 1);
});

test('grain is as strong in an export of the original size as on the screen', async ({ page }) => {
  await page.goto('/');
  const gray = Buffer.from(await page.evaluate(() => {
    const c = Object.assign(document.createElement('canvas'), { width: 4800, height: 600 });
    Object.assign(c.getContext('2d'), { fillStyle: '#787878' }).fillRect(0, 0, 4800, 600);
    return c.toDataURL().split(',')[1];
  }), 'base64');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Xam.png', mimeType: 'image/png', buffer: gray });
  await expect(canvas(page)).toBeVisible();
  await button(page, 'Chỉnh màu').click();
  /** How much the brightness varies when the picture is as large as on the screen. */
  const grain = source => canvas(page).evaluate(async (shown, url) => {
    let c = shown;
    if (url) {
      const image = Object.assign(new Image(), { src: url });
      await image.decode();
      c = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
      c.getContext('2d').drawImage(image, 0, 0);
    }
    const times = c.width / shown.width, W = 1200, H = 150;
    const { data } = c.getContext('2d').getImageData(0, 0, W * times, H * times);
    let sum = 0, squares = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let value = 0;
      for (let v = 0; v < times; v++) for (let u = 0; u < times; u++) value += data[((y * times + v) * W * times + x * times + u) * 4] / times ** 2;
      sum += value;
      squares += value ** 2;
    }
    return Math.sqrt(squares / (W * H) - (sum / (W * H)) ** 2);
  }, source);
  await page.getByRole('slider', { name: 'Nhiễu hạt phim (Grain)' }).fill('60');
  await expect.poll(() => grain()).toBeGreaterThan(4);
  await settle(page);
  const shown = await grain();
  await button(page, 'Xuất ảnh').click();
  await page.getByRole('button', { name: /^PNG/ }).click();
  await page.getByRole('button', { name: /^Từ ảnh gốc/ }).click();
  const pending = page.waitForEvent('download');
  await button(page, 'Tải ảnh về').click();
  const exported = await grain('data:image/png;base64,' + (await readFile(await (await pending).path())).toString('base64'));
  expect(exported / shown).toBeGreaterThan(.8);
  expect(exported / shown).toBeLessThan(1.15);
});
