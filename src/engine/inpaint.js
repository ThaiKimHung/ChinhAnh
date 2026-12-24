import { coverOrigin, warpOrigin } from './originMap.js';
import { invalidateSkinMask } from './skinMask.js';

/**
 * Client-side Object Removal (Exemplar Patch Inpainting + Clone Stamp)
 */

function clamp(v, min = 0, max = 255) {
  return v < min ? min : v > max ? max : v;
}

function colorDistance(buf, a, b) {
  return Math.max(Math.abs(buf[a] - buf[b]), Math.abs(buf[a + 1] - buf[b + 1]), Math.abs(buf[a + 2] - buf[b + 2]));
}

function fitColorPlane(samples) {
  if (samples.length < 16) return null;
  let sx = 0, sy = 0, xx = 0, yy = 0, xy = 0;
  const sum = [0, 0, 0];
  const crossX = [0, 0, 0];
  const crossY = [0, 0, 0];
  for (const [x, y, ...rgb] of samples) {
    sx += x;
    sy += y;
    xx += x * x;
    yy += y * y;
    xy += x * y;
    for (let c = 0; c < 3; c++) {
      sum[c] += rgb[c];
      crossX[c] += x * rgb[c];
      crossY[c] += y * rgb[c];
    }
  }
  const n = samples.length;
  xx -= sx * sx / n;
  yy -= sy * sy / n;
  xy -= sx * sy / n;
  const determinant = xx * yy - xy * xy;
  if (determinant <= 0.001 * xx * yy || determinant <= 0) return null;
  return sum.map((total, c) => {
    const vx = crossX[c] - sx * total / n;
    const vy = crossY[c] - sy * total / n;
    const dx = (yy * vx - xy * vy) / determinant;
    const dy = (xx * vy - xy * vx) / determinant;
    return [(total - sx * dx - sy * dy) / n, dx, dy];
  });
}

function planeError([x, y, ...rgb], plane) {
  return Math.max(...plane.map(([base, dx, dy], c) => Math.abs(rgb[c] - (base + dx * x + dy * y))));
}

function predictSmoothBackground(buf, known, width, height, order, bounds) {
  const [minX, minY, maxX, maxY] = bounds;
  const left = Math.max(0, minX - 12), top = Math.max(0, minY - 12);
  const right = Math.min(width - 1, maxX + 12), bottom = Math.min(height - 1, maxY + 12);
  const step = Math.max(1, Math.floor(Math.sqrt((right - left + 1) * (bottom - top + 1) / 1800)));
  const samples = [];
  for (let y = top; y <= bottom; y += step) {
    for (let x = left; x <= right; x += step) {
      const p = y * width + x;
      if (known[p]) samples.push([x, y, buf[p * 3], buf[p * 3 + 1], buf[p * 3 + 2]]);
    }
  }
  const initial = fitColorPlane(samples);
  if (!initial) return false;
  const ranked = samples.map((sample) => ({ sample, error: planeError(sample, initial) }));
  ranked.sort((a, b) => a.error - b.error);
  const core = Math.ceil(samples.length * 0.82);
  const plane = fitColorPlane(ranked.slice(0, core).map(({ sample }) => sample));
  if (!plane) return false;
  let support = 0;
  let errorSum = 0;
  for (const sample of samples) {
    const error = planeError(sample, plane);
    if (error <= 7) {
      support++;
      errorSum += error;
    }
  }
  if (support < samples.length * 0.82 || errorSum > support * 3) return false;

  // A narrow contour can be a minority of the samples yet cross the hole.
  // Do not erase it merely because the surrounding wall fits a plane.
  const crosses = (x1, y1, x2, y2) => {
    if (x1 < 0 || y1 < 0 || x2 >= width || y2 >= height) return false;
    const a = y1 * width + x1, b = y2 * width + x2;
    if (!known[a] || !known[b] || colorDistance(buf, a * 3, b * 3) > 10) return false;
    const sample = (x, y, p) => [x, y, buf[p * 3], buf[p * 3 + 1], buf[p * 3 + 2]];
    return planeError(sample(x1, y1, a), plane) > 7 && planeError(sample(x2, y2, b), plane) > 7;
  };
  for (let y = minY; y <= maxY; y++) {
    if (crosses(minX - 1, y, maxX + 1, y)) return false;
  }
  for (let x = minX; x <= maxX; x++) {
    if (crosses(x, minY - 1, x, maxY + 1)) return false;
  }

  for (const p of order) {
    const x = p % width, y = (p - x) / width;
    for (let c = 0; c < 3; c++) {
      const [base, dx, dy] = plane[c];
      buf[p * 3 + c] = clamp(base + dx * x + dy * y);
    }
  }
  return true;
}

function matchesTranslation(buf, known, width, height, dx, dy, step) {
  const sampleLimit = Math.ceil(known.length / step);
  let pairs = 0;
  let outliers = 0;
  let totalError = 0;
  for (let p = 0; p < known.length; p += step) {
    if (!known[p]) continue;
    const x = p % width, y = (p - x) / width;
    const sx = x + dx, sy = y + dy;
    if (sx < 0 || sx >= width || sy < 0 || sy >= height) continue;
    const source = sy * width + sx;
    if (!known[source]) continue;
    const error = colorDistance(buf, p * 3, source * 3);
    pairs++;
    totalError += error;
    if (error > 5) outliers++;
    if (outliers > sampleLimit * 0.003 || totalError > sampleLimit) return false;
  }
  return pairs >= 32 && outliers <= pairs * 0.003 && totalError <= pairs;
}

