import { expect, test } from '@playwright/test';
import { DEV_URL } from './helpers.js';

test('GPU skin smoothing preserves a constant tone along transparent edges', async ({ page }) => {
  await page.goto(DEV_URL);
  const result = await page.evaluate(async () => {
    const { processImageGpu } = await import('/src/engine/gpuPipeline.js');
    const { DEFAULT_ADJUSTMENTS, DEFAULT_BEAUTY } = await import('/src/engine/imagePipeline.js');
    const { createSkinOverride } = await import('/src/engine/skinMask.js');
    const src = new ImageData(48, 32);
    for (let y = 0; y < src.height; y++) {
      for (let x = 0; x < src.width; x++) {
        src.data.set(x < 24 ? [200, 144, 118, x === 23 ? 128 : 255] : [130, 100, 100, 0], (y * src.width + x) * 4);
      }
    }
    const override = createSkinOverride(src.width, src.height);
    override.data.fill(255);
    const gpu = processImageGpu(src, DEFAULT_ADJUSTMENTS, { ...DEFAULT_BEAUTY, skinSmooth: 100 }, override);
    if (!gpu) return null;
    return { actual: [...gpu.data], expected: [...src.data] };
  });
  test.skip(!result, 'WebGL2 is not available in this browser');
  expect(result.actual).toEqual(result.expected);
});

// The WebGL pipeline must give the same picture as the CPU pipeline.
test('GPU and CPU pipelines agree', async ({ page }) => {
  await page.goto(DEV_URL);
  const result = await page.evaluate(async () => {
    const { processImageGpu } = await import('/src/engine/gpuPipeline.js');
    const { processImagePipeline, PRESETS, DEFAULT_ADJUSTMENTS } = await import('/src/engine/imagePipeline.js');
    const { default: sampleUrl } = await import('/src/assets/studio-portrait-sample.jpg?url');
    const img = new Image();
    img.src = sampleUrl;
    await img.decode();
    const scale = 480 / Math.max(img.width, img.height);
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * scale);
    c.height = Math.round(img.height * scale);
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0, c.width, c.height);
    const src = ctx.getImageData(0, 0, c.width, c.height);
    const adjustments = { ...DEFAULT_ADJUSTMENTS, ...PRESETS[1].values };
    const compare = (beauty, faces) => {
      const gpu = processImageGpu(src, adjustments, beauty, null, faces);
      if (!gpu) return null;
      const cpu = processImagePipeline(src, adjustments, beauty, null, faces);
      let max = 0, sum = 0;
      for (let i = 0; i < cpu.data.length; i++) {
        if ((i & 3) === 3) continue;
        const d = Math.abs(cpu.data[i] - gpu.data[i]);
        sum += d;
        if (d > max) max = d;
      }
      return { max, mean: sum / ((cpu.data.length / 4) * 3) };
    };
    const shared = compare({ skinSmooth: 60, skinBrighten: 30, skinRosy: 20 }, null);
    if (!shared) return { gpu: false };
    // Two "people" (the real face and a made-up one on the right) with their own levels.
    const faces = [
      { x: 0.3, y: 0.25, w: 0.4, h: 0.33 },
      { x: 0.75, y: 0.1, w: 0.2, h: 0.2 },
    ];
    const perPerson = compare(
      { skinSmooth: 20, skinBrighten: 40, skinRosy: 0, perFace: { 0: { skinSmooth: 80, skinBrighten: 0, skinRosy: 30 } } },
      faces,
    );
    return { gpu: true, shared, perPerson };
  });
  test.skip(!result.gpu, 'WebGL2 is not available in this browser');
  for (const r of [result.shared, result.perPerson]) {
    expect(r.mean).toBeLessThan(0.5);
    expect(r.max).toBeLessThanOrEqual(4);
  }
});

test('GPU reuses unchanged smoothing inputs and refreshes edited pixels', async ({ page }) => {
  await page.goto(DEV_URL);
  const result = await page.evaluate(async () => {
    const proto = WebGL2RenderingContext.prototype;
    const draw = proto.drawArrays;
    const upload = proto.texSubImage2D;
    let draws = 0, uploads = 0;
    proto.drawArrays = function (...args) { draws++; return draw.apply(this, args); };
    proto.texSubImage2D = function (...args) { uploads++; return upload.apply(this, args); };
    try {
      const { processImageGpu } = await import('/src/engine/gpuPipeline.js');
      const { DEFAULT_ADJUSTMENTS, DEFAULT_BEAUTY } = await import('/src/engine/imagePipeline.js');
      const { invalidateSkinMask } = await import('/src/engine/skinMask.js');
      const src = new ImageData  (64, 64);
      for (let i = 0; i < src.data.length; i += 4) {
        src.data.set([190 + (i % 17), 140, 110 + (i % 13), 255], i);
      }
      const beauty = { ...DEFAULT_BEAUTY, skinSmooth: 65 };
      const first = processImageGpu(src, DEFAULT_ADJUSTMENTS, beauty);
      if (!first) return null;
      draws = 0; uploads = 0;
      const reused = processImageGpu(src, DEFAULT_ADJUSTMENTS, { ...beauty, skinSmooth: 66 });
      const reuseCounts = { draws, uploads };
      const fresh = processImageGpu(new ImageData(new Uint8ClampedArray(src.data), src.width, src.height), DEFAULT_ADJUSTMENTS, { ...beauty, skinSmooth: 66 });
      src.data[2] = 250;
      src.data[3] = 80;
      invalidateSkinMask(src);
      const changed = processImageGpu(src, DEFAULT_ADJUSTMENTS, beauty);
      const freshChanged = processImageGpu(new ImageData(new Uint8ClampedArray(src.data), src.width, src.height), DEFAULT_ADJUSTMENTS, beauty);
      return { reuseCounts, reused: [...reused.data], fresh: [...fresh.data], changed: [...changed.data], freshChanged: [...freshChanged.data], first: [...first.data] };
    } finally {
      proto.drawArrays = draw;
      proto.texSubImage2D = upload;
    }
  });
  test.skip(!result, 'WebGL2 is not available in this browser');
  expect(result.reuseCounts).toEqual({ draws: 1, uploads: 0 });
  expect(result.reused).toEqual(result.fresh);
  expect(result.changed).toEqual(result.freshChanged);
  expect(result.changed).not.toEqual(result.first);
});

