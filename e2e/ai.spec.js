import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { changedShare, draftSaved, dropCanvas, openSample, settle, stagePixels } from './helpers.js';

// These download AI models from public CDNs. Set E2E_OFFLINE=1 to skip them.
test.skip(!!process.env.E2E_OFFLINE, 'needs network for AI models');

test('AI background removal makes the background transparent', async ({ page }) => {
  test.setTimeout(180_000);
  await openSample(page);
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  await page.getByRole('button', { name: 'Tách nền', exact: true }).click();
  await page.getByRole('button', { name: 'Tách nền AI tự động' }).click();
  await expect(page.getByRole('button', { name: /Đang tách nền AI/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Chạy lại Tách nền AI' })).toBeVisible({ timeout: 150_000 });
  await expect(page.getByText(/Không thể tách nền/)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => {
    const c = document.querySelector('main canvas');
    return c.getContext('2d').getImageData(4, 4, 1, 1).data[3];
  })).toBe(0);

  // Restoring pixels must also discard the matte moved by a liquify stroke.
  await page.getByRole('button', { name: 'Nắn bóp', exact: true }).click();
  const box = await page.locator('main canvas').boundingBox();
  await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.45);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.82, box.y + box.height * 0.45, { steps: 5 });
  await page.mouse.up();
  const edited = await settle(page);
  await page.getByRole('button', { name: 'Khôi phục gốc', exact: true }).click();
  await page.getByRole('button', { name: 'Tách nền', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Tách nền AI tự động', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Chạy lại Tách nền AI', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: /Hoàn tác/ }).click();
  await expect(page.getByRole('button', { name: 'Chạy lại Tách nền AI', exact: true })).toBeVisible();
  await expect.poll(async () => changedShare(edited, await stagePixels(page))).toBe(0);

  await page.getByRole('button', { name: 'Xóa vật thể', exact: true }).click();
  await page.getByRole('button', { name: 'Cắt & dán', exact: true }).click();
  await page.getByRole('slider', { name: 'Làm mềm viền', exact: true }).focus();
  await page.keyboard.press('Home');
  await page.getByRole('checkbox', { name: /Hòa sáng tối theo vùng mới/ }).uncheck();
  const targetPixel = () => page.evaluate(() => {
    const c = document.querySelector('main canvas');
    return [...c.getContext('2d').getImageData(Math.floor(c.width * 0.12), Math.floor(c.height * 0.2), 1, 1).data];
  });
  expect((await targetPixel())[3]).toBe(0);
  const patchBox = await page.locator('main canvas').boundingBox();
  const at = (x, y) => [patchBox.x + patchBox.width * x, patchBox.y + patchBox.height * y];
  await page.mouse.move(...at(0.43, 0.4));
  await page.mouse.down();
  await page.mouse.move(...at(0.50, 0.46), { steps: 5 });
  await page.mouse.up();
  await page.mouse.move(...at(0.465, 0.43));
  await page.mouse.down();
  await page.mouse.move(...at(0.12, 0.2), { steps: 5 });
  await page.mouse.up();
  // The AI's foreground matte can be slightly below 255 even inside a cheek.
  await expect.poll(async () => (await targetPixel())[3]).toBeGreaterThan(240);
  const preview = await targetPixel();
  await page.getByRole('button', { name: 'Áp dụng', exact: true }).click();
  await expect.poll(targetPixel).toEqual(preview);
  await page.getByRole('button', { name: /Hoàn tác/ }).click();
  await expect.poll(async () => (await targetPixel())[3]).toBe(0);
  await page.getByRole('button', { name: /Làm lại/ }).click();
  await expect.poll(targetPixel).toEqual(preview);
});

