import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { initializeCanvas, readPsd, writePsdBuffer } from 'ag-psd';
import { DEV_URL, settle } from './helpers.js';

initializeCanvas(() => { throw new Error('Unexpected canvas'); }, (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));

const button = (page, name) => page.getByRole('button', { name, exact: true });
const on = { enabled: true, present: true, showInDialog: true, blendMode: 'normal', opacity: 1 };

test('patterns look the same on the canvas and in the 16-bit merge', async ({ page }) => {
  await page.goto(DEV_URL);
  const result = await page.evaluate(async on => {
    const { createLayer, prepareLayers, renderLayers } = await import('/src/engine/layers.js');
    const { exportPsd } = await import('/src/engine/psdExport.js');
    const size = 240, tile = (w, h, color) => ({ id: `${w}-${h}`, name: 'Ô', x: 0, y: 0, bounds: { x: 0, y: 0, w, h },
      data: Uint8Array.from({ length: w * h * 4 }, (_, i) => color((i >> 2) % w, Math.floor((i >> 2) / w))[i % 4]) });
    const waves = tile(37, 23, (x, y) => [128 + 100 * Math.sin(x / 37 * 2 * Math.PI), 128 + 100 * Math.cos(y / 23 * 2 * Math.PI), 90, 255]);
    const dots = tile(24, 24, (x, y) => [20, 60, 200, Math.hypot(x - 12, y - 12) < 7 ? 255 : 60]);
    const cover = (source, more) => ({ patternOverlay: { ...on, scale: 1, align: true, pattern: { id: source.id, name: 'Ô', source }, ...more } });
    const shape = (effects, more) => createLayer('rect', { x: 50, y: 50, width: 80, height: 80, effectWidth: size, effectOffset: { x: -100, y: -90 }, color: '#b06040', effects, ...more });
    const cases = {
      plain: shape(cover(waves)), sheer: shape(cover(dots)), 'half size': shape(cover(dots, { scale: .5 })), 'a third': shape(cover(waves, { scale: .33 })),
      'larger page': shape(cover(waves), { effectWidth: 100 }), larger: shape(cover(waves, { scale: 2.5, phase: { x: 7, y: 3 } })),
      turned: shape(cover(waves, { angle: 30 })), 'turned layer': shape(cover(waves), { rotation: 45 }),
      ...Object.fromEntries(['multiply', 'screen', 'overlay', 'soft light', 'color dodge', 'luminosity'].map(blendMode => [blendMode, shape(cover(waves, { blendMode, opacity: .7 }))])),
      stroke: shape({ stroke: [{ ...on, position: 'inside', size: { units: 'Pixels', value: 9 }, fillType: 'pattern', pattern: { id: waves.id, name: 'Ô', source: waves, scale: 1, linked: true } }] }),
    };
    const worst = {};
    for (const [name, layer] of Object.entries(cases)) {
      const base = document.createElement('canvas'), composite = document.createElement('canvas');
      for (const canvas of [base, composite]) {
        canvas.width = canvas.height = size;
        Object.assign(canvas.getContext('2d'), { fillStyle: '#c0d0e0' }).fillRect(0, 0, size, size);
      }
      await prepareLayers([layer]);
      renderLayers(composite.getContext('2d'), [layer]);
      const { data } = composite.getContext('2d').getImageData(0, 0, size, size);
      const merged = await exportPsd({ base, composite, layers: [layer], bits: 16, pixelsOnly: true });
      let most = 0, plain = true;
      for (let y = 55; y < 185; y++) for (let x = 55; x < 185; x++) for (let c = 0; c < 3; c++) {
        const i = (y * size + x) * 4 + c;
        most = Math.max(most, Math.abs(data[i] - merged.data[i] / 257));
        plain &&= data[i] === data[(100 * size + 100) * 4 + c];
      }
      worst[name] = most;
      if (name !== 'stroke' && (plain || merged.warnings.length)) worst[name] = 'nothing drawn';
    }
    return worst;
  }, on);
  for (const [name, most] of Object.entries(result)) expect(most, name).toBeLessThanOrEqual(3);
});

