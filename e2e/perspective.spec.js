import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { initializeCanvas, readPsd, writePsdBuffer } from 'ag-psd';
import { jpeg, tiff } from '../tests/exifFixture.js';
import { draftSaved, dropCanvas, settle } from './helpers.js';

initializeCanvas(() => { throw new Error('Unexpected canvas'); }, (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));

const button = (page, name) => page.getByRole('button', { name, exact: true });
const stage = page => page.locator('main canvas').first();

/** Where the dark line crosses the rows of the photo. */
const crossings = page => stage(page).evaluate(canvas => [20, 200, 380].map(y => {
  const { data } = canvas.getContext('2d').getImageData(0, y, canvas.width, 1);
  let sum = 0, weight = 0;
  for (let x = 0; x < canvas.width; x++) {
    sum += (x + .5) * (255 - data[x * 4]);
    weight += 255 - data[x * 4];
  }
  return Math.round(sum / weight * 10) / 10;
}));

test('a leaning wall becomes upright as previewed, can be undone and survives a reload', async ({ page }) => {
  await page.setViewportSize({ width: 1300, height: 900 });
  await page.goto('/');
  await dropCanvas(page, 'Nha.png', 600, 400, ctx => {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 600, 400);
    ctx.lineWidth = 12;
    ctx.beginPath();
    ctx.moveTo(150, 400);
    ctx.lineTo(300 - 150 * .85 / 1.15, 0); // what half the strength makes upright
    ctx.stroke();
  });
  await settle(page);
  const before = await crossings(page);
  expect(before[0] - before[2]).toBeGreaterThan(30);
  await button(page, 'Cắt & Xoay').click();
  const box = await stage(page).boundingBox();
  await page.getByRole('slider', { name: 'Phối cảnh dọc' }).fill('50');
  await page.waitForTimeout(200);
  // The line on the screen, from a picture of the stage: the canvas itself is not changed yet.
  const shot = async () => {
    const png = (await page.screenshot({ clip: box })).toString('base64');
    return page.evaluate(async data => {
      const image = await createImageBitmap(await (await fetch('data:image/png;base64,' + data)).blob());
      const canvas = new OffscreenCanvas(image.width, image.height), ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      return [.1, .5, .9].map(at => {
        const { data } = ctx.getImageData(0, Math.round(image.height * at), image.width, 1);
        const dark = [];
        for (let x = 0; x < image.width; x++) if (data[x * 4] < 80 && data[x * 4 + 2] < 80) dark.push(x);
        return dark.reduce((a, b) => a + b, 0) / dark.length / image.width * 600;
      });
    }, png);
  };
  const preview = await shot();
  await button(page, 'Áp dụng phối cảnh').click();
  await expect(button(page, 'Áp dụng phối cảnh')).toHaveCount(0);
  await settle(page);
  const after = await crossings(page);
  for (const x of after) expect(Math.abs(x - 150)).toBeLessThan(0.6);
  const applied = await shot();
  preview.forEach((x, i) => expect(Math.abs(x - applied[i])).toBeLessThan(2));
  await draftSaved(page);
  await page.reload();
  await expect(stage(page)).toBeVisible();
  await settle(page);
  expect(await crossings(page)).toEqual(after);
  await page.getByTitle('Hoàn tác (Ctrl+Z)').click();
  await settle(page);
  expect(await crossings(page)).toEqual(before);
});