test('faces are detected and "Mắt to" retouches them', async ({ page }) => {
  test.setTimeout(120_000);
  await openSample(page);
  await page.getByRole('button', { name: 'Nắn bóp' }).click();
  await expect(page.getByText('Đã nhận diện khuôn mặt.')).toBeVisible({ timeout: 90_000 });
  const before = await settle(page);
  await page.getByRole('button', { name: 'Mắt to' }).click();
  await expect.poll(async () => changedShare(before, await stagePixels(page))).toBeGreaterThan(0.002);
});

/** Mean brightness of the cheek band in each third of the stage canvas (one person per third). */
const thirdsBrightness = (page) =>
  page.evaluate(() => {
    const c = document.querySelector('main canvas');
    const { data, width, height } = c.getContext('2d').getImageData(0, 0, c.width, c.height);
    return [0, 1, 2].map((t) => {
      let sum = 0, n = 0;
      for (let y = Math.round(height * 0.35); y < height * 0.6; y += 2) {
        for (let x = Math.round(width * (t / 3 + 0.12)); x < width * (t / 3 + 0.22); x += 2) {
          const i = (y * width + x) * 4;
          sum += data[i] + data[i + 1] + data[i + 2];
          n++;
        }
      }
      return sum / n / 3;
    });
  });

test('removing a face remaps the remaining person through undo, redo and draft reload', async ({ page }) => {
  test.setTimeout(120_000);
  await openSample(page);
  // Two portraits separated by a clean tile, which can be pasted over the left portrait.
  await page.evaluate(async () => {
    const src = document.querySelector('main canvas');
    const cell = 500, height = Math.round(cell * src.height / src.width);
    const c = document.createElement('canvas');
    c.width = cell * 3;
    c.height = height;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#969696';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(src, 0, 0, cell, height);
    ctx.drawImage(src, cell * 2, 0, cell, height);
    const blob = await new Promise((resolve) => c.toBlob(resolve, 'image/png'));
    const dt = new DataTransfer();
    dt.items.add(new File([blob], 'two-people.png', { type: 'image/png' }));
    document.querySelector('main').dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: dt }));
  });
  await expect.poll(() => page.evaluate(() => document.querySelector('main canvas')?.width)).toBe(1500);
  await page.getByRole('button', { name: 'Chân dung', exact: true }).click();
  const picker = page.getByRole('group', { name: 'Chọn người để chỉnh' });
  await expect(picker.getByRole('button')).toHaveCount(3, { timeout: 90_000 });
  await page.getByRole('button', { name: 'Chọn Người 2' }).click();
  const brighten = page.getByRole('slider', { name: 'Làm sáng da (Brighten)', exact: true });
  await brighten.focus();
  await page.keyboard.press('End');
  await settle(page);
  const rightBrightness = (await thirdsBrightness(page))[2];

  await page.getByRole('button', { name: 'Xóa vật thể', exact: true }).click();
  await page.getByRole('button', { name: 'Cắt & dán', exact: true }).click();
  await page.getByRole('slider', { name: 'Làm mềm viền', exact: true }).focus();
  await page.keyboard.press('Home');
  await page.getByRole('checkbox', { name: /Hòa sáng tối theo vùng mới/ }).uncheck();
  const box = await page.locator('main canvas').boundingBox();
  const at = (x, y) => [box.x + box.width * x, box.y + box.height * y];
  await page.mouse.move(...at(0.335, 0.005));
  await page.mouse.down();
  await page.mouse.move(...at(0.665, 0.995), { steps: 6 });
  await page.mouse.up();
  await page.mouse.move(...at(0.5, 0.5));
  await page.mouse.down();
  await page.mouse.move(...at(1 / 6, 0.5), { steps: 6 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'Áp dụng', exact: true }).click();
  // Export before opening Portrait: export itself must refresh anchors and render the new person mapping.
  await page.getByRole('button', { name: 'Xuất ảnh', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Xuất ảnh' });
  await dialog.getByRole('button', { name: /Bản đang chỉnh/ }).click();
  await dialog.getByRole('button', { name: /^PNG/ }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dialog.getByRole('button', { name: 'Tải ảnh về' }).click(),
  ]);
  const bytes = await readFile(await download.path());
  const exportedBrightness = await page.evaluate(async (base64) => {
    const image = await createImageBitmap(await (await fetch('data:image/png;base64,' + base64)).blob());
    const c = document.createElement('canvas');
    c.width = image.width;
    c.height = image.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(image, 0, 0);
    image.close();
    const { data, width, height } = ctx.getImageData(0, 0, c.width, c.height);
    let sum = 0, n = 0;
    for (let y = Math.round(height * 0.35); y < height * 0.6; y += 2) {
      for (let x = Math.round(width * (2 / 3 + 0.12)); x < width * (2 / 3 + 0.22); x += 2) {
        const i = (y * width + x) * 4;
        sum += data[i] + data[i + 1] + data[i + 2];
        n++;
      }
    }
    return sum / n / 3;
  }, bytes.toString('base64'));
  expect(Math.abs(exportedBrightness - rightBrightness)).toBeLessThan(0.5);
  await page.getByRole('button', { name: 'Chân dung', exact: true }).click();
  const singleFace = page.getByText('Màu da lấy theo khuôn mặt đã nhận diện.', { exact: true });
  await expect(singleFace).toBeVisible();
  await expect(picker).toHaveCount(0);
  await expect(brighten).toHaveValue('100');
  await expect(page.getByText('Người 1 đang có mức riêng.', { exact: true })).toBeVisible();
  await expect.poll(async () => Math.abs((await thirdsBrightness(page))[2] - rightBrightness)).toBeLessThan(0.5);

  await page.getByRole('button', { name: /Hoàn tác/ }).click();
  await expect(picker.getByRole('button')).toHaveCount(3);
  await expect(picker).toContainText('Chỉnh cho: Người 2');
  await page.getByRole('button', { name: /Làm lại/ }).click();
  await expect(singleFace).toBeVisible();
  await expect(picker).toHaveCount(0);
  await expect(brighten).toHaveValue('100');
  await draftSaved(page);
  await page.reload();
  await page.getByRole('button', { name: 'Chân dung', exact: true }).click();
  await expect(singleFace).toBeVisible();
  await expect(brighten).toHaveValue('100');
  await expect.poll(async () => Math.abs((await thirdsBrightness(page))[2] - rightBrightness)).toBeLessThan(0.5);
});

