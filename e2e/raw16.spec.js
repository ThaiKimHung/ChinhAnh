import { test, expect } from '@playwright/test';
import { makeDng } from './rawFixture.js';

test('RAW preserves sub-8-bit detail separately from its matching sRGB preview', async ({ page }) => {
  await page.goto('http://localhost:5174/');
  const result = await page.evaluate(async bytes => {
    const { rawLayer } = await import('/src/engine/rawDocument.js');
    const file = new File([Uint8Array.from(bytes)], 'Bayer.DNG');
    const layer = await rawLayer(file);
    const { width, height, colorSpace, data } = layer.highDepth;
    const image = new Image();
    image.src = layer.source;
    await image.decode();
    const ctx = new OffscreenCanvas(width, height).getContext('2d');
    ctx.drawImage(image, 0, 0);
    const preview = ctx.getImageData(0, 0, width, height).data;
    const greens = new Set();
    let drift = 0;
    for (let i = 0; i < data.length; i += 4) {
      greens.add(data[i + 1]);
      for (let j = i; j < i + 4; j++) drift = Math.max(drift, Math.abs(data[j] / 257 - preview[j]));
    }
    return { width, height, colorSpace, type: data.constructor.name, length: data.length, levels: greens.size, drift };
  }, Array.from(makeDng()));
  expect(result).toMatchObject({ width: 256, height: 160, colorSpace: 'srgb', type: 'Uint16Array', length: 256 * 160 * 4 });
  expect(result.levels).toBeGreaterThan(512);
  expect(result.drift).toBeLessThanOrEqual(.5);
});
