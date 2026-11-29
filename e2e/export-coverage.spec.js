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
