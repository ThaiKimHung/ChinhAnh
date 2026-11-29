import { featherAlphaMask } from './imagePipeline.js';
import { invalidateSkinMask } from './skinMask.js';

const DIRECTIONS = [
  [-1, 0], [1, 0], [0, -1], [0, 1],
  [-1, -1], [1, -1], [-1, 1], [1, 1],
];
const OPACITY_BLOCK_SIZE = 256;

function edgeSamples(data, alpha, width, height, x, y, radii) {
  const center = (y * width + x) * 4;
  let foreground = -1;
  let background = -1;
  let foregroundDistance = Infinity;
  let backgroundDistance = Infinity;

  for (const radius of radii) {
    for (const [dx, dy] of DIRECTIONS) {
      const nx = x + dx * radius;
      const ny = y + dy * radius;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const pixel = ny * width + nx;
      const i = pixel * 4;
      if (data[i + 3] !== 255 || (alpha[pixel] > 8 && alpha[pixel] < 247)) continue;
      const dr = data[i] - data[center];
      const dg = data[i + 1] - data[center + 1];
      const db = data[i + 2] - data[center + 2];
      const distance = dr * dr + dg * dg + db * db + radius * radius * 24;
      if (alpha[pixel] <= 8 && distance < backgroundDistance) {
        background = i;
        backgroundDistance = distance;
      } else if (alpha[pixel] >= 247 && distance < foregroundDistance) {
        foreground = i;
        foregroundDistance = distance;
      }
    }
    if (background >= 0 && foreground >= 0) return { background, foreground };
  }
  return null;
}

function removeBackgroundSpill(data, i, alpha, { background, foreground }) {
  const dr = data[background] - data[foreground];
  const dg = data[background + 1] - data[foreground + 1];
  const db = data[background + 2] - data[foreground + 2];
  const contrastSquared = dr * dr + dg * dg + db * db;
  if (contrastSquared < 400) return;

  const r = data[i] - data[foreground];
  const g = data[i + 1] - data[foreground + 1];
  const b = data[i + 2] - data[foreground + 2];
  const observedSpill = (r * dr + g * dg + b * db) / contrastSquared;
  if (observedSpill <= 0 || observedSpill > 1) return;

  // Preserve colors that do not fit a mixture of the two nearby samples.
  const residualSquared = Math.max(0, r * r + g * g + b * b - observedSpill ** 2 * contrastSquared);
  const confidence = Math.max(0, 1 - residualSquared / (200 + contrastSquared * 0.035));
  const spill = Math.min(observedSpill, 1 - alpha / 255) * confidence;
  data[i] -= dr * spill;
  data[i + 1] -= dg * spill;
  data[i + 2] -= db * spill;
}

/**
 * Sample the box sums of selected RGB pixels and their coverage in scanline
 * order. Keep rolling column sums and slide across each queried row.
 */
function localColorSampler(data, alpha, width, height, radius, include, cacheSourceRows = false) {
  const stride = width * 4;
  const columns = new Uint32Array(stride);
  const rowCount = Math.min(height, radius * 2 + 1);
  // Feathering writes source pixels in place. Save each added row until it
  // leaves the window so its original contributions can still be subtracted.
  const rows = cacheSourceRows ? new Uint8Array(stride * rowCount) : null;
  const sum = [0, 0, 0, 0];
  const result = [0, 0, 0, 0];
  let top = 0, bottom = -1, row = -1, left = 0, right = -1;

  function changeRow(y, direction) {
    const slot = rows ? (y % rowCount) * stride : 0;
    if (rows) {
      if (direction < 0) {
        for (let j = 0; j < stride; j++) columns[j] -= rows[slot + j];
        return;
      }
      rows.fill(0, slot, slot + stride);
    }
    for (let offset = 0, p = y * width; offset < stride; offset += 4, p++) {
      const i = p * 4;
      if (data[i + 3] !== 255 || !include(alpha[p])) continue;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      if (rows) {
        rows[slot + offset] = r;
        rows[slot + offset + 1] = g;
        rows[slot + offset + 2] = b;
        rows[slot + offset + 3] = 1;
      }
      columns[offset] += r * direction;
      columns[offset + 1] += g * direction;
      columns[offset + 2] += b * direction;
      columns[offset + 3] += direction;
    }
  }

  function advance(y) {
    if (y === row) return;
    const first = Math.max(0, y - radius);
    const last = Math.min(height - 1, y + radius);
    while (top < first && top <= bottom) changeRow(top++, -1);
    if (first > bottom + 1) {
      top = first;
      bottom = first - 1;
    }
    while (bottom < last) changeRow(++bottom, 1);
    row = y;
    left = 0;
    right = -1;
    sum.fill(0);
  }

  function sample(x, y) {
    advance(y);
    const first = Math.max(0, x - radius);
    const last = Math.min(width - 1, x + radius);
    while (left < first && left <= right) {
      const i = left++ * 4;
      for (let c = 0; c < 4; c++) sum[c] -= columns[i + c];
    }
    if (first > right + 1) {
      left = first;
      right = first - 1;
    }
    while (right < last) {
      const i = ++right * 4;
      for (let c = 0; c < 4; c++) sum[c] += columns[i + c];
    }
    // Preserve the precision of the original Float32 colour sums.
    for (let c = 0; c < 4; c++) result[c] = Math.fround(sum[c]);
    return result;
  }

  return { advance, sample };
}

