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
        workData: ctx.getImageData(0, 0, canvas.width, canvas.height),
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

test('ordinary overlay edits reuse processing and never retain the previous overlay', async ({ page }) => {
  await page.goto('http://localhost:5174/');
  const result = await page.evaluate(async () => {
    await document.fonts.ready;
    const { renderCompositeCanvas } = await import('/src/engine/renderComposite.js');
    const { DEFAULT_ADJUSTMENTS, DEFAULT_BEAUTY, DEFAULT_BG_STATE, DEFAULT_TEXT } = await import('/src/engine/imagePipeline.js');
    const workData = new ImageData(256, 128);
    for (let p = 0; p < 256 * 128; p++) workData.data.set([90 + p % 80, 70, 110, 255], p * 4);
    const cache = {};
    const base = { workData, adjustments: DEFAULT_ADJUSTMENTS, beauty: DEFAULT_BEAUTY,
      bgState: DEFAULT_BG_STATE, cache };
    const logo = document.createElement('canvas');
    logo.width = logo.height = 12;
    logo.getContext('2d').fillRect(0, 0, 12, 12);
    const overlays = [
      { textConfig: { ...DEFAULT_TEXT, enabled: true, content: 'MOVE', x: 20, y: 30 } },
      { textConfig: { ...DEFAULT_TEXT, enabled: true, content: 'MOVE', x: 80, y: 70 } },
      { frameConfig: { enabled: true, width: 40, color: '#fff' } },
      { logoConfig: { enabled: true, img: logo, scale: 30, x: 70, y: 30 } },
    ];
    let processing = 0;
    const restore = [];
    for (const [prototype, name] of [
      [CanvasRenderingContext2D.prototype, 'putImageData'],
      [globalThis.WebGLRenderingContext?.prototype, 'drawArrays'],
      [globalThis.WebGL2RenderingContext?.prototype, 'drawArrays'],
    ]) {
      if (!prototype) continue;
      const original = prototype[name];
      prototype[name] = function (...args) { processing++; return original.apply(this, args); };
      restore.push(() => { prototype[name] = original; });
    }
    try {
      let output = renderCompositeCanvas({ ...base, ...overlays[0] });
      const firstProcessing = processing;
      const photo = cache.photoCanvas;
      const actual = [];
      let reused = true;
      for (const overlay of overlays.slice(1)) {
        // The editor explicitly frees canvases after replacing the display.
        output.width = output.height = 0;
        output = renderCompositeCanvas({ ...base, ...overlay });
        actual.push(output.getContext('2d').getImageData(0, 0, 256, 128).data);
        reused &&= cache.photoCanvas === photo && output !== photo;
      }
      const laterProcessing = processing - firstProcessing;
      let maxError = 0;
      for (const [index, overlay] of overlays.slice(1).entries()) {
        const reference = renderCompositeCanvas({ ...base, ...overlay, cache: null });
        const expected = reference.getContext('2d').getImageData(0, 0, 256, 128).data;
        for (let i = 0; i < expected.length; i++) maxError = Math.max(maxError, Math.abs(expected[i] - actual[index][i]));
      }
      return { firstProcessing, laterProcessing, reused, maxError, photoSize: [photo.width, photo.height] };
    } finally {
      for (const undo of restore.reverse()) undo();
    }
  });
  expect(result.firstProcessing).toBeGreaterThan(0);
  expect(result.laterProcessing).toBe(0);
  expect(result.reused).toBe(true);
  expect(result.photoSize).toEqual([256, 128]);
  expect(result.maxError).toBeLessThanOrEqual(1);
});