test('the pattern of an opened PSD shows, can be resized and is saved with its picture', async ({ page }) => {
  const size = 200, solid = color => ({ width: size, height: size, data: new Uint8ClampedArray(size * size * 4).map((_, i) => color[i % 4]) });
  // Stripes of 20 pixels.
  const tile = { id: 'soc', name: 'Sọc', x: 0, y: 0, bounds: { x: 0, y: 0, w: 40, h: 40 }, data: Uint8Array.from({ length: 6400 }, (_, i) => ((i >> 2) % 40 < 20 ? [220, 30, 40, 255] : [30, 60, 210, 255])[i % 4]) };
  const buffer = writePsdBuffer({ width: size, height: size, imageData: solid([255, 255, 255, 255]), patterns: [tile], children: [{ name: 'Nền', imageData: solid([255, 255, 255, 255]) },
    { name: 'Áo', imageData: solid([90, 90, 90, 255]), effects: { patternOverlay: { ...on, scale: 1, align: true, pattern: { id: 'soc', name: 'Sọc' } } } }] }, { noBackground: true });
  await page.goto('/');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Mau.psd', mimeType: 'application/octet-stream', buffer });
  const canvas = page.locator('main canvas').first();
  await expect(canvas).toBeVisible();
  await button(page, 'Thiết kế').click();
  const red = x => canvas.evaluate((c, at) => {
    const [r, , b] = c.getContext('2d').getImageData(Math.floor(at * c.width), Math.floor(c.height / 2), 1, 1).data;
    return r > b;
  }, x / size);
  await expect.poll(async () => [await red(10), await red(30), await red(50), await red(70)]).toEqual([true, false, true, false]);
  await page.getByText('Áo', { exact: true }).first().click();
  await page.getByText('Hiệu ứng lớp').click();
  const slider = page.getByRole('slider', { name: 'Cỡ họa tiết · Phủ họa tiết' });
  await slider.fill('200');
  await slider.blur();
  await expect.poll(async () => [await red(10), await red(30), await red(50), await red(70)]).toEqual([true, true, false, false]);
  await settle(page);
  await button(page, 'Xuất ảnh').click();
  await button(page, 'PSD giữ lớp').click();
  const pending = page.waitForEvent('download');
  await button(page, 'Tải PSD về').click();
  const saved = readPsd(await readFile(await (await pending).path()), { useImageData: true });
  expect(Buffer.from(saved.patterns[0].data).equals(Buffer.from(tile.data))).toBe(true);
  expect(saved.children.at(-1).effects.patternOverlay).toMatchObject({ scale: 2, pattern: { id: 'soc', name: 'Sọc' } });
  expect([...saved.imageData.data.slice((30) * 4, 30 * 4 + 3)]).toEqual([220, 30, 40]);
});