/**
 * Hair and other fine detail: un-mix each semi-transparent pixel from the
 * local background colour (I = a·F + (1 − a)·B ⇒ F), and fade out low-alpha
 * “haze” that is indistinguishable from the old background. Returns a per-pixel
 * opacity multiplier in blocks allocated around the recovered edges.
 */
function recoverFineDetail(data, alpha, width, height, scale) {
  let hasBackground = false;
  let hasSoftEdge = false;
  for (let p = 0; p < alpha.length; p++) {
    if (data[p * 4 + 3] !== 255) continue;
    const a = alpha[p];
    hasBackground ||= a <= 8;
    hasSoftEdge ||= a > 8 && a < 247;
    if (hasBackground && hasSoftEdge) break;
  }
  if (!hasBackground || !hasSoftEdge) return null;

  const radius = Math.min(48, Math.max(4, Math.round(10 * scale)));
  const edgeRadii = [...new Set([1, 2, 4, 8].map((r) => Math.min(24, Math.max(1, Math.round(r * scale)))))];
  let nearby, far, foreground, opacity;
  for (let p = 0; p < alpha.length; p++) {
    const a8 = alpha[p];
    const i = p * 4;
    if (a8 <= 8 || a8 >= 247 || data[i + 3] !== 255) continue;
    const x = p % width;
    const y = Math.floor(p / width);
    nearby ??= localColorSampler(data, alpha, width, height, radius, (a) => a <= 8);
    let source = nearby.sample(x, y);
    if (source[3] < 1) {
      // Look further out for clean background across a wide soft band.
      far ??= localColorSampler(data, alpha, width, height, Math.min(160, radius * 4), (a) => a <= 8);
      source = far.sample(x, y);
    }
    const coverage = source[3];
    if (coverage < 1) {
      cleanEdgeColor(data, alpha, width, height, x, y, a8, edgeRadii);
      continue;
    }
    const B = [source[0] / coverage, source[1] / coverage, source[2] / coverage];
    const difference = Math.max(Math.abs(data[i] - B[0]), Math.abs(data[i + 1] - B[1]), Math.abs(data[i + 2] - B[2]));
    let a = a8 / 255;
    // Where solid subject colour is known nearby, the pixel's position between
    // background and subject colour tells how opaque it really is. AI mattes
    // often make fine strands too opaque; trust the colour when it says less.
    foreground ??= localColorSampler(data, alpha, width, height, radius * 2, (a) => a >= 247);
    const fg = foreground.sample(x, y);
    const fgCoverage = fg[3];
    let thinned = 1;
    if (fgCoverage >= 1) {
      const F = [fg[0] / fgCoverage, fg[1] / fgCoverage, fg[2] / fgCoverage];
      const fb = [F[0] - B[0], F[1] - B[1], F[2] - B[2]];
      const contrast = fb[0] * fb[0] + fb[1] * fb[1] + fb[2] * fb[2];
      if (contrast >= 40 * 40) {
        const ib = [data[i] - B[0], data[i + 1] - B[1], data[i + 2] - B[2]];
        const t = (ib[0] * fb[0] + ib[1] * fb[1] + ib[2] * fb[2]) / contrast;
        // Only when the pixel really is a blend of these two colours (e.g. not a
        // skin-coloured edge next to dark hair).
        const residual = ib[0] * ib[0] + ib[1] * ib[1] + ib[2] * ib[2] - Math.max(0, t) * t * contrast;
        const fromColour = Math.min(1, Math.max(0, t * 1.15 + 0.03));
        if (t >= 0 && residual < 0.15 * contrast + 200 && fromColour < a) {
          thinned = fromColour / a;
          a = Math.max(fromColour, 0.02);
        }
      }
    }
    // Pixels that look exactly like the old background are matte haze. At low
    // alpha they fade fully; towards opaque the fade eases off so a subject
    // whose colour happens to match the backdrop keeps a solid edge.
    const backgroundLike = Math.min(1, Math.max(0, (difference - 6) / 18));
    const trust = a8 < 128 ? 0 : ((a8 - 128) / 119) ** 2;
    opacity ??= new Array(Math.ceil(alpha.length / OPACITY_BLOCK_SIZE));
    const blockIndex = Math.floor(p / OPACITY_BLOCK_SIZE);
    const blockSize = Math.min(OPACITY_BLOCK_SIZE, alpha.length - blockIndex * OPACITY_BLOCK_SIZE);
    const block = opacity[blockIndex] ??= new Float32Array(blockSize).fill(1);
    block[p % OPACITY_BLOCK_SIZE] = (backgroundLike + (1 - backgroundLike) * trust) * thinned;
    for (let c = 0; c < 3; c++) {
      const F = (data[i + c] - (1 - a) * B[c]) / a;
      data[i + c] = F < 0 ? 0 : F > 255 ? 255 : F;
    }
  }
  return opacity;
}

