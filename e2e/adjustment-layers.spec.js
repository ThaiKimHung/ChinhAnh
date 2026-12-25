import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { initializeCanvas, readPsd, writePsdBuffer } from 'ag-psd';
import { draftSaved, settle } from './helpers.js';

initializeCanvas(() => { throw new Error('Unexpected canvas'); }, (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));

const W = 256, H = 192;
const button = (page, name) => page.getByRole('button', { name, exact: true });
const stageCanvas = page => page.locator('main canvas').first();
const screen = (page, x, y) => stageCanvas(page).evaluate((c, [px, py]) =>
  Array.from(c.getContext('2d').getImageData(Math.floor(px * c.width), Math.floor(py * c.height), 1, 1).data.slice(0, 3)), [(x + .5) / W, (y + .5) / H]);
const near = (actual, expected, by = 3) => expected.every((v, i) => Math.abs(actual[i] - v) <= by);
const at = (image, x, y) => Array.from(image.data.slice((y * image.width + x) * 4, (y * image.width + x) * 4 + 4));
const COLOR = [200, 100, 30], INVERTED = [55, 155, 225];
const CUBE = 'LUT_3D_SIZE 2\n' + Array.from({ length: 8 }, (_, i) => [i & 1, i >> 1 & 1, i >> 2 & 1].map(v => 1 - v).join(' ')).join('\n') + '\n';

async function open(page) {
  const imageData = { width: W, height: H, data: new Uint8ClampedArray(W * H * 4).map((_, i) => [...COLOR, 255][i % 4]) };
  const buffer = writePsdBuffer({ width: W, height: H, imageData, children: [{ name: 'Nền', imageData }] }, { noBackground: true });
  await page.goto('/');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Mau.psd', mimeType: 'application/octet-stream', buffer });
  await expect(stageCanvas(page)).toBeVisible();
  await button(page, 'Thiết kế').click();
  await button(page, 'Chỉnh màu theo lớp').click();
}

async function exported(page) {
  await button(page, 'Xuất ảnh').click();
  await button(page, 'PSD giữ lớp').click();
  const pending = page.waitForEvent('download');
  await button(page, 'Tải PSD về').click();
  return readPsd(await readFile(await (await pending).path()), { useImageData: true });
}

const lut = (page, name, text) => page.getByLabel(/tệp LUT/).setInputFiles({ name, mimeType: '', buffer: Buffer.from(text) });

test('a LUT file colors the picture and stays in the PSD', async ({ page }) => {
  await open(page);
  await lut(page, 'hong.cube', CUBE.slice(0, -8));
  await expect(page.getByRole('alert')).toHaveText(/Không đọc được bảng màu trong “hong.cube”/);
  expect(near(await screen(page, 100, 100), COLOR)).toBe(true);
  await lut(page, 'dao.cube', CUBE);
  await expect(page.getByText(/Bảng màu: dao/)).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await settle(page);
  expect(near(await screen(page, 100, 100), INVERTED)).toBe(true);
  const saved = await exported(page);
  const { adjustment } = saved.children.at(-1);
  expect(adjustment).toMatchObject({ type: 'color lookup', lutFormat: 'cube', lut3DFileName: 'dao.cube' });
  expect(Buffer.from(adjustment.lut3DFileData).toString()).toBe(CUBE);
  expect(near(at(saved.imageData, 100, 100), INVERTED)).toBe(true);
});

// No model and no network: the worker marks a disc in the picture it is given, at once or when the test says so.
const fakeSubject = (context, waits = false) => context.route('**/assets/cutout.worker-*.js', route => route.fulfill({
  contentType: 'text/javascript', headers: { 'Cross-Origin-Embedder-Policy': 'require-corp' },
  body: `const go = new BroadcastChannel('subject');
  self.onmessage = ({ data: { photo } }) => {
    if (!photo) return self.postMessage({ type: 'loaded' });
    const { width, height } = photo, alpha = new Uint8ClampedArray(width * height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      alpha[y * width + x] = Math.hypot(x - width / 2, y - height / 2) < height / 4 ? 255 : 0;
    }
    const finish = () => self.postMessage({ type: 'done', alpha }, [alpha.buffer]);
    if (!${waits}) return finish();
    go.onmessage = finish;
    go.postMessage('waiting');
  };
  self.postMessage({ type: 'ready' });`,
}));

