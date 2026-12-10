import { expect, test } from '@playwright/test';
import { DEV_URL } from './helpers.js';

test('a cutout preview looks like the exact render and is replaced by it', async ({ page }) => {
  await page.goto(DEV_URL);
  const result = await page.evaluate(async () => {
    const { renderCompositeCanvas, touchCutoutMask } = await import('/src/engine/renderComposite.js');
    const { isGpuPipelineActive } = await import('/src/engine/gpuPipeline.js');
    const { DEFAULT_ADJUSTMENTS, DEFAULT_BEAUTY, DEFAULT_BG_STATE, DEFAULT_TEXT } = await import('/src/engine/imagePipeline.js');
    if (!isGpuPipelineActive()) return null;
    const width = 200, height = 160;
    const workData = new ImageData(width, height);
    const cutoutAlpha = new Uint8ClampedArray(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const d = Math.hypot(x - 100, y - 80);
        workData.data.set(d < 45 ? [190, 120, 90, 255] : [60 + (x % 20), 90, 140, 255], (y * width + x) * 4);
        cutoutAlpha[y * width + x] = Math.max(0, Math.min(255, (48 - d) * 50));
      }
    }
    const cache = {};
    const base = { workData, cutoutAlpha, beauty: DEFAULT_BEAUTY, textConfig: DEFAULT_TEXT, frameConfig: {}, logoConfig: {} };
    const render = (options) => renderCompositeCanvas({ ...base, adjustments: DEFAULT_ADJUSTMENTS, ...options });
    const pixels = (c) => c.getContext('2d').getImageData(0, 0, width, height).data;
    const farOff = (a, b) => {
      let n = 0;
      for (let i = 0; i < a.length; i += 4) {
        if (Math.abs(a[i] * a[i + 3] - b[i] * b[i + 3]) / 255 + Math.abs(a[i + 3] - b[i + 3]) > 24) n++;
      }
      return n / (a.length / 4);
    };
    const out = {};
    for (const mode of ['transparent', 'color', 'bokeh']) {
      const bgState = { ...DEFAULT_BG_STATE, mode };
      const first = render({ bgState, cache, preview: true });
      cache.cost = 1000; // pretend the exact cutout is slow on this photo
      const reused = render({ bgState, cache, preview: true, textConfig: { ...DEFAULT_TEXT } });
      const adjustments = { ...DEFAULT_ADJUSTMENTS, exposure: 25 };
      const quick = render({ bgState, adjustments, cache, preview: true });
      const exact = render({ bgState, adjustments, cache, preview: false });
      const fresh = render({ bgState, adjustments });
      cutoutAlpha.fill(255, 0, width * 20);
      touchCutoutMask(cutoutAlpha);
      cache.cost = 1000;
      const masked = render({ bgState, adjustments, cache, preview: true });
      out[mode] = {
        previews: [first, reused, quick, exact, masked].map((c) => c.isPreview),
        quickOff: farOff(pixels(quick), pixels(exact)),
        exactOff: farOff(pixels(exact), pixels(fresh)),
        paintedAlpha: pixels(masked)[(5 * width + 5) * 4 + 3],
        maskNoticed: farOff(pixels(masked), pixels(exact)) > 0.02,
      };
      cutoutAlpha.fill(0, 0, width * 20);
      touchCutoutMask(cutoutAlpha);
      cache.cost = 0;
    }
    return out;
  });
  test.skip(!result, 'WebGL2 is not available in this browser');
  for (const [mode, r] of Object.entries(result)) {
    expect(r.previews, mode).toEqual([false, false, true, false, true]);
    expect(r.quickOff, mode).toBeLessThan(0.05);
    expect(r.exactOff, mode).toBe(0);
    expect(r.paintedAlpha, mode).toBe(255);
  }
  expect(result.transparent.maskNoticed).toBe(true);
});

test('a cutout made in the background looks like one made on the spot', async ({ page }) => {
  await page.goto(DEV_URL);
  const result = await page.evaluate(async () => {
    const { prepareCutout, renderCompositeCanvas, touchCutoutMask } = await import('/src/engine/renderComposite.js');
    const { DEFAULT_ADJUSTMENTS, DEFAULT_BEAUTY, DEFAULT_BG_STATE, DEFAULT_TEXT } = await import('/src/engine/imagePipeline.js');
    const width = 200, height = 160;
    const make = (edgeAlpha) => {
      const workData = new ImageData(width, height);
      const cutoutAlpha = new Uint8ClampedArray(width * height);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const d = Math.hypot(x - 100, y - 80);
          const a = x < 8 ? edgeAlpha : 255;
          workData.data.set(d < 45 ? [190, 120 + (y % 30), 90, a] : [60 + (x % 20), 90, 140, a], (y * width + x) * 4);
          cutoutAlpha[y * width + x] = Math.max(0, Math.min(255, (50 - d) * 30));
        }
      }
      return { workData, cutoutAlpha, adjustments: { ...DEFAULT_ADJUSTMENTS, exposure: 12 }, beauty: DEFAULT_BEAUTY, textConfig: DEFAULT_TEXT, frameConfig: {}, logoConfig: {} };
    };
    const pixels = (c) => c.getContext('2d').getImageData(0, 0, width, height).data;
    const out = {};
    for (const [name, mode, edgeAlpha] of [['transparent', 'transparent', 255], ['bokeh', 'bokeh', 255], ['bokeh, translucent photo', 'bokeh', 120]]) {
      const options = { ...make(edgeAlpha), bgState: { ...DEFAULT_BG_STATE, mode, feather: 3 } };
      const cache = {};
      await prepareCutout(options, cache);
      const prepared = !!cache.layers;
      const layers = cache.layers;
      const a = pixels(renderCompositeCanvas({ ...options, cache }));
      const used = cache.layers === layers;
      const b = pixels(renderCompositeCanvas(options));
      let max = 0, sum = 0;
      for (let i = 0; i < a.length; i++) {
        const d = Math.abs(a[i] - b[i]);
        max = Math.max(max, d);
        sum += d;
      }
      out[name] = { prepared, used, max, mean: sum / a.length };
    }
    // The mask is painted on while the cutout is being made: the result is not used.
    const options = { ...make(255), bgState: { ...DEFAULT_BG_STATE, mode: 'transparent' } };
    const cache = {};
    const job = prepareCutout(options, cache);
    await new Promise((r) => setTimeout(r, 0));
    options.cutoutAlpha.fill(255);
    touchCutoutMask(options.cutoutAlpha);
    await job;
    out.staleKept = !!cache.layers;
    const aborted = new AbortController();
    aborted.abort();
    await prepareCutout(options, cache, aborted.signal);
    out.abortedKept = !!cache.layers;
    return out;
  });
  for (const name of ['transparent', 'bokeh', 'bokeh, translucent photo']) {
    expect(result[name], name).toMatchObject({ prepared: true, used: true });
    // Chrome's own canvas blur is not quite the same on a page and in a worker (0.8 levels on average).
    expect(result[name].max, name).toBeLessThanOrEqual(name === 'transparent' ? 0 : 16);
    expect(result[name].mean, name).toBeLessThan(1.5);
  }
  expect(result.staleKept).toBe(false);
  expect(result.abortedKept).toBe(false);
});