function cleanEdgeColor(data, alpha, width, height, x, y, opacity, radii) {
  if (opacity < 16 || opacity > 244) return;
  const pixel = y * width + x;
  const atEdge = (x > 0 && Math.abs(opacity - alpha[pixel - 1]) >= 8) ||
    (x + 1 < width && Math.abs(opacity - alpha[pixel + 1]) >= 8) ||
    (y > 0 && Math.abs(opacity - alpha[pixel - width]) >= 8) ||
    (y + 1 < height && Math.abs(opacity - alpha[pixel + width]) >= 8);
  if (!atEdge) return;
  const samples = edgeSamples(data, alpha, width, height, x, y, radii);
  if (samples) removeBackgroundSpill(data, pixel * 4, opacity, samples);
}

function outwardOpacity(raw, blurred, amount) {
  if (blurred <= raw) return 0;
  return Math.max(0, (blurred / 255 - 0.35) / 0.65) * 255 * amount;
}

/**
 * Apply an editable matte to a rendered foreground in place. The matte is never
 * changed, so the same mask can be refined or used with another background.
 */
export function applyCutoutMatte(
  imageData,
  rawAlpha,
  { feather = 2, resolutionScale = 1, decontaminate = true } = {},
) {
  const { data, width, height } = imageData;
  if (!rawAlpha || rawAlpha.length !== width * height) return imageData;
  invalidateSkinMask(imageData);
  const scale = Math.max(1, resolutionScale);
  const opacityScale = decontaminate ? recoverFineDetail(data, rawAlpha, width, height, scale) : null;

  const radius = Math.min(64, Math.round(feather * scale));
  const feathered = radius > 0 && rawAlpha.some((alpha) => alpha !== rawAlpha[0]);
  const blurred = feathered ? featherAlphaMask(rawAlpha, width, height, radius) : rawAlpha;
  const softness = Math.min(0.48, Math.max(0, feather / 16));
  // Outward softening is coloured with the nearby subject, never the old background.
  const outwardAmount = Math.min(1, feather / 6);
  const hasOutward = feathered && outwardAmount > 0 &&
    rawAlpha.some((raw, p) => outwardOpacity(raw, blurred[p], outwardAmount) > raw);
  const subjectColour = hasOutward
    ? localColorSampler(data, rawAlpha, width, height, radius + 2, (a) => a >= 200, true)
    : null;
  for (let y = 0, p = 0; y < height; y++) {
    subjectColour?.advance(y);
    for (let x = 0; x < width; x++, p++) {
      const raw = rawAlpha[p];
      // Inside: soften toward the subject without turning fine strands into a blur.
      let opacity = raw - Math.max(0, raw - blurred[p]) * softness;
      const i = p * 4;
      const outward = subjectColour ? outwardOpacity(raw, blurred[p], outwardAmount) : 0;
      if (outward > opacity) {
        const [r, g, b, coverage] = subjectColour.sample(x, y);
        if (coverage >= 1) {
          // Transparent source pixels already contain straight foreground RGB.
          if (data[i + 3] === 255) {
            data[i] = r / coverage;
            data[i + 1] = g / coverage;
            data[i + 2] = b / coverage;
          }
          opacity = outward;
        }
      }
      opacity *= opacityScale?.[Math.floor(p / OPACITY_BLOCK_SIZE)]?.[p % OPACITY_BLOCK_SIZE] ?? 1;
      data[i + 3] = Math.round((data[i + 3] * opacity) / 255);
    }
  }
  return imageData;
}