/** Starts the search and returns a function that lets it finish. */
async function startSubject(page, name = 'Chỉ chủ thể') {
  await page.evaluate(() => {
    window.subject = new BroadcastChannel('subject');
    window.subjectWaits = new Promise(resolve => { window.subject.onmessage = resolve; });
  });
  await button(page, name).click();
  await page.evaluate(() => window.subjectWaits.then(() => true));
  return () => page.evaluate(() => window.subject.postMessage('go'));
}

test('an adjustment layer can change only the subject or only the background', async ({ context, page }) => {
  await fakeSubject(context);
  await open(page);
  await page.getByLabel('Kiểu chỉnh màu').selectOption('invert');
  await settle(page);
  expect(near(await screen(page, 10, 10), INVERTED)).toBe(true);

  await button(page, 'Chỉ chủ thể').click();
  await expect(page.getByLabel('Áp dụng mặt nạ')).toBeChecked();
  await settle(page);
  expect(near(await screen(page, 128, 96), INVERTED)).toBe(true);
  expect(near(await screen(page, 10, 10), COLOR)).toBe(true);

  await button(page, 'Chỉ nền').click();
  await expect(button(page, 'Chỉ nền')).toBeEnabled();
  await expect.poll(async () => near(await screen(page, 10, 10), INVERTED)).toBe(true);
  expect(near(await screen(page, 128, 96), COLOR)).toBe(true);

  await page.getByRole('button', { name: /^Hoàn tác/ }).first().click();
  await settle(page);
  expect(near(await screen(page, 128, 96), INVERTED)).toBe(true);
  await draftSaved(page);
  await page.reload();
  await expect(stageCanvas(page)).toBeVisible();
  await settle(page);
  expect(near(await screen(page, 128, 96), INVERTED)).toBe(true);
  expect(near(await screen(page, 10, 10), COLOR)).toBe(true);

  const saved = await exported(page);
  expect(near(at(saved.imageData, 128, 96), INVERTED)).toBe(true);
  expect(near(at(saved.imageData, 10, 10), COLOR)).toBe(true);
  const { mask } = saved.children.at(-1);
  expect(at(mask.imageData, 128 - (mask.left ?? 0), 96 - (mask.top ?? 0))[0]).toBe(255);
  expect(at(mask.imageData, 10 - (mask.left ?? 0), 10 - (mask.top ?? 0))[0]).toBe(0);
});

test('a subject found in a picture that has changed since is not used', async ({ context, page }) => {
  await fakeSubject(context, true);
  await open(page);
  await page.getByLabel('Kiểu chỉnh màu').selectOption('invert');
  const finish = await startSubject(page);
  // A new layer lands on top. Moved down, it lies between the adjustment and the picture that is being searched.
  await button(page, 'Khối').click();
  await button(page, 'Đưa lớp xuống').click();
  await finish();
  await expect(page.getByText(/Ảnh hoặc lớp đã thay đổi trong lúc tạo mặt nạ/)).toBeVisible();
  await settle(page);
  expect(near(await screen(page, 10, 10), INVERTED)).toBe(true);
});

test('a subject is not applied when the cutout was painted meanwhile', async ({ context, page }) => {
  await fakeSubject(context, true);
  await open(page);
  await button(page, 'Tách nền').click();
  await (await startSubject(page, 'Tách nền AI tự động'))();
  await expect(button(page, 'Xóa bớt nền')).toBeVisible();
  // With a picture layer below, the ready cutout is not the answer and the search runs again.
  await button(page, 'Thiết kế').click();
  await button(page, 'Khối').click();
  await button(page, 'Chỉnh màu theo lớp').click();
  const finish = await startSubject(page);
  await button(page, 'Tách nền').click();
  await button(page, 'Xóa bớt nền').click();
  const box = await stageCanvas(page).boundingBox();
  await page.mouse.move(box.x + box.width * .5, box.y + box.height * .4);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * .55, box.y + box.height * .45, { steps: 3 });
  await page.mouse.up();
  await finish();
  await expect(page.getByText(/Ảnh hoặc lớp đã thay đổi trong lúc tạo mặt nạ/)).toBeVisible();
});