function copyRepeatedTexture(buf, known, width, height, order, srcMap) {
  if (order.length > 120000 || width < 3 || height < 3) return false;
  const translations = [[1, 1], [1, -1], [2, 1], [2, -1], [1, 2], [1, -2]];
  for (let spacing = 1; spacing <= 64; spacing++) {
    if (spacing <= width / 2) translations.push([spacing, 0]);
    if (spacing <= height / 2) translations.push([0, spacing]);
    if (spacing > 1 && spacing <= Math.min(width, height) / 2) {
      translations.push([spacing, spacing], [spacing, -spacing]);
    }
  }
  const stride = Math.max(1, Math.floor(known.length / 1600)) | 1;
  const confirmStride = Math.max(1, Math.floor(known.length / 30000));
  const maxSteps = Math.min(160, Math.floor(1000000 / order.length));
  const sources = new Int32Array(order.length);
  for (const [dx, dy] of translations) {
    if (!matchesTranslation(buf, known, width, height, dx, dy, stride)
      || !matchesTranslation(buf, known, width, height, dx, dy, confirmStride)) continue;
    let covered = 0;
    for (let i = 0; i < order.length; i++) {
      const p = order[i];
      const x = p % width, y = (p - x) / width;
      let source = -1;
      for (let step = 1; step <= maxSteps; step++) {
        const ax = x + dx * step, ay = y + dy * step;
        const bx = x - dx * step, by = y - dy * step;
        const a = ax >= 0 && ax < width && ay >= 0 && ay < height;
        const b = bx >= 0 && bx < width && by >= 0 && by < height;
        if (!a && !b) break;
        if (a && known[ay * width + ax]) {
          source = ay * width + ax;
          break;
        }
        if (b && known[by * width + bx]) {
          source = by * width + bx;
          break;
        }
      }
      if (source < 0) break;
      sources[i] = source;
      covered++;
    }
    if (covered !== order.length) continue;
    for (let i = 0; i < order.length; i++) {
      const target = order[i] * 3, source = sources[i] * 3;
      buf[target] = buf[source];
      buf[target + 1] = buf[source + 1];
      buf[target + 2] = buf[source + 2];
      srcMap[order[i]] = sources[i];
    }
    return true;
  }
  return false;
}

function writeInpaintedPixels(writePixel, buf, order, width, regionWidth, left, top) {
  for (const p of order) {
    const x = p % regionWidth, y = (p - x) / regionWidth;
    const to = ((top + y) * width + left + x) * 4;
    const from = p * 3;
    writePixel(to, buf[from], buf[from + 1], buf[from + 2]);
  }
}

function scanMaskBounds({ width, data }, mask, left, top, right, bottom) {
  let minX = right + 1, minY = bottom + 1, maxX = -1, maxY = -1;
  let maskCount = 0;
  let visibleCount = 0;
  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) {
      const p = y * width + x;
      if (!data[p * 4 + 3]) continue;
      visibleCount++;
      if (mask[p] > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        maskCount++;
      }
    }
  }
  return { minX, minY, maxX, maxY, maskCount, visibleCount };
}

const MAX_CONTEXT_PADDING = 96;

function paddedMaskBounds({ minX, minY, maxX, maxY }, width, height) {
  const pad = Math.min(MAX_CONTEXT_PADDING, Math.max(48, Math.round(Math.max(maxX - minX, maxY - minY) * 0.45)));
  const rx0 = Math.max(0, minX - pad);
  const ry0 = Math.max(0, minY - pad);
  return {
    rx0,
    ry0,
    rw: Math.min(width - 1, maxX + pad) - rx0 + 1,
    rh: Math.min(height - 1, maxY + pad) - ry0 + 1,
  };
}

function widestMaskGap(occupied) {
  const midpoint = (occupied.length - 1) / 2;
  let previous = 0;
  let split = 0;
  let size = 0;
  for (let i = 1; i < occupied.length; i++) {
    if (!occupied[i]) continue;
    const gap = i - previous - 1;
    const candidate = previous + Math.ceil(gap / 2);
    if (gap > size || (gap > 0 && gap === size && Math.abs(candidate - midpoint) < Math.abs(split - midpoint))) {
      size = gap;
      split = candidate;
    }
    previous = i;
  }
  return { split, size };
}

/** Split a selection at an empty band, keeping each fill local. */
function splitMaskBounds(imageData, mask, { minX, minY, maxX, maxY }, minimumGap) {
  const { width, data } = imageData;
  const columns = new Uint8Array(maxX - minX + 1);
  const rows = new Uint8Array(maxY - minY + 1);
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const p = y * width + x;
      if (!mask[p] || !data[p * 4 + 3]) continue;
      columns[x - minX] = 1;
      rows[y - minY] = 1;
    }
  }
  const horizontal = widestMaskGap(columns);
  const vertical = widestMaskGap(rows);
  if (Math.max(horizontal.size, vertical.size) < minimumGap) return null;
  if (horizontal.size >= vertical.size) {
    const x = minX + horizontal.split;
    return [
      scanMaskBounds(imageData, mask, minX, minY, x, maxY),
      scanMaskBounds(imageData, mask, x + 1, minY, maxX, maxY),
    ];
  }
  const y = minY + vertical.split;
  return [
    scanMaskBounds(imageData, mask, minX, minY, maxX, y),
    scanMaskBounds(imageData, mask, minX, y + 1, maxX, maxY),
  ];
}

/**
 * Extend smooth surfaces and repeating textures from visible pixels, then
 * use local exemplar patches for other backgrounds. `sources` (Int32Array, one per pixel, -1)
 * receives the pixel that each filled one was copied from, where there is one.
 */
export function inpaintMaskedRegion(imageData, mask, sources = null) {
  const { width, height, data } = imageData;
  if (mask.length !== width * height) return false;
  const bounds = scanMaskBounds(imageData, mask, 0, 0, width - 1, height - 1);
  if (bounds.maskCount === 0 || bounds.maskCount === bounds.visibleCount) return false;

  const pending = [bounds];
  const regions = [];
  while (pending.length) {
    const target = pending.pop();
    const frame = paddedMaskBounds(target, width, height);
    const oversized = frame.rw * frame.rh > 4_000_000;
    const spanX = target.maxX - target.minX + 1;
    const spanY = target.maxY - target.minY + 1;
    const distant = Math.max(spanX, spanY) > MAX_CONTEXT_PADDING * 2 && target.maskCount * 8 < spanX * spanY;
    const split = oversized || distant
      ? splitMaskBounds(imageData, mask, target, oversized ? 1 : MAX_CONTEXT_PADDING * 2)
      : null;
    if (split) {
      // Process in image order for predictable results.
      pending.push(split[1], split[0]);
    } else if (oversized) {
      return false;
    } else {
      regions.push({ target, frame });
    }
  }

  const writePixel = (offset, r, g, b) => {
    data[offset] = r;
    data[offset + 1] = g;
    data[offset + 2] = b;
  };
  if (regions.length === 1) {
    const { target, frame } = regions[0];
    const changed = inpaintRegion(imageData, mask, target, frame, writePixel, sources);
    if (changed) invalidateSkinMask(imageData);
    return changed;
  }

  // Stage the changed pixels only, so a failed region leaves the entire input intact.
  const offsets = new Uint32Array(bounds.maskCount);
  const rgb = new Uint8ClampedArray(bounds.maskCount * 3);
  let count = 0;
  const stagePixel = (offset, r, g, b) => {
    offsets[count] = offset;
    rgb[count * 3] = r;
    rgb[count * 3 + 1] = g;
    rgb[count * 3 + 2] = b;
    count++;
  };
  for (const { target, frame } of regions) {
    if (!inpaintRegion(imageData, mask, target, frame, stagePixel, sources)) return false;
  }
  for (let i = 0; i < count; i++) writePixel(offsets[i], rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]);
  invalidateSkinMask(imageData);
  return true;
}