test('a corrected 16-bit photo is exported from its 16-bit pixels', async ({ page }) => {
  const width = 400, height = 240, data = new Uint16Array(width * height * 4);
  for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i += 4) data.set([1000 + x * 100, 1000 + y * 100, 9000, 65535], i);
  const image = { width, height, data };
  await page.goto('/');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Nguon.psd', mimeType: 'application/octet-stream',
    buffer: writePsdBuffer({ width, height, bitsPerChannel: 16, imageData: image, children: [{ name: 'Base', imageData: image }] }, { noBackground: true }) });
  await expect(stage(page)).toBeVisible();
  await button(page, 'Cắt & Xoay').click();
  await page.getByRole('slider', { name: 'Phối cảnh ngang' }).fill('-100');
  await button(page, 'Áp dụng phối cảnh').click();
  await expect(button(page, 'Áp dụng phối cảnh')).toHaveCount(0);
  await settle(page);
  await button(page, 'Xuất ảnh').click();
  await button(page, 'PSD giữ lớp').click();
  const pending = page.waitForEvent('download');
  await button(page, 'Tải PSD về').click();
  const saved = readPsd(await readFile(await (await pending).path()), { useImageData: true });
  expect([saved.width, saved.height, saved.bitsPerChannel]).toEqual([width, height, 16]);
  const at = (x, y) => Array.from(saved.children[0].imageData.data.slice((y * width + x) * 4, (y * width + x) * 4 + 2));
  for (const [x, y] of [[20, 30], [200, 120], [380, 200]]) {
    // The formula for one axis: position from -1 to 1, strength 0.3.
    const s = (x + .5) / 200 - 1, t = (y + .5) / 120 - 1, d = 1 + .3 * s;
    const u = ((s + .3) / d + 1) * 200 - .5, v = (t * .7 / d + 1) * 120 - .5;
    const [r, g] = at(x, y);
    expect(Math.abs(r - 1000 - u * 100)).toBeLessThan(40);
    expect(Math.abs(g - 1000 - v * 100)).toBeLessThan(40);
  }
});

test('the preview moves the photo alone, as applying it does, and a crop frame ends it', async ({ page }) => {
  await page.goto('/');
  await dropCanvas(page, 'Nha.png', 600, 400, ctx => {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 600, 400);
    ctx.fillStyle = '#000';
    ctx.fillRect(100, 0, 20, 400);
  });
  await settle(page);
  await button(page, 'Thiết kế').click();
  await button(page, 'Khối').click();
  await settle(page);
  // The layer is the only thing in colour.
  const colored = () => stage(page).evaluate(canvas => {
    const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    let count = 0;
    for (let i = 0; i < data.length; i += 4) if (Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]) > 40) count++;
    return count;
  });
  const layer = await colored();
  expect(layer).toBeGreaterThan(100);
  await button(page, 'Cắt & Xoay').click();
  await expect(page.getByText('chỉ đổi ảnh nền')).toBeVisible();
  const slider = page.getByRole('slider', { name: 'Phối cảnh dọc' });
  const thumbnail = () => page.getByRole('img', { name: 'Nha.png' }).evaluate(canvas => {
    const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    let count = 0;
    for (let i = 0; i < data.length; i += 4) if (Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]) > 40) count++;
    return count;
  });
  const small = await thumbnail();
  expect(small).toBeGreaterThan(10);
  await slider.fill('100');
  await expect.poll(colored).toBe(0);
  expect(await thumbnail()).toBe(small);
  // An export made now has the layer and not the preview.
  await button(page, 'Xuất ảnh').click();
  await expect.poll(colored).toBe(layer);
  await expect(stage(page)).toHaveCSS('transform', 'none');
  await page.keyboard.press('Escape');
  await expect.poll(colored).toBe(0);
  await button(page, 'Áp dụng phối cảnh').click();
  await expect(button(page, 'Áp dụng phối cảnh')).toHaveCount(0);
  await expect.poll(colored).toBe(layer);

  for (const name of ['Tự do', 'Bật khung cắt']) {
    await slider.fill('60');
    await expect(stage(page)).not.toHaveCSS('transform', 'none');
    await button(page, name).click();
    await expect(stage(page)).toHaveCSS('transform', 'none');
    await expect(slider).toHaveValue('0');
    await button(page, 'Đang bật khung cắt').click();
  }
});

test('quick clicks apply each correction once', async ({ page }) => {
  await page.goto('/');
  await dropCanvas(page, 'Nha.png', 1200, 800, ctx => {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 1200, 800);
    ctx.fillStyle = '#000';
    ctx.fillRect(200, 0, 40, 800);
  });
  await settle(page);
  await button(page, 'Cắt & Xoay').click();
  await page.getByRole('slider', { name: 'Phối cảnh dọc' }).fill('60');
  await page.evaluate(() => {
    const click = text => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === text).click();
    ['Áp dụng phối cảnh', 'Lật ngang', 'Áp dụng phối cảnh', 'Lật ngang'].forEach(click);
  });
  await expect(button(page, 'Áp dụng phối cảnh')).toHaveCount(0);
  await settle(page);
  const quick = await crossings(page);
  const undo = page.getByTitle('Hoàn tác (Ctrl+Z)');
  for (let i = 0; i < 3; i++) await undo.click();
  await settle(page);
  await expect(undo).toBeDisabled();
  await page.getByRole('slider', { name: 'Phối cảnh dọc' }).fill('60');
  await button(page, 'Áp dụng phối cảnh').click();
  await expect(button(page, 'Áp dụng phối cảnh')).toHaveCount(0);
  await settle(page);
  (await crossings(page)).forEach((x, i) => expect(Math.abs(x - quick[i])).toBeLessThan(0.2));
});