test('a layer locked while its mask is made keeps its own', async ({ context, page }) => {
  await fakeSubject(context, true);
  await open(page);
  await button(page, 'Thiết kế').click();
  await button(page, 'Chỉnh màu theo lớp').click();
  const finish = await startSubject(page);
  await button(page, 'Khóa lớp').first().click();
  await finish();
  await expect(page.getByText(/Ảnh hoặc lớp đã thay đổi trong lúc tạo mặt nạ/)).toBeVisible();
  await button(page, 'Mở khóa lớp').click();
  await expect(page.getByRole('checkbox', { name: 'Áp dụng mặt nạ' })).toHaveCount(0);
});

test('a mask that arrives while another layer is dragged stays', async ({ context, page }) => {
  await fakeSubject(context, true);
  await open(page);
  await page.getByLabel('Kiểu chỉnh màu').selectOption('invert');
  const finish = await startSubject(page);
  await button(page, 'Khối').click();
  const box = await stageCanvas(page).boundingBox();
  const middle = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(...middle);
  await page.mouse.down();
  await page.mouse.move(middle[0] + 30, middle[1] + 20, { steps: 4 });
  await finish();
  await expect.poll(async () => near(await screen(page, 10, 10), COLOR)).toBe(true);
  await page.mouse.move(middle[0] + 60, middle[1] + 40, { steps: 4 });
  await page.mouse.up();
  await settle(page);
  expect(near(await screen(page, 10, 10), COLOR)).toBe(true);
  const saved = await exported(page);
  expect(saved.children.find(child => child.adjustment).mask).toBeTruthy();
  const block = saved.children.at(-1);
  expect((block.left + block.right) / 2).toBeGreaterThan(W / 2 + 5);
});

test('an adjustment layer can change only the color that is tapped', async ({ page }) => {
  const BLUE = [40, 90, 200];
  const imageData = { width: W, height: H, data: new Uint8ClampedArray(W * H * 4) };
  for (let p = 0; p < W * H; p++) imageData.data.set([...(p % W < W / 2 ? COLOR : BLUE), 255], p * 4);
  const buffer = writePsdBuffer({ width: W, height: H, imageData, children: [{ name: 'Nền', imageData }] }, { noBackground: true });
  await page.goto('/');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Mau.psd', mimeType: 'application/octet-stream', buffer });
  await expect(stageCanvas(page)).toBeVisible();
  await button(page, 'Thiết kế').click();
  await button(page, 'Chỉnh màu theo lớp').click();
  await page.getByLabel('Kiểu chỉnh màu').selectOption('invert');
  await settle(page);
  const inverted = color => color.map(v => 255 - v);
  const tap = async (x, y) => {
    const box = await stageCanvas(page).boundingBox();
    await page.mouse.click(box.x + x * box.width / W, box.y + y * box.height / H);
  };
  const shows = (left, right) => expect.poll(async () => near(await screen(page, 40, 90), left) && near(await screen(page, 220, 90), right)).toBe(true);

  // The screen shows the inverted picture; the color is that of the picture below the layer.
  await button(page, 'Chỉ một màu').click();
  await tap(220, 60);
  await shows(COLOR, inverted(BLUE));
  await tap(40, 60);
  await shows(inverted(COLOR), BLUE);
  await page.getByRole('slider', { name: 'Độ rộng màu' }).fill('100');
  await page.getByRole('button', { name: /^Hoàn tác/ }).first().click();
  await shows(COLOR, inverted(BLUE));
  await button(page, 'Khóa lớp').first().click();
  await tap(40, 60);
  await page.waitForTimeout(500);
  await shows(COLOR, inverted(BLUE));
  await button(page, 'Mở khóa lớp').click();
  await button(page, 'Ẩn lớp').first().click();
  await tap(40, 60);
  await page.waitForTimeout(500);
  await button(page, 'Hiện lớp').click();
  await shows(COLOR, inverted(BLUE));
  // Added to the blue half, also after some of that was painted away.
  await button(page, 'Tô ẩn').click();
  await expect(button(page, 'Chỉ một màu')).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('slider', { name: 'Cỡ cọ mặt nạ' }).fill('20');
  await tap(220, 90);
  await shows(COLOR, BLUE);
  await button(page, 'Chỉ một màu').click();
  const add = page.getByRole('checkbox', { name: 'Cộng thêm vào vùng đang có' });
  await add.check();
  await tap(40, 60);
  await shows(inverted(COLOR), BLUE);
  expect(near(await screen(page, 160, 40), inverted(BLUE))).toBe(true);
  await add.uncheck();
  await tap(220, 60);
  await shows(COLOR, inverted(BLUE));

  const saved = await exported(page);
  expect(near(at(saved.imageData, 40, 90), COLOR)).toBe(true);
  expect(near(at(saved.imageData, 220, 90), inverted(BLUE))).toBe(true);
});

