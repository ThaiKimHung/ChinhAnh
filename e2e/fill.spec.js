import { test, expect } from '@playwright/test';
import { initializeCanvas, writePsdBuffer } from 'ag-psd';
import { DEV_URL } from './helpers.js';

initializeCanvas(() => { throw new Error('Unexpected canvas'); }, (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));

test('styles stay when Fill fades the artwork, on the canvas as in the 16-bit merge', async ({ page }) => {
  await page.goto(DEV_URL);
  const result = await page.evaluate(async () => {
    const { createLayer, prepareLayers, renderLayers } = await import('/src/engine/layers.js');
    const { exportPsd } = await import('/src/engine/psdExport.js');
    const { defaultEffect } = await import('/src/engine/layerEffects.js');
    const size = 160, px = value => ({ units: 'Pixels', value });
    const effects = {
      nothing: {}, shadow: { dropShadow: [{ ...defaultEffect('dropShadow'), size: px(4), distance: px(12) }] },
      'shadow that shows through': { dropShadow: [{ ...defaultEffect('dropShadow'), size: px(4), distance: px(12), layerConceals: false }] },
      glow: { outerGlow: defaultEffect('outerGlow') }, 'inner shadow': { innerShadow: [{ ...defaultEffect('innerShadow'), blendMode: 'normal' }] },
      stroke: { stroke: [{ ...defaultEffect('stroke'), position: 'center', color: { r: 0, g: 0, b: 200 } }] },
      gradient: { gradientOverlay: [{ ...defaultEffect('gradientOverlay'), opacity: .6 }], dropShadow: [defaultEffect('dropShadow')] },
      bevel: { bevel: { ...defaultEffect('bevel'), highlightBlendMode: 'normal', shadowBlendMode: 'normal' } },
    };
    const found = {};
    for (const [name, fx] of Object.entries(effects)) for (const fill of [100, 40, 0]) {
      const layer = createLayer('rect', { x: 50, y: 50, width: 50, height: 50, color: '#40a060', effects: fx, fill });
      const [base, composite] = [0, 1].map(() => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        Object.assign(canvas.getContext('2d'), { fillStyle: '#ffffff' }).fillRect(0, 0, size, size);
        return canvas;
      });
      await prepareLayers([layer]);
      renderLayers(composite.getContext('2d'), [layer]);
      const { data } = composite.getContext('2d').getImageData(0, 0, size, size), merged = await exportPsd({ base, composite, layers: [layer], bits: 16, pixelsOnly: true });
      let sum = 0;
      for (const [i, v] of data.entries()) sum += Math.abs(v - merged.data[i] / 257);
      const at = (x, y) => [...data.slice((y * size + x) * 4, (y * size + x) * 4 + 3)];
      found[`${name} ${fill}`] = { average: sum / data.length, middle: at(80, 80), below: at(80, 124), edge: at(41, 80) };
    }
    return found;
  });
  // Blurs are made in different ways, so single pixels at soft edges differ. With all of the artwork they do just as much.
  for (const [name, { average }] of Object.entries(result)) expect(average, name).toBeLessThan(2);
  const near = (name, part, color, by = 3) => color.forEach((v, i) => expect(Math.abs(result[name][part][i] - v), `${name} ${part}: ${result[name][part]}`).toBeLessThanOrEqual(by));
  for (const name of ['nothing', 'shadow', 'glow', 'stroke', 'inner shadow', 'bevel']) near(`${name} 0`, 'middle', [255, 255, 255], name === 'bevel' || name === 'inner shadow' ? 8 : 3);
  near('shadow 40', 'middle', [179, 217, 191]); // no shadow in it
  expect(result['shadow that shows through 0'].middle[0]).toBeLessThan(140);
  expect(result['shadow 0'].below).toEqual(result['shadow 100'].below);
  near('stroke 0', 'edge', [0, 0, 200]);
  expect(result['inner shadow 0'].edge[0]).toBeLessThan(220);
});

