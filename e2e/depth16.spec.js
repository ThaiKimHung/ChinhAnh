import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { initializeCanvas, readPsd, writePsdBuffer } from 'ag-psd';
import { draftSaved, settle } from './helpers.js';

initializeCanvas(() => { throw new Error('Unexpected canvas'); }, (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));

const W = 400, H = 240;
const button = (page, name) => page.getByRole('button', { name, exact: true });
const undo = page => page.getByTitle('Hoàn tác (Ctrl+Z)');
const redo = page => page.getByTitle('Làm lại (Ctrl+Y)');
const stageCanvas = page => page.locator('main canvas').first();

/** A smooth 16-bit gradient (about 61 words per pixel) with a smooth round bump at (90, 120). */
function gradient({ bump = true } = {}) {
  const data = new Uint16Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const d = bump ? Math.max(0, 1 - ((x - 90) ** 2 + (y - 120) ** 2) / 900) : 0;
    for (let c = 0; c < 3; c++) data[(y * W + x) * 4 + c] = 2000 + x * 61 + y * 23 + c * 3001 + Math.round(4000 * d * d);
    data[(y * W + x) * 4 + 3] = 65535;
  }
  return { width: W, height: H, data };
}

function document16(image, names = ['Base']) {
  return writePsdBuffer({ width: W, height: H, bitsPerChannel: 16, imageData: image,
    children: names.map(name => ({ name, imageData: image })) }, { noBackground: true });
}

const psdFile = (name, buffer) => ({ name, mimeType: 'application/octet-stream', buffer });

async function open(page, buffer) {
  await page.goto('/');
  await page.locator('input[type=file]').first().setInputFiles(psdFile('Nguon.psd', buffer));
  await expect(stageCanvas(page)).toBeVisible();
  await settle(page);
}

async function openExport(page) {
  await button(page, 'Xuất ảnh').click();
  await button(page, 'PSD giữ lớp').click();
}

async function exportDoc(page) {
  await openExport(page);
  const pending = page.waitForEvent('download');
  await button(page, 'Tải PSD về').click();
  return readPsd(await readFile(await (await pending).path()), { useImageData: true });
}

/** Drags on the stage through points given in image pixels. */
async function drag(page, points, size = [W, H]) {
  const box = await stageCanvas(page).boundingBox();
  const at = ([x, y]) => [box.x + x * box.width / size[0], box.y + y * box.height / size[1]];
  await page.mouse.move(...at(points[0]));
  await page.mouse.down();
  for (const point of points.slice(1)) await page.mouse.move(...at(point), { steps: 8 });
  await page.mouse.up();
}

async function cloneStroke(page) {
  await button(page, 'Xóa vật thể').click();
  await button(page, 'Nhân bản vùng').click();
  const box = await stageCanvas(page).boundingBox();
  await page.keyboard.down('Alt');
  await page.mouse.click(box.x + 90 * box.width / W, box.y + 120 * box.height / H);
  await page.keyboard.up('Alt');
  await expect(page.getByText(/Đã lấy mẫu/)).toBeVisible();
  await drag(page, [[290, 120], [300, 120]]);
  await expect(undo(page)).toBeEnabled();
}

/** Distance from (x, y) to the horizontal-ish segment a-b. */
function distance(x, y, [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}

/**
 * How the pixels that differ from `source` (shifted by `offset`) look. Content rebuilt from
 * 8-bit samples would put steps of 257 words into the gradient, so `rough` counts red
 * second differences that no smooth 16-bit content has.
 */
function measure(image, source, [ox, oy] = [0, 0]) {
  let changed = 0, deep = 0, rough = 0, worst = 0, largest = 0;
  const data = image.data, row = image.width * 4;
  for (let y = 0; y < image.height; y++) for (let x = 1; x < image.width - 1; x++) {
    const i = y * row + x * 4, j = ((y + oy) * source.width + x + ox) * 4;
    const difference = Math.abs(data[i] - source.data[j]);
    if (difference < 64) continue;
    changed++;
    largest = Math.max(largest, difference);
    if (data[i] % 257) deep++;
    const second = Math.abs(data[i - 4] - 2 * data[i] + data[i + 4]);
    worst = Math.max(worst, second);
    if (second > 128) rough++;
  }
  return { changed, deepShare: deep / changed, roughShare: rough / changed, worst, largest };
}

/** Pixels farther than `reach` from the stroke that are not word-for-word the source. */
function strays(image, source, stroke, reach, [ox, oy] = [0, 0]) {
  let count = 0;
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
    if (distance(x + ox, y + oy, ...stroke) <= reach) continue;
    const i = (y * image.width + x) * 4, j = ((y + oy) * source.width + x + ox) * 4;
    for (let c = 0; c < 4; c++) if (image.data[i + c] !== source.data[j + c]) { count++; break; }
  }
  return count;
}

