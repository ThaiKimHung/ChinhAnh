import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { initializeCanvas, readPsd, writePsdBuffer } from 'ag-psd';
import { draftSaved, openSample, printProfile, settle, changedShare } from './helpers.js';
import { makeDng } from './rawFixture.js';
import { convertProfile, detectProfile, iccProfile } from '../src/engine/colorProfiles.js';

const button = (page, name) => page.getByRole('button', { name, exact: true });
const click = (page, name) => button(page, name).click({ timeout: 15000 }); // shaders compile on the processor here, which holds up the first pages
const input = page => page.locator('input[type=file]').first();
const psd = buffer => ({ name: 'Hồ sơ.PSD', mimeType: 'application/octet-stream', buffer });
const pixels = (width, height, color) => ({ width, height, data: new Uint8ClampedArray(width * height * 4).fill(color) });
initializeCanvas(() => { throw new Error('Unexpected canvas'); }, pixels);

async function downloadLayers(page, bits, space) {
  await click(page, 'Xuất ảnh');
  await click(page, 'PSD giữ lớp');
  if (bits) await page.getByLabel('Độ sâu màu PSD').selectOption(bits);
  if (space) await page.getByLabel('Không gian màu PSD').selectOption(space);
  const pending = page.waitForEvent('download', { timeout: 15000 });
  await click(page, 'Tải PSD về');
  return readFile(await (await pending).path());
}

for (const bits of [8, 16]) test(`CMYK ${bits} preserves black separation across draft and export`, async ({ page }) => {
  const width = 160, height = 100;
  const Type = bits === 16 ? Uint16Array : Uint8ClampedArray;
  const data = new Type(width * height * 4).fill(bits === 16 ? 65535 : 255);
  const inkData = data.map((_, i) => [21, 0, 35, 91 + (i >> 2) % 29][i % 4] * (bits === 16 ? 255 : 1));
  const imageData = { width, height, data, inkData };
  const bytes = writePsdBuffer({ width, height, colorMode: 4, bitsPerChannel: bits, imageData,
    children: [{ name: 'Base', imageData }, { name: 'Ink', imageData }] }, { noBackground: true });
  await page.goto('/');
  await input(page).setInputFiles(psd(bytes));
  await expect(button(page, 'Ink')).toBeVisible();
  await draftSaved(page);
  await page.reload();
  await expect(button(page, 'Ink')).toBeVisible();
  const saved = readPsd(await downloadLayers(page), { useImageData: true });
  expect(saved.colorMode).toBe(4);
  expect(saved.bitsPerChannel).toBe(bits);
  expect(saved.imageResources?.iccProfile).toBeFalsy();
  expect(saved.children).toHaveLength(2);
  for (const layer of saved.children) {
    expect(layer.imageData.inkData.every((v, i) => v === inkData[i])).toBe(true);
  }
});

test('RGB to CMYK with a printer ICC profile and paper proof', async ({ page }) => {
  const profile = await printProfile();
  const imageData = pixels(160, 100, 255);
  const bytes = writePsdBuffer({ width: 160, height: 100, imageData, children: [{ name: 'White', imageData }] });
  await page.goto('/');
  await input(page).setInputFiles(psd(bytes));
  await click(page, 'Xuất ảnh');
  await click(page, 'PSD giữ lớp');
  await page.getByLabel('Độ sâu màu PSD').selectOption('16');
  await page.getByLabel('Không gian màu PSD').selectOption('cmyk');
  const picker = page.getByLabel('Hồ sơ ICC của nhà in');
  await expect(picker).toBeEnabled();
  await picker.setInputFiles({ name: 'Print.icm', mimeType: 'application/octet-stream', buffer: profile });
  await page.getByLabel('Cách chuyển màu').selectOption('perceptual');
  await expect(picker).toBeEnabled();
  await expect(page.getByRole('alert')).toHaveCount(0);
  const pending = page.waitForEvent('download');
  await click(page, 'Tải PSD về');
  const saved = readPsd(await readFile(await (await pending).path()), { useImageData: true });
  expect(saved.colorMode).toBe(4);
  expect(saved.bitsPerChannel).toBe(16);
  expect(Buffer.from(saved.imageResources.iccProfile).equals(profile)).toBe(true);
});