function inpaintRegion({ data, width }, mask, { minX, minY, maxX, maxY, maskCount }, { rx0, ry0, rw, rh }, writePixel, sources) {
  const origKnown = new Uint8Array(rw * rh);
  const filled = new Uint8Array(rw * rh);
  const dist = new Int32Array(rw * rh);
  dist.fill(-1);

  const buf = new Float32Array(rw * rh * 3);
  const queue = new Int32Array(rw * rh);
  let qHead = 0, qTail = 0;

  for (let y = 0; y < rh; y++) {
    const gy = ry0 + y;
    for (let x = 0; x < rw; x++) {
      const gx = rx0 + x;
      const li = y * rw + x;
      const gi = gy * width + gx;
      const isMasked = mask[gi] > 0;
      // Another region can be inside the padding. Its pixels are not available as sources.
      if (!data[gi * 4 + 3] || (isMasked && (gx < minX || gx > maxX || gy < minY || gy > maxY))) {
        dist[li] = -2;
        continue;
      }
      if (!isMasked) {
        origKnown[li] = 1;
        filled[li] = 1;
        dist[li] = 0;
        queue[qTail++] = li;
      }
      buf[li * 3] = data[gi * 4];
      buf[li * 3 + 1] = data[gi * 4 + 1];
      buf[li * 3 + 2] = data[gi * 4 + 2];
    }
  }
  if (qTail === 0) return false;

  // 2. BFS onion-peel distance from unmasked boundary
  const layerOrder = [];
  const dx4 = [1, -1, 0, 0];
  const dy4 = [0, 0, 1, -1];
  while (qHead < qTail) {
    const li = queue[qHead++];
    const x = li % rw;
    const y = (li - x) / rw;
    const d = dist[li];
    for (let k = 0; k < 4; k++) {
      const nx = x + dx4[k];
      const ny = y + dy4[k];
      if (nx < 0 || nx >= rw || ny < 0 || ny >= rh) continue;
      const nli = ny * rw + nx;
      if (dist[nli] === -1) {
        dist[nli] = d + 1;
        queue[qTail++] = nli;
        layerOrder.push(nli);
      }
    }
  }
  if (layerOrder.length !== maskCount) return false;

  const srcMap = new Int32Array(rw * rh).fill(-1);
  const matchedBackground = predictSmoothBackground(buf, origKnown, rw, rh, layerOrder, [minX - rx0, minY - ry0, maxX - rx0, maxY - ry0])
    || copyRepeatedTexture(buf, origKnown, rw, rh, layerOrder, srcMap);
  if (!matchedBackground) {
    // Continue contours before filling flatter regions, then blend the joins.
    const scale = Math.min(MAX_SCALE, Math.ceil(Math.sqrt(maskCount / SMALL_FILL)));
    if (scale > 1) fillFromSmallCopy(buf, origKnown, dist, rw, rh, layerOrder, scale, srcMap);
    else {
      exemplarFill(buf, origKnown, filled, dist, rw, rh, maskCount, srcMap);
      poissonBlend(buf, srcMap, dist, layerOrder, rw, rh);
    }
    smoothRim(buf, dist, layerOrder, rw, rh);
  }

  writeInpaintedPixels(writePixel, buf, layerOrder, width, rw, rx0, ry0);
  if (sources) {
    const globalOf = (p) => (ry0 + Math.floor(p / rw)) * width + rx0 + p % rw;
    for (const p of layerOrder) if (srcMap[p] >= 0) sources[globalOf(p)] = globalOf(srcMap[p]);
  }
  return true;
}

const PATCH_R = 4; // 9×9 patches
const SMALL_FILL = 120_000; // pixels; larger fills are worked out on a smaller copy
const MAX_SCALE = 5;

/**
 * Fills a large area: finds which parts to copy on a copy `scale` times
 * smaller, where that is far faster, then copies those parts at full detail.
 */