const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

test('clone stamp keeps 16-bit steps through undo, redo and a draft reload', async ({ page }) => {
  const source = gradient();
  await open(page, document16(source));
  await cloneStroke(page);
  const saved = await exportDoc(page);
  expect(saved.bitsPerChannel).toBe(16);
  const image = saved.children[0].imageData;
  expect([image.width, image.height]).toEqual([W, H]);
  const stats = measure(image, source);
  expect(stats.changed).toBeGreaterThan(500);
  expect(stats.largest).toBeGreaterThan(1000); // the bump arrived
  expect(stats.deepShare).toBeGreaterThan(0.95);
  expect(stats.roughShare).toBeLessThan(0.01);
  expect(strays(image, source, [[290, 120], [300, 120]], 46)).toBe(0);

  await undo(page).click();
  await expect(redo(page)).toBeEnabled();
  expect(same((await exportDoc(page)).children[0].imageData.data, source.data)).toBe(true);
  await redo(page).click();
  await expect(redo(page)).toBeDisabled();
  expect(same((await exportDoc(page)).children[0].imageData.data, image.data)).toBe(true);
  await draftSaved(page);
  await page.reload();
  await expect(stageCanvas(page)).toBeVisible();
  await settle(page);
  expect(same((await exportDoc(page)).children[0].imageData.data, image.data)).toBe(true);
});

test('a clone keeps its 16-bit samples when the photo is cropped, turned and flipped, and when another one was open', async ({ page }) => {
  const source = gradient();
  await open(page, document16(source));
  await cloneStroke(page);
  const cloned = (await exportDoc(page)).children[0].imageData;
  await page.locator('input[type=file]').first().setInputFiles(psdFile('Khac.psd', document16(gradient({ bump: false }))));
  await expect(page.getByTitle('Khac.psd')).toHaveAttribute('aria-current', 'true');
  await expect(stageCanvas(page)).toBeVisible();
  await settle(page);
  expect(same((await exportDoc(page)).children[0].imageData.data, cloned.data)).toBe(false);
  await page.getByTitle('Nguon.psd').click();
  await expect(page.getByTitle('Nguon.psd')).toHaveAttribute('aria-current', 'true');
  await expect(stageCanvas(page)).toBeVisible();
  await settle(page);
  expect(same((await exportDoc(page)).children[0].imageData.data, cloned.data)).toBe(true);

  await button(page, 'Cắt & Xoay').click();
  await button(page, 'Bật khung cắt').click();
  await button(page, 'Áp dụng cắt').click();
  await expect(stageCanvas(page)).toHaveAttribute('width', '320');
  const cropped = (await exportDoc(page)).children[0].imageData;
  expect([cropped.width, cropped.height]).toEqual([320, 192]);
  expect(strays(cropped, cloned, [[-1000, 0], [-999, 0]], 1, [40, 24])).toBe(0);

  await button(page, 'Xoay phải 90°').click();
  await expect(stageCanvas(page)).toHaveAttribute('width', '192');
  await button(page, 'Lật ngang').click();
  await settle(page);
  const turned = (await exportDoc(page)).children[0].imageData;
  expect([turned.width, turned.height]).toEqual([192, 320]);
  let worst = 0; // the two together swap x and y
  for (let y = 0; y < 320; y++) for (let x = 0; x < 192; x++) for (let c = 0; c < 4; c++) {
    worst = Math.max(worst, Math.abs(turned.data[(y * 192 + x) * 4 + c] - cropped.data[(x * 320 + y) * 4 + c]));
  }
  expect(worst).toBeLessThan(8);
});

test('a clone from a much darker area onto a bright one stays 16 bit', async ({ page }) => {
  const source = gradient();
  // The right half is far brighter, so tone matching has to lift the cloned content a lot.
  source.data.forEach((v, i) => { if (i % 4 < 3 && (i >> 2) % W >= 200) source.data[i] = v + 25000; });
  await open(page, document16(source));
  await cloneStroke(page);
  const image = (await exportDoc(page)).children[0].imageData;
  const stats = measure(image, source);
  await expect(page.getByText(/dùng mẫu 8 bit/)).toHaveCount(0, { timeout: 2000 });
  expect(stats.roughShare).toBeLessThan(0.01);
});