test('PSD 16-bit Adobe RGB retains neighboring values, profile and mask after draft restore', async ({ page }) => {
  const width = 160, height = 100;
  const data = Uint16Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 ? 65535 : 20000 + i % 413);
  const imageData = { data, width, height };
  const mask = { width, height, data: data.map((_, i) => i % 4 === 3 ? 65535 : 32111 + (i >> 2) % 2) };
  const profile = iccProfile('adobeRGB');
  const bytes = writePsdBuffer({ width, height, bitsPerChannel: 16, imageData,
    imageResources: { iccProfile: profile }, children: [{ name: 'Base', imageData },
      { name: 'Detail', imageData, mask: { imageData: mask } }] }, { noBackground: true });
  await page.goto('/');
  await input(page).setInputFiles(psd(bytes));
  await expect(button(page, 'Detail')).toBeVisible();
  await draftSaved(page);
  await page.reload();
  await expect(button(page, 'Detail')).toBeVisible();
  const saved = readPsd(await downloadLayers(page), { useImageData: true });
  expect(saved.bitsPerChannel).toBe(16);
  expect(Buffer.from(saved.imageResources.iccProfile).equals(Buffer.from(profile))).toBe(true);
  for (const child of saved.children) expect(child.imageData.data.every((x, i) => x === data[i])).toBe(true);
  expect(saved.children[1].mask.imageData.data.every((x, i) => x === mask.data[i])).toBe(true);
  const changed = readPsd(await downloadLayers(page, '8', 'displayP3'), { useImageData: true });
  expect(changed.bitsPerChannel).toBe(8);
  expect(detectProfile(changed.imageResources.iccProfile)).toBe('displayP3');
  const expected = convertProfile(data.slice(0, 4), 'adobeRGB', 'displayP3');
  expect([...changed.children[0].imageData.data.slice(0, 4)]).toEqual([...expected].map(x => Math.round(x / 257)));
});

test('Bayer DNG opens directly, keeps its source and unknown Camera Raw data across PSD edits', async ({ page }) => {
  const buffer = makeDng();
  await page.goto('/');
  await input(page).setInputFiles({ name: 'Studio.DNG', mimeType: 'application/octet-stream', buffer });
  const temperature = page.getByRole('slider', { name: 'Nhiệt độ màu', exact: true });
  await expect(temperature).toHaveValue('0');
  const canvas = page.locator('main canvas');
  await expect(canvas).toHaveAttribute('width', '256');
  const samples = await canvas.evaluate(c => [30, 215].map(x => c.getContext('2d').getImageData(x, 80, 1, 1).data[1]));
  expect(samples[1]).toBeGreaterThan(samples[0]);
  await click(page, 'Ấm áp');
  await click(page, 'Nâng sáng');
  await page.locator('.smart-photo summary').filter({ hasText: 'Đường cong sáng' }).click();
  await click(page, 'Tăng tương phản nhẹ');
  await draftSaved(page);
  await page.reload();
  await expect(temperature).toHaveValue('12');
  const bytes = await downloadLayers(page);
  const doc = readPsd(bytes, { useImageData: true });
  const placed = doc.children[1].placedLayer;
  expect(doc.bitsPerChannel).toBe(16);
  expect(detectProfile(doc.imageResources.iccProfile)).toBe('srgb');
  for (const img of [doc.imageData, doc.children[1].imageData]) {
    expect(new Set(img.data.filter((_, i) => i % 4 === 1)).size).toBeGreaterThan(512);
  }
  const source = doc.linkedFiles.find(f => f.id === placed.id);
  expect(source.name).toBe('Studio.DNG');
  expect(Buffer.from(source.data).equals(buffer)).toBe(true);
  expect(placed.filter.list[0].filter.pointCurve.composite).toContainEqual({ input: 64, output: 52 });
  const offset = bytes.indexOf('Ex12doub');
  expect(offset).toBeGreaterThan(0);
  bytes.write('Xtra', offset, 4, 'ascii');
  const unknown = bytes.subarray(offset, offset + 16);
  await input(page).setInputFiles(psd(bytes));
  await expect(page.getByTitle('Hồ sơ.PSD')).toBeVisible();
  await expect(temperature).toHaveValue('12');
  await temperature.press('ArrowRight');
  const saved = await downloadLayers(page);
  expect(saved.includes(unknown)).toBe(true);
  const reopened = readPsd(saved, { useImageData: true });
  expect(reopened.children[1].placedLayer.filter.list[0].filter.temperature).toBe(13);
  expect(Buffer.from(reopened.linkedFiles[0].data).equals(buffer)).toBe(true);
  // The colour panel says that it does nothing to a RAW, and makes the copy too.
  await click(page, 'Chỉnh màu');
  await click(page, 'Chỉnh RAW bằng Camera Raw');
  await expect(temperature).toBeVisible();
  await click(page, 'Chỉnh màu');
  await click(page, 'Tạo bản sao để chỉnh');
  await expect(page.getByTitle('Hồ sơ-edited.png')).toBeVisible();
  await expect(button(page, 'Chỉnh màu')).toHaveAttribute('aria-pressed', 'true');
  await expect(button(page, 'Tạo bản sao để chỉnh')).toHaveCount(0);
  const middle = () => canvas.evaluate(c => [...c.getContext('2d').getImageData(c.width >> 1, 80, 1, 1).data.slice(0, 3)]);
  const [, plain] = await middle();
  await page.getByRole('slider', { name: /Phơi sáng/ }).first().fill('40');
  await expect.poll(async () => (await middle())[1]).toBeGreaterThan(plain + 10);
  const copy = readPsd(await downloadLayers(page), { useImageData: true });
  expect(copy.bitsPerChannel).toBe(16);
  expect(copy.children[0].imageData.data.some(v => v % 257 !== 0)).toBe(true);
  await expect(page.getByTitle('Studio.DNG')).toBeVisible();
});