function fillFromSmallCopy(buf, origKnown, dist, rw, rh, order, scale, sources) {
  const w = Math.max(1, Math.floor(rw / scale)), h = Math.max(1, Math.floor(rh / scale));
  const size = w * h;
  const cellOf = (x, y) => Math.min(h - 1, Math.floor(y / scale)) * w + Math.min(w - 1, Math.floor(x / scale));

  // A cell is known if all its pixels are, and unknown if any has to be filled.
  const small = new Float32Array(size * 3);
  const count = new Uint16Array(size);
  const smallDist = new Int32Array(size);
  for (let y = 0; y < rh; y++) {
    for (let x = 0; x < rw; x++) {
      const p = y * rw + x, cell = cellOf(x, y);
      if (dist[p] > 0) smallDist[cell] = 1;
      else if (dist[p] < 0 && !smallDist[cell]) smallDist[cell] = -2;
      if (!origKnown[p]) continue;
      for (let c = 0; c < 3; c++) small[cell * 3 + c] += buf[p * 3 + c];
      count[cell]++;
    }
  }
  const known = new Uint8Array(size);
  const filled = new Uint8Array(size);
  const smallOrder = [];
  for (let cell = 0; cell < size; cell++) {
    for (let c = 0; c < 3; c++) small[cell * 3 + c] /= count[cell] || 1;
    if (smallDist[cell] === 0) known[cell] = filled[cell] = 1;
    else if (smallDist[cell] > 0) smallOrder.push(cell);
  }

  const srcMap = new Int32Array(size).fill(-1);
  exemplarFill(small, known, filled, smallDist, w, h, smallOrder.length, srcMap);
  const copied = small.slice();
  poissonBlend(small, srcMap, smallDist, smallOrder, w, h);

  // Each pixel is what the cells around it copy at that spot, weighted by how near
  // they are (cells of one patch agree, so only seams are softened), in the blended tone.
  const sum = [0, 0, 0];
  for (const p of order) {
    const x = p % rw, y = (p - x) / rw;
    const u = (x + 0.5) / scale - 0.5, v = (y + 0.5) / scale - 0.5;
    const x0 = Math.floor(u), y0 = Math.floor(v);
    let total = 0, most = 0;
    sum.fill(0);
    for (let k = 0; k < 4; k++) {
      const cx = Math.min(w - 1, Math.max(0, x0 + (k & 1))), cy = Math.min(h - 1, Math.max(0, y0 + (k >> 1)));
      const cell = cy * w + cx;
      if (smallDist[cell] <= 0) continue;
      const weight = Math.max(0.01, 1 - Math.abs(u - x0 - (k & 1))) * Math.max(0.01, 1 - Math.abs(v - y0 - (k >> 1)));
      const source = srcMap[cell];
      const sx = x + ((source % w) - cx) * scale, sy = y + (Math.floor(source / w) - cy) * scale;
      const from = sy * rw + sx;
      const usable = source >= 0 && sx >= 0 && sx < rw && sy >= 0 && sy < rh && origKnown[from];
      const i = cell * 3;
      for (let c = 0; c < 3; c++) sum[c] += weight * (usable ? buf[from * 3 + c] + small[i + c] - copied[i + c] : small[i + c]);
      if (weight > most) {
        most = weight;
        sources[p] = usable ? from : -1;
      }
      total += weight;
    }
    for (let c = 0; c < 3; c++) buf[p * 3 + c] = clamp(sum[c] / total);
  }
}

function luminance(buf, p) {
  return 0.299 * buf[p * 3] + 0.587 * buf[p * 3 + 1] + 0.114 * buf[p * 3 + 2];
}

/** Isophote strength along the fill front: |∇I⊥ · n| / 255 (Criminisi data term). */
function dataTerm(buf, filled, rw, rh, x, y) {
  // Image gradient from filled neighbours (central differences where possible).
  let gx = 0, gy = 0, best = -1;
  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      const cx = x + ox, cy = y + oy;
      if (cx < 1 || cy < 1 || cx >= rw - 1 || cy >= rh - 1) continue;
      const c = cy * rw + cx;
      if (!filled[c - 1] || !filled[c + 1] || !filled[c - rw] || !filled[c + rw]) continue;
      const dx = (luminance(buf, c + 1) - luminance(buf, c - 1)) * 0.5;
      const dy = (luminance(buf, c + rw) - luminance(buf, c - rw)) * 0.5;
      const m = dx * dx + dy * dy;
      if (m > best) {
        best = m;
        gx = dx;
        gy = dy;
      }
    }
  }
  if (best <= 0) return 0;
  // Front normal from the filled-indicator gradient.
  const f = (cx, cy) => (cx < 0 || cy < 0 || cx >= rw || cy >= rh ? 1 : filled[cy * rw + cx]);
  let nx = f(x + 1, y) - f(x - 1, y);
  let ny = f(x, y + 1) - f(x, y - 1);
  const nl = Math.hypot(nx, ny);
  if (nl === 0) return 0;
  nx /= nl;
  ny /= nl;
  // Isophote is the gradient rotated by 90°.
  return Math.abs(-gy * nx + gx * ny) / 255;
}

