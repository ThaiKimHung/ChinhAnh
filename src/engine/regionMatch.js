import { createBlankCanvas } from './canvasUtils.js';
import { renderLayers } from './layers.js';
import { belowPart, blendLimit, ownPart } from './blendIf.js';

const SHARES = [.5, .05, .95, .25, .75]; // of the pixels that are darker, the most important first
const APART = 12; // closer points of a curve would make it jump
const STEEPEST = 3;

/** Whether what an adjustment layer changes depends on the colors of the picture. */
export const usesColors = (layers, index) => layers.slice(0, index + 1).some(({ blendIf }) => blendIf);

/**
 * How much of each pixel of a `width` by `height` page the adjustment layer at an index changes: through its masks, those of its
 * groups and the layer it is clipped to, at full strength. Drawing it as plain white and as plain black tells, without knowing how.
 * Blend If looks at the colors, which then must be close to the real ones: a little brighter and darker, on the photo `ground`.
 * What that layer, or the one it is clipped to, hides by its own colors goes by those it has now.
 */
export function layerCoverage(layers, index, width, height, ground) {
  const step = usesColors(layers, index) ? 24 : 255, base = layers[index].clipping ? layers.findLastIndex((layer, i) => i < index && !layer.clipping) : -1;
  const own = [index, base].map(i => blendLimit(layers[i]?.blendIf && ownPart(layers[i].blendIf))).filter(Boolean);
  layers = layers.slice(0, index + 1).map((layer, i) => (i === index || i === base) && layer.blendIf ? { ...layer, blendIf: belowPart(layer.blendIf) } : layer);
  const layer = layers.pop(), draw = (list, ground) => {
    const canvas = createBlankCanvas(width, height), ctx = canvas.getContext('2d');
    try {
      ctx.fillStyle = '#808080';
      if (ground) ctx.putImageData(new ImageData(ground.data, width, height), 0, 0);
      else if (ground !== null) ctx.fillRect(0, 0, width, height);
      renderLayers(ctx, list);
      return ctx.getImageData(0, 0, width, height).data;
    } finally {
      canvas.width = 0;
    }
  };
  const [dark, bright] = [0, step].map(least => draw([...layers, { ...layer, visible: true, opacity: 100, blend: 'source-over',
    adjustment: { type: 'curves', channels: [[{ input: 0, output: least }, { input: 255, output: 255 - step + least }]] } }], ground));
  // Clipped layers see the one below on its own, before it is faded or blended.
  const now = own.length && (base < 0 ? draw(layers, ground) : draw([{ ...layers[base], blendIf: undefined, opacity: 100, blend: 'source-over' }, ...layers.slice(base + 1)], null));
  const change = Uint8ClampedArray.from({ length: width * height }, (_, p) => bright[p * 4] - dark[p * 4]);
  // Groups may fade it as a whole, which says nothing about where it is.
  const most = change.reduce((a, b) => Math.max(a, b), 0);
  return change.map((v, p) => own.reduce((value, limit) => value * limit(now[p * 4], now[p * 4 + 1], now[p * 4 + 2]), most && v * 255 / most));
}

// The values of each channel below which these shares of the pixels are, or null without enough to see.
function levels({ data }, coverage) {
  const bins = [0, 1, 2].map(() => new Float64Array(256));
  let count = 0;
  for (let i = 0; i < data.length; i += 4) {
    const weight = data[i + 3] * (coverage ? coverage[i >> 2] : 255) / 65025;
    if (weight < .04) continue;
    count += weight;
    for (let c = 0; c < 3; c++) bins[c][data[i + c]] += weight;
  }
  if (count < 1) return null;
  return bins.map(bin => SHARES.map(share => {
    let sum = 0, value = 0;
    while (value < 255 && (sum += bin[value]) < share * count) value++;
    return value;
  }));
}

function curve(from, to) {
  const points = [];
  from.forEach((input, i) => {
    if (points.every(point => Math.abs(point.input - input) >= APART)) points.push({ input, output: to[i] });
  });
  const middle = points[0];
  points.sort((a, b) => a.input - b.input);
  // Outward from the middle, no part gets darker as the picture gets brighter, or so steep that noise shows.
  const at = points.indexOf(middle), limit = (point, next, side) => {
    const most = STEEPEST * Math.abs(next.input - point.input);
    next.output = point.output + side * Math.max(0, Math.min(most, side * (next.output - point.output)));
  };
  for (let i = at + 1; i < points.length; i++) limit(points[i - 1], points[i], 1);
  for (let i = at - 1; i >= 0; i--) limit(points[i + 1], points[i], -1);
  // Beyond them the curve goes on as steep as it is on the whole.
  const first = points[0], last = points.at(-1);
  const slope = last === first ? 1 : Math.max(.5, Math.min(2, (last.output - first.output) / (last.input - first.input)));
  const output = value => Math.max(0, Math.min(255, Math.round(value)));
  return [...(first.input > 0 ? [{ input: 0, output: output(first.output - first.input * slope) }] : []), ...points.map(p => ({ input: p.input, output: output(p.output) })),
    ...(last.input < 255 ? [{ input: 255, output: output(last.output + (255 - last.input) * slope) }] : [])];
}

/**
 * Curves for red, green and blue that give the part of a picture that `coverage` shows (0 to 255 for each pixel, or null for
 * all) the brightness, contrast and tint of `reference`. Null if one of them shows nothing.
 */
export function matchCurves(picture, coverage, reference) {
  const from = levels(picture, coverage), to = levels(reference);
  if (!from || !to) return null;
  return { type: 'curves', channels: [[{ input: 0, output: 0 }, { input: 255, output: 255 }], ...from.map((values, c) => curve(values, to[c]))] };
}