test('Camera Raw and a painted filter mask stay independent of the photo mask', async ({ page }) => {
  await page.goto('/');
  await page.getByText('Tạo thiết kế hoặc ghép ảnh').click();
  await page.getByRole('button', { name: /Vuông/ }).click();
  const chooser = page.waitForEvent('filechooser');
  await click(page, 'Thêm ảnh vào thiết kế');
  await (await chooser).setFiles('src/assets/studio-portrait-sample.jpg');
  await page.getByLabel('Hình mặt nạ').selectOption('ellipse');
  const before = await settle(page);
  await page.getByText('Bộ lọc thông minh', { exact: true }).click();
  await page.getByLabel('Thêm bộ lọc').selectOption('camera raw');
  await click(page, 'Nâng sáng');
  await click(page, 'Ấm áp');
  await page.getByText('Chỉnh từng màu', { exact: true }).click();
  await page.getByRole('slider', { name: 'Độ đậm riêng' }).press('ArrowLeft');
  await page.getByText('Phối màu theo ánh sáng', { exact: true }).click();
  await page.getByLabel('Vùng ánh sáng').selectOption('shadows');
  await page.getByRole('slider', { name: 'Độ đậm của màu' }).press('ArrowRight');
  await page.locator('.smart-photo summary').filter({ hasText: 'Đường cong sáng' }).click();
  await page.getByRole('slider', { name: 'Sắc sáng' }).press('ArrowRight');
  const filtered = await settle(page);
  expect(changedShare(before, filtered)).toBeGreaterThan(.02);
  await click(page, 'Chỉ vùng tô');
  expect(changedShare(before, await settle(page))).toBeLessThan(.001);
  const box = await page.locator('main canvas').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const painted = await settle(page);
  expect(changedShare(before, painted)).toBeGreaterThan(.0005);
  await click(page, 'Tô xong');
  await page.getByLabel('Áp dụng mặt nạ bộ lọc').uncheck();
  expect(changedShare(filtered, await settle(page))).toBeLessThan(.001);
  await page.getByLabel('Áp dụng mặt nạ bộ lọc').check();
  const bytes = await downloadLayers(page);
  const photo = readPsd(bytes, { useImageData: true }).children[1];
  expect(photo.mask.imageData).toBeDefined();
  expect(photo.placedLayer.filter.maskEnabled).toBe(true);
  expect(photo.placedLayer.filter.list[0].filter).toMatchObject({
    exposure: .35, temperature: 12, highlights: -20, shadows: 30, hsl: { saturation: { orange: -1 } },
    parametricCurve: { lights: 1 }, colorGrading: { shadows: { saturation: 1 } },
  });
  const mask = photo.filterEffectsMasks[0].extra;
  expect(mask.data[0]).toBe(0);
  expect(mask.data.includes(255)).toBe(true);
  await input(page).setInputFiles(psd(bytes));
  await expect(page.getByTitle('Hồ sơ.PSD')).toBeVisible();
  await page.getByText('Bộ lọc thông minh', { exact: true }).click();
  await expect(page.getByLabel('Áp dụng mặt nạ bộ lọc')).toBeChecked();
  expect(changedShare(painted, await settle(page))).toBeLessThan(.002);
  await click(page, 'Ẩn bộ lọc');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  expect(changedShare(before, await settle(page))).toBeLessThan(.001);
});