test('a correction set while the one before is being applied stays on its slider', async ({ page }) => {
  await page.goto('/');
  await dropCanvas(page, 'Nha.png', 3000, 2000, ctx => {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 3000, 2000);
  });
  await settle(page);
  await button(page, 'Cắt & Xoay').click();
  const slider = page.getByRole('slider', { name: 'Phối cảnh dọc' });
  await slider.fill('60');
  await page.evaluate(() => {
    [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Áp dụng phối cảnh').click();
    const input = document.querySelector('input[aria-label="Phối cảnh dọc"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '-40');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(page.getByTitle('Hoàn tác (Ctrl+Z)')).toBeEnabled();
  await expect(slider).toHaveValue('-40');
});

test('a line bent by the lens is previewed as applied, in both halves of a split view', async ({ page }) => {
  await page.setViewportSize({ width: 1300, height: 900 });
  await page.goto('/');
  // At this strength the wall reaches x = 100 all the way down.
  await dropCanvas(page, 'Cong.png', 600, 400, ctx => {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 600, 400);
    ctx.lineWidth = 10;
    ctx.beginPath();
    const square = 300 ** 2 + 200 ** 2, scale = 1 / (1 - .16 * 200 ** 2 / square);
    for (let y = -40; y <= 440; y += 4) {
      const factor = scale * (1 - .16 * (200 ** 2 + (y - 200) ** 2) / square);
      ctx.lineTo(300 - 200 * factor, 200 + (y - 200) * factor);
    }
    ctx.stroke();
  });
  await settle(page);
  const before = await crossings(page);
  expect(before[0] - before[1]).toBeGreaterThan(8);
  await button(page, 'Cắt & Xoay').click();
  const slider = page.getByRole('slider', { name: 'Méo ống kính' });
  await slider.fill('80');
  for (const x of [0, 1, 2]) await expect.poll(async () => Math.abs((await crossings(page))[x] - 100)).toBeLessThan(1);
  await page.getByTitle(/So sánh chia đôi/).first().click();
  await page.waitForTimeout(200);
  for (const x of await crossings(page)) expect(Math.abs(x - 100)).toBeLessThan(1); // the line is in the original half
  await page.getByTitle(/So sánh chia đôi/).first().click();
  await button(page, 'Áp dụng phối cảnh').click();
  await expect(button(page, 'Áp dụng phối cảnh')).toHaveCount(0);
  await settle(page);
  await expect(slider).toHaveValue('0');
  const after = await crossings(page);
  for (const x of after) expect(Math.abs(x - 100)).toBeLessThan(0.6);
  await draftSaved(page);
  await page.reload();
  await expect(stage(page)).toBeVisible();
  await settle(page);
  expect(await crossings(page)).toEqual(after);
});

test('without room for the lens preview the page stays, and the correction can still be applied', async ({ page }) => {
  await page.goto('/');
  await dropCanvas(page, 'Cong.png', 600, 400, ctx => { ctx.fillStyle = '#c04020'; ctx.fillRect(0, 0, 600, 400); });
  await settle(page);
  await button(page, 'Cắt & Xoay').click();
  await page.evaluate(() => {
    const { getImageData } = CanvasRenderingContext2D.prototype;
    window.restore = () => { CanvasRenderingContext2D.prototype.getImageData = getImageData; };
    CanvasRenderingContext2D.prototype.getImageData = () => { throw new RangeError('Out of memory'); };
  });
  await page.getByRole('slider', { name: 'Méo ống kính' }).fill('60');
  await expect(button(page, 'Áp dụng phối cảnh')).toBeVisible();
  await expect(stage(page)).toBeVisible();
  await page.evaluate(() => window.restore());
  await button(page, 'Áp dụng phối cảnh').click();
  await expect(button(page, 'Áp dụng phối cảnh')).toHaveCount(0);
});

test('the lens that a photo names sets the lens slider, and another can be chosen', async ({ page }) => {
  await page.goto('/');
  const picture = Buffer.from(await page.evaluate(() => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 600, height: 400 });
    Object.assign(canvas.getContext('2d'), { fillStyle: '#88a' }).fillRect(0, 0, 600, 400);
    return canvas.toDataURL('image/jpeg').split(',')[1];
  }), 'base64');
  const exif = await new Blob(jpeg(tiff(true, { 0x010f: 'Canon', 0x0110: 'Canon EOS 40D' }, { 0x920a: [17, 1], 0xa434: 'EF-S17-85mm f/4-5.6 IS USM' }))).arrayBuffer();
  await page.locator('input[type=file]').first().setInputFiles({ name: 'May anh.jpg', mimeType: 'image/jpeg', buffer: Buffer.concat([Buffer.from(exif), picture.subarray(2)]) });
  await expect(stage(page)).toBeVisible();
  await settle(page);
  await button(page, 'Cắt & Xoay').click();
  await button(page, 'Sửa méo theo ống kính').click();
  await expect(page.getByLabel('Ống kính', { exact: true })).toHaveValue('Canon EF-S 17-85mm f/4-5.6 IS USM');
  await expect(page.getByLabel('Tiêu cự (mm)')).toHaveValue('17');
  await button(page, 'Tính mức sửa').click();
  const slider = page.getByRole('slider', { name: 'Méo ống kính' });
  await expect(slider).toHaveValue('18');
  await page.getByLabel('Tiêu cự (mm)').fill('300');
  await button(page, 'Tính mức sửa').click();
  await expect(page.getByText(/^Không có số đo cho ống kính/)).toBeVisible();
  await expect(slider).toHaveValue('18');
  await button(page, 'Áp dụng phối cảnh').click();
  await expect(page.getByText(/^Ảnh đã được cắt hoặc nắn/)).toBeVisible(); // it must not be corrected twice
  await expect(button(page, 'Tính mức sửa')).toBeDisabled();
});