test('liquify then crop keeps the size and the 16-bit steps', async ({ page }) => {
  const source = gradient({ bump: false });
  await open(page, document16(source));
  await button(page, 'Nắn bóp').click();
  const stroke = [[200, 120], [230, 126]];
  await drag(page, stroke);
  await expect(undo(page)).toBeEnabled();
  await button(page, 'Cắt & Xoay').click();
  await button(page, 'Bật khung cắt').click();
  await button(page, 'Áp dụng cắt').click();
  await expect(stageCanvas(page)).toHaveAttribute('width', '320');
  const saved = await exportDoc(page);
  expect([saved.width, saved.height, saved.bitsPerChannel]).toEqual([320, 192, 16]);
  const image = saved.children[0].imageData;
  const stats = measure(image, source, [40, 24]);
  expect(stats.changed).toBeGreaterThan(500);
  expect(stats.deepShare).toBeGreaterThan(0.95);
  expect(stats.roughShare).toBeLessThan(0.02);
  expect(strays(image, source, stroke, 50, [40, 24])).toBe(0);
});

test('transparent and solid backgrounds on a 16-bit document', async ({ context, page }) => {
  // No model and no network: the cutout worker is replaced by one that marks a disc as the subject.
  await context.route('**/assets/cutout.worker-*.js', route => route.fulfill({
    contentType: 'text/javascript', headers: { 'Cross-Origin-Embedder-Policy': 'require-corp' },
    body: `self.onmessage = ({ data: { photo } }) => {
      if (!photo) return self.postMessage({ type: 'loaded' });
      const { width, height } = photo, alpha = new Uint8ClampedArray(width * height);
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        alpha[y * width + x] = Math.hypot(x - 200, y - 120) < 60 ? 255 : 0;
      }
      self.postMessage({ type: 'done', alpha }, [alpha.buffer]);
    };
    self.postMessage({ type: 'ready' });`,
  }));
  const source = gradient();
  await open(page, document16(source));
  await button(page, 'Tách nền').click();
  await page.getByRole('button', { name: /Tách nền AI tự động/ }).click();
  await expect(button(page, 'Trong suốt (PNG)')).toBeVisible();

  const check = (image, outside) => {
    let wrongInside = 0, wrongOutside = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const d = Math.hypot(x - 200, y - 120), i = (y * W + x) * 4;
      if (d < 45) { for (let c = 0; c < 4; c++) if (image.data[i + c] !== source.data[i + c]) { wrongInside++; break; } }
      else if (d > 75 && !outside(image.data.subarray(i, i + 4))) wrongOutside++;
    }
    expect({ wrongInside, wrongOutside }).toEqual({ wrongInside: 0, wrongOutside: 0 });
  };
  const clear = await exportDoc(page);
  expect(clear.bitsPerChannel).toBe(16);
  check(clear.children[0].imageData, p => p[3] === 0);
  check(clear.imageData, p => p[3] === 0);

  await button(page, 'Nền màu đơn sắc').click();
  const color = page.locator('input[type=color]');
  await color.fill('#336699');
  await color.blur();
  const solid = await exportDoc(page);
  const expected = [0x33 * 257, 0x66 * 257, 0x99 * 257, 65535];
  check(solid.children[0].imageData, p => expected.every((v, c) => p[c] === v));
});

test('the export dialog names no tool after an erase in an even area or a clone', async ({ page }) => {
  await open(page, document16(gradient()));
  await cloneStroke(page);
  await exportDoc(page); // the 16-bit module that names the tools is loaded from here on
  await openExport(page);
  await expect(page.getByLabel('Độ sâu màu PSD')).toBeVisible();
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 500)));
  await expect(page.getByText(/Phần chỉnh bằng/)).toHaveCount(0);
  await button(page, 'Đóng hộp thoại xuất ảnh').click();

  await button(page, 'Tô xóa tự động').click();
  const ai = page.getByRole('checkbox', { name: /Xóa bằng AI/ });
  if (await ai.isChecked()) await ai.uncheck();
  await button(page, 'Tô thêm').click();
  await drag(page, [[80, 120], [100, 120]]);
  await button(page, 'Xóa vật thể đã tô').click();
  await expect(button(page, 'Xóa vùng tô đỏ')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Đang xử lý xóa...' })).toHaveCount(0);
  await openExport(page);
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 500)));
  await expect(page.getByText(/Phần chỉnh bằng/)).toHaveCount(0);
});