test('the GPU canvas shows the same pixels as reading them back', async ({ page }) => {
  await page.goto(DEV_URL);
  const result = await page.evaluate(async () => {
    const { processImageGpu, processToCanvas } = await import('/src/engine/gpuPipeline.js');
    const { DEFAULT_ADJUSTMENTS, DEFAULT_BEAUTY } = await import('/src/engine/imagePipeline.js');
    const width = 120, height = 80;
    const src = new ImageData(width, height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) src.data.set([x * 2, y * 3, (x + y) % 256, 255], (y * width + x) * 4);
    }
    const adjustments = { ...DEFAULT_ADJUSTMENTS, exposure: 12, contrast: 8, clarity: 20, sharpen: 30, grain: 10 };
    const expected = processImageGpu(src, adjustments, DEFAULT_BEAUTY);
    if (!expected) return null;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    const drawn = processToCanvas(src, adjustments, DEFAULT_BEAUTY, null, null, (c) => ctx.drawImage(c, 0, 0));
    const got = ctx.getImageData(0, 0, width, height).data;
    let max = 0;
    for (let i = 0; i < got.length; i++) max = Math.max(max, Math.abs(got[i] - expected.data[i]));
    return { drawn, max };
  });
  test.skip(!result, 'WebGL2 is not available in this browser');
  expect(result).toEqual({ drawn: true, max: 0 });
});

test('refreshing only the area under a brush gives the same result as starting over', async ({ page }) => {
  await page.goto(DEV_URL);
  const result = await page.evaluate(async () => {
    const { processImageGpu } = await import('/src/engine/gpuPipeline.js');
    const { DEFAULT_ADJUSTMENTS, DEFAULT_BEAUTY } = await import('/src/engine/imagePipeline.js');
    const { invalidateSkinMask } = await import('/src/engine/skinMask.js');
    const proto = WebGL2RenderingContext.prototype;
    const upload = proto.texSubImage2D;
    const sizes = [];
    proto.texSubImage2D = function (...args) { sizes.push([args[4], args[5]]); return upload.apply(this, args); };
    try {
      const width = 160, height = 100;
      const src = new ImageData(width, height);
      for (let i = 0; i < src.data.length; i += 4) src.data.set([180 + (i % 31), 130 + (i % 17), 105 + (i % 23), 255], i);
      const adjustments = { ...DEFAULT_ADJUSTMENTS, clarity: 40 };
      const beauty = { ...DEFAULT_BEAUTY, skinSmooth: 80 };
      if (!processImageGpu(src, adjustments, beauty)) return null;
      const maxDiffs = [];
      // Middle of the photo, then two opposite corners in one go.
      for (const rects of [[{ x0: 60, y0: 40, x1: 75, y1: 52 }], [{ x0: 0, y0: 0, x1: 9, y1: 6 }, { x0: 150, y0: 90, x1: 159, y1: 99 }]]) {
        for (const r of rects) {
          for (let y = r.y0; y <= r.y1; y++) {
            for (let x = r.x0; x <= r.x1; x++) src.data.set([40, 90, 220, 255], (y * width + x) * 4);
          }
          invalidateSkinMask(src, r);
        }
        sizes.length = 0;
        const got = processImageGpu(src, adjustments, beauty).data;
        const uploaded = sizes[0];
        const fresh = processImageGpu(new ImageData(src.data.slice(), width, height), adjustments, beauty).data;
        let max = 0;
        for (let i = 0; i < got.length; i++) max = Math.max(max, Math.abs(got[i] - fresh[i]));
        maxDiffs.push({ max, uploaded });
        processImageGpu(src, adjustments, beauty); // back on this image for the next round
      }
      return maxDiffs;
    } finally {
      proto.texSubImage2D = upload;
    }
  });
  test.skip(!result, 'WebGL2 is not available in this browser');
  expect(result).toEqual([
    { max: 0, uploaded: [16, 13] },
    { max: 0, uploaded: [160, 100] },
  ]);
});