test('layer filters reach as far on the photo at every page size, also in 16 bits and in a saved PSD', async ({ page }) => {
  await page.goto(DEV_URL);
  const result = await page.evaluate(async () => {
    const { createLayer, prepareLayers, renderLayers } = await import('/src/engine/layers.js');
    const { createFilter } = await import('/src/engine/smartFilters.js');
    const { exportPsd } = await import('/src/engine/psdExport.js');
    const px = value => ({ units: 'Pixels', value }), sheet = (width, height) => Object.assign(document.createElement('canvas'), { width, height });
    const art = sheet(600, 300), ctx = art.getContext('2d');
    Object.assign(ctx, { fillStyle: '#fff' }).fillRect(0, 0, 600, 300);
    Object.assign(ctx, { fillStyle: '#000' }).fillRect(0, 0, 300, 300);
    const highDepth = { width: 600, height: 300, colorSpace: 'srgb', data: Uint16Array.from(ctx.getImageData(0, 0, 600, 300).data, v => v * 257) };
    const filters = { blur: createFilter('gaussian blur', { radius: px(16) }), motion: createFilter('motion blur', { angle: 0, distance: px(60) }), mosaic: createFilter('mosaic', { cellSize: px(70) }) };
    /** The share of the middle row that is neither black nor white. */
    const soft = (data, w, white) => {
      let count = 0;
      for (let x = 0; x < w; x++) { const v = data[((w >> 2) * w + x) * 4] / white; count += v > .05 && v < .95; }
      return count / w;
    };
    const out = {};
    for (const [name, filter] of Object.entries(filters)) for (const deep of [false, true]) {
      const layer = createLayer('photo', { x: 50, y: 50, width: 100, height: 100, source: art.toDataURL(), filterPage: { width: 600, height: 300 }, smartFilters: { enabled: true, list: [filter] }, ...(deep && { highDepth }) });
      await prepareLayers([layer]);
      out[name + (deep ? ' 16' : '')] = [];
      for (const width of [600, 1200]) {
        const base = sheet(width, width / 2), composite = sheet(width, width / 2);
        renderLayers(composite.getContext('2d'), [layer]);
        const merged = await exportPsd({ base, composite, layers: [layer], bits: 16, pixelsOnly: true });
        out[name + (deep ? ' 16' : '')].push(soft(composite.getContext('2d').getImageData(0, 0, width, width / 2).data, width, 255), soft(merged.data, width, 65535));
      }
    }
    const layer = createLayer('photo', { x: 50, y: 50, width: 100, height: 100, source: art.toDataURL(), filterPage: { width: 600, height: 300 }, smartFilters: { enabled: true, list: [filters.blur] } });
    const { blob } = await exportPsd({ base: sheet(1200, 600), composite: sheet(1200, 600), layers: [layer], bits: 8 });
    // Half as wide and high as the page, so that the PSD keeps the layer in a picture smaller than the page. A cut at the sides leaves a photo that fills its frame at its scale.
    const cells = async (width, height, more) => {
      const part = createLayer('photo', { x: 50, y: 50, width: 50, height: 50, source: art.toDataURL(), filterPage: { width: 600, height: 300 }, smartFilters: { enabled: true, list: [filters.blur] }, ...more });
      const base = sheet(width, height), composite = sheet(width, height);
      await prepareLayers([part]);
      renderLayers(composite.getContext('2d'), [part]);
      const row = canvas => {
        const { data } = canvas.getContext('2d').getImageData(0, height >> 1, width, 1);
        let count = 0;
        for (let x = 0; x < width; x++) count += data[x * 4 + 3] > 250 && data[x * 4] > 13 && data[x * 4] < 242;
        return count;
      };
      const merged = await exportPsd({ base, composite, layers: [part], bits: 16, pixelsOnly: true });
      let deep = 0;
      for (let x = 0; x < width; x++) { const i = ((height >> 1) * width + x) * 4; deep += merged.data[i + 3] > 64250 && merged.data[i] > 3341 && merged.data[i] < 62194; }
      return [row(composite), deep];
    };
    const crops = { page: await cells(600, 300), 'sides cut': await cells(400, 300), 'twice as large': await cells(1200, 600), 'below cut, fitted': await cells(600, 150, { fit: 'contain', width: 100 }) };
    return { out, crops, bytes: [...new Uint8Array(await blob.arrayBuffer())] };
  });
  for (const [name, [first, ...others]] of Object.entries(result.out)) {
    expect(first, name).toBeGreaterThan(.02);
    for (const share of others) expect(Math.abs(share / first - 1), name + ' ' + [first, ...others]).toBeLessThan(.12);
  }
  const { page: [whole], ...crops } = result.crops;
  expect(whole).toBeGreaterThan(20);
  for (const [name, times] of [['sides cut', 1], ['twice as large', 2], ['below cut, fitted', .5]]) {
    for (const count of crops[name]) expect(Math.abs(count / whole / times - 1), name + ' ' + JSON.stringify(result.crops)).toBeLessThan(.15);
  }
  expect(readPsd(Buffer.from(result.bytes), { useImageData: true }).children[1].placedLayer.filter.list[0].filter.radius.value).toBe(32);
});