test('one person keeps their own skin level through flip, undo and redo', async ({ page }) => {
  test.setTimeout(120_000);
  await openSample(page);
  // A three-person photo made from the sample portrait, dropped onto the stage.
  await page.evaluate(async () => {
    const src = document.querySelector('main canvas');
    const cell = 500, h = Math.round((cell * src.height) / src.width);
    const c = document.createElement('canvas');
    c.width = cell * 3;
    c.height = h;
    for (let i = 0; i < 3; i++) c.getContext('2d').drawImage(src, i * cell, 0, cell, h);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92));
    const dt = new DataTransfer();
    dt.items.add(new File([blob], 'nhom.jpg', { type: 'image/jpeg' }));
    const main = document.querySelector('main');
    main.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    main.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  });
  await expect.poll(() => page.evaluate(() => document.querySelector('main canvas')?.width ?? 0)).toBe(1500);
  await page.getByRole('button', { name: 'Chân dung', exact: true }).click();
  const picker = page.getByRole('group', { name: 'Chọn người để chỉnh' });
  await expect(picker.getByRole('button')).toHaveCount(4, { timeout: 90_000 });
  await settle(page);
  const before = await thirdsBrightness(page);

  // Pick the person on the left, then raise "Làm sáng da" for them only.
  await page.getByRole('button', { name: 'Chọn Người 1' }).click();
  await expect(picker).toContainText('Chỉnh cho: Người 1');
  await page.getByRole('slider').nth(1).focus();
  for (let i = 0; i < 7; i++) await page.keyboard.press('PageUp');
  await settle(page);
  const after = await thirdsBrightness(page);

  expect(after[0] - before[0]).toBeGreaterThan(5);
  expect(Math.abs(after[1] - before[1])).toBeLessThan(0.5);
  expect(Math.abs(after[2] - before[2])).toBeLessThan(0.5);

  // The same person moves from the left to the right, while their level follows.
  await page.getByRole('button', { name: 'Cắt & Xoay', exact: true }).click();
  await page.getByRole('button', { name: 'Lật ngang', exact: true }).click();
  await page.getByRole('button', { name: 'Chân dung', exact: true }).click();
  await expect(picker).toContainText('Chỉnh cho: Người 3');
  await expect.poll(async () => {
    const [flippedLeft, , flippedRight] = await thirdsBrightness(page);
    return flippedRight - flippedLeft;
  }).toBeGreaterThan(5);

  await page.getByRole('button', { name: /Hoàn tác/ }).click();
  await expect(picker).toContainText('Chỉnh cho: Người 1');
  await expect.poll(async () => {
    const [left, , right] = await thirdsBrightness(page);
    return left - right;
  }).toBeGreaterThan(5);
  await page.getByRole('button', { name: /Làm lại/ }).click();
  await expect(picker).toContainText('Chỉnh cho: Người 3');
  await expect.poll(async () => {
    const [left, , right] = await thirdsBrightness(page);
    return right - left;
  }).toBeGreaterThan(5);

  await draftSaved(page);
  await page.getByRole('button', { name: 'Chọn Người 2' }).click();
  await expect(picker).toContainText('Chỉnh cho: Người 2');
  await draftSaved(page);
  await page.reload();
  await page.getByRole('button', { name: 'Chân dung', exact: true }).click();
  await expect(picker).toContainText('Chỉnh cho: Người 2');
});