test('clipped adjustment and complex styles stay editable and leave the base untouched', async ({ page }) => {
  await page.goto('/');
  await page.getByText('Tạo thiết kế hoặc ghép ảnh').click();
  await page.getByRole('button', { name: /Vuông/ }).click();
  await click(page, 'Khối');
  await page.getByText('Hiệu ứng lớp', { exact: true }).click();
  for (const name of ['Phủ màu chuyển sắc', 'Bóng bên trong', 'Sáng mép trong', 'Dập nổi', 'Bóng lụa (Satin)']) {
    await page.getByRole('checkbox', { name, exact: true }).check();
  }
  await page.getByLabel('Kiểu dập nổi').selectOption('emboss');
  await page.getByLabel('Kiểu chuyển sắc').selectOption('reflected');
  await page.getByLabel('Dáng vệt sáng · Bóng lụa (Satin)').selectOption('Ring');
  const before = await settle(page);
  await click(page, 'Chỉnh màu theo lớp');
  await page.getByLabel('Kiểu chỉnh màu').selectOption('invert');
  await page.getByLabel('Cắt theo lớp hoặc nhóm bên dưới').check();
  await page.getByLabel('Hình mặt nạ').selectOption('ellipse');
  const after = await settle(page);
  expect(changedShare(before, after)).toBeGreaterThan(0.02);
  expect(changedShare(before, after)).toBeLessThan(0.1);
  const bytes = await downloadLayers(page);
  const [, shape, adjustment] = readPsd(bytes, { useImageData: true }).children;
  expect(shape.vectorMask).toBeDefined();
  expect(shape.effects.gradientOverlay[0].enabled).toBe(true);
  expect(shape.effects.innerShadow[0].enabled).toBe(true);
  expect(shape.effects.innerGlow.enabled).toBe(true);
  expect(shape.effects.bevel.enabled).toBe(true);
  expect(shape.effects.bevel.style).toBe('emboss');
  expect(shape.effects.satin.contour.name).toBe('Ring');
  expect(shape.effects.gradientOverlay[0].type).toBe('reflected');
  expect(adjustment.adjustment.type).toBe('invert');
  expect(adjustment.clipping).toBe(true);
  expect(adjustment.mask.imageData).toBeDefined();
  await input(page).setInputFiles(psd(bytes));
  await expect(page.getByTitle('Hồ sơ.PSD')).toBeVisible();
  await expect(page.getByLabel('Kiểu chỉnh màu')).toHaveValue('invert');
  expect(changedShare(after, await settle(page))).toBeLessThan(0.003);
});

test('Photoshop adjustment without app metadata can be edited and saved without baking into pixels', async ({ page }) => {
  const imageData = pixels(180, 120, 255);
  const bytes = writePsdBuffer({ width: 180, height: 120, imageData, children: [
    { name: 'Base', imageData }, { name: 'Tone', adjustment: { type: 'brightness/contrast', brightness: 15, contrast: 7, useLegacy: false } },
  ] }, { noBackground: true });
  await page.goto('/');
  await input(page).setInputFiles(psd(bytes));
  const slider = page.getByRole('slider', { name: 'Độ sáng', exact: true });
  await expect(slider).toHaveValue('15');
  await slider.press('ArrowLeft');
  const doc = readPsd(await downloadLayers(page), { useImageData: true });
  expect(doc.children[1].adjustment).toMatchObject({ type: 'brightness/contrast', brightness: 14, contrast: 7 });
  expect(doc.children[0].imageData.data[0]).toBe(255);
});