test('a mask is copied to another layer, also inverted, and each keeps its own', async ({ page }) => {
  await open(page);
  await page.getByLabel('Kiểu chỉnh màu').selectOption('invert');
  await expect(button(page, 'Chép mặt nạ')).toHaveCount(0); // there is no other mask yet
  await page.getByLabel('Hình mặt nạ').selectOption('rect');
  await settle(page);
  const shows = (middle, corner) => expect.poll(async () => near(await screen(page, 128, 96), middle) && near(await screen(page, 5, 5), corner)).toBe(true);
  await shows(INVERTED, COLOR);

  await button(page, 'Chỉnh màu theo lớp').click();
  await page.getByLabel('Kiểu chỉnh màu').selectOption('invert');
  await shows(COLOR, INVERTED); // everything once more
  await button(page, 'Chép mặt nạ').click();
  await shows(COLOR, COLOR);
  await page.getByRole('button', { name: /^Hoàn tác/ }).first().click();
  await shows(COLOR, INVERTED);
  await button(page, 'Chép đảo ngược').click();
  await shows(INVERTED, INVERTED);
  await settle(page);

  // Painting on the copy leaves the other mask alone.
  await button(page, 'Bỏ mặt nạ').click();
  await shows(COLOR, INVERTED);
  await page.getByRole('button', { name: /^Hoàn tác/ }).first().click();
  await shows(INVERTED, INVERTED);
  const saved = await exported(page);
  expect(near(at(saved.imageData, 128, 96), INVERTED) && near(at(saved.imageData, 5, 5), INVERTED)).toBe(true);
  const [first, second] = saved.children.filter(child => child.adjustment).map(({ mask }) => (x, y) => {
    const inside = x >= mask.left && x < mask.right && y >= mask.top && y < mask.bottom;
    return inside ? at(mask.imageData, x - mask.left, y - mask.top)[0] : mask.defaultColor;
  });
  expect([first(128, 96), first(5, 5), second(128, 96), second(5, 5)]).toEqual([255, 0, 0, 255]);
});

