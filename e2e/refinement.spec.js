import { expect, test } from '@playwright/test';
import { DEV_URL } from './helpers.js';

test('a light detail beside dark hair survives decontamination on black and white backgrounds', async ({ page }) => {
  await page.goto(DEV_URL);
  const results = await page.evaluate(async () => {
    const { renderCompositeCanvas } = await import('/src/engine/renderComposite.js');
    const { DEFAULT_ADJUSTMENTS, DEFAULT_BEAUTY, DEFAULT_BG_STATE } = await import('/src/engine/imagePipeline.js');
    const width = 61, height = 21;
    const source = new ImageData(width, height);
    const matte = new Uint8ClampedArray(width * height);
    for (let p = 0; p < matte.length; p++) {
      const x = p % width;
      const color = x < 20 ? [30, 25, 20] : x === 24 ? [145, 160, 175] : [120, 135, 150];
      source.data.set([...color, 255], p * 4);
      matte[p] = x < 20 ? 255 : x === 24 ? 160 : 0;
    }
    return ['#000000', '#ffffff'].map((color) => {
      const canvas = renderCompositeCanvas({ workData: source, cutoutAlpha: matte,
        adjustments: DEFAULT_ADJUSTMENTS, beauty: DEFAULT_BEAUTY,
        bgState: { ...DEFAULT_BG_STATE, mode: 'color', color, feather: 0 } });
      const ctx = canvas.getContext('2d');
      return { detail: [...ctx.getImageData(24, 10, 1, 1).data], background: [...ctx.getImageData(40, 10, 1, 1).data] };
    });
  });
  for (const [index, expected] of [[0, [100, 110, 119, 255]], [1, [195, 205, 214, 255]]]) {
    results[index].detail.forEach((channel, c) => expect(Math.abs(channel - expected[c])).toBeLessThanOrEqual(1));
  }
  expect(results[0].background).toEqual([0, 0, 0, 255]);
  expect(results[1].background).toEqual([255, 255, 255, 255]);
});

test('restoring towards transparent original pixels keeps the visible color in the encoded PNG', async ({ page }) => {
  await page.goto(DEV_URL);
  const result = await page.evaluate(async () => {
    const { applySkinBrushStroke, DEFAULT_ADJUSTMENTS, DEFAULT_BEAUTY, DEFAULT_BG_STATE } = await import('/src/engine/imagePipeline.js');
    const { renderCompositeCanvas } = await import('/src/engine/renderComposite.js');
    const { encodeCanvas } = await import('/src/engine/exportImage.js');
    const workData = new ImageData(12, 12);
    for (let p = 0; p < 144; p++) workData.data.set([200, 20, 10, 255], p * 4);
    const original = new ImageData(12, 12);
    applySkinBrushStroke(workData, original, 6, 6, 4, 0.5, 'restore');
    const canvas = renderCompositeCanvas({ workData, adjustments: DEFAULT_ADJUSTMENTS,
      beauty: DEFAULT_BEAUTY, bgState: DEFAULT_BG_STATE });
    const decoded = await createImageBitmap(await encodeCanvas(canvas, 'image/png', 1));
    const output = document.createElement('canvas');
    output.width = output.height = 12;
    const ctx = output.getContext('2d');
    ctx.drawImage(decoded, 0, 0);
    decoded.close();
    return [...ctx.getImageData(6, 6, 1, 1).data];
  });
  result.forEach((channel, c) => expect(Math.abs(channel - [200, 20, 10, 128][c])).toBeLessThanOrEqual(1));
});