test('Smart Filter order, disabled state and intensity survive PSD round trip', async ({ page }) => {
  await page.goto('/');
  await page.getByText('Tạo thiết kế hoặc ghép ảnh').click();
  await page.getByRole('button', { name: /Vuông/ }).click();
  const chooser = page.waitForEvent('filechooser');
  await click(page, 'Thêm ảnh vào thiết kế');
  await (await chooser).setFiles('src/assets/studio-portrait-sample.jpg');
  await page.getByText('Bộ lọc thông minh', { exact: true }).click();
  const add = page.getByLabel('Thêm bộ lọc');
  await add.selectOption('motion blur');
  await add.selectOption('mosaic');
  await click(page, 'Áp dụng sớm hơn');
  await page.getByLabel('Hòa trộn bộ lọc').selectOption('multiply');
  await page.getByRole('slider', { name: 'Mức áp dụng' }).press('ArrowLeft');
  await page.locator('.smart-photo .design-layer').last().getByRole('button').last().click();
  const bytes = await downloadLayers(page);
  const stack = readPsd(bytes, { useImageData: true }).children[1].placedLayer.filter.list;
  expect(stack.map(f => f.type)).toEqual(['mosaic', 'motion blur']);
  expect(stack[0].opacity).toBeCloseTo(0.99, 2);
  expect(stack[0].blendMode).toBe('multiply');
  expect(stack[1].enabled).toBe(false);
  await input(page).setInputFiles(psd(bytes));
  await expect(page.getByTitle('Hồ sơ.PSD')).toBeVisible();
  await page.locator('.smart-photo details:not([open]) summary').first().click({ timeout: 3000 });
  await expect(page.getByRole('slider', { name: 'Mức áp dụng' })).toHaveValue('99');
  await expect(page.getByLabel('Hòa trộn bộ lọc')).toHaveValue('multiply');
});

test('open layered PSD without app metadata, recover from invalid files and preserve the draft', async ({ page }) => {
  const base = pixels(240, 160, 255);
  const top = pixels(100, 100, 255);
  for (let i = 0; i < top.data.length; i += 4) top.data[i + 1] = 0;
  const buffer = writePsdBuffer({ width: 240, height: 160, imageData: base, children: [
    { name: 'Base', imageData: base }, { name: 'Hoa sen', left: 70, top: 30, imageData: top },
  ] }, { noBackground: true });
  await page.goto('/');
  await input(page).setInputFiles(psd(Buffer.from('bad')));
  await expect(page.getByRole('alert')).toContainText('PSD');
  await input(page).setInputFiles(psd(buffer));
  await expect(button(page, 'Hoa sen')).toBeVisible();
  const green = () => page.locator('main canvas').evaluate(c => c.getContext('2d').getImageData(120, 80, 1, 1).data[1]);
  await expect.poll(green).toBe(0);
  await click(page, 'Ẩn lớp');
  await expect.poll(green).toBe(255);
  await draftSaved(page);
  await page.reload();
  await expect(button(page, 'Hiện lớp')).toBeVisible();
  await expect.poll(green).toBe(255);
  await click(page, 'Khôi phục gốc');
  await expect.poll(green).toBe(0);
});

test('PSD preserves smart copies, masks, filters and editable type through export and import', async ({ page }) => {
  await page.goto('/');
  await page.getByText('Tạo thiết kế hoặc ghép ảnh').click();
  await page.getByRole('button', { name: /Vuông/ }).click();
  const chooser = page.waitForEvent('filechooser');
  await click(page, 'Thêm ảnh vào thiết kế');
  await (await chooser).setFiles('src/assets/studio-portrait-sample.jpg');
  await page.getByLabel('Hình mặt nạ').selectOption('ellipse');
  await click(page, 'Tạo bản liên kết');
  await page.getByText('Bộ lọc thông minh', { exact: true }).click();
  await click(page, 'Đen trắng');
  await click(page, 'Lật ngang');
  await click(page, 'Chữ');
  await page.getByLabel('Nội dung chữ').fill('Hà Nội');
  await page.getByLabel('Nội dung chữ').blur();
  const before = await settle(page);
  await click(page, 'Xuất ảnh');
  await click(page, 'PSD giữ lớp');
  const download = page.waitForEvent('download', { timeout: 12000 });
  await click(page, 'Tải PSD về');
  const result = await download;
  expect(result.suggestedFilename()).toMatch(/\.psd$/);
  const bytes = await readFile(await result.path());
  const doc = readPsd(bytes, { useImageData: true });
  expect(doc.children).toHaveLength(4);
  expect(doc.children[1].placedLayer.id).toBe(doc.children[2].placedLayer.id);
  expect(doc.children[2].mask).toBeDefined();
  expect(doc.children[3].text.text).toBe('Hà Nội');
  await input(page).setInputFiles(psd(bytes));
  await expect(page.getByTitle('Hồ sơ.PSD')).toBeVisible();
  await expect(page.getByLabel('Nội dung chữ')).toHaveValue('Hà Nội');
  expect(changedShare(before, await settle(page))).toBeLessThan(0.001);
  await button(page, 'studio-portrait-sample.jpg').first().click({ timeout: 5000 });
  await expect(button(page, 'Tách liên kết')).toBeVisible();
  await expect(page.getByLabel('Hình mặt nạ')).toHaveValue('ellipse');
  await page.getByText('Bộ lọc thông minh', { exact: true }).click();
  await expect(page.getByRole('slider', { name: 'Độ đậm màu', exact: true })).toHaveValue('-100');
});