test('an object erased from a texture is filled with the 16-bit samples of the texture', async ({ page }) => {
  const source = gradient({ bump: false });
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i += 4) {
    const wave = 9000 * Math.sin(x / 3.1 + y / 7) + 5000 * Math.sin(y / 2.3);
    source.data.set([30001 + wave, 28003 + wave * 0.8, 25007 + x * 40], i);
  }
  await open(page, document16(source));
  await button(page, 'Xóa vật thể').click();
  await button(page, 'Tô xóa tự động').click();
  const ai = page.getByRole('checkbox', { name: /Xóa bằng AI/ });
  if (await ai.isChecked()) await ai.uncheck();
  await button(page, 'Tô thêm').click();
  await drag(page, [[180, 120], [220, 120]]);
  await button(page, 'Xóa vật thể đã tô').click();
  await expect(undo(page)).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Đang xử lý xóa...' })).toHaveCount(0);
  const { data } = (await exportDoc(page)).children[0].imageData;
  let changed = 0, deep = 0;
  for (let y = 116; y < 124; y++) for (let x = 180; x < 220; x++) {
    const i = (y * W + x) * 4;
    if (data[i] === source.data[i] && data[i + 1] === source.data[i + 1]) continue;
    changed++;
    if (data[i] % 257 || data[i + 1] % 257) deep++;
  }
  expect(changed).toBeGreaterThan(200);
  expect(deep / changed).toBeGreaterThan(0.9);
});

test('a soft layer mask is written in 16 bit', async ({ page }) => {
  await open(page, document16(gradient(), ['Base', 'Detail']));
  await button(page, 'Thiết kế').click();
  await button(page, 'Detail').click();
  await button(page, 'Tô ẩn').click();
  await drag(page, [[100, 120], [300, 120]]);
  await expect(undo(page)).toBeEnabled();
  const feather = page.getByRole('slider', { name: 'Mềm viền', exact: true });
  await feather.fill('30');
  await feather.press('ArrowRight');
  await settle(page);
  const saved = await exportDoc(page);
  const { mask } = saved.children[1];
  const { data, width } = mask.imageData;
  expect(data).toBeInstanceOf(Uint16Array);
  const column = Array.from({ length: 51 }, (_, i) => data[((70 + i - (mask.top ?? 0)) * width + 200 - (mask.left ?? 0)) * 4]);
  expect(column[0]).toBeGreaterThan(65000);
  expect(column.at(-1)).toBeLessThan(10000);
  expect(column.every((v, i) => !i || v <= column[i - 1])).toBe(true);
  expect(column.filter(v => v % 257 !== 0 && v < 65535).length).toBeGreaterThan(10);
  await draftSaved(page);
  await page.reload();
  await expect(stageCanvas(page)).toBeVisible();
  await settle(page);
  expect(same((await exportDoc(page)).children[1].mask.imageData.data, data)).toBe(true);
});

test('a cropped 16-bit CMYK document keeps the inks of the cropped area', async ({ page }) => {
  const data = new Uint16Array(W * H * 4).fill(65535);
  const inkData = new Uint16Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    inkData.set([1000 + x * 37, 800 + y * 61, 3000 + x * 11 + y * 13, 2000 + ((x + y) % 50) * 411], (y * W + x) * 4);
  }
  const imageData = { width: W, height: H, data, inkData };
  await open(page, writePsdBuffer({ width: W, height: H, colorMode: 4, bitsPerChannel: 16, imageData,
    children: [{ name: 'Base', imageData }] }, { noBackground: true }));
  const uncropped = (await exportDoc(page)).children[0].imageData.inkData;
  expect(same(uncropped, inkData)).toBe(true);
  await button(page, 'Cắt & Xoay').click();
  await button(page, 'Bật khung cắt').click();
  await button(page, 'Áp dụng cắt').click();
  await expect(stageCanvas(page)).toHaveAttribute('width', '320');
  const saved = await exportDoc(page);
  expect([saved.width, saved.height, saved.colorMode, saved.bitsPerChannel]).toEqual([320, 192, 4, 16]);
  const inks = saved.children[0].imageData.inkData;
  let wrong = 0;
  for (let y = 0; y < 192; y++) for (let x = 0; x < 320; x++) for (let c = 0; c < 4; c++) {
    if (inks[(y * 320 + x) * 4 + c] !== inkData[((y + 24) * W + x + 40) * 4 + c]) wrong++;
  }
  expect(wrong).toBe(0);
});

