import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { initializeCanvas, readPsd, writePsdBuffer } from 'ag-psd';
import { makeSamples } from '../scripts/make-psd-samples.mjs';
import { draftSaved, settle, changedShare } from './helpers.js';

initializeCanvas(() => { throw new Error('Unexpected canvas'); }, (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));

const button = (page, name) => page.getByRole('button', { name, exact: true });
const stageCanvas = page => page.locator('main canvas').first();
const input = page => page.locator('input[type=file]').first();

let folder;
test.beforeAll(async () => {
  folder = test.info().outputPath('samples');
  await makeSamples(folder);
});
const sample = name => readFile(folder + '/' + name);
const read = bytes => readPsd(bytes, { useImageData: true });

async function open(page, buffer, name = 'Mau.psd') {
  await input(page).setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
  await expect(page.getByTitle(name)).toBeVisible();
  await expect(page.getByText('Đang mở ảnh…')).toHaveCount(0);
  await expect(stageCanvas(page)).toBeVisible();
  await settle(page);
}

async function start(page, buffer, name) {
  await page.goto('/');
  await open(page, buffer, name);
}

async function exportBytes(page) {
  await button(page, 'Xuất ảnh').click();
  await button(page, 'PSD giữ lớp').click();
  const pending = page.waitForEvent('download');
  await button(page, 'Tải PSD về').click();
  return readFile(await (await pending).path());
}

/** RGB of the picture on screen at image pixel (x, y) of a document `width` by `height`. */
const screen = (page, x, y, width = 256, height = 192) => stageCanvas(page).evaluate((c, [px, py]) =>
  Array.from(c.getContext('2d').getImageData(Math.floor(px * c.width), Math.floor(py * c.height), 1, 1).data.slice(0, 3)),
[(x + .5) / width, (y + .5) / height]);

const pixel = (image, x, y) => Array.from(image.data.slice((y * image.width + x) * 4, (y * image.width + x) * 4 + 4));
const near = (actual, expected, by = 3) => expected.every((v, i) => Math.abs(actual[i] - v) <= by);

test('a PSB opens with its layers and is saved as PSD', async ({ page }) => {
  await start(page, await sample('small.psb'), 'Lon.psb');
  await expect(page.getByText(/Đã mở tệp PSB/)).toBeVisible();
  expect(near(await screen(page, 64, 64), [220, 30, 40])).toBe(true);
  const bytes = await exportBytes(page);
  expect(bytes.readUInt16BE(4)).toBe(1); // version 1 is PSD
  const saved = read(bytes);
  expect(saved.children.map(l => l.name)).toContain('Ô đỏ');
  expect(pixel(saved.imageData, 64, 64)).toEqual([220, 30, 40, 255]);
});

test('a missing linked Smart Object can be replaced, exported and reopened', async ({ page }) => {
  const name = 'Smart Object thiếu nguồn';
  await start(page, await sample('smart-object-missing.psd'));
  await expect(page.getByText(/Thiếu tệp nguồn của Smart Object/)).toContainText(name);
  await button(page, 'Thiết kế').click();
  await button(page, name).click();
  await expect(page.getByText('Thiếu tệp nguồn. Đang dùng ảnh xem trước. Chọn Thay ảnh để đặt ảnh mới.')).toBeVisible();
  const green = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const ctx = c.getContext('2d');
    ctx.fillStyle = 'rgb(20, 150, 90)';
    ctx.fillRect(0, 0, 64, 64);
    return c.toDataURL().split(',')[1];
  });
  const chooser = page.waitForEvent('filechooser');
  await button(page, 'Thay ảnh').click();
  await (await chooser).setFiles({ name: 'Moi.png', mimeType: 'image/png', buffer: Buffer.from(green, 'base64') });
  await expect(page.getByText(/Thiếu tệp nguồn\. Đang dùng/)).toHaveCount(0);
  await settle(page);
  expect(near(await screen(page, 110, 96), [20, 150, 90])).toBe(true);
  const bytes = await exportBytes(page);
  const saved = read(bytes);
  const layer = saved.children.at(-1);
  const file = saved.linkedFiles.find(f => f.id === layer.placedLayer.id);
  expect(Buffer.from(file.data).equals(Buffer.from(green, 'base64'))).toBe(true);
  expect(near(pixel(saved.imageData, 110, 96), [20, 150, 90])).toBe(true);
  await open(page, bytes, 'Luu-lai.psd');
  await expect(page.getByText(/Thiếu tệp nguồn/)).toHaveCount(0);
  expect(near(await screen(page, 110, 96), [20, 150, 90])).toBe(true);
});