test('nested content updates linked copies and remains editable after reopening a PSD', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/');
  await page.getByText('Tạo thiết kế hoặc ghép ảnh').click();
  await page.getByRole('button', { name: /Vuông/ }).click();
  const chooser = page.waitForEvent('filechooser');
  await click(page, 'Thêm ảnh vào thiết kế');
  await (await chooser).setFiles('public/icon-192.png');
  await click(page, 'Tạo bản liên kết');
  await click(page, 'Mở nội dung');
  const editor = page.getByRole('dialog', { name: 'Nội dung Smart Object' });
  await click(editor, 'Chữ');
  await editor.getByLabel('Nội dung chữ').fill('Bên trong');
  await click(editor, 'Áp dụng nội dung');
  await expect(editor).toHaveCount(0);
  await click(page, 'Xuất ảnh');
  await click(page, 'PSD giữ lớp');
  const pending = page.waitForEvent('download', { timeout: 12000 });
  await click(page, 'Tải PSD về');
  const bytes = await readFile(await (await pending).path());
  const doc = readPsd(bytes, { useImageData: true });
  expect(doc.linkedFiles).toHaveLength(1);
  const nested = readPsd(doc.linkedFiles[0].data, { useImageData: true });
  expect(nested.children.at(-1).text.text).toBe('Bên trong');
  await input(page).setInputFiles(psd(bytes));
  await expect(page.getByTitle('Hồ sơ.PSD')).toHaveAttribute('aria-current', 'true');
  await click(page, 'Đóng bảng điều chỉnh');
  await draftSaved(page);
  await page.reload();
  await expect(button(page, 'Tách liên kết')).toBeVisible();
  await click(page, 'Mở nội dung');
  await expect(editor.getByLabel('Nội dung chữ')).toHaveValue('Bên trong');
  await click(editor, 'Hủy');
  await click(page, 'Tách liên kết');
  await expect(button(page, 'Tách liên kết')).toHaveCount(0);
});