test('ordinary overlay cache invalidates revisions and releases its single photo buffer', async ({ page }) => {
  await page.goto('http://localhost:5174/');
  const result = await page.evaluate(async () => {
    const { renderCompositeCanvas } = await import('/src/engine/renderComposite.js');
    const { DEFAULT_ADJUSTMENTS, DEFAULT_BEAUTY, DEFAULT_BG_STATE, DEFAULT_TEXT } = await import('/src/engine/imagePipeline.js');
    const { beginLiveStroke, endLiveStroke, rebuildSkinMask, invalidateSkinMask,
      createSkinOverride, touchSkinOverride } = await import('/src/engine/skinMask.js');
    const workData = new ImageData(64, 64);
    for (let p = 0; p < 4096; p++) workData.data.set([190, 130, 100, 255], p * 4);
    const cache = {};
    const options = { workData, adjustments: DEFAULT_ADJUSTMENTS, beauty: DEFAULT_BEAUTY,
      bgState: DEFAULT_BG_STATE, textConfig: { ...DEFAULT_TEXT, enabled: true }, cache };
    const render = () => renderCompositeCanvas(options);
    render();
    const invalidations = [];
    const refresh = (name) => {
      const before = cache.photoCanvas;
      const output = render();
      invalidations.push({ name, replaced: before !== cache.photoCanvas,
        released: before.width === 0 && before.height === 0 });
      return output;
    };
    options.adjustments = { ...DEFAULT_ADJUSTMENTS, exposure: 0.5 };
    refresh('adjustments');
    options.beauty = { ...DEFAULT_BEAUTY, skinBrighten: 20 };
    refresh('beauty');
    options.faces = [];
    refresh('faces');
    options.skinOverride = createSkinOverride(64, 64);
    refresh('override identity');
    options.skinOverride.data.fill(255);
    touchSkinOverride(options.skinOverride);
    refresh('override revision');
    workData.data[0] = 10;
    invalidateSkinMask(workData);
    const changed = refresh('pixel revision');
    const reference = renderCompositeCanvas({ ...options, cache: null });
    const changedPixel = [...changed.getContext('2d').getImageData(0, 0, 1, 1).data];
    const referencePixel = [...reference.getContext('2d').getImageData(0, 0, 1, 1).data];
    beginLiveStroke(workData);
    workData.data[4] = 30;
    invalidateSkinMask(workData, { x0: 1, y0: 0, x1: 1, y1: 0 });
    render();
    endLiveStroke(workData);
    const rebuilt = await rebuildSkinMask(workData);
    refresh('rebuilt automatic skin mask');
    options.workData = new ImageData(new Uint8ClampedArray(workData.data), 64, 64);
    refresh('photo identity');
    const beforePlain = cache.photoCanvas;
    options.textConfig = { enabled: false };
    render();
    const plainReleased = !cache.photoCanvas && beforePlain.width === 0 && beforePlain.height === 0;
    options.textConfig = { ...DEFAULT_TEXT, enabled: true };
    render();
    const beforeCutout = cache.photoCanvas;
    options.cutoutAlpha = new Uint8ClampedArray(4096).fill(255);
    options.bgState = { ...DEFAULT_BG_STATE, mode: 'transparent' };
    render();
    const cutoutReleased = !cache.photoCanvas && beforeCutout.width === 0 && beforeCutout.height === 0;
    return { invalidations, changedPixel, referencePixel, rebuilt, plainReleased, cutoutReleased };
  });
  for (const invalidation of result.invalidations) {
    expect(invalidation.replaced, invalidation.name).toBe(true);
    expect(invalidation.released, invalidation.name).toBe(true);
  }
  expect(result.rebuilt).toBe(true);
  expect(result.changedPixel).toEqual(result.referencePixel);
  expect(result.plainReleased).toBe(true);
  expect(result.cutoutReleased).toBe(true);
});

test('ordinary color renders with disabled overlays allocate only their output canvas', async ({ page }) => {
  await page.goto('http://localhost:5174/');
  const result = await page.evaluate(async () => {
    const { renderCompositeCanvas } = await import('/src/engine/renderComposite.js');
    const { DEFAULT_ADJUSTMENTS, DEFAULT_BEAUTY, DEFAULT_BG_STATE } = await import('/src/engine/imagePipeline.js');
    const options = { workData: new ImageData(64, 64), adjustments: DEFAULT_ADJUSTMENTS,
      beauty: DEFAULT_BEAUTY, bgState: DEFAULT_BG_STATE, cache: {},
      textConfig: { enabled: true, content: ' ' }, frameConfig: { enabled: true, width: 0 },
      logoConfig: { enabled: true, img: null } };
    renderCompositeCanvas(options); // Warm the GPU before counting per-render canvases.
    const original = document.createElement;
    let canvases = 0;
    document.createElement = function (tag, ...args) {
      if (tag === 'canvas') canvases++;
      return original.call(this, tag, ...args);
    };
    try {
      for (const exposure of [0.1, 0.2, 0.3]) renderCompositeCanvas({ ...options,
        adjustments: { ...DEFAULT_ADJUSTMENTS, exposure } });
      return { canvases, cached: !!options.cache.photoCanvas };
    } finally {
      document.createElement = original;
    }
  });
  expect(result).toEqual({ canvases: 3, cached: false });
});