test('a font the machine does not have is named and kept on export', async ({ page }) => {
  const width = 256, height = 192;
  const imageData = { width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) };
  const bar = { width: 200, height: 30, data: new Uint8ClampedArray(200 * 30 * 4).map((_, i) => i % 4 === 3 ? 255 : 0) };
  const font = 'KhongCoPhongNay-Regular';
  await start(page, writePsdBuffer({ width, height, imageData, children: [{ name: 'Nền', imageData },
    { name: 'Chữ', left: 20, top: 80, right: 220, bottom: 110, imageData: bar, text: { text: 'Xin chào', transform: [1, 0, 0, 1, 20, 104],
      style: { font: { name: font }, fontSize: 22, fillColor: { r: 0, g: 0, b: 0 } } } }] },
  { noBackground: true, invalidateTextLayers: true }));
  await expect(page.getByRole('alert')).toContainText('Máy này thiếu phông KhongCoPhongNay-Regular của lớp chữ “Chữ”.');
  await button(page, 'Thiết kế').click(); // the only layer is selected already
  await expect(page.getByText(/^Máy này thiếu phông KhongCoPhongNay-Regular\. Đang xem/)).toBeVisible();
  const { children } = read(await exportBytes(page));
  expect(children).toHaveLength(2);
  const { text } = children[1];
  expect(text.style.font.name).toBe(font);
  expect(text.text).toBe('Xin chào');
});

test('a damaged PSD is explained and the open document is left alone', async ({ page }) => {
  const good = await sample('rgb-8bit.psd');
  await start(page, good, 'Tot.psd');
  const before = await settle(page);
  const broken = Buffer.from(good);
  broken.write('XXXX', broken.indexOf('8BIMnorm'), 'ascii'); // the blend mode block of the first layer
  for (const [name, buffer] of [['Cut.psd', good.subarray(0, 100)], ['Sai.psd', broken]]) {
    await input(page).setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
    await expect(page.getByRole('alert')).toContainText(name + ' — Tệp PSD bị hỏng hoặc tải chưa đủ.');
    await expect(page.getByTitle('Tot.psd')).toBeVisible();
    expect(changedShare(before, await settle(page))).toBe(0);
  }
  expect(pixel(read(await exportBytes(page)).imageData, 64, 64)).toEqual([220, 30, 40, 255]);
});

test('a color lookup layer survives a draft reload', async ({ page }) => {
  const width = 256, height = 192;
  const imageData = { width, height, data: new Uint8ClampedArray(width * height * 4).map((_, i) => [200, 100, 30, 255][i % 4]) };
  const cube = 'LUT_3D_SIZE 2\n' + Array.from({ length: 8 }, (_, i) => [i & 1, i >> 1 & 1, i >> 2 & 1].map(v => 1 - v).join(' ')).join('\n') + '\n';
  const lut = new TextEncoder().encode(cube);
  await start(page, writePsdBuffer({ width, height, imageData, children: [{ name: 'Nền', imageData },
    { name: 'Bảng màu', adjustment: { type: 'color lookup', lookupType: '3dlut', name: 'dao.cube', lutFormat: 'cube',
      dataOrder: 'rgb', lut3DFileName: 'dao.cube', lut3DFileData: lut } }] }, { noBackground: true }));
  const inverted = [55, 155, 225];
  expect(near(await screen(page, 100, 100), inverted)).toBe(true);
  await draftSaved(page);
  await page.reload();
  await expect(stageCanvas(page)).toBeVisible();
  await settle(page);
  expect(near(await screen(page, 100, 100), inverted)).toBe(true);
  const saved = read(await exportBytes(page));
  const { adjustment } = saved.children.at(-1);
  expect(adjustment.type).toBe('color lookup');
  expect(Buffer.from(adjustment.lut3DFileData).equals(Buffer.from(lut))).toBe(true);
  expect(near(pixel(saved.imageData, 100, 100), inverted)).toBe(true);
});

test('a hidden group stays hidden on screen and in the merged image', async ({ page }) => {
  await start(page, await sample('groups.psd'));
  const background = [40, 40 * 255 / 191, 128]; // under the red square of the hidden group
  expect(near(await screen(page, 40, 40), background)).toBe(true);
  const saved = read(await exportBytes(page));
  const group = saved.children.find(l => l.name === 'Nhóm ẩn');
  expect(group.hidden).toBe(true);
  expect(group.children.map(l => l.name)).toEqual(['Đỏ']);
  expect(pixel(group.children[0].imageData, 24, 24)).toEqual([220, 30, 40, 255]);
  expect(near(pixel(saved.imageData, 40, 40), background)).toBe(true);
});

test('a clipped photo is drawn inside its base', async ({ page }) => {
  await start(page, await sample('clipping.psd'));
  const band = [20, 150, 90], background = (x, y) => [x, y * 255 / 191, 128];
  expect(near(await screen(page, 96, 96), band)).toBe(true);
  expect(near(await screen(page, 96, 60), [240, 240, 240])).toBe(true);
  for (const x of [20, 200]) expect(near(await screen(page, x, 96), background(x, 96))).toBe(true);
  const saved = read(await exportBytes(page));
  expect(saved.children.at(-1).clipping).toBe(true);
  expect(near(pixel(saved.imageData, 96, 96), band)).toBe(true);
  expect(near(pixel(saved.imageData, 200, 96), background(200, 96))).toBe(true);
});