test('Camera Raw sharpening on a layer is as strong on a page twice as large, in 8 and 16 bits', async ({ page }) => {
  await page.goto(DEV_URL);
  const shares = await page.evaluate(async () => {
    const { createLayer, prepareLayers, renderLayers } = await import('/src/engine/layers.js');
    const { createFilter } = await import('/src/engine/smartFilters.js');
    const { exportPsd } = await import('/src/engine/psdExport.js');
    const sheet = (width, height) => Object.assign(document.createElement('canvas'), { width, height });
    const art = sheet(1200, 600), ctx = art.getContext('2d');
    for (let x = 0; x < 1200; x++) Object.assign(ctx, { fillStyle: `rgb(${Array(3).fill(Math.round(120 + 50 * Math.sin(x / 5)))})` }).fillRect(x, 0, 1, 600);
    const highDepth = { width: 1200, height: 600, colorSpace: 'srgb', data: Uint16Array.from(ctx.getImageData(0, 0, 1200, 600).data, v => v * 257) };
    const contrast = (data, width, white) => {
      let low = white, high = 0;
      for (let x = width / 4; x < width * 3 / 4; x++) { const v = data[((width >> 2) * width + x) * 4]; low = Math.min(low, v); high = Math.max(high, v); }
      return (high - low) / white;
    };
    const out = [];
    for (const deep of [false, true]) {
      const gains = [];
      for (const width of [600, 1200]) {
        const values = [];
        for (const amount of [0, 100]) {
          const layer = createLayer('photo', { x: 50, y: 50, width: 100, height: 100, source: art.toDataURL(), filterPage: { width: 600, height: 300 },
            smartFilters: { enabled: true, list: [createFilter('camera raw', { sharpening: { amount, radius: 2 } })] }, ...(deep && { highDepth }) });
          await prepareLayers([layer]);
          const base = sheet(width, width / 2), composite = sheet(width, width / 2);
          renderLayers(composite.getContext('2d'), [layer]);
          if (deep) {
            const merged = await exportPsd({ base, composite, layers: [layer], bits: 16, pixelsOnly: true });
            values.push(contrast(merged.data, width, 65535));
          } else values.push(contrast(composite.getContext('2d').getImageData(0, 0, width, width / 2).data, width, 255));
        }
        gains.push(values[1] - values[0]);
      }
      out.push([gains[0], gains[1] / gains[0]]);
    }
    return out;
  });
  for (const [gain, share] of shares) {
    expect(gain, JSON.stringify(shares)).toBeGreaterThan(.03);
    expect(Math.abs(share - 1), JSON.stringify(shares)).toBeLessThan(.15);
  }
});

