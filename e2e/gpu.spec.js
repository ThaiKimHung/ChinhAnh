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
    const compare = (beauty, faces, changes, larger) => {
      const values = { ...adjustments, ...changes };
      const gpu = processImageGpu(src, values, beauty, null, faces, larger);
      if (!gpu) return null;
      const cpu = processImagePipeline(src, values, beauty, null, faces, larger);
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
    // As in an export of a photo larger than the working copy.
    const larger = [1.37, 2, 3.33, 4].map(size => compare({ skinSmooth: 0, skinBrighten: 0, skinRosy: 0 }, null, { grain: 60, sharpen: 60 }, size));
    return { gpu: true, shared, perPerson, larger };
  });
  test.skip(!result.gpu, 'WebGL2 is not available in this browser');
  for (const r of [result.shared, result.perPerson, ...result.larger]) {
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

test('a photo that was never opened is exported at its own size with grain as wide as on its working copy, just like an opened one', async ({ page }) => {
  await page.goto(DEV_URL);
  const [small, large, differences] = await page.evaluate(async () => {
    const { renderForExport } = await import('/src/engine/renderComposite.js');
    const { DEFAULT_ADJUSTMENTS, DEFAULT_BEAUTY } = await import('/src/engine/imagePipeline.js');
    const gray = Object.assign(document.createElement('canvas'), { width: 1200, height: 300 });
    Object.assign(gray.getContext('2d'), { fillStyle: '#787878' }).fillRect(0, 0, 1200, 300);
    const url = gray.toDataURL();
    const out = [];
    for (const resolution of ['again', 'original']) {
      const canvas = await renderForExport({ url }, null, resolution, { adjustments: { ...DEFAULT_ADJUSTMENTS, grain: 60 } }, 400);
      const { data, width } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      // How much two pixels side by side differ, against two that are far apart.
      const apart = by => {
        let sum = 0;
        for (let i = 0; i + by * 4 < width * 4 * 100; i += 4) sum += Math.abs(data[i] - data[i + by * 4]);
        return sum;
      };
      out.push(apart(1) / apart(37));
    }
    // The short side of the working copy, 225.2, is rounded.
    const photo = Object.assign(document.createElement('canvas'), { width: 1000, height: 563 });
    Object.assign(photo.getContext('2d'), { fillStyle: '#787878' }).fillRect(0, 0, 1000, 563);
    const workData = new ImageData(new Uint8ClampedArray(400 * 225 * 4).map((_, i) => i % 4 === 3 ? 255 : 120), 400, 225);
    const adjustments = { ...DEFAULT_ADJUSTMENTS, grain: 60 }, item = { url: photo.toDataURL() };
    const [unopened, opened] = await Promise.all([null, { workData, origData: workData, geometry: [], adjustments, beauty: DEFAULT_BEAUTY, bgState: { mode: 'original' } }].map(async session => {
      const canvas = await renderForExport(item, session, 'original', session ? null : { adjustments }, 400);
      return canvas.getContext('2d').getImageData(0, 0, 1000, 563).data;
    }));
    out.push(unopened.filter((v, i) => v !== opened[i]).length);
    return out;
  });
  expect(small).toBeGreaterThan(.95); // every pixel is a grain of its own
  expect(large).toBeLessThan(.6);
  expect(differences).toBe(0);
});
