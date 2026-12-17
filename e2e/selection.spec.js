import { expect, test } from '@playwright/test';
import { draftSaved, dropCanvas } from './helpers.js';

const button = (page, name) => page.getByRole('button', { name, exact: true });
async function photo(page) {
  await page.addInitScript(() => localStorage.setItem('lkmagic-erase-ai', 'off'));
  await page.goto('/');
  await dropCanvas(page, 'mask.png', 320, 200, ctx => {
    ctx.fillStyle = '#505050';
    ctx.fillRect(0, 0, 320, 200);
    ctx.fillStyle = '#bbb';
    ctx.fillRect(159, 0, 3, 200);
  });
}
const red = (page, x = 160) => page.locator('main canvas').evaluate((c, px) => {
  const [r, g] = c.getContext('2d').getImageData(px, 100, 1, 1).data;
  return r - g > 50;
}, x);

async function dab(page, portion = 0.5) {
  const b = await page.locator('main canvas').boundingBox();
  await page.mouse.click(b.x + b.width * portion, b.y + b.height / 2);
}

test('liquify lock survives draft reload, protects a stripe and clears without baking the overlay', async ({page}) => {
  await photo(page);
  await button(page, 'Nắn bóp').click();
  await button(page, 'Tô vùng khóa').click();
  await dab(page);
  await expect.poll(() => red(page)).toBe(true);
  await draftSaved(page);
  await page.reload();
  await expect(page.locator('main canvas')).toBeVisible();
  await button(page, 'Nắn bóp').click();
  await expect.poll(() => red(page)).toBe(true);
  await button(page, 'Đẩy (Bóp mặt/eo)').click();
  const b = await page.locator('main canvas').boundingBox();
  await page.mouse.move(b.x + b.width * 0.48, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.55, b.y + b.height / 2, {steps: 5});
  await page.mouse.up();
  await button(page, 'Bỏ toàn bộ khóa').click();
  await expect.poll(() => red(page)).toBe(false);
  const stripe = await page.locator('main canvas').evaluate(c => c.getContext('2d').getImageData(160,100,1,1).data[0]);
  expect(stripe).toBe(187);
});

test('point queries are lazy, cancel safely, merge with brush and allow subtract before erasing', async ({page}) => {
  await page.addInitScript(() => {
    const Native = window.Worker;
    window.pointRuns = 0;
    window.Worker = class {
      constructor(url, options) {
        if (!String(url).includes('pointSelection')) return new Native(url, options);
      }
      postMessage({ id, width, height }) {
        if (++window.pointRuns === 1) return;
        const mask = new Uint8Array(width * height);
        for (let y = 92; y < 109; y++) mask.fill(255, y * width + 152, y * width + 169);
        queueMicrotask(() => this.onmessage?.({data:{type:'done', id, mask}}));
      }
      terminate() {}
    };
  });
  await photo(page);
  await button(page, 'Xóa vật thể').click();
  await dab(page, 0.2);
  await expect.poll(() => red(page, 64)).toBe(true);
  await button(page, 'Chấm chọn').click();
  expect(await page.evaluate(() => window.pointRuns)).toBe(0);
  await dab(page);
  await expect(button(page, 'Xóa vật thể đã tô')).toBeDisabled();
  // The query is on its way (the app first asks for a graphics card) before it is cancelled.
  await expect.poll(() => page.evaluate(() => window.pointRuns)).toBe(1);
  await button(page, 'Hủy chọn').click();
  await expect.poll(() => red(page)).toBe(false);
  await button(page, 'Chấm chọn').click();
  await dab(page);
  await expect.poll(() => red(page)).toBe(true);
  await button(page, 'Tô bớt').click();
  await dab(page);
  await expect.poll(() => red(page)).toBe(false);
  await expect.poll(() => red(page, 64)).toBe(true);
  await dab(page, 0.2);
  await expect(button(page, 'Xóa vật thể đã tô')).toBeDisabled();
});

test('with a suitable graphics card the picture is prepared once, sent once, and taps merge', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'gpu', {
      configurable: true,
      value: { requestAdapter: async () => ({ features: new Set(['shader-f16']), info: {} }) },
    });
    const Native = window.Worker;
    window.sam = { workers: 0, fallbacks: 0, messages: [] };
    window.Worker = class {
      constructor(url, options) {
        if (String(url).includes('pointSelection')) window.sam.fallbacks++;
        else if (!String(url).includes('slimSam')) return new Native(url, options);
        else window.sam.workers++;
      }
      postMessage({ id, image, point }) {
        window.sam.messages.push({ pixels: !!image, tap: !!point });
        if (image) this.size = [image.width, image.height];
        const [width, height] = this.size;
        let reply = { type: 'ready', id };
        if (point) {
          const mask = new Uint8Array(width * height);
          const x = Math.round(point.x * width), y = Math.round(point.y * height);
          for (let row = y - 8; row <= y + 8; row++) mask.fill(255, row * width + x - 8, row * width + x + 9);
          reply = { type: 'done', id, mask };
        }
        queueMicrotask(() => this.onmessage?.({ data: reply }));
      }
      terminate() {}
    };
  });
  await photo(page);
  await button(page, 'Xóa vật thể').click();
  expect(await page.evaluate(() => window.sam.workers), 'opening the eraser loads nothing').toBe(0);
  await button(page, 'Chấm chọn').click();
  await expect.poll(() => page.evaluate(() => window.sam.messages)).toEqual([{ pixels: true, tap: false }]);
  await dab(page, 0.2);
  await expect.poll(() => red(page, 64)).toBe(true);
  await expect(button(page, 'Chấm chọn'), 'ready for the next object').toHaveAttribute('aria-pressed', 'true');
  await dab(page, 0.8);
  await expect.poll(() => red(page, 256)).toBe(true);
  expect(await red(page, 64), 'the first selection is kept').toBe(true);
  const sam = await page.evaluate(() => window.sam);
  expect(sam.messages.filter((m) => m.pixels)).toHaveLength(1);
  expect(sam.messages.filter((m) => m.tap)).toHaveLength(2);
  expect(sam.workers).toBe(1);
  expect(sam.fallbacks).toBe(0);
});

test.describe('object picker gestures', () => {
  test.use({ viewport: { width: 390, height: 740 }, hasTouch: true, isMobile: true });
  test('pinching does not select an object and a single tap does', async ({ page }) => {
    await page.addInitScript(() => {
      const Native = window.Worker;
      window.started = 0;
      window.Worker = class {
        constructor(url, options) {
          if (!String(url).includes('pointSelection')) return new Native(url, options);
          window.started++;
        }
        postMessage() {}
        terminate() {}
      };
    });
    await photo(page);
    await button(page, 'Xóa vật thể').click();
    await button(page, 'Chấm chọn').click();
    const box = await page.locator('main canvas').boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
    await touch('touchStart', [{x: x - 30, y, id: 1}]);
    await touch('touchStart', [{x: x - 30, y, id: 1}, {x: x + 30, y, id: 2}]);
    await touch('touchMove', [{x: x - 50, y, id: 1}, {x: x + 50, y, id: 2}]);
    await touch('touchEnd', []);
    expect(await page.evaluate(() => window.started)).toBe(0);
    await page.touchscreen.tap(x, y);
    await expect(button(page, 'Hủy chọn')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.started)).toBe(1);
    await button(page, 'Hủy chọn').click();
  });
});