function exemplarFill(buf, origKnown, filled, dist, rw, rh, maskCount, srcMap) {
  const P = PATCH_R;
  const conf = new Float32Array(rw * rh);
  for (let i = 0; i < conf.length; i++) conf[i] = origKnown[i] ? 1 : 0;

  // Valid source centres: the whole patch is original, visible pixels.
  const validSrc = new Uint8Array(rw * rh);
  let validCount = 0;
  const rowRun = new Int32Array(rw * rh);
  for (let y = 0; y < rh; y++) {
    let run = 0;
    for (let x = 0; x < rw; x++) {
      run = origKnown[y * rw + x] ? run + 1 : 0;
      rowRun[y * rw + x] = run;
    }
  }
  for (let y = P; y < rh - P; y++) {
    for (let x = P; x < rw - P; x++) {
      let ok = true;
      for (let oy = -P; oy <= P && ok; oy++) ok = rowRun[(y + oy) * rw + x + P] >= 2 * P + 1;
      if (ok) {
        validSrc[y * rw + x] = 1;
        validCount++;
      }
    }
  }
  const unknown = (i) => dist[i] > 0 && !filled[i];
  if (validCount === 0) {
    fillByDiffusion(buf, filled, dist, rw, rh);
    return;
  }

  const priority = new Float32Array(rw * rh);
  const isFront = new Uint8Array(rw * rh);
  let front = [];
  const computePriority = (i) => {
    const x = i % rw, y = (i - x) / rw;
    let c = 0, n = 0;
    for (let oy = -P; oy <= P; oy++) {
      const yy = y + oy;
      if (yy < 0 || yy >= rh) continue;
      for (let ox = -P; ox <= P; ox++) {
        const xx = x + ox;
        if (xx < 0 || xx >= rw) continue;
        const j = yy * rw + xx;
        if (dist[j] < 0) continue;
        n++;
        if (filled[j]) c += conf[j];
      }
    }
    const C = n ? c / n : 0;
    conf[i] = C;
    priority[i] = C * (dataTerm(buf, filled, rw, rh, x, y) + 0.001);
  };
  const updateFront = (i) => {
    if (!unknown(i)) {
      isFront[i] = 0;
      return;
    }
    const x = i % rw, y = (i - x) / rw;
    const edge = (x > 0 && filled[i - 1]) || (x < rw - 1 && filled[i + 1])
      || (y > 0 && filled[i - rw]) || (y < rh - 1 && filled[i + rw]);
    if (edge) {
      if (!isFront[i]) front.push(i);
      isFront[i] = 1;
      computePriority(i);
    } else {
      isFront[i] = 0;
    }
  };
  for (let i = 0; i < rw * rh; i++) if (unknown(i)) updateFront(i);

  // Search locally first (nearby texture matches best), widening if needed.
  const baseWindow = Math.max(24, Math.min(72, Math.round(Math.sqrt(maskCount) * 0.9)));
  // The known pixels of the patch being matched: where, how much they count, their colour.
  const side = 2 * P + 1;
  const offsets = new Int32Array(side * side);
  const weights = new Float32Array(side * side);
  const known = new Float32Array(side * side * 3);
  let lastTried = -1;
  let remaining = 0;
  for (let i = 0; i < rw * rh; i++) if (unknown(i)) remaining++;
  let iterations = 0;

  while (remaining > 0 && iterations++ < 200000) {
    // Pick the highest-priority front pixel (compacting stale entries).
    let best = -1, bestP = -1, w = 0;
    for (let k = 0; k < front.length; k++) {
      const i = front[k];
      if (!isFront[i]) continue;
      front[w++] = i;
      if (priority[i] > bestP) {
        bestP = priority[i];
        best = i;
      }
    }
    front.length = w;
    if (best < 0) {
      for (let i = 0; i < rw * rh; i++) if (unknown(i)) updateFront(i);
      if (!front.length) break;
      continue;
    }
    const px = best % rw, py = (best - px) / rw;

    // Known pixels of the target patch drive the match.
    let n = 0;
    for (let oy = -P; oy <= P; oy++) {
      const ty = py + oy;
      if (ty < 0 || ty >= rh) continue;
      for (let ox = -P; ox <= P; ox++) {
        const tx = px + ox;
        if (tx < 0 || tx >= rw) continue;
        const t = ty * rw + tx;
        if (!filled[t] || dist[t] < 0) continue;
        offsets[n] = (oy * rw + ox) * 3;
        weights[n] = origKnown[t] ? 1.6 : 1;
        known[n * 3] = buf[t * 3];
        known[n * 3 + 1] = buf[t * 3 + 1];
        known[n * 3 + 2] = buf[t * 3 + 2];
        n++;
      }
    }
    // Mild preference for nearby sources keeps texture scale and lighting local.
    const perDistance = 0.08 * n;

    let bx = -1, by = -1, bestErr = Infinity;
    const consider = (cx, cy) => {
      if (!validSrc[cy * rw + cx]) return;
      let err = ((cx - px) * (cx - px) + (cy - py) * (cy - py)) * perDistance;
      const centre = (cy * rw + cx) * 3;
      for (let k = 0, j = 0; k < n; k++, j += 3) {
        if (err >= bestErr) return;
        const s = centre + offsets[k];
        const dr = buf[s] - known[j], dg = buf[s + 1] - known[j + 1], db = buf[s + 2] - known[j + 2];
        err += weights[k] * (dr * dr + dg * dg + db * db);
      }
      if (err < bestErr) {
        bestErr = err;
        bx = cx;
        by = cy;
      }
    };
    // Continuing a patch next to this one is often the best match, and knowing a
    // good one early rules out most of the others.
    for (let k = 0; k < n; k++) {
      const t = best + offsets[k] / 3;
      const source = srcMap[t];
      if (source < 0 || source === t) continue;
      const centre = source - offsets[k] / 3;
      const cx = centre % rw, cy = (centre - cx) / rw;
      if (centre === lastTried || cx < P || cy < P || cx >= rw - P || cy >= rh - P) continue;
      lastTried = centre;
      if (Math.abs(cx - px) <= baseWindow && Math.abs(cy - py) <= baseWindow) consider(cx, cy);
    }
    lastTried = -1;
    for (let win = baseWindow; ; win *= 2) {
      const x0 = Math.max(P, px - win), x1 = Math.min(rw - P - 1, px + win);
      const y0 = Math.max(P, py - win), y1 = Math.min(rh - P - 1, py + win);
      // Nearest rows first: the distance penalty then soon excludes all the rest.
      for (let dy = 0; dy <= win; dy++) {
        if (dy * dy * perDistance >= bestErr) break;
        for (let side = dy ? -1 : 1; side <= 1; side += 2) {
          const cy = py + dy * side;
          if (cy < y0 || cy > y1) continue;
          const reach = Math.sqrt(bestErr / perDistance - dy * dy);
          const from = Math.max(x0, Math.ceil(px - reach)), to = Math.min(x1, Math.floor(px + reach));
          for (let cx = from; cx <= to; cx++) consider(cx, cy);
        }
      }
      if (bx >= 0 || win > Math.max(rw, rh)) break;
    }
    if (bx < 0) {
      fillByDiffusion(buf, filled, dist, rw, rh);
      return;
    }

    // Copy the source patch into the unknown pixels of the target patch.
    const c = conf[best];
    for (let oy = -P; oy <= P; oy++) {
      const ty = py + oy;
      if (ty < 0 || ty >= rh) continue;
      for (let ox = -P; ox <= P; ox++) {
        const tx = px + ox;
        if (tx < 0 || tx >= rw) continue;
        const t = ty * rw + tx;
        if (!unknown(t)) continue;
        const sPix = (by + oy) * rw + bx + ox;
        const sIdx = sPix * 3;
        srcMap[t] = sPix;
        buf[t * 3] = buf[sIdx];
        buf[t * 3 + 1] = buf[sIdx + 1];
        buf[t * 3 + 2] = buf[sIdx + 2];
        filled[t] = 1;
        conf[t] = c;
        isFront[t] = 0;
        remaining--;
      }
    }
    // Refresh front membership and priorities around the patch.
    const R = 2 * P + 1;
    for (let yy = Math.max(0, py - R); yy <= Math.min(rh - 1, py + R); yy++) {
      for (let xx = Math.max(0, px - R); xx <= Math.min(rw - 1, px + R); xx++) {
        const i = yy * rw + xx;
        if (unknown(i)) updateFront(i);
      }
    }
  }
  if (remaining > 0) fillByDiffusion(buf, filled, dist, rw, rh);
}

