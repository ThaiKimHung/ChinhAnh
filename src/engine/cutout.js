import { featherAlphaMask } from './imagePipeline.js';
import { smoothstep } from './exportDetail.js';
import { invalidateSkinMask } from './skinMask.js';

const DIRECTION_X = [-1, 1, 0, 0, -1, 1, -1, 1];
const DIRECTION_Y = [0, 0, -1, 1, -1, -1, 1, 1];
const OPACITY_BLOCK_SHIFT = 8;
const OPACITY_BLOCK_SIZE = 1 << OPACITY_BLOCK_SHIFT;
const OPACITY_BLOCK_MASK = OPACITY_BLOCK_SIZE - 1;
// Colour samplers only touch column blocks that a later query can read.
const SAMPLE_BLOCK_SHIFT = 3;
const SAMPLE_BLOCK_SIZE = 1 << SAMPLE_BLOCK_SHIFT;
const FAR = 1 << 30;

/** Four-pixel words over an 8-bit matte, to skip flat runs quickly (or null). */
function matteWords(matte) {
  const isBytes = matte instanceof Uint8Array || matte instanceof Uint8ClampedArray;
  if (!isBytes || matte.byteOffset % 4 !== 0) return null;
  return new Uint32Array(matte.buffer, matte.byteOffset, matte.length >> 2);
}