test('PSD without app metadata preserves edited type, vector curves, effects and a masked Smart Object', async ({ page }) => {
  const base = pixels(400, 320, 255);
  const sourceId = '8f9d6797-624e-4266-b813-41a431c91f03';
  const image = await readFile('public/icon-192.png');
  const filter = { type: 'gaussian blur', name: 'Gaussian Blur', enabled: true, hasOptions: true,
    opacity: 1, blendMode: 'normal', foregroundColor: { r: 0, g: 0, b: 0 }, backgroundColor: { r: 255, g: 255, b: 255 },
    filter: { radius: { units: 'Pixels', value: 2 } } };
  const doc = writePsdBuffer({
    width: 400, height: 320, imageData: base,
    linkedFiles: [{ id: sourceId, name: 'original.png', data: new Uint8Array(image) }],
    children: [
      { name: 'Base', imageData: base },
      { name: 'Logo', imageData: pixels(160, 160, 255), left: 30, top: 30,
        mask: { left: 30, top: 30, imageData: pixels(160, 160, 255) },
        placedLayer: { id: sourceId, type: 'raster', width: 192, height: 192, transform: [30, 30, 190, 30, 190, 190, 30, 190],
          filter: { enabled: true, validAtPosition: true, maskEnabled: false, maskLinked: true, maskExtendWithWhite: true, list: [filter] } } },
      { name: 'Đường cong', left: 20, top: 20, imageData: pixels(140, 100, 255),
        vectorFill: { type: 'color', color: { r: 237, g: 133, b: 5 } },
        vectorMask: { paths: [{ open: false, operation: 'combine', fillRule: 'non-zero',
          knots: [[20,20,20,20,70,30], [120,35,160,20,160,20], [90,120,90,120,90,120]]
            .map(points => ({ linked: false, points })) }] } },
      { name: 'Chào bạn', left: 60, top: 200, imageData: pixels(200, 60, 255),
        text: { text: 'Chào bạn', transform: [1,0,0,1,60,240], style: { fontSize: 24, font: { name: 'ArialMT' } } },
        effects: { dropShadow: [{ enabled: true, present: true, size: { units: 'Pixels', value: 12 },
          distance: { units: 'Pixels', value: 5 }, color: { r: 0, g: 0, b: 0 }, opacity: 0.7, blendMode: 'multiply' }] } },
    ],
  }, { noBackground: true });
  await page.goto('/');
  await input(page).setInputFiles(psd(doc));
  const field = page.getByLabel('Nội dung chữ');
  await expect(field).toHaveValue('Chào bạn');
  await field.fill('Chào Hà Nội');
  await field.blur();
  await page.getByText('Hiệu ứng lớp', { exact: true }).click();
  await expect(page.getByRole('checkbox', { name: 'Đổ bóng', exact: true })).toBeChecked();
  await page.getByRole('checkbox', { name: 'Phát sáng', exact: true }).check();
  await click(page, 'Đường cong');
  await page.getByLabel('Màu hình').fill('#112233');
  await click(page, 'Xuất ảnh');
  await click(page, 'PSD giữ lớp');
  const pending = page.waitForEvent('download', { timeout: 10000 });
  await click(page, 'Tải PSD về');
  const output = readPsd(await readFile(await (await pending).path()), { useImageData: true });
  const [, smart, shape, type] = output.children;
  expect(type.text.text).toBe('Chào Hà Nội');
  expect(type.text.style.font.name).toBe('ArialMT');
  expect(type.effects.dropShadow[0].size.value).toBe(12);
  expect(type.effects.outerGlow.enabled).toBe(true);
  expect(shape.vectorFill.color).toEqual({ r: 17, g: 34, b: 51 });
  expect(shape.vectorMask.paths[0].knots[0].points[4]).toBeCloseTo(70);
  expect(smart.placedLayer.filter.list[0].filter.radius.value).toBe(2);
  expect(smart.placedLayer.transform).toEqual([30, 30, 190, 30, 190, 190, 30, 190]);
  expect(smart.mask.imageData.width).toBe(160);
  expect(Buffer.from(output.linkedFiles.find(f => f.id === smart.placedLayer.id).data).equals(image)).toBe(true);
});

test('anchor edits export as Bezier paths and a caption stays native type', async ({ page }) => {
  await page.goto('/');
  await page.getByText('Tạo thiết kế hoặc ghép ảnh').click();
  await page.getByRole('button', { name: /Vuông/ }).click();
  await click(page, 'Khối');
  await click(page, 'Sửa điểm vector');
  const point = await page.locator('[data-anchor]').first().boundingBox();
  await page.mouse.move(point.x + point.width / 2, point.y + point.height / 2);
  await page.mouse.down();
  await page.mouse.move(point.x + 40, point.y + 40, { steps: 5 });
  await page.mouse.up();
  await click(page, 'Xong');
  await click(page, 'Chữ & Khung');
  await page.getByPlaceholder('Nhập nội dung chữ...').fill('Chữ trên khung');
  await click(page, 'Xuất ảnh');
  await click(page, 'PSD giữ lớp');
  const pending = page.waitForEvent('download', { timeout: 10000 });
  await click(page, 'Tải PSD về');
  const output = readPsd(await readFile(await (await pending).path()), { useImageData: true });
  const [, shape, caption] = output.children;
  expect(shape.vectorMask.paths[0].knots[0].points[2]).toBeGreaterThan(1080 * 0.34 + 10);
  // One line, as on the screen, although the layer has another font than the caption.
  expect(caption.text.text).toBe('Chữ trên khung');
  expect(caption.effects.dropShadow[0].enabled).toBe(true);
});