/**
 * Gradient-domain clean-up: keeps the texture (gradients) of each copied patch
 * but removes brightness steps where neighbouring patches came from different
 * places, and where the fill meets the surrounding pixels.
 */
function poissonBlend(buf, srcMap, dist, unsorted, rw, rh) {
  const n = unsorted.length;
  if (!n) return;
  const order = Int32Array.from(unsorted).sort(); // neighbours stay close in memory
  const indexOf = new Int32Array(rw * rh).fill(-1);
  for (let k = 0; k < n; k++) indexOf[order[k]] = k;
  const DIRS = [1, -1, rw, -rw];
  const before = new Float32Array(n * 3);
  for (let k = 0; k < n; k++) for (let c = 0; c < 3; c++) before[k * 3 + c] = buf[order[k] * 3 + c];

  // Each pixel should be the mean of: neighbouring filled pixels (`links`, the dummy
  // one after the last is always 0) and constants (`fixed`: known pixels, gradients).
  const links = new Int32Array(n * 4).fill(n * 3);
  const fixed = new Float32Array(n * 3);
  const share = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const p = order[k];
    const x = p % rw;
    const s = srcMap[p];
    let count = 0;
    for (let d = 0; d < 4; d++) {
      const q = p + DIRS[d];
      if ((d === 0 && x === rw - 1) || (d === 1 && x === 0) || q < 0 || q >= rw * rh || dist[q] < 0) continue;
      // Across a patch seam (or onto the surrounding pixels), only even out small
      // tone steps; a large jump there is a contour and must stay sharp.
      const inPatch = s >= 0 && srcMap[q] === s + DIRS[d];
      // Similar colours meeting at a seam should join without a step (zero gradient).
      if (!inPatch && colorDistance(buf, p * 3, q * 3) > 24) continue;
      count++;
      if (indexOf[q] >= 0) links[k * 4 + d] = indexOf[q] * 3;
      else for (let c = 0; c < 3; c++) fixed[k * 3 + c] += buf[q * 3 + c];
      // Inside a patch, keep the source's own gradient (its texture).
      if (inPatch) for (let c = 0; c < 3; c++) fixed[k * 3 + c] += buf[s * 3 + c] - buf[(s + DIRS[d]) * 3 + c];
    }
    share[k] = count ? 1 / count : 0;
  }
  const u = new Float32Array(n * 3 + 3);
  u.set(before);
  const iterations = Math.min(600, 60 + Math.round(Math.sqrt(n) * 2));
  const omega = 1.85;
  for (let it = 0; it < iterations; it++) {
    for (let k = 0, i = 0, l = 0; k < n; k++, i += 3, l += 4) {
      const part = share[k];
      if (!part) continue;
      const a = links[l], b = links[l + 1], c = links[l + 2], d = links[l + 3];
      u[i] += omega * ((u[a] + u[b] + u[c] + u[d] + fixed[i]) * part - u[i]);
      u[i + 1] += omega * ((u[a + 1] + u[b + 1] + u[c + 1] + u[d + 1] + fixed[i + 1]) * part - u[i + 1]);
      u[i + 2] += omega * ((u[a + 2] + u[b + 2] + u[c + 2] + u[d + 2] + fixed[i + 2]) * part - u[i + 2]);
    }
  }
  for (let k = 0; k < n; k++) for (let c = 0; c < 3; c++) buf[order[k] * 3 + c] = u[k * 3 + c];
  // Keep only the low-frequency part of the correction: it evens out tone
  // steps between patches without smearing structure the patches got right.
  const corr = new Float32Array(rw * rh * 3);
  const inside = new Uint8Array(rw * rh);
  for (let k = 0; k < n; k++) {
    const p = order[k];
    inside[p] = 1;
    for (let c = 0; c < 3; c++) corr[p * 3 + c] = buf[p * 3 + c] - before[k * 3 + c];
  }
  const smooth = blurMasked(corr, inside, rw, rh, 6);
  for (let k = 0; k < n; k++) {
    const p = order[k];
    for (let c = 0; c < 3; c++) buf[p * 3 + c] = clamp(before[k * 3 + c] + smooth[p * 3 + c]);
  }
}

/** Box blur of a 3-channel field over `inside` pixels only (normalised by coverage). */
function blurMasked(field, inside, rw, rh, radius) {
  const tmp = new Float32Array(field.length);
  const tmpW = new Float32Array(rw * rh);
  const out = new Float32Array(field.length);
  for (let y = 0; y < rh; y++) {
    for (let x = 0; x < rw; x++) {
      let r = 0, g = 0, b = 0, w = 0;
      for (let k = Math.max(0, x - radius); k <= Math.min(rw - 1, x + radius); k++) {
        const j = y * rw + k;
        if (!inside[j]) continue;
        r += field[j * 3];
        g += field[j * 3 + 1];
        b += field[j * 3 + 2];
        w++;
      }
      const i = y * rw + x;
      tmp[i * 3] = r;
      tmp[i * 3 + 1] = g;
      tmp[i * 3 + 2] = b;
      tmpW[i] = w;
    }
  }
  for (let y = 0; y < rh; y++) {
    for (let x = 0; x < rw; x++) {
      const i = y * rw + x;
      if (!inside[i]) continue;
      let r = 0, g = 0, b = 0, w = 0;
      for (let k = Math.max(0, y - radius); k <= Math.min(rh - 1, y + radius); k++) {
        const j = k * rw + x;
        r += tmp[j * 3];
        g += tmp[j * 3 + 1];
        b += tmp[j * 3 + 2];
        w += tmpW[j];
      }
      if (w) {
        out[i * 3] = r / w;
        out[i * 3 + 1] = g / w;
        out[i * 3 + 2] = b / w;
      }
    }
  }
  return out;
}

