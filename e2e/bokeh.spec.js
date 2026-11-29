import { expect, test } from '@playwright/test';
import { DEV_URL } from './helpers.js';

test('bokeh preserves source coverage and blends a soft subject edge once', async ({ page }) => {
  await page.goto(DEV_URL);
  const pixels = await page.evaluate(async () => {
    const { renderCompositeCanvas } = await import('/src/engine/renderComposite.js');
    const { DEFAULT_ADJUSTMENTS, DEFAULT_BEAUTY, DEFAULT_BG_STATE } = await import('/src/engine/imagePipeline.js');
    const width = 64, height = 32;
    const workData = new ImageData(width, height);
    const matte = new Uint8ClampedArray(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const p = y * width + x;
        const edge = x === 20 && y === 16;
        workData.data.set(edge ? [240, 20, 20, 128] : [20, 20, 240, x < 4 ? 0 : x < 48 ? 128 : 255], p * 4);
        if (edge) matte[p] = 128;
      }
    }
    const canvas = renderCompositeCanvas({ workData, cutoutAlpha: matte, adjustments: DEFAULT_ADJUSTMENTS, beauty: DEFAULT_BEAUTY,
      bgState: { ...DEFAULT_BG_STATE, mode: 'bokeh', blurAmount: 4, feather: 0, decontaminate: false } });
    const result = canvas.getContext('2d').getImageData(0, 0, width, height).data;
    const at = (x, y) => [...result.slice((y * width + x) * 4, (y * width + x) * 4 + 4)];
    return { transparent: at(1, 16), background: at(10, 16), edge: at(20, 16), opaque: at(56, 16) };
  });
  expect(pixels.transparent[3]).toBe(0);
  expect(pixels.background[3]).toBe(128);
  expect(pixels.edge[3]).toBe(128);
  expect(pixels.opaque[3]).toBe(255);
  expect(pixels.edge[0]).toBeGreaterThan(120);
  expect(pixels.edge[0]).toBeLessThan(145);
  expect(pixels.edge[2]).toBeGreaterThan(115);
  expect(pixels.edge[2]).toBeLessThan(140);
});