function edgeSamples(data, alpha, width, height, x, y, radii) {
  const center = (y * width + x) * 4;
  let foreground = -1;
  let background = -1;
  let foregroundDistance = Infinity;
  let backgroundDistance = Infinity;

  for (let r = 0; r < radii.length; r++) {
    const radius = radii[r];
    for (let d = 0; d < 8; d++) {
      const nx = x + DIRECTION_X[d] * radius;
      const ny = y + DIRECTION_Y[d] * radius;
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

const ownValue = new Float64Array(3);

/** The colour of the pixel at `i`, from the 16-bit photo if `fine` (see `applyCutoutMatte`) is given. */
function ownColour(data, i, fine) {
  if (fine) fine.read(i, ownValue);
  else for (let c = 0; c < 3; c++) ownValue[c] = data[i + c];
  return ownValue;
}

function setColour(data, i, r, g, b, fine) {
  if (fine) {
    fine.read(i, ownValue);
    const p = i >> 2;
    const block = fine.change[p >> OPACITY_BLOCK_SHIFT] ??= new Float32Array(OPACITY_BLOCK_SIZE * 3);
    const j = (p & OPACITY_BLOCK_MASK) * 3;
    block[j] = r - ownValue[0];
    block[j + 1] = g - ownValue[1];
    block[j + 2] = b - ownValue[2];
  }
  data[i] = r;
  data[i + 1] = g;
  data[i + 2] = b;
}

function removeBackgroundSpill(data, i, alpha, { background, foreground }, fine) {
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
  const own = ownColour(data, i, fine);
  setColour(data, i, own[0] - dr * spill, own[1] - dg * spill, own[2] - db * spill, fine);
}

/**
 * Collects, per source row, the column blocks a sampler of `radius` can read.
 * Queries are added in scanline order; `finish` spreads them over the rows within
 * the radius. The result depends only on the source row, so rolling add and
 * remove stay symmetric.
 */
function createSourceBlocks(width, height, radius) {
  const blocksPerRow = Math.ceil(width / SAMPLE_BLOCK_SIZE);
  const flags = new Uint8Array(blocksPerRow * height);
  let row = -1;
  let filled = -1;
  return {
    add(x, y) {
      const first = Math.max(0, x - radius) >> SAMPLE_BLOCK_SHIFT;
      const last = Math.min(width - 1, x + radius) >> SAMPLE_BLOCK_SHIFT;
      if (y !== row) {
        row = y;
        filled = -1;
      }
      // Queries move right along a row, so blocks up to `filled` are already set.
      const base = y * blocksPerRow;
      for (let b = Math.max(first, filled + 1); b <= last; b++) flags[base + b] = 1;
      if (last > filled) filled = last;
    },
    finish() {
      const needed = new Uint8Array(flags.length);
      const nearest = new Int32Array(blocksPerRow).fill(-FAR);
      for (let y = 0, base = 0; y < height; y++, base += blocksPerRow) {
        for (let b = 0; b < blocksPerRow; b++) {
          if (flags[base + b]) nearest[b] = y;
          if (y - nearest[b] <= radius) needed[base + b] = 1;
        }
      }
      nearest.fill(FAR);
      for (let y = height - 1, base = (height - 1) * blocksPerRow; y >= 0; y--, base -= blocksPerRow) {
        for (let b = 0; b < blocksPerRow; b++) {
          if (flags[base + b]) nearest[b] = y;
          if (nearest[b] - y <= radius) needed[base + b] = 1;
        }
      }
      return needed;
    },
  };
}

/**
 * Sample the box sums of selected RGB pixels (alpha channel 255 in the photo and
 * `low <= matte <= high`) and their coverage in scanline order. Keep rolling
 * column sums and slide across each queried row. `needed` flags, per source row,
 * the column blocks any query can read, so the rest of the row is never visited.
 * The sample is left in `sampler.result` as [r, g, b, coverage] float32 sums.
 */
function localColorSampler(data, alpha, width, height, radius, low, high, needed, cacheSourceRows = false) {
  if (alpha instanceof Uint8Array || alpha instanceof Uint8ClampedArray) {
    // Small-integer bounds compare faster and select the same byte values.
    low = Math.max(low, 0);
    high = Math.min(high, 255);
  }
  const stride = width * 4;
  const blocksPerRow = Math.ceil(width / SAMPLE_BLOCK_SIZE);
  const columns = new Int32Array(stride);
  const rowCount = Math.min(height, radius * 2 + 1);
  // Feathering writes source pixels in place. Save each added row until it
  // leaves the window so its original contributions can still be subtracted.
  const rows = cacheSourceRows ? new Uint8Array(stride * rowCount) : null;
  const result = new Float64Array(4);
  let sum0 = 0, sum1 = 0, sum2 = 0, sum3 = 0;
  let top = 0, bottom = -1, row = -1, left = 0, right = -1;

  function changeRow(y, direction) {
    const slot = rows ? (y % rowCount) * stride : 0;
    const flagBase = y * blocksPerRow;
    const rowStart = y * width;
    for (let block = 0; block < blocksPerRow;) {
      if (!needed[flagBase + block]) {
        block++;
        continue;
      }
      let end = block + 1;
      while (end < blocksPerRow && needed[flagBase + end]) end++;
      const first = rowStart + block * SAMPLE_BLOCK_SIZE;
      const last = rowStart + Math.min(width, end * SAMPLE_BLOCK_SIZE);
      block = end;
      if (rows && direction < 0) {
        for (let j = (first - rowStart) * 4, stop = (last - rowStart) * 4; j < stop; j++) {
          columns[j] -= rows[slot + j];
        }
        continue;
      }
      for (let p = first, offset = (first - rowStart) * 4; p < last; p++, offset += 4) {
        const a = alpha[p];
        const i = p * 4;
        if (!(a >= low && a <= high) || data[i + 3] !== 255) {
          if (rows) {
            rows[slot + offset] = 0;
            rows[slot + offset + 1] = 0;
            rows[slot + offset + 2] = 0;
            rows[slot + offset + 3] = 0;
          }
          continue;
        }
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
    sum0 = sum1 = sum2 = sum3 = 0;
  }

  function sample(x, y) {
    advance(y);
    const first = Math.max(0, x - radius);
    const last = Math.min(width - 1, x + radius);
    while (left < first && left <= right) {
      const i = left++ * 4;
      sum0 -= columns[i];
      sum1 -= columns[i + 1];
      sum2 -= columns[i + 2];
      sum3 -= columns[i + 3];
    }
    if (first > right + 1) {
      left = first;
      right = first - 1;
    }
    while (right < last) {
      const i = ++right * 4;
      sum0 += columns[i];
      sum1 += columns[i + 1];
      sum2 += columns[i + 2];
      sum3 += columns[i + 3];
    }
    // Preserve the precision of the original Float32 colour sums.
    result[0] = Math.fround(sum0);
    result[1] = Math.fround(sum1);
    result[2] = Math.fround(sum2);
    result[3] = Math.fround(sum3);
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
function recoverFineDetail(data, alpha, width, height, scale, fine) {
  // One scan: is there clean background, and which pixels are soft edges?
  let hasBackground = false;
  let soft = new Int32Array(1024);
  let softCount = 0;
  const words = matteWords(alpha);
  for (let p = 0; p < alpha.length; p++) {
    if (words && (p & 3) === 0 && p + 4 <= alpha.length) {
      // A flat opaque run has no soft pixel; a flat transparent one only matters until background is found.
      const word = words[p >> 2];
      if (word === 0xffffffff || (word === 0 && hasBackground)) {
        p += 3;
        continue;
      }
    }
    const a = alpha[p];
    if (a > 8 && a < 247) {
      if (data[p * 4 + 3] !== 255) continue;
      if (softCount === soft.length) {
        const grown = new Int32Array(soft.length * 2);
        grown.set(soft);
        soft = grown;
      }
      soft[softCount++] = p;
    } else if (a <= 8 && !hasBackground && data[p * 4 + 3] === 255) {
      hasBackground = true;
    }
  }
  if (!hasBackground || softCount === 0) return null;

  const radius = Math.min(48, Math.max(4, Math.round(10 * scale)));
  const edgeRadii = [...new Set([1, 2, 4, 8].map((r) => Math.min(24, Math.max(1, Math.round(r * scale)))))];
  // Samples never read pixels this function writes (only soft pixels change, and
  // only clean background or solid subject pixels are sampled), so the soft
  // pixels can be processed in stages. Each stage only queries what it needs.
  const createSampler = (pixels, count, samplerRadius, low, high) => {
    const blocks = createSourceBlocks(width, height, samplerRadius);
    for (let k = 0; k < count; k++) {
      const p = pixels[k];
      const y = Math.floor(p / width);
      blocks.add(p - y * width, y);
    }
    return localColorSampler(data, alpha, width, height, samplerRadius, low, high, blocks.finish());
  };
  // Float32 sums per soft pixel: [r, g, b, coverage] of the nearby clean background.
  const backgroundSums = new Float32Array(softCount * 4);
  // How much clean background lies right around each soft pixel (0..1). Colour
  // evidence is only trusted close to a real matte edge; deep inside a wide soft
  // band (a white dress or veil the model half-missed) it says nothing.
  const closeness = new Float32Array(softCount);
  // Share of a sampler window (clipped to the photo) that counts as "full".
  const windowArea = (x, y, reach) => (Math.min(width - 1, x + reach) - Math.max(0, x - reach) + 1) *
    (Math.min(height - 1, y + reach) - Math.max(0, y - reach) + 1);
  const nearby = createSampler(soft, softCount, radius, -Infinity, 8);
  let widePixels = null;
  let wideCount = 0;
  for (let k = 0; k < softCount; k++) {
    const p = soft[k];
    const y = Math.floor(p / width);
    const source = nearby.sample(p - y * width, y);
    backgroundSums[k * 4] = source[0];
    backgroundSums[k * 4 + 1] = source[1];
    backgroundSums[k * 4 + 2] = source[2];
    backgroundSums[k * 4 + 3] = source[3];
    closeness[k] = Math.min(1, source[3] / Math.max(1, 0.02 * windowArea(p - y * width, y, radius)));
    if (source[3] < 1) {
      widePixels ??= new Int32Array(softCount);
      widePixels[wideCount++] = k;
    }
  }
  if (wideCount > 0) {
    // Look further out for clean background across a wide soft band.
    const wideSoft = new Int32Array(wideCount);
    for (let w = 0; w < wideCount; w++) wideSoft[w] = soft[widePixels[w]];
    const far = createSampler(wideSoft, wideCount, Math.min(160, radius * 4), -Infinity, 8);
    for (let w = 0; w < wideCount; w++) {
      const p = wideSoft[w];
      const y = Math.floor(p / width);
      const source = far.sample(p - y * width, y);
      const k = widePixels[w];
      backgroundSums[k * 4] = source[0];
      backgroundSums[k * 4 + 1] = source[1];
      backgroundSums[k * 4 + 2] = source[2];
      backgroundSums[k * 4 + 3] = source[3];
    }
  }
  const solidPixels = new Int32Array(softCount);
  let solidCount = 0;
  for (let k = 0; k < softCount; k++) {
    if (backgroundSums[k * 4 + 3] >= 1) solidPixels[solidCount++] = soft[k];
  }
  const foregroundRadius = radius * 2;
  const foreground = solidCount > 0 ? createSampler(solidPixels, solidCount, foregroundRadius, 247, Infinity) : null;
  let opacity;
  for (let k = 0; k < softCount; k++) {
    const p = soft[k];
    const a8 = alpha[p];
    const i = p * 4;
    const y = Math.floor(p / width);
    const x = p - y * width;
    const coverage = backgroundSums[k * 4 + 3];
    if (coverage < 1) {
      cleanEdgeColor(data, alpha, width, height, x, y, a8, edgeRadii, fine);
      continue;
    }
    const b0 = backgroundSums[k * 4] / coverage;
    const b1 = backgroundSums[k * 4 + 1] / coverage;
    const b2 = backgroundSums[k * 4 + 2] / coverage;
    const difference = Math.max(Math.abs(data[i] - b0), Math.abs(data[i + 1] - b1), Math.abs(data[i + 2] - b2));
    let a = a8 / 255;
    // Where solid subject colour is known nearby, the pixel's position between
    // background and subject colour tells how opaque it really is. AI mattes
    // often make fine strands too opaque; trust the colour when it says less.
    const fg = foreground.sample(x, y);
    const fgCoverage = fg[3];
    let thinned = 1;
    // Thinning is for fine strands beside clean background. It fades in with the
    // amount of solid subject nearby, not at a box edge: a hard switch there cut
    // straight-edged patches out of a veil.
    const thinWeight = closeness[k] * Math.min(1, fgCoverage / Math.max(1, 0.04 * windowArea(x, y, foregroundRadius)));
    if (thinWeight > 0) {
      const fb0 = fg[0] / fgCoverage - b0;
      const fb1 = fg[1] / fgCoverage - b1;
      const fb2 = fg[2] / fgCoverage - b2;
      const contrast = fb0 * fb0 + fb1 * fb1 + fb2 * fb2;
      if (contrast >= 40 * 40) {
        const ib0 = data[i] - b0;
        const ib1 = data[i + 1] - b1;
        const ib2 = data[i + 2] - b2;
        const t = (ib0 * fb0 + ib1 * fb1 + ib2 * fb2) / contrast;
        // Only when the pixel really is a blend of these two colours (e.g. not a
        // skin-coloured edge next to dark hair).
        const residual = ib0 * ib0 + ib1 * ib1 + ib2 * ib2 - Math.max(0, t) * t * contrast;
        const fromColour = Math.min(1, Math.max(0, t * 1.15 + 0.03));
        if (t >= 0 && residual < 0.15 * contrast + 200 && fromColour < a) {
          const thinnedTo = Math.max(fromColour, 0.02);
          thinned = 1 - thinWeight * (1 - thinnedTo / a);
          a *= thinned;
        }
      }
    }
    // Pixels that look exactly like the old background are matte haze. At low
    // alpha they fade fully; towards opaque the fade eases off so a subject
    // whose colour happens to match the backdrop keeps a solid edge.
    const differs = Math.min(1, Math.max(0, (difference - 6) / 18));
    const backgroundLike = 1 - (1 - differs) * closeness[k];
    const trust = a8 < 128 ? 0 : ((a8 - 128) / 119) ** 2;
    opacity ??= new Array(Math.ceil(alpha.length / OPACITY_BLOCK_SIZE));
    const blockIndex = Math.floor(p / OPACITY_BLOCK_SIZE);
    const blockSize = Math.min(OPACITY_BLOCK_SIZE, alpha.length - blockIndex * OPACITY_BLOCK_SIZE);
    const block = opacity[blockIndex] ??= new Float32Array(blockSize).fill(1);
    block[p % OPACITY_BLOCK_SIZE] = (backgroundLike + (1 - backgroundLike) * trust) * thinned;
    // Un-mixing divides the noise by the alpha, so a pixel that looks like the old
    // backdrop keeps its own colour; only a real difference is trusted to move it,
    // and only where the backdrop colour was measured close by (a far sample would
    // cut a seam where the nearby one ends).
    const unmix = differs * closeness[k];
    const own = ownColour(data, i, fine);
    const cleaned = (value, back) => {
      const mixed = value + ((value - (1 - a) * back) / a - value) * unmix;
      return mixed < 0 ? 0 : mixed > 255 ? 255 : mixed;
    };
    setColour(data, i, cleaned(own[0], b0), cleaned(own[1], b1), cleaned(own[2], b2), fine);
  }
  return opacity;
}

function cleanEdgeColor(data, alpha, width, height, x, y, opacity, radii, fine) {
  if (opacity < 16 || opacity > 244) return;
  const pixel = y * width + x;
  const atEdge = (x > 0 && Math.abs(opacity - alpha[pixel - 1]) >= 8) ||
    (x + 1 < width && Math.abs(opacity - alpha[pixel + 1]) >= 8) ||
    (y > 0 && Math.abs(opacity - alpha[pixel - width]) >= 8) ||
    (y + 1 < height && Math.abs(opacity - alpha[pixel + width]) >= 8);
  if (!atEdge) return;
  const samples = edgeSamples(data, alpha, width, height, x, y, radii);
  if (samples) removeBackgroundSpill(data, pixel * 4, opacity, samples, fine);
}

function outwardOpacity(raw, blurred, amount) {
  if (blurred <= raw) return 0;
  return Math.max(0, (blurred / 255 - 0.35) / 0.65) * 255 * amount;
}

/**
 * Apply an editable matte to a rendered foreground in place. The matte is never
 * changed, so the same mask can be refined or used with another background.
 * The edge is judged by the 8-bit pixels in any case, as on screen. For a 16-bit photo, `fine` holds `read(i, out)`, the exact colour (0..255) of a pixel of the photo,
 * and `alpha` (Uint16Array, one per pixel), the matte before it was rounded. `alpha` becomes the opacity, and
 * `change` receives, in blocks like the opacity, what was added to the colour.
 */
export function applyCutoutMatte(
  imageData,
  rawAlpha,
  { feather = 2, resolutionScale = 1, decontaminate = true } = {},
  fine = null,
) {
  const { data, width, height } = imageData;
  if (!rawAlpha || rawAlpha.length !== width * height) return imageData;
  invalidateSkinMask(imageData);
  const scale = Math.max(1, resolutionScale);
  const opacityScale = decontaminate ? recoverFineDetail(data, rawAlpha, width, height, scale, fine) : null;

  const radius = Math.min(64, Math.round(feather * scale));
  let feathered = false;
  if (radius > 0) {
    const first = rawAlpha[0];
    for (let p = 1; p < rawAlpha.length; p++) {
      if (rawAlpha[p] !== first) {
        feathered = true;
        break;
      }
    }
  }
  const blurred = feathered ? featherAlphaMask(rawAlpha, width, height, radius, fine ? 16 : 8) : rawAlpha;
  const blurUnit = blurred instanceof Uint16Array ? 257 : 1;
  const softness = Math.min(0.48, Math.max(0, feather / 16));
  // Outward softening is coloured with the nearby subject, never the old background.
  const outwardAmount = Math.min(1, feather / 6);
  // Pixels the final loop will sample: outward opacity beats the raw matte there
  // (the inward softening only applies where the blur is below the raw matte).
  const rawWords = matteWords(rawAlpha);
  const blurredWords = matteWords(blurred);
  let subjectColour = null;
  if (feathered && outwardAmount > 0) {
    const sampleRadius = radius + 2;
    const blocks = createSourceBlocks(width, height, sampleRadius);
    let hasOutward = false;
    for (let y = 0, p = 0; y < height; y++) {
      for (let x = 0; x < width; x++, p++) {
        if (rawWords && blurredWords && (p & 3) === 0 && p + 4 <= rawAlpha.length &&
          rawWords[p >> 2] === blurredWords[p >> 2]) {
          // Identical pixels have no outward softening; the next x++/p++ finishes the word.
          const skip = Math.min(3, width - 1 - x);
          x += skip;
          p += skip;
          continue;
        }
        const raw = rawAlpha[p];
        const smooth = blurred[p] / blurUnit;
        if (smooth <= raw || outwardOpacity(raw, smooth, outwardAmount) <= raw) continue;
        hasOutward = true;
        blocks.add(x, y);
      }
    }
    if (hasOutward) {
      subjectColour = localColorSampler(data, rawAlpha, width, height, sampleRadius, 200, Infinity, blocks.finish(), true);
    }
  }
  for (let y = 0, p = 0; y < height; y++) {
    subjectColour?.advance(y);
    for (let x = 0; x < width; x++, p++) {
      if (rawWords && blurredWords && (p & 3) === 0 && x + 4 <= width && rawWords[p >> 2] === blurredWords[p >> 2]) {
        // Four untouched pixels: flat opaque stays, flat transparent clears.
        const word = rawWords[p >> 2];
        if (word === 0xffffffff) {
          x += 3;
          p += 3;
          continue;
        }
        if (word === 0) {
          const i = p * 4;
          data[i + 3] = 0;
          data[i + 7] = 0;
          data[i + 11] = 0;
          data[i + 15] = 0;
          x += 3;
          p += 3;
          continue;
        }
      }
      const raw = rawAlpha[p];
      const smooth = blurred[p] / blurUnit;
      const i = p * 4;
      if (raw === smooth) {
        // Nothing to soften: the opacity is the raw matte.
        if (raw === 0) {
          data[i + 3] = 0;
          continue;
        }
        // Only soft pixels have an opacity multiplier; opaque ones are unchanged.
        if (raw === 255) continue;
      }
      // Inside: soften toward the subject without turning fine strands into a blur.
      let exact = raw;
      if (fine) {
        // Even parts of the matte get the course that they were rounded from.
        exact = fine.alpha[p] / 257;
        if (feathered) exact += (smooth - exact) * (1 - smoothstep(0.6, 1.2, Math.abs(smooth - exact)));
      }
      let opacity = exact - Math.max(0, exact - smooth) * softness;
      const outward = subjectColour ? outwardOpacity(raw, smooth, outwardAmount) : 0;
      if (outward > opacity) {
        const colour = subjectColour.sample(x, y);
        const coverage = colour[3];
        if (coverage >= 1) {
          // Transparent source pixels already contain straight foreground RGB.
          if (data[i + 3] === 255) {
            setColour(data, i, colour[0] / coverage, colour[1] / coverage, colour[2] / coverage, fine);
          }
          opacity = outward;
        }
      }
      const scaleBlock = opacityScale?.[p >>> OPACITY_BLOCK_SHIFT];
      if (scaleBlock) opacity *= scaleBlock[p & OPACITY_BLOCK_MASK];
      if (fine) fine.alpha[p] = opacity * 257 + 0.5;
      data[i + 3] = Math.round((data[i + 3] * opacity) / 255);
    }
  }
  return imageData;
}