/** Fallback: outer-to-inner averaging for pixels no patch could reach. */
function fillByDiffusion(buf, filled, dist, rw, rh) {
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < rw * rh; i++) {
      if (dist[i] <= 0 || filled[i]) continue;
      const x = i % rw, y = (i - x) / rw;
      let r = 0, g = 0, b = 0, n = 0;
      for (const [ox, oy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + ox, ny = y + oy;
        if (nx < 0 || ny < 0 || nx >= rw || ny >= rh) continue;
        const j = ny * rw + nx;
        if (!filled[j] || dist[j] < 0) continue;
        r += buf[j * 3];
        g += buf[j * 3 + 1];
        b += buf[j * 3 + 2];
        n++;
      }
      if (n) {
        buf[i * 3] = r / n;
        buf[i * 3 + 1] = g / n;
        buf[i * 3 + 2] = b / n;
        filled[i] = 1;
        changed = true;
      }
    }
  }
}

function smoothRim(buf, dist, layerOrder, rw, rh) {
  let rimLength = 0;
  while (rimLength < layerOrder.length && dist[layerOrder[rimLength]] <= 2) rimLength++;
  const rim = new Float32Array(rimLength * 3);
  for (let idx = 0; idx < rimLength; idx++) {
    const li = layerOrder[idx];
    const x = li % rw;
    const y = (li - x) / rw;
    let sr = 0, sg = 0, sb = 0, cnt = 0;
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        const nx = x + ox;
        const ny = y + oy;
        if (nx < 0 || nx >= rw || ny < 0 || ny >= rh) continue;
        const nIdx = (ny * rw + nx) * 3;
        if (dist[ny * rw + nx] < 0 || colorDistance(buf, li * 3, nIdx) > 28) continue;
        sr += buf[nIdx];
        sg += buf[nIdx + 1];
        sb += buf[nIdx + 2];
        cnt++;
      }
    }
    rim[idx * 3] = buf[li * 3] * 0.55 + (sr / cnt) * 0.45;
    rim[idx * 3 + 1] = buf[li * 3 + 1] * 0.55 + (sg / cnt) * 0.45;
    rim[idx * 3 + 2] = buf[li * 3 + 2] * 0.55 + (sb / cnt) * 0.45;
  }
  for (let idx = 0; idx < rimLength; idx++) {
    const li = layerOrder[idx];
    buf[li * 3] = rim[idx * 3];
    buf[li * 3 + 1] = rim[idx * 3 + 1];
    buf[li * 3 + 2] = rim[idx * 3 + 2];
  }
}

/** Per-channel median of visible pixels on a ring (radius r0..r1) around (cx, cy). */
function ringMedian(data, width, height, cx, cy, r0, r1, matte = null) {
  const samples = [[], [], []];
  const count = Math.min(96, Math.max(24, Math.round(2 * Math.PI * r1 / 2)));
  for (const radius of [r0, (r0 + r1) / 2, r1]) {
    for (let k = 0; k < count; k++) {
      const a = (k * 2 * Math.PI) / count;
      const x = Math.round(cx + Math.cos(a) * radius);
      const y = Math.round(cy + Math.sin(a) * radius);
      if (x < 0 || y < 0 || x >= width || y >= height) continue;
      const i = (y * width + x) * 4;
      if (data[i + 3] * (matte ? matte[i / 4] / 255 : 1) < 128) continue;
      for (let c = 0; c < 3; c++) samples[c].push(data[i + c]);
    }
  }
  if (samples[0].length < 8) return null;
  return samples.map((values) => {
    values.sort((a, b) => a - b);
    return values[values.length >> 1];
  });
}

/**
 * Where a clone stroke that began at `start` with the sample `source` reads for a dab at (x, y): `dx`, `dy` for its
 * middle, and `turn` for the pixels around it when the copy is mirrored, turned by `angle` degrees or drawn at `scale` percent.
 */
export function cloneOffset(source, start, x, y, { angle = 0, scale = 100, flip = false } = {}) {
  if (!angle && scale === 100 && !flip) return { dx: source.x - start.x, dy: source.y - start.y, turn: null };
  const turn = { c: Math.cos(angle * Math.PI / 180) * 100 / scale, s: Math.sin(angle * Math.PI / 180) * 100 / scale, f: flip ? -1 : 1 };
  const [mx, my] = [x - start.x, y - start.y];
  return { dx: source.x + turn.f * (turn.c * mx + turn.s * my) - x, dy: source.y - turn.s * mx + turn.c * my - y, turn };
}

/** The pixels, matte and origins that a turned copy puts into the box of a dab, read before anything is painted. */
function turnedSample({ width, height, data }, { minX, minY, roiW, roiH }, at, matte, originMap) {
  const sample = { data: new Uint8ClampedArray(roiW * roiH * 4), matte: matte && new Uint8ClampedArray(roiW * roiH),
    origins: originMap && new Int16Array(roiW * roiH * 3), inside: new Uint8Array(roiW * roiH) };
  // shortcut: four neighbours per pixel, so a pattern finer than 2 px may shimmer at half size; average more if that shows.
  for (let y = minY, q = 0; y < minY + roiH; y++) for (let x = minX; x < minX + roiW; x++, q++) {
    const [u, v] = at(x, y);
    if (u < 0 || v < 0 || u > width - 1 || v > height - 1) continue;
    sample.inside[q] = 1;
    const x0 = Math.floor(u), y0 = Math.floor(v), tx = u - x0, ty = v - y0;
    let r = 0, g = 0, b = 0, a = 0, m = 0;
    for (let k = 0; k < 4; k++) {
      const weight = (k & 1 ? tx : 1 - tx) * (k & 2 ? ty : 1 - ty);
      if (!weight) continue;
      const p = (y0 + (k >> 1)) * width + x0 + (k & 1), part = weight * data[p * 4 + 3];
      r += data[p * 4] * part;
      g += data[p * 4 + 1] * part;
      b += data[p * 4 + 2] * part;
      a += part;
      if (matte) m += matte[p] * part;
    }
    if (a) sample.data.set([r / a, g / a, b / a, a], q * 4);
    if (matte) sample.matte[q] = a ? m / a : 0;
    if (originMap) warpOrigin(sample.origins, q, originMap, width, height, x, y, u - x, v - y);
  }
  return sample;
}

/**
 * Clone Stamp brush: copies pixels from (x + offsetX, y + offsetY) to (x, y).
 * With `toneMatch`, the copy is shifted by the brightness/colour difference
 * between the surroundings of the source and of the destination (healing
 * clone), so a lighter or darker source does not leave a visible patch.
 * `originMap` records where the pixels came from (see originMap.js).
 * `turn` mirrors, turns and scales the copy around the middle of the dab (see `cloneOffset`).
 */