test('text with an outline only is seen in an opened PSD, and Fill can be changed', async ({ page }) => {
  const size = 120, solid = (w, color) => ({ width: w, height: w, data: new Uint8ClampedArray(w * w * 4).map((_, i) => color[i % 4]) });
  const stroke = { enabled: true, present: true, showInDialog: true, opacity: 1, blendMode: 'normal', position: 'inside', fillType: 'color', size: { units: 'Pixels', value: 10 }, color: { r: 200, g: 0, b: 0 } };
  const buffer = writePsdBuffer({ width: size, height: size, imageData: solid(size, [255, 255, 255, 255]), children: [{ name: 'Nền', imageData: solid(size, [255, 255, 255, 255]) },
    { name: 'Rỗng', left: 20, top: 20, imageData: solid(80, [0, 0, 0, 255]), fillOpacity: 0, effects: { stroke: [stroke] } }] }, { noBackground: true });
  await page.goto('/');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Mau.psd', mimeType: 'application/octet-stream', buffer });
  const canvas = page.locator('main canvas').first();
  await expect(canvas).toBeVisible();
  const pixel = (x, y) => canvas.evaluate((c, at) => [...c.getContext('2d').getImageData(Math.floor(at[0] * c.width), Math.floor(at[1] * c.height), 1, 1).data.slice(0, 3)], [x / size, y / size]);
  await expect.poll(async () => [await pixel(24, 60), await pixel(60, 60)]).toEqual([[200, 0, 0], [255, 255, 255]]);
  await page.getByRole('button', { name: 'Thiết kế', exact: true }).click();
  await page.getByText('Rỗng', { exact: true }).first().click();
  await page.getByText('Hiệu ứng lớp').click();
  const slider = page.getByRole('slider', { name: 'Độ hiện nội dung' });
  await slider.fill('100');
  await slider.blur();
  await expect.poll(async () => [await pixel(24, 60), await pixel(60, 60)]).toEqual([[200, 0, 0], [0, 0, 0]]);
});

test('a solid cutout that is shown enlarged keeps a full outline, a see-through one does not fill up', async ({ page }) => {
  await page.goto(DEV_URL);
  const result = await page.evaluate(async () => {
    const { createLayer, prepareLayers, renderLayers } = await import('/src/engine/layers.js');
    const { defaultEffect } = await import('/src/engine/layerEffects.js');
    const size = 300, draw = async (scale, alpha) => {
      const source = Object.assign(document.createElement('canvas'), { width: 240 / scale, height: 240 / scale }), ink = source.getContext('2d');
      ink.fillStyle = ink.strokeStyle = `rgba(51,102,170,${alpha})`;
      ink.scale(1 / scale, 1 / scale);
      if (alpha < 1) ink.arc(120, 120, 80, 0, 7);
      else for (let i = 0; i < 5; i++) { // strands of hair
        ink.moveTo(20 + i * 45, 230);
        ink.quadraticCurveTo(80, 120, 30 + i * 40, 8);
      }
      ink.lineWidth = 8;
      if (alpha < 1) ink.fill();
      else ink.stroke();
      const layer = createLayer('photo', { source: source.toDataURL(), width: 80, height: 80, fit: 'contain',
        effects: { stroke: [{ ...defaultEffect('stroke'), position: 'outside', size: { units: 'Pixels', value: 6 }, color: { r: 200, g: 0, b: 0 } }] } });
      const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size }), context = canvas.getContext('2d');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, size, size);
      await prepareLayers([layer]);
      renderLayers(context, [layer]);
      const { data } = context.getImageData(0, 0, size, size);
      // How much ink the outline has, in pixels of full color, and the middle of the disc.
      let line = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i] > data[i + 2]) line += (255 - data[i + 2]) / 255;
      return { line, middle: [...data.slice((150 * size + 150) * 4, (150 * size + 150) * 4 + 3)] };
    };
    return { full: await draw(1, 1), enlarged: [await draw(2, 1), await draw(3, 1), await draw(4, 1)], glass: await draw(1, .5) };
  });
  for (const { line } of result.enlarged) expect(line / result.full.line).toBeGreaterThan(.93);
  expect(result.glass.middle).toEqual([153, 178, 212]);
});