test('grain on a layer is as strong on a page twice as large, in 8 and 16 bits', async ({ page }) => {
  await page.goto(DEV_URL);
  const shares = await page.evaluate(async () => {
    const { createLayer, prepareLayers, renderLayers } = await import('/src/engine/layers.js');
    const { createFilter } = await import('/src/engine/smartFilters.js');
    const { exportPsd } = await import('/src/engine/psdExport.js');
    const sheet = (width, height) => Object.assign(document.createElement('canvas'), { width, height });
    const art = sheet(600, 300);
    Object.assign(art.getContext('2d'), { fillStyle: '#808080' }).fillRect(0, 0, 600, 300);
    const highDepth = { width: 600, height: 300, colorSpace: 'srgb', data: new Uint16Array(600 * 300 * 4).fill(128 * 257).map((v, i) => i % 4 === 3 ? 65535 : v) };
    const strength = (data, times, white) => {
      const width = 600 * times;
      let sum = 0;
      for (let y = 50; y < 250; y++) for (let x = 100; x < 500; x++) {
        let seen = 0;
        for (let v = 0; v < times; v++) for (let u = 0; u < times; u++) seen += data[((y * times + v) * width + x * times + u) * 4] / times ** 2;
        sum += (seen / white - 128 / 255) ** 2;
      }
      return Math.sqrt(sum / 80000);
    };
    const out = [];
    for (const deep of [false, true]) {
      const seen = [];
      for (const times of [1, 2]) {
        const layer = createLayer('photo', { x: 50, y: 50, width: 100, height: 100, source: art.toDataURL(), filterPage: { width: 600, height: 300 },
          smartFilters: { enabled: true, list: [createFilter('add noise', { amount: .2 })] }, ...(deep && { highDepth }) });
        await prepareLayers([layer]);
        const base = sheet(600 * times, 300 * times), composite = sheet(600 * times, 300 * times);
        renderLayers(composite.getContext('2d'), [layer]);
        seen.push(deep ? strength((await exportPsd({ base, composite, layers: [layer], bits: 16, pixelsOnly: true })).data, times, 65535)
          : strength(composite.getContext('2d').getImageData(0, 0, composite.width, composite.height).data, times, 255));
      }
      out.push([seen[0], seen[1] / seen[0]]);
    }
    return out;
  });
  for (const [strength, share] of shares) {
    expect(strength, JSON.stringify(shares)).toBeGreaterThan(.05);
    expect(Math.abs(share - 1), JSON.stringify(shares)).toBeLessThan(.15);
  }
});

test('Camera Raw detail on a layer is seen on a page smaller than the one it was set on, and with the smallest radius', async ({ page }) => {
  await page.goto(DEV_URL);
  const seen = await page.evaluate(async () => {
    const { createLayer, prepareLayers, renderLayers } = await import('/src/engine/layers.js');
    const { createFilter } = await import('/src/engine/smartFilters.js');
    const sheet = (width, height) => Object.assign(document.createElement('canvas'), { width, height });
    const art = sheet(1200, 600), ctx = art.getContext('2d');
    for (let x = 0; x < 1200; x++) Object.assign(ctx, { fillStyle: `rgb(${Array(3).fill(Math.round(120 + 50 * Math.sin(x / 3)))})` }).fillRect(x, 0, 1, 600);
    const draw = async (width, settings) => {
      const layer = createLayer('photo', { x: 50, y: 50, width: 100, height: 100, source: art.toDataURL(), filterPage: { width: 1200, height: 600 },
        smartFilters: { enabled: true, list: [createFilter('camera raw', settings)] } });
      await prepareLayers([layer]);
      const canvas = sheet(width, width / 2);
      renderLayers(canvas.getContext('2d'), [layer]);
      return canvas.getContext('2d').getImageData(0, 0, width, width / 2).data;
    };
    const strength = async (width, settings) => {
      const [plain, changed] = [await draw(width, {}), await draw(width, settings)];
      return Math.sqrt(plain.reduce((sum, v, i) => sum + (changed[i] - v) ** 2, 0) / plain.length);
    };
    const out = {};
    for (const [name, settings] of Object.entries({ sharpening: { sharpening: { amount: 100, radius: 1 } }, texture: { texture: 100 }, noise: { noiseReduction: { luminance: 100 } } })) {
      out[name] = await strength(600, settings) / await strength(1200, settings);
    }
    return { ...out, smallest: await strength(1200, { sharpening: { amount: 100, radius: .5 } }) };
  });
  for (const name of ['sharpening', 'texture', 'noise']) expect(seen[name], JSON.stringify(seen)).toBeGreaterThan(.5);
  expect(seen.smallest, JSON.stringify(seen)).toBeGreaterThan(.3);
});
