import { expect, test } from '@playwright/test';

test('repeated watermark reaches both ends of very wide and tall images', async ({ page }) => {
  await page.goto('http://localhost:5174/');
  const paintedEnds = await page.evaluate(async () => {
    const { renderTextAndFrame } = await import('/src/engine/imagePipeline.js');
    return [[4000, 400], [400, 4000]].map(([width, height]) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      renderTextAndFrame(ctx, width, height, {
        enabled: true, content: 'WATERMARK', fontSize: 8,
        color: '#fff', opacity: 100, repeatWatermark: true,
      });
      const { data } = ctx.getImageData(0, 0, width, height);
      const count = [0, 0];
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const position = width > height ? x / width : y / height;
        if (position < 0.1) count[0] += data[(y * width + x) * 4 + 3] > 0;
        if (position > 0.9) count[1] += data[(y * width + x) * 4 + 3] > 0;
      }
      return count;
    });
  });
  for (const ends of paintedEnds) for (const count of ends) expect(count).toBeGreaterThan(100);
});

test('original-size export preserves caption shadow at working scale', async ({ page }) => {
  await page.goto('http://localhost:5174/');
  const errors = await page.evaluate(async () => {
    await document.fonts.ready;
    const { renderCompositeCanvas } = await import('/src/engine/renderComposite.js');
    const { DEFAULT_ADJUSTMENTS, DEFAULT_BEAUTY, DEFAULT_BG_STATE } = await import('/src/engine/imagePipeline.js');
    function render(scale, resolutionScale) {
      const canvas = document.createElement('canvas');
      canvas.width = 1000 * scale;
      canvas.height = 500 * scale;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#808080';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      return renderCompositeCanvas({
        workData: ctx.getImageData(0, 0, canvas.width, canvas.height), origCanvas: canvas,
        adjustments: DEFAULT_ADJUSTMENTS, beauty: DEFAULT_BEAUTY, bgState: DEFAULT_BG_STATE,
        textConfig: { enabled: true, content: 'MMMM', fontSize: 40, x: 50, y: 50,
          fontFamily: 'monospace', color: '#fff', opacity: 100 },
        resolutionScale,
      });
    }
    function pixels(canvas) {
      const reduced = document.createElement('canvas');
      reduced.width = 1000;
      reduced.height = 500;
      const ctx = reduced.getContext('2d');
      ctx.drawImage(canvas, 0, 0, 1000, 500);
      return ctx.getImageData(400, 210, 200, 80).data;
    }
    const reference = pixels(render(1, 1));
    // Scale 1 on the full-size canvas reproduces the former fixed-pixel styles.
    const old = pixels(render(4, 1));
    const corrected = pixels(render(4, 4));
    let oldError = 0, correctedError = 0, shadow = 0;
    for (let i = 0; i < reference.length; i += 4) {
      // Pixels darker than the gray background contain shadow, not white text.
      const darkness = (red) => Math.max(0, 128 - red);
      const expected = darkness(reference[i]);
      shadow += expected;
      oldError += Math.abs(expected - darkness(old[i]));
      correctedError += Math.abs(expected - darkness(corrected[i]));
    }
    return { oldError, correctedError, shadow };
  });
  expect(errors.shadow).toBeGreaterThan(1000);
  expect(errors.correctedError, JSON.stringify(errors)).toBeLessThan(errors.oldError * 0.7);
});
