import { expect, test } from '@playwright/test';
import { DEV_URL } from './helpers.js';

test('original PNG export preserves a transparent cutout edge without fading it twice', async ({ page }) => {
  await page.goto(DEV_URL);
  const result = await page.evaluate(async () => {
    const { renderForExport } = await import('/src/engine/renderComposite.js');
    const { encodeCanvas } = await import('/src/engine/exportImage.js');
    const { DEFAULT_ADJUSTMENTS, DEFAULT_BEAUTY, DEFAULT_BG_STATE } = await import('/src/engine/imagePipeline.js');
    const source = document.createElement('canvas');
    source.width = 64;
    source.height = 32;
    const ctx = source.getContext('2d');
    ctx.fillStyle = 'rgb(200,70,30)';
    ctx.fillRect(0, 0, 64, 32);
    const origData = new ImageData(16, 8);
    const workData = new ImageData(16, 8);
    const cutoutAlpha = new Uint8ClampedArray(16 * 8);
    for (let p = 0; p < cutoutAlpha.length; p++) {
      const alpha = p % 16 < 8 ? 0 : 255;
      origData.data.set([200, 70, 30, 255], p * 4);
      workData.data.set([200, 70, 30, alpha], p * 4);
      cutoutAlpha[p] = alpha;
    }
    const canvas = await renderForExport({ url: source.toDataURL() }, {
      origData, workData, cutoutAlpha, replaceMask: new Uint8ClampedArray(16 * 8).fill(255),
      adjustments: DEFAULT_ADJUSTMENTS, beauty: DEFAULT_BEAUTY,
      bgState: { ...DEFAULT_BG_STATE, mode: 'transparent', feather: 0, decontaminate: false },
    }, 'original');
    const image = await createImageBitmap(await encodeCanvas(canvas, 'image/png', 1));
    const output = document.createElement('canvas');
    output.width = image.width;
    output.height = image.height;
    const out = output.getContext('2d');
    out.drawImage(image, 0, 0);
    image.close();
    return { width: output.width, height: output.height,
      alphas: [0, 31, 32, 63].map((x) => out.getImageData(x, 16, 1, 1).data[3]) };
  });
  expect(result).toEqual({ width: 64, height: 32, alphas: [0, 96, 159, 255] });
});

test('masks are cropped, rotated and flipped exactly like the photo', async ({ page }) => {
  await page.goto(DEV_URL);
  const result = await page.evaluate(async () => {
    const { transformAlphaMask } = await import('/src/engine/canvasUtils.js');
    const { transformImageCanvas } = await import('/src/engine/exportImage.js');
    const width = 13, height = 8;
    const mask = Uint8ClampedArray.from({ length: width * height }, (_, i) => (i * 37) % 256);
    const photo = document.createElement('canvas');
    photo.width = width;
    photo.height = height;
    const image = new ImageData(width, height);
    mask.forEach((v, i) => image.data.set([v, v, v, 255], i * 4));
    photo.getContext('2d').putImageData(image, 0, 0);
    const operations = [
      { type: 'rotate', degrees: 90 }, { type: 'rotate', degrees: -90 },
      { type: 'flip', direction: 'h' }, { type: 'flip', direction: 'v' },
      { type: 'crop', rect: { x: 20, y: 30, w: 50, h: 40 } },
    ];
    return operations.map((operation) => {
      const turned = transformImageCanvas(photo, operation);
      const expected = turned.getContext('2d').getImageData(0, 0, turned.width, turned.height).data.filter((_, i) => i % 4 === 0);
      const moved = transformAlphaMask(mask, width, height, operation);
      let max = 0;
      moved.forEach((v, i) => { max = Math.max(max, Math.abs(v - expected[i])); });
      return { name: JSON.stringify(operation), size: moved.length === expected.length, max };
    });
  });
  for (const r of result) expect(r, r.name).toMatchObject({ size: true, max: 0 });
});

test('photos turned in the worker match the canvas, also when straightened', async ({ page }) => {
  await page.goto(DEV_URL);
  const worst = await page.evaluate(async () => {
    const { imageDataToCanvas } = await import('/src/engine/canvasUtils.js');
    const { transformImageCanvas } = await import('/src/engine/exportImage.js');
    const { transformPhotos } = await import('/src/engine/transformPhotos.js');
    const width = 61, height = 40;
    const photo = new ImageData(width, height);
    for (let i = 0; i < photo.data.length; i++) photo.data[i] = i % 4 === 3 ? 255 : (i * 7 + (i >> 5) * 13) % 256;
    const operations = [
      { type: 'rotate', degrees: 90 }, { type: 'rotate', degrees: -90 }, { type: 'rotate', degrees: 180 },
      { type: 'flip', direction: 'h' }, { type: 'flip', direction: 'v' },
      { type: 'crop', rect: { x: 10, y: 20, w: 55, h: 60 } }, { type: 'straighten', angle: 4 },
      { type: 'perspective', vertical: 60, horizontal: -30, lens: 40 },
    ];
    const differences = {};
    for (const operation of operations) {
      const canvas = transformImageCanvas(imageDataToCanvas(photo), operation);
      const expected = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      const [first, second] = await transformPhotos([photo, photo], operation);
      let most = first.width === expected.width && first.height === expected.height ? 0 : 999;
      for (let i = 0; i < expected.data.length; i++) {
        most = Math.max(most, Math.abs(first.data[i] - expected.data[i]), Math.abs(first.data[i] - second.data[i]));
      }
      differences[JSON.stringify(operation)] = most;
    }
    return differences;
  });
  for (const [operation, most] of Object.entries(worst)) {
    expect(most, operation).toBeLessThanOrEqual(operation.includes('straighten') ? 3 : 0);
  }
});

test('the export window says that a crop frame or an angle was not applied', async ({ page }) => {
  await page.goto('/');
  await page.locator('input[type=file]').first().setInputFiles(['public/icon-192.png']);
  await page.getByRole('button', { name: 'Cắt & Xoay', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Xuất ảnh' }), note = dialog.getByText(/chưa được áp dụng/);
  const open = async () => { await page.getByRole('button', { name: 'Xuất ảnh', exact: true }).click(); await expect(dialog).toBeVisible(); };
  const close = () => dialog.getByRole('button', { name: 'Đóng hộp thoại xuất ảnh' }).click();
  await open();
  await expect(note).toHaveCount(0);
  await close();
  await page.getByRole('button', { name: '1:1', exact: true }).click();
  await open();
  await expect(note).toContainText('Khung cắt');
  await close();
  await page.getByRole('slider', { name: 'Nắn thẳng góc nghiêng' }).press('ArrowRight');
  await open();
  await expect(note).toContainText('Góc nghiêng');
  await close();
  await page.getByRole('button', { name: 'Áp dụng xoay' }).click();
  await expect(page.getByRole('button', { name: 'Áp dụng xoay' })).toHaveCount(0);
  await open();
  await expect(note).toHaveCount(0);
});