const long = 'Một câu thật dài để chữ phải xuống dòng nhiều lần, xem các dòng có còn đúng chỗ khi mở lại hay không';
for (const [font, content] of [
  ['Hiện đại (Sans)', long], ['Cổ điển (Serif)', long], ['Máy chữ (Mono)', long], ['Chữ ký (Script)', long],
  ['Hiện đại (Sans)', 'Hè → Thu'], // the font has no such arrow
  ['Chữ ký (Script)', 'Đà Lạt'], // the last letter leans out of its line
  ['Hiện đại (Sans)', 'KẾ HOẠCH'], // the accent on the capital stands above it
]) {
  test(`a caption in ${font} opens again from its PSD as it was: ${content.slice(0, 10)}`, async ({ page }) => {
    test.skip(process.platform !== 'darwin' && /Serif|Script/.test(font), 'needs the fonts of macOS');
    await openSample(page);
    await click(page, 'Chữ & Khung');
    await page.getByPlaceholder('Nhập nội dung chữ...').fill(content);
    await page.locator('select').filter({ hasText: 'Chữ ký (Script)' }).selectOption({ label: font });
    if (content !== long) await page.getByRole('slider', { name: 'Cỡ chữ' }).press('End');
    const before = await settle(page);
    const buffer = await downloadLayers(page);
    await input(page).setInputFiles(psd(buffer));
    await expect(page.getByLabel('Nội dung chữ')).toHaveValue(content === long ? /^Một câu.*\n.*hay không$/s : content);
    await expect(page.getByText(/thiếu phông/)).toHaveCount(0);
    // Edges and the shadow differ a little: count what is clearly elsewhere.
    const after = await settle(page);
    expect(after.data).toHaveLength(before.data.length);
    expect(after.data.filter((v, i) => Math.abs(v - before.data[i]) > 40).length / after.data.length).toBeLessThan(0.00001);
  });
}

test('group styles and fill opacity remain separate when editing a child', async ({ page }) => {
  const imageData = pixels(180, 120, 255);
  const group = { name: 'Tiêu đề', opacity: 0.8, blendMode: 'pass through',
    effects: { solidFill: [{ enabled: true, present: true, blendMode: 'normal', color: { r: 232, g: 125, b: 33 }, opacity: 1 }] },
    children: [{ name: 'Chữ', imageData, fillOpacity: 0.4, opacity: 0.5,
      text: { text: 'Gốc', transform: [1,0,0,1,20,55], style: { fontSize: 16, font: { name: 'ArialMT' } } } }] };
  const doc = writePsdBuffer({ width: 180, height: 120, imageData, children: [{ imageData, name: 'Nền' }, group] },
    { noBackground: true });
  await page.goto('/');
  await input(page).setInputFiles(psd(doc));
  await page.getByLabel('Nội dung chữ').fill('Bản sửa');
  await click(page, 'Xuất ảnh');
  await click(page, 'PSD giữ lớp');
  const pending = page.waitForEvent('download', { timeout: 10000 });
  await click(page, 'Tải PSD về');
  const result = readPsd(await readFile(await (await pending).path()), { useImageData: true }).children[1];
  expect(result.name).toBe('Tiêu đề');
  expect(result.effects.solidFill[0].color.r).toBe(232);
  expect(result.opacity).toBeCloseTo(0.8, 2);
  expect(result.children[0].text.text).toBe('Bản sửa');
  expect(result.children[0].fillOpacity).toBeCloseTo(0.4, 2);
  expect(result.children[0].opacity).toBeCloseTo(0.5, 2);
});

test('a RAW, and a copy of it after a crop, say in exports which camera took them', async ({ page }) => {
  await page.goto('/');
  await input(page).setInputFiles({ name: 'Studio.DNG', mimeType: 'application/octet-stream', buffer: makeDng() });
  await expect(page.locator('main canvas')).toHaveAttribute('width', '256');
  await settle(page);
  const camera = 'tiff:Make="Studio" tiff:Model="Fixture"', file = (await downloadLayers(page)).toString('latin1');
  expect(file).toContain(camera);
  expect(file.indexOf(camera)).toBeLessThan(file.indexOf('<lm:layers>')); // only the start is read when it is opened again
  await click(page, 'Cắt & Xoay');
  await click(page, 'Bật khung cắt');
  await click(page, 'Áp dụng cắt');
  await expect(page.getByText(/^Ảnh đã được cắt hoặc nắn/)).toBeVisible();
  await click(page, 'Chỉnh màu');
  await click(page, 'Tạo bản sao để chỉnh');
  await expect(page.getByTitle('Studio-edited.png')).toBeVisible();
  await expect(page.locator('main canvas')).toBeVisible(); // away while the copy opens
  await settle(page);
  expect((await downloadLayers(page)).toString('latin1')).toContain(camera);
  await click(page, 'Cắt & Xoay');
  await expect(page.getByText(/^Ảnh đã được cắt hoặc nắn/)).toBeVisible(); // the lens no longer fits the cropped picture
});