test('a cutout that ends after switching photos still reaches its own photo', async ({ page }) => {
  test.setTimeout(180_000);
  await openSample(page);
  await page.getByRole('button', { name: 'Tách nền', exact: true }).click();
  await page.getByRole('button', { name: 'Tách nền AI tự động' }).click();
  await dropCanvas(page, 'khac.png', 400, 300, (ctx) => { ctx.fillStyle = 'teal'; ctx.fillRect(0, 0, 400, 300); });
  const width = () => page.evaluate(() => document.querySelector('main canvas')?.width);
  await expect.poll(width).toBe(400);
  // The button of this photo is free again once the other one's cutout is done.
  await expect(page.getByRole('button', { name: 'Tách nền AI tự động' })).toBeEnabled({ timeout: 150_000 });
  const corner = () => page.evaluate(() => document.querySelector('main canvas').getContext('2d').getImageData(4, 4, 1, 1).data[3]);
  expect(await corner()).toBe(255);
  await page.getByTitle('Chân dung mẫu.jpg').click({ position: { x: 20, y: 40 } });
  await expect(page.getByRole('button', { name: 'Chạy lại Tách nền AI' })).toBeVisible();
  await expect.poll(corner).toBe(0);
  await page.getByTitle('Hoàn tác (Ctrl+Z)').click();
  await expect.poll(corner).toBe(255);
});

test('face detection tries again once the network is back', async ({ page }) => {
  test.setTimeout(120_000);
  await page.route('https://storage.googleapis.com/**', (route) => route.abort());
  await openSample(page);
  await page.getByRole('button', { name: 'Nắn bóp', exact: true }).click();
  await expect(page.getByText(/Không tải được bộ nhận diện/)).toBeVisible({ timeout: 60_000 });
  await page.unroute('https://storage.googleapis.com/**');
  await page.getByRole('button', { name: 'Chân dung', exact: true }).click();
  await expect(page.getByText(/Màu da lấy theo/)).toBeVisible({ timeout: 60_000 });
});