test('dodging keeps the 16-bit levels, and a pen changes its strength', async ({ page }) => {
  const source = gradient({ bump: false });
  await open(page, document16(source));
  await button(page, 'Chân dung').click();
  await button(page, 'Làm sáng').click();
  await page.getByLabel('Tác động vào').selectOption('midtones');
  await drag(page, [[80, 60], [320, 60]]);
  await expect(undo(page)).toBeEnabled();
  // The same line with a pen, pressed lightly.
  await stageCanvas(page).evaluate((canvas, [w, h]) => {
    const box = canvas.getBoundingClientRect();
    const send = (type, x) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, isPrimary: true, pointerId: 7, pointerType: 'pen',
      pressure: type === 'pointerup' ? 0 : 0.1, button: type === 'pointermove' ? -1 : 0, buttons: 1,
      clientX: box.x + x * box.width / w, clientY: box.y + 180 * box.height / h }));
    return new Promise(resolve => {
      send('pointerdown', 80);
      let x = 80;
      const step = () => {
        if (x >= 320) { send('pointerup', x); resolve(); return; }
        send('pointermove', x += 10);
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  }, [W, H]);
  await settle(page);
  const { data } = (await exportDoc(page)).children[0].imageData;
  const row = y => Array.from({ length: 181 }, (_, i) => data[(y * W + 110 + i) * 4]);
  const gain = y => row(y).map((v, i) => v - source.data[(y * W + 110 + i) * 4]);
  const mean = list => list.reduce((a, b) => a + b, 0) / list.length;
  const mouse = mean(gain(60)), pen = mean(gain(180));
  expect(mouse).toBeGreaterThan(2500);
  expect(pen).toBeGreaterThan(200);
  expect(pen).toBeLessThan(mouse * 0.45);
  // A gradient of 61 words per pixel has about 45 distinct 8-bit values here.
  expect(new Set(row(60)).size).toBeGreaterThan(150);
  expect(mean(gain(120).map(Math.abs))).toBe(0);
});

test('a clone sample turned by a quarter is read again from the 16-bit photo', async ({ page }) => {
  const source = gradient({ bump: false });
  await open(page, document16(source));
  await button(page, 'Xóa vật thể').click();
  await button(page, 'Nhân bản vùng').click();
  await page.getByRole('checkbox', { name: /Hòa sáng tối/ }).uncheck();
  await page.getByRole('slider', { name: 'Độ phủ cọ nhân bản' }).fill('100');
  await page.getByRole('slider', { name: 'Xoay mẫu' }).fill('90');
  const box = await stageCanvas(page).boundingBox();
  await page.keyboard.down('Alt');
  await page.mouse.click(box.x + 90 * box.width / W, box.y + 120 * box.height / H);
  await page.keyboard.up('Alt');
  await expect(page.getByText(/Đã lấy mẫu/)).toBeVisible();
  await drag(page, [[290, 120], [300, 120]]);
  await expect(undo(page)).toBeEnabled();
  const { data } = (await exportDoc(page)).children[0].imageData;
  // Down in the copy is right in the sample: 61 words per pixel instead of 23.
  const column = Array.from({ length: 9 }, (_, i) => data[((116 + i) * W + 290) * 4]);
  const slope = (column.at(-1) - column[0]) / 8;
  expect(slope).toBeGreaterThan(55);
  expect(slope).toBeLessThan(67);
  expect(Math.abs(column[4] - source.data[(120 * W + 90) * 4])).toBeLessThan(200);
  expect(column.filter(v => v % 257 !== 0).length).toBeGreaterThan(6);
});

test('a mirrored clone sample is read again from the 16-bit photo', async ({ page }) => {
  const source = gradient({ bump: false });
  await open(page, document16(source));
  await button(page, 'Xóa vật thể').click();
  await button(page, 'Nhân bản vùng').click();
  await page.getByRole('checkbox', { name: /Hòa sáng tối/ }).uncheck();
  await page.getByRole('slider', { name: 'Độ phủ cọ nhân bản' }).fill('100');
  await page.getByRole('checkbox', { name: 'Lật ngang mẫu' }).check();
  const box = await stageCanvas(page).boundingBox();
  await page.keyboard.down('Alt');
  await page.mouse.click(box.x + 90 * box.width / W, box.y + 120 * box.height / H);
  await page.keyboard.up('Alt');
  await expect(page.getByText(/Đã lấy mẫu/)).toBeVisible();
  await drag(page, [[290, 120], [300, 120]]);
  await expect(undo(page)).toBeEnabled();
  const { data } = (await exportDoc(page)).children[0].imageData;
  // The sample gets lighter to the right by 61 words per pixel, so its mirror image gets darker.
  const row = Array.from({ length: 9 }, (_, i) => data[(120 * W + 286 + i) * 4]);
  const slope = (row.at(-1) - row[0]) / 8;
  expect(slope).toBeGreaterThan(-67);
  expect(slope).toBeLessThan(-55);
  expect(Math.abs(row[4] - source.data[(120 * W + 90) * 4])).toBeLessThan(200);
  expect(row.filter(v => v % 257 !== 0).length).toBeGreaterThan(6);
});
