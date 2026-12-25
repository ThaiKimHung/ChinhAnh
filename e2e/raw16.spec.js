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

test('an X-Trans RAW decoded in regions has the pixels of a whole decode', async ({ page, browser }) => {
  const cdp = await browser.newBrowserCDPSession();
  let workers = 0;
  const messages = [];
  page.on('console', message => messages.push(message.text()));
  cdp.on('Target.targetCreated', ({ targetInfo }) => { workers += targetInfo.type === 'worker'; });
  await cdp.send('Target.setDiscoverTargets', { discover: true, filter: [{ type: 'worker' }] });
  await page.goto('http://localhost:5174/');
  const dng = makeDng({ width: 3200, height: 600, pattern: 'GBGGRGRGRBGBGBGGRGGRGGBGBGBRGRGRGGBG', orientation: 6 });
  await page.evaluate(() => {
    const input = Object.assign(document.createElement('input'), { type: 'file', id: 'raw' });
    document.body.append(input);
  });
  await page.setInputFiles('#raw', { name: 'xtrans.DNG', mimeType: '', buffer: dng });
  const decode = cores => page.evaluate(async cores => {
    Object.defineProperty(navigator, 'hardwareConcurrency', { value: cores, configurable: true });
    Object.defineProperty(navigator, 'deviceMemory', { value: 8, configurable: true });
    const { decodeRaw } = await import('/src/engine/rawDecode.js');
    const { highDepth } = await decodeRaw(document.querySelector('#raw').files[0], { highDepth: true });
    const same = window.whole ? highDepth.data.every((value, i) => value === window.whole[i] || (!window.whole[i] && value === 65535)) : null;
    window.whole ??= highDepth.data;
    return { width: highDepth.width, height: highDepth.height, same };
  }, cores);
  expect(await decode(1)).toEqual({ width: 600, height: 3200, same: null });
  const before = workers;
  expect(await decode(8)).toEqual({ width: 600, height: 3200, same: true });
  expect(workers - before).toBeGreaterThanOrEqual(4); // the decoder, the white level and at least two regions
  expect(messages.filter(text => text.includes('RAW regions failed'))).toEqual([]);
});
