// Blend If: a layer shows only where its own brightness and that of the picture below are in a range. A range is
// [a, b, c, d] of 0 to 255: hidden below a and above d, fully shown from b to c, fading between.
const FULL = [0, 0, 255, 255];
const open = range => !range || range.every((v, i) => v === FULL[i]);
const own = 'compositeGrayBlendSource', below = 'compositeGraphBlendDestinationRange'; // as ag-psd names them

export const blendIfKeys = { own, below };
export const rangeOf = (blendIf, key) => blendIf?.[key] ?? FULL;

const pairs = ranges => [[ranges[own], ranges[below]], ...(ranges.ranges ?? []).map(({ sourceRange, destRange }) => [sourceRange, destRange])];

/** The Blend If of a layer read from a PSD in this color mode, or undefined if it hides nothing. */
export function readBlendIf(ranges, mode) {
  if (!ranges) return undefined;
  const all = pairs(ranges).flat();
  // Some programs leave the numbers out by writing zeros.
  return all.every(open) || all.every(range => range?.every(v => !v)) ? undefined : { ...ranges, mode };
}

/** Only what a Blend If says of the colors of the layer itself, or only of those below it. */
export const ownPart = blendIf => ({ ...blendIf, [below]: FULL, ranges: blendIf.ranges?.map(range => ({ ...range, destRange: FULL })) });
export const belowPart = blendIf => ({ ...blendIf, [own]: FULL, ranges: blendIf.ranges?.map(range => ({ ...range, sourceRange: FULL })) });

const channelCounts = { 1: 2, 3: 4, 4: 5 }; // with that of the transparency

export const limitsChannels = blendIf => !!blendIf && !pairs(blendIf).slice(1).flat().every(open);

/** Whether the ranges of single channels mean something else in a file of another color mode. */
export const losesChannels = (blendIf, mode) => limitsChannels(blendIf) && blendIf.mode !== mode;

/** What is written to a PSD in this color mode. */
export function writeBlendIf(blendIf, mode) {
  if (!blendIf) return undefined;
  const kept = blendIf.mode === mode && blendIf.ranges?.length;
  return { [own]: [...rangeOf(blendIf, own)], [below]: [...rangeOf(blendIf, below)],
    ranges: kept ? blendIf.ranges : Array.from({ length: channelCounts[mode] }, () => ({ sourceRange: [...FULL], destRange: [...FULL] })) };
}

/** The layer with one of its two brightness ranges changed. */
export function editBlendIf(blendIf, key, range) {
  const next = { ranges: [], ...blendIf, [own]: rangeOf(blendIf, own), [below]: rangeOf(blendIf, below), [key]: range };
  return pairs(next).flat().every(open) ? undefined : next;
}

/** Moves one end of a range together with its fade: `dark`, `light`, or how `soft` both fades are. */
export function moveRange([a, b, c, d], part, value) {
  if (part === 'soft') {
    const soft = Math.min(value, Math.floor((d - a) / 2));
    return [a, a > 0 ? a + soft : 0, d < 255 ? d - soft : 255, d];
  }
  const soft = Math.max(b - a, d - c);
  if (part === 'dark') {
    a = Math.min(value, d);
    c = Math.max(c, a);
    return [a, a > 0 ? Math.min(c, a + soft) : 0, c, d];
  }
  d = Math.max(value, a);
  return [a, Math.min(b, d), d < 255 ? Math.max(Math.min(b, d), d - soft) : 255, d];
}

function shows([a, b, c, d], v) {
  // A hard edge is where the 8-bit screen has it.
  const dark = a === b ? +(Math.round(v) >= a) : (v - a) / (b - a), light = c === d ? +(Math.round(v) <= d) : (d - v) / (d - c);
  return Math.max(0, Math.min(1, dark, light));
}

/**
 * How much of a pixel shows, from its color, the color below it (0 to 255) and how opaque that is; null if all does.
 * `below` tells whether it depends on what is below. Single channels count only for an RGB file.
 */
export function blendLimit(blendIf) {
  if (!blendIf) return null;
  const list = (blendIf.mode === 3 ? pairs(blendIf).slice(0, 4) : pairs(blendIf).slice(0, 1)).map(pair => pair.map(range => open(range) ? null : range));
  if (!list.flat().some(Boolean)) return null;
  const part = (side, r, g, b) => {
    let weight = 1;
    for (let i = 0; i < list.length && weight; i++) {
      const range = list[i][side];
      if (range) weight *= shows(range, i === 0 ? .3 * r + .59 * g + .11 * b : i === 1 ? r : i === 2 ? g : b);
    }
    return weight;
  };
  const sees = list.some(pair => pair[1]);
  const limit = (r, g, b, x, y, z, alpha = 1) => {
    const weight = part(0, r, g, b);
    return weight && sees && alpha ? weight * (1 - alpha + alpha * part(1, x, y, z)) : weight;
  };
  limit.below = sees;
  return limit;
}

/** Fades what is drawn on one canvas by its colors and those of the canvas below, of the same size. */
export function limitPixels(ctx, backdrop, limit) {
  const { width, height } = ctx.canvas, rows = Math.max(1, Math.floor(524288 / width));
  for (let y = 0; y < height; y += rows) {
    const strip = ctx.getImageData(0, y, width, Math.min(rows, height - y)), { data } = strip;
    const under = limit.below ? backdrop.getImageData(0, y, width, strip.height).data : data;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3]) data[i + 3] = Math.round(data[i + 3] * limit(data[i], data[i + 1], data[i + 2], under[i], under[i + 1], under[i + 2], under[i + 3] / 255));
    }
    ctx.putImageData(strip, 0, y);
  }
}