test('Blend If hides a layer by what is below it, from a PSD and by its sliders, and stays in the file', async ({ page }) => {
  const paint = color => ({ width: W, height: H, data: new Uint8ClampedArray(W * H * 4).map((_, i) => [...color((i >> 2) % W), 255][i % 4]) });
  const ground = paint(x => x < W / 2 ? [40, 40, 40] : [220, 220, 220]), full = [0, 0, 255, 255];
  const blendingRanges = { compositeGrayBlendSource: full, compositeGraphBlendDestinationRange: [128, 128, 255, 255], ranges: Array(4).fill({ sourceRange: full, destRange: full }) };
  const buffer = writePsdBuffer({ width: W, height: H, imageData: ground, children: [{ name: 'Nền', imageData: ground }, { name: 'Cam', imageData: paint(() => COLOR), blendingRanges }] }, { noBackground: true });
  await page.goto('/');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Mau.psd', mimeType: 'application/octet-stream', buffer });
  await expect(stageCanvas(page)).toBeVisible();
  const shows = (left, right) => expect.poll(async () => near(await screen(page, 40, 90), left) && near(await screen(page, 220, 90), right)).toBe(true);
  await shows([40, 40, 40], COLOR);
  await draftSaved(page);
  await page.reload();
  await shows([40, 40, 40], COLOR);

  await button(page, 'Thiết kế').click();
  await page.getByRole('button', { name: 'Cam', exact: true }).click();
  const slider = name => page.getByRole('slider', { name });
  await expect(slider('Ẩn chỗ tối hơn · ảnh dưới')).toHaveValue('128');
  await slider('Ẩn chỗ tối hơn · ảnh dưới').fill('0');
  await shows(COLOR, COLOR);
  await slider('Ẩn chỗ sáng hơn · ảnh dưới').fill('100');
  await slider('Ẩn chỗ sáng hơn · ảnh dưới').blur();
  await shows(COLOR, [220, 220, 220]);
  await settle(page);
  for (const bits of ['8', '16']) {
    await button(page, 'Xuất ảnh').click();
    await button(page, 'PSD giữ lớp').click();
    await page.getByLabel('Độ sâu màu PSD').selectOption(bits);
    const pending = page.waitForEvent('download');
    await button(page, 'Tải PSD về').click();
    const saved = readPsd(await readFile(await (await pending).path()), { useImageData: true }), scale = bits === '16' ? 257 : 1;
    expect(saved.children.at(-1).blendingRanges.compositeGraphBlendDestinationRange).toEqual([0, 0, 100, 100]);
    for (const [x, color] of [[40, COLOR], [220, [220, 220, 220]]]) expect(near(at(saved.imageData, x, 90).map(v => v / scale), color)).toBe(true);
  }
  await button(page, 'Bỏ Blend If').click();
  await shows(COLOR, COLOR);
});

test('an adjustment takes the colors of a sample photo inside its mask only', async ({ page }) => {
  await open(page);
  await page.getByLabel('Hình mặt nạ').selectOption('rect');
  const sample = await page.evaluate(() => {
    const c = document.createElement('canvas');
    Object.assign(c.getContext('2d'), { fillStyle: 'rgb(90,140,160)' }).fillRect(0, 0, 300, 150);
    return c.toDataURL().split(',')[1];
  });
  const choose = (name, buffer) => page.getByLabel('Lấy màu theo ảnh mẫu').setInputFiles({ name, mimeType: 'image/png', buffer });
  await choose('hong.png', Buffer.from('không phải ảnh'));
  await expect(page.getByRole('alert')).toHaveText(/ảnh/);
  await choose('mau.png', Buffer.from(sample, 'base64'));
  const shows = (middle, corner) => expect.poll(async () => near(await screen(page, 128, 96), middle) && near(await screen(page, 5, 5), corner)).toBe(true);
  await shows([90, 140, 160], COLOR);
  await expect(page.getByLabel('Kiểu chỉnh màu')).toHaveValue('curves');
  await page.getByRole('button', { name: /^Hoàn tác/ }).first().click();
  await shows(COLOR, COLOR);
  await page.getByRole('button', { name: /^Làm lại/ }).first().click();
  await shows([90, 140, 160], COLOR);
  await settle(page);
  const saved = await exported(page), layer = saved.children.at(-1);
  expect(layer.adjustment.type).toBe('curves');
  expect(layer.mask).toBeTruthy();
  expect(near(at(saved.imageData, 128, 96), [90, 140, 160]) && near(at(saved.imageData, 5, 5), COLOR)).toBe(true);
});