export function applyCloneStampStroke(imageData, cx, cy, offsetX, offsetY, radius, strength, toneMatch = false, matte = null, replaceMask = null, originMap = null, turn = null) {
  const { width, height, data } = imageData;
  const r = Math.max(4, Math.round(radius));
  let tone = null;
  if (toneMatch) {
    const reach = turn ? Math.hypot(turn.c, turn.s) : 1;
    const dst = ringMedian(data, width, height, cx, cy, r * 1.05, r * 1.4, matte);
    const src = ringMedian(data, width, height, cx + offsetX, cy + offsetY, r * 1.05 * reach, r * 1.4 * reach, matte);
    if (dst && src) tone = [dst[0] - src[0], dst[1] - src[1], dst[2] - src[2]];
  }
  const r2 = r * r;
  const minX = Math.max(0, Math.floor(cx - r));
  const maxX = Math.min(width - 1, Math.ceil(cx + r));
  const minY = Math.max(0, Math.floor(cy - r));
  const maxY = Math.min(height - 1, Math.ceil(cy + r));

  // Snapshot only the destination bounding box so brush moves stay fast on large images
  const roiW = maxX - minX + 1;
  const roiH = maxY - minY + 1;
  if (roiW <= 0 || roiH <= 0) return; // the brush is beyond the photo
  const dstSnap = new Uint8ClampedArray(roiW * roiH * 4);
  const matteSnap = matte ? new Uint8ClampedArray(roiW * roiH) : null;
  const originSnap = originMap && new Int16Array(roiW * roiH * 3);
  for (let y = minY; y <= maxY; y++) {
    const srcStart = (y * width + minX) * 4;
    const dstStart = (y - minY) * roiW * 4;
    dstSnap.set(data.subarray(srcStart, srcStart + roiW * 4), dstStart);
    if (matteSnap) matteSnap.set(matte.subarray(y * width + minX, y * width + minX + roiW), (y - minY) * roiW);
    if (originSnap) originSnap.set(originMap.subarray((y * width + minX) * 3, (y * width + minX + roiW) * 3), (y - minY) * roiW * 3);
  }

  const turned = turn && turnedSample(imageData, { minX, minY, roiW, roiH }, (x, y) => [
    cx + offsetX + turn.f * (turn.c * (x - cx) + turn.s * (y - cy)), cy + offsetY - turn.s * (x - cx) + turn.c * (y - cy)], matte, originMap);

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 >= r2) continue;
      if (turned && !turned.inside[(y - minY) * roiW + x - minX]) continue;

      // A turned copy was sampled into the box of the dab already.
      const sx = turned ? x : Math.round(x + offsetX);
      const sy = turned ? y : Math.round(y + offsetY);
      if (sx < 0 || sx >= width || sy < 0 || sy >= height) continue;

      const falloff = Math.pow(1 - d2 / r2, 1.5) * Math.min(1, strength);
      const ti = (y * width + x) * 4;
      if (replaceMask && falloff > 0) replaceMask[ti / 4] = 255;

      // Snapshot overlapping samples and interpolate premultiplied channels.
      const overlap = sx >= minX && sx <= maxX && sy >= minY && sy <= maxY;
      const source = turned ? turned.data : overlap ? dstSnap : data;
      const si = overlap ? ((sy - minY) * roiW + sx - minX) * 4 : (sy * width + sx) * 4;
      const srcWeight = source[si + 3] * falloff;
      const dstWeight = data[ti + 3] * (1 - falloff);
      const alpha = srcWeight + dstWeight;
      const sourceMatte = matte ? (turned ? turned.matte : overlap ? matteSnap : matte)[si / 4] : 255;
      const effectiveSrc = srcWeight * sourceMatte / 255;
      const effectiveDst = dstWeight * (matte ? matte[ti / 4] / 255 : 1);
      const effectiveAlpha = effectiveSrc + effectiveDst;
      for (let c = 0; c < 3; c++) {
        const sourceValue = tone ? clamp(source[si + c] + tone[c]) : source[si + c];
        data[ti + c] = effectiveAlpha ? (sourceValue * effectiveSrc + data[ti + c] * effectiveDst) / effectiveAlpha : 0;
      }
      data[ti + 3] = alpha;
      if (matte) matte[ti / 4] = alpha ? effectiveAlpha * 255 / alpha : 0;
      if (originMap && effectiveAlpha) {
        coverOrigin(originMap, ti / 4, turned ? turned.origins : overlap ? originSnap : originMap, si / 4, sx - x, sy - y, effectiveSrc / effectiveAlpha);
      }
    }
  }
  invalidateSkinMask(imageData, { x0: minX, y0: minY, x1: maxX, y1: maxY });
}

/**
 * Grows a brush mask by `radius` pixels so the soft, anti-aliased rim of the
 * object being removed is included and does not leave a faint outline.
 */
export function dilateMask(mask, width, height, radius) {
  if (radius <= 0) return mask;
  const reach = Array.from({ length: radius + 1 }, (_, oy) => Math.floor(Math.sqrt(radius * radius - oy * oy)));
  const out = new Uint8Array(mask);
  // Most of a photo is not painted: pass over it four pixels at a time.
  const words = new Uint32Array(out.slice().buffer, 0, out.length >> 2);
  for (let p = 0; p < mask.length; p++) {
    if (p % 4 === 0) {
      let word = p >> 2;
      while (word < words.length && !words[word]) word++;
      p = word * 4;
      if (p >= mask.length) break;
    }
    if (!mask[p]) continue;
    const x = p % width, y = (p - x) / width;
    // Only pixels on the mask edge can grow it.
    if (x > 0 && y > 0 && x < width - 1 && y < height - 1
      && mask[p - 1] && mask[p + 1] && mask[p - width] && mask[p + width]) continue;
    for (let ny = Math.max(0, y - radius); ny <= Math.min(height - 1, y + radius); ny++) {
      const half = reach[Math.abs(ny - y)];
      out.fill(1, ny * width + Math.max(0, x - half), ny * width + Math.min(width, x + half + 1));
    }
  }
  return out;
}