test('an exported photo, alone or in an album, says when and with which camera it was taken', async ({ page }) => {
  await page.goto('/');
  const picture = Buffer.from(await page.evaluate(() => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 600, height: 400 });
    Object.assign(canvas.getContext('2d'), { fillStyle: '#88a' }).fillRect(0, 0, 600, 400);
    return canvas.toDataURL('image/jpeg').split(',')[1];
  }), 'base64');
  const exif = Buffer.from(await new Blob(jpeg(tiff(true, { 0x010f: 'Canon', 0x0110: 'Canon EOS 40D' }, { 0x9003: '2023:04:05 06:07:08' }))).arrayBuffer());
  await page.locator('input[type=file]').first().setInputFiles([
    { name: 'Co ngay.jpg', mimeType: 'image/jpeg', buffer: Buffer.concat([exif, picture.subarray(2)]) }, { name: 'Khong ngay.jpg', mimeType: 'image/jpeg', buffer: picture },
  ]);
  await expect(stage(page)).toBeVisible();
  await settle(page);
  const dates = async (ready, press) => {
    if (ready) await button(page, ready).click();
    const pending = page.waitForEvent('download');
    await button(page, press).click();
    return (await readFile(await (await pending).path(), 'latin1')).match(/exif:DateTimeOriginal="[^"]*" tiff:Make="Canon" tiff:Model="Canon EOS 40D"/g);
  };
  const expected = ['exif:DateTimeOriginal="2023-04-05T06:07:08" tiff:Make="Canon" tiff:Model="Canon EOS 40D"'];
  await button(page, 'Xuất ảnh').click();
  await page.getByRole('button', { name: /^JPG/ }).click();
  expect(await dates('', 'Tải ảnh về')).toEqual(expected);
  await button(page, 'Xuất ảnh').click(); // it closes after an export
  await page.getByRole('dialog').getByRole('button', { name: /^Tất cả/ }).click();
  expect(await dates('Tạo ZIP', 'Tải ZIP')).toEqual(expected);
});
