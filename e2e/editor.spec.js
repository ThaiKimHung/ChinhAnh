import { readFile, stat } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { changedShare, draftSaved, openSample, settle, stagePixels } from './helpers.js';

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