test('a mask copy that ends after the panel was left changes nothing', async ({ page }) => {
  await open(page);
  await page.getByLabel('Kiểu chỉnh màu').selectOption('invert');
  await page.getByLabel('Hình mặt nạ').selectOption('rect');
  await button(page, 'Chỉnh màu theo lớp').click();
  await page.getByLabel('Kiểu chỉnh màu').selectOption('invert');
  const shows = (middle, corner) => expect.poll(async () => near(await screen(page, 128, 96), middle) && near(await screen(page, 5, 5), corner)).toBe(true);
  await shows(COLOR, INVERTED);
  await settle(page);
  await page.evaluate(() => {
    const { toBlob } = HTMLCanvasElement.prototype;
    HTMLCanvasElement.prototype.toBlob = function (...args) {
      HTMLCanvasElement.prototype.toBlob = toBlob;
      window.release = () => toBlob.apply(this, args);
    };
  });
  await button(page, 'Chép đảo ngược').click();
  await page.waitForFunction(() => window.release);
  await button(page, 'Bộ lọc').or(button(page, 'Chỉnh màu')).first().click();
  const undo = page.getByRole('button', { name: /^Hoàn tác/ }).first();
  await undo.click();
  await undo.click();
  await shows(INVERTED, COLOR);
  await page.evaluate(() => window.release());
  await page.waitForTimeout(1000);
  await shows(INVERTED, COLOR);
  await page.getByRole('button', { name: /^Làm lại/ }).first().click(); // still there
  await page.getByRole('button', { name: /^Làm lại/ }).first().click();
  await shows(COLOR, INVERTED);
});

test('the colors of a sample photo are matched to the layer it is clipped to, with the photo settings of now', async ({ page }) => {
  const fill = (w, h, color) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4).map((_, i) => [...color, 255][i % 4]) });
  const ground = fill(W, H, COLOR);
  const buffer = writePsdBuffer({ width: W, height: H, imageData: ground, children: [{ name: 'Nền', imageData: ground },
    { name: 'Áo', left: 100, top: 70, imageData: fill(50, 50, [40, 60, 120]) }, { name: 'Màu áo', clipping: true, adjustment: { type: 'curves', channels: [[{ input: 0, output: 0 }, { input: 255, output: 255 }]] } }] }, { noBackground: true });
  await page.goto('/');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Mau.psd', mimeType: 'application/octet-stream', buffer });
  await expect(stageCanvas(page)).toBeVisible();
  await button(page, 'Thiết kế').click();
  await page.getByText('Màu áo', { exact: true }).first().click();
  const sample = Buffer.from(await page.evaluate(() => {
    const c = document.createElement('canvas');
    Object.assign(c.getContext('2d'), { fillStyle: 'rgb(90,140,160)' }).fillRect(0, 0, 300, 150);
    return c.toDataURL().split(',')[1];
  }), 'base64');
  const choose = () => page.getByLabel('Lấy màu theo ảnh mẫu').setInputFiles({ name: 'mau.png', mimeType: 'image/png', buffer: sample });
  await choose();
  await expect.poll(async () => near(await screen(page, 120, 90), [90, 140, 160]) && near(await screen(page, 5, 5), COLOR)).toBe(true);

  // The photo gets brighter while the sample is still being read.
  await page.getByRole('button', { name: /^Hoàn tác/ }).first().click();
  await button(page, 'Cắt theo lớp hoặc nhóm bên dưới').or(page.getByLabel('Cắt theo lớp hoặc nhóm bên dưới')).first().click();
  await page.evaluate(() => {
    const read = window.createImageBitmap;
    window.createImageBitmap = async (...args) => {
      if (args[0] instanceof Blob) await new Promise(resolve => { window.release = resolve; });
      return read(...args);
    };
  });
  await choose();
  await page.waitForFunction(() => window.release);
  await button(page, 'Chỉnh màu').click();
  const exposure = page.getByRole('slider', { name: 'Phơi sáng (Exposure)' });
  await exposure.fill('40');
  await exposure.blur();
  await expect.poll(async () => near(await screen(page, 5, 5), COLOR, 8)).toBe(false);
  await page.evaluate(() => window.release());
  await expect.poll(async () => near(await screen(page, 5, 5), [90, 140, 160])).toBe(true);

  // The layer itself is changed while a sample is being read: that edit stays.
  await button(page, 'Thiết kế').click();
  await page.evaluate(() => { window.release = null; });
  await choose();
  await page.waitForFunction(() => window.release);
  await page.getByLabel('Kiểu chỉnh màu').selectOption('invert');
  await page.evaluate(() => window.release());
  await expect(page.getByRole('alert')).toHaveText(/đã được chỉnh/);
  await expect(page.getByLabel('Kiểu chỉnh màu')).toHaveValue('invert');
});
