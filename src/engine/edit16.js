import { hasBeautyEffect } from './beautyWeights.js';
import { createBlankCanvas } from './canvasUtils.js';
import { gaussianBlur } from './canvasBlur.js';
import { unclippedConversion } from './colorProfiles.js';
import { applyCutoutMatte } from './cutout.js';
import { changeDepth, pixelsFor, projectDepth, sampleDepth } from './depth.js';
import { boxBlur, cubic, matchMoves, smoothstep, sourceOf } from './exportDetail.js';
import { cropBounds, getSamplingAxis, getTransformedSize, legacyReplaceMask } from './exportImage.js';
import { DEFAULT_ADJUSTMENTS, processImage16Steps } from './imagePipeline.js';
import { isOriginMap, keptShare, movedShare, offsetAt } from './originMap.js';
import { bokehBlur, cutoutOptions, matteOptions } from './renderComposite.js';

/** Crops, flips and quarter turns only move pixels, and the inks of a CMYK photo (`inkData`) with them. */
function transform(image, operation) {
  const { width: w, height: h } = image;
  const { width, height } = getTransformedSize(image, [operation]);
  const turn = operation.type === 'rotate' ? (operation.degrees % 360 + 360) % 360 : 0;
  // Pixel (x, y) is read from pixel start + x * right + y * down.
  let start, right, down;
  if (operation.type === 'crop') {
    const crop = cropBounds(image, operation.rect);
    [start, right, down] = [crop.y * w + crop.x, 1, w];
  } else if (operation.type === 'flip') {
    [start, right, down] = operation.direction === 'h' ? [w - 1, -1, w] : [(h - 1) * w, 1, -w];
  } else if (turn === 90) [start, right, down] = [(h - 1) * w, -w, 1];
  else if (turn === 270) [start, right, down] = [w - 1, w, -1];
  else {
    const radians = (operation.type === 'rotate' ? turn : operation.angle) * Math.PI / 180;
    return projectDepth(image, { rw: width, rh: height, w, h, left: 0, top: 0,
      x: width / 2, y: height / 2, c: Math.cos(radians), s: Math.sin(radians) });
  }
  const move = (from) => {
    const to = new from.constructor(width * height * 4);
    for (let y = 0, i = 0; y < height; y++) {
      for (let x = 0, j = (start + y * down) * 4; x < width; x++, j += right * 4) {
        for (let c = 0; c < 4; c++) to[i++] = from[j + c];
      }
    }
    return to;
  };
  return { ...image, width, height, data: move(image.data), inkData: image.inkData && move(image.inkData) };
}

const wordsOf = ({ data }) => new Uint32Array(data.buffer, data.byteOffset, data.length >> 2);

/** Whether brushes, erasing or liquify changed the photo (`width` is that of the export). */
function isRetouched({ workData, origData, replaceMask }, width) {
  if (origData?.data.length !== workData.data.length) return true;
  const before = wordsOf(origData), after = wordsOf(workData);
  for (let p = 0; p < after.length; p++) if (after[p] !== before[p]) return true;
  // What was removed may have been too small to see on the working copy.
  return width !== workData.width && !!replaceMask?.some(Boolean);
}

const linear = (t, out) => { out[0] = 0; out[1] = 1 - t; out[2] = t; out[3] = 0; };
const wx = new Float64Array(4), wy = new Float64Array(4);

/** Associated 16-bit value of a picture of either depth at (x, y), from the four pixels around it in each direction. */
function samplePremultiplied({ data, width, height }, x, y, weigh, out) {
  const scale = data instanceof Uint16Array ? 1 / 65535 : 257 / 255;
  const alphaScale = data instanceof Uint16Array ? 1 : 257;
  const x0 = Math.floor(x), y0 = Math.floor(y);
  weigh(x - x0, wx);
  weigh(y - y0, wy);
  out.fill(0);
  for (let j = 0; j < 4; j++) {
    if (!wy[j]) continue;
    const row = Math.min(height - 1, Math.max(0, y0 - 1 + j)) * width;
    for (let k = 0; k < 4; k++) {
      const weight = wx[k] * wy[j];
      if (!weight) continue;
      const i = (row + Math.min(width - 1, Math.max(0, x0 - 1 + k))) * 4;
      const a = data[i + 3] * weight;
      for (let c = 0; c < 3; c++) out[c] += data[i + c] * a * scale;
      out[3] += a * alphaScale;
    }
  }
}

/** Converts an associated value (see `unclippedConversion`) in place. Nothing to do for an sRGB photo. */
function convertPremultiplied(convert, value) {
  const alpha = value[3] / 65535;
  if (!convert || !(alpha > 0)) return;
  for (let c = 0; c < 3; c++) value[c] /= alpha;
  convert(value);
  for (let c = 0; c < 3; c++) value[c] *= alpha;
}

/** Writes an associated sRGB value to pixel `i` of a photo in the space that `toNative` leads to. */
function writePremultiplied(data, i, value, toNative) {
  const opacity = Math.min(65535, Math.max(0, value[3]));
  data[i + 3] = Math.round(opacity);
  if (opacity) for (let c = 0; c < 3; c++) value[c] *= 65535 / opacity;
  if (opacity) toNative?.(value);
  for (let c = 0; c < 3; c++) data[i + c] = opacity ? Math.round(Math.min(65535, Math.max(0, value[c]))) : 0;
}

/** What of a difference (in words) is more than rounding `times` times to 8 bit. */
function beyondRounding(difference, times = 1) {
  return difference * smoothstep(0.6, 1.2, Math.abs(difference) / 257 / times);
}

const TONE_RADIUS = 8; // working pixels over which the tone added to moved content is averaged
const BAND = 128; // rows worked on at a time

/**
 * What the brushes did to moved content beyond moving it (tone matching, smoothing), known only
 * in whole 8-bit levels. The returned function makes `fix` and `trust` hold working row y and the next:
 * `fix` (four words per pixel) turns that difference into its smooth course where they differ by no more than
 * rounding; `trust` is 0 where the difference is uneven, so that the content is not what the origin
 * holds. An even one, however large, is a change of tone.
 */
function movedRests(original, edited, map) {
  const { width: w, height: h } = edited;
  const margin = TONE_RADIUS;
  const size = w * (BAND + 1 + 2 * margin);
  const [r, g, b, a, light, parts, near, mean, tmp] = Array.from({ length: 9 }, () => new Float32Array(size));
  const rests = [r, g, b, a];
  const band = { first: 0, end: 0, fix: new Float32Array(w * (BAND + 1) * 4), trust: new Float32Array(w * (BAND + 1)), any: false };
  const [now, was, from] = Array.from({ length: 3 }, () => new Float64Array(4));

  return (y) => {
    if (y >= band.first && Math.min(h, y + 2) <= band.end) return band;
    band.first = y;
    band.end = Math.min(h, y + BAND + 1);
    band.any = false;
    band.fix.fill(0);
    band.trust.fill(0);
    const top = Math.max(0, y - margin), rows = Math.min(h, band.end + margin) - top;
    for (const plane of [...rests, light, parts]) plane.fill(0);
    for (let q = 0, p = top * w; q < rows * w; q++, p++) {
      const s = movedShare(map, p);
      if (!s) continue;
      const x = p % w, v = top + Math.floor(q / w);
      const u = x + map[p * 3] / 8, z = v + map[p * 3 + 1] / 8;
      if (u < 0 || z < 0 || u > w - 1 || z > h - 1) continue;
      const t = keptShare(map, p);
      samplePremultiplied(edited, x, v, linear, now);
      samplePremultiplied(original, x, v, linear, was);
      samplePremultiplied(original, u, z, linear, from);
      for (let c = 0; c < 4; c++) {
        const rest = now[c] - from[c] * s - was[c] * t;
        rests[c][q] = rest;
        if (c < 3) light[q] += rest / 3;
      }
      parts[q] = s;
      band.any = true;
    }
    if (!band.any) return band;
    // The tone per share of moved content is even up to the rim of a brush. What is finer than
    // that average is no change of tone.
    boxBlur(parts, near, tmp, w, rows, 2);
    boxBlur(light, mean, tmp, w, rows, 2);
    for (let q = 0; q < rows * w; q++) light[q] = parts[q] ? Math.abs(light[q] - mean[q] / near[q] * parts[q]) / 257 : 0;
    boxBlur(light, light, tmp, w, rows, 2);
    const skip = (y - top) * w, length = (band.end - y) * w;
    for (let q = 0; q < length; q++) {
      if (parts[q + skip]) band.trust[q] = 1 - smoothstep(5, 15, light[q + skip]);
    }
    boxBlur(parts, near, tmp, w, rows, TONE_RADIUS);
    rests.forEach((rest, c) => {
      boxBlur(rest, mean, tmp, w, rows, TONE_RADIUS);
      for (let q = 0; q < length; q++) {
        const i = q + skip;
        if (!parts[i]) continue;
        const smooth = mean[i] / near[i] * parts[i];
        band.fix[q * 4 + c] = smooth + beyondRounding(rest[i] - smooth, 2) - rest[i];
      }
    });
    return band;
  };
}

// An area of 4 x 4 working pixels is the smallest that shows as a spot; the smallest brush dab is
// three times that, while the odd pixels on the rims of strokes stay below it.
const VISIBLE_PIXELS = 16;
const LOST_WARNING = 'Một phần vùng sao chép, dán hoặc nắn dùng mẫu 8 bit vì nguồn của nó đã bị cắt khỏi ảnh hoặc không còn khớp.';
const GAMUT_WARNING = 'Ảnh đã chỉnh sửa được lưu trong sRGB nên một số màu rất rực bị giảm.';
const GENERATED_WARNING = 'Vùng xóa vật thể hoặc xóa mụn là nội dung mới nên chỉ có mẫu 8 bit.';

/**
 * As `applyRetouch`, with the places that moved content came from. The edited picture is the
 * result, and what the 16-bit photo holds beyond its 8-bit copy is added to it: from the origin
 * and from the place itself, each by its share. Pixels without an origin get nothing, so an edge
 * between them or a soft rim has no seam, and removed content cannot come back.
 */
function* applyMoves(image, { workData: edited, origData: original, originMap: map }, { toSrgb, toNative }) {
  const { width, height, data: base } = image;
  const { width: w, height: h } = edited;
  const sameSize = w === width && h === height;
  const before = wordsOf(original), after = wordsOf(edited);
  const xAxis = getSamplingAxis(w, width), yAxis = getSamplingAxis(h, height);
  const sx = width / w, sy = height / h;
  const data = base.slice();
  const bandAt = movedRests(original, edited, map);
  const [now, was, here, moved, movedFrom, out] = Array.from({ length: 6 }, () => new Float64Array(4));
  const offset = {};
  let lost = 0, generated = 0;
  for (let y = 0; y < height; y++) {
    if (y % BAND === 0) yield;
    const row = yAxis.indices[y], ty = yAxis.weights[y], top = row * w, bottom = ty ? top + w : top;
    const { fix, trust, any, first } = bandAt(row);
    const v = (y + 0.5) / sy - 0.5;
    for (let x = 0; x < width; x++) {
      const tx = xAxis.weights[x], left = xAxis.indices[x], right = tx ? left + 1 : left;
      const a = top + left, b = top + right, c = bottom + left, d = bottom + right;
      const changed = before[a] !== after[a] || before[b] !== after[b] || before[c] !== after[c] || before[d] !== after[d];
      // The origin of a working pixel holds for its full area, as does the mask of replaced pixels.
      const p = (ty < 0.5 ? top : bottom) + (tx < 0.5 ? left : right);
      const edit = map[p * 3 + 2];
      if (!changed && !edit) continue;
      const share = movedShare(map, p), kept = keptShare(map, p);
      if (!changed && sameSize && !share) continue;
      const i = (y * width + x) * 4;
      samplePremultiplied(image, x, y, linear, here);
      convertPremultiplied(toSrgb, here);
      samplePremultiplied(edited, left + tx, row + ty, linear, now);
      samplePremultiplied(original, left + tx, row + ty, linear, was);
      for (let k = 0; k < 4; k++) out[k] = now[k] + (here[k] - was[k]) * kept;
      const shift = p - first * w;
      const sure = share && share * trust[shift];
      if (sure) {
        const u = (x + 0.5) / sx - 0.5;
        offsetAt(map, w, h, u, v, p, offset);
        const fromX = u + offset.x, fromY = v + offset.y;
        samplePremultiplied(original, fromX, fromY, linear, movedFrom);
        samplePremultiplied(image, (fromX + 0.5) * sx - 0.5, (fromY + 0.5) * sy - 0.5, sameSize ? linear : cubic, moved);
        convertPremultiplied(toSrgb, moved);
        for (let k = 0; k < 4; k++) out[k] += (moved[k] - movedFrom[k]) * sure;
      }
      if (any) {
        for (let k = 0; k < 4; k++) {
          const q = ((k >> 1 ? bottom : top) + (k & 1 ? right : left) - first * w);
          const weight = (k & 1 ? tx : 1 - tx) * (k >> 1 ? ty : 1 - ty) * trust[q];
          if (weight) for (let channel = 0; channel < 4; channel++) out[channel] += fix[q * 4 + channel] * weight;
        }
      }
      if (kept + sure < 0.5) {
        if (share > 0.5) lost++;
        else generated++;
      }
      writePremultiplied(data, i, out, toNative);
    }
  }
  const visible = VISIBLE_PIXELS * sx * sy;
  return { image: { width, height, data, inkData: image.inkData },
    warning: [generated >= visible && GENERATED_WARNING, lost >= visible && LOST_WARNING].filter(Boolean).join(' ') || undefined };
}

/**
 * Applies the brushes, which record 8-bit pixels at working size, to the 16-bit photo. As in
 * `resampleEdits`, a change of tone is added to the photo and replaced content takes its place.
 * Content that was only moved is read again from the photo; the rest has the 8-bit samples.
 * Drafts without an origin map have to find where it came from by comparing the pictures.
 * The brushes only know sRGB. What they add is added to the photo's colours in sRGB without its limits
 * (`toSrgb`, null for an sRGB photo), so that colours outside of it stay as they are.
 */
function* applyRetouch(image, rendered, retouch, spaces) {
  const { workData: edited, origData: original, replaceMask } = retouch;
  const { width, height, data: base } = image;
  if (original?.data.length !== edited.data.length) {
    return { image: { ...pixelsFor(rendered, 16, image.colorSpace) }, warning: 'Ảnh nền đã chỉnh dùng mẫu 8 bit vì không còn bản gốc cùng kích thước.' };
  }
  if (isOriginMap(retouch.originMap, edited)) return yield* applyMoves(image, retouch, spaces);
  const { toSrgb, toNative } = spaces;
  const { width: w, height: h } = edited;
  const sameSize = w === width && h === height;
  const replace = replaceMask?.length === w * h ? replaceMask : legacyReplaceMask(original, edited);
  const moves = replace.some(Boolean) ? matchMoves(image, original, edited, replace, move => move) : [];
  const before = wordsOf(original), after = wordsOf(edited);
  const xAxis = getSamplingAxis(w, width), yAxis = getSamplingAxis(h, height);
  const sx = width / w, sy = height / h;
  const data = base.slice();
  const [now, was, here, moved, movedFrom, out] = Array.from({ length: 6 }, () => new Float64Array(4));
  const from = {};
  let replaced = 0, generated = 0;
  for (let y = 0; y < height; y++) {
    if (y % BAND === 0) yield;
    const ty = yAxis.weights[y], top = yAxis.indices[y] * w, bottom = ty ? top + w : top;
    const v = (y + 0.5) / sy - 0.5;
    for (let x = 0; x < width; x++) {
      const tx = xAxis.weights[x], left = xAxis.indices[x], right = tx ? left + 1 : left;
      const a = top + left, b = top + right, c = bottom + left, d = bottom + right;
      const changed = before[a] !== after[a] || before[b] !== after[b] || before[c] !== after[c] || before[d] !== after[d];
      const r = replace[(ty < 0.5 ? top : bottom) + (tx < 0.5 ? left : right)] / 255;
      if (!changed && (!r || (sameSize && !moves.length))) continue;
      const i = (y * width + x) * 4;
      const u = (x + 0.5) / sx - 0.5;
      samplePremultiplied(image, x, y, linear, here);
      convertPremultiplied(toSrgb, here);
      samplePremultiplied(edited, left + tx, yAxis.indices[y] + ty, linear, now);
      samplePremultiplied(original, left + tx, yAxis.indices[y] + ty, linear, was);
      for (let k = 0; k < 4; k++) out[k] = here[k] + now[k] - was[k];
      if (r) {
        let trust = 0;
        const move = moves.find(m => u >= m.x0 && u < m.x0 + m.w && v >= m.y0 && v < m.y0 + m.h);
        if (move && sourceOf(move, original, edited, u - move.x0, v - move.y0, from)) {
          samplePremultiplied(original, from.x, from.y, linear, movedFrom);
          const exact = now.every((value, k) => Math.abs(value - movedFrom[k]) < 2);
          // An untouched pixel under the rim of a brush.
          if (!changed && sameSize && !exact) continue;
          samplePremultiplied(image, (from.x + 0.5) * sx - 0.5, (from.y + 0.5) * sy - 0.5, sameSize ? linear : cubic, moved);
          convertPremultiplied(toSrgb, moved);
          const share = exact ? 1 : from.share;
          trust = exact ? 1 : from.trust;
          for (let k = 0; k < 4; k++) {
            const rest = now[k] - movedFrom[k] * share - was[k] * (1 - share);
            moved[k] = moved[k] * share + here[k] * (1 - share) + beyondRounding(rest);
          }
        } else if (!changed && sameSize) continue;
        for (let k = 0; k < 4; k++) {
          const target = now[k] + (trust ? (moved[k] - now[k]) * trust : 0);
          out[k] += (target - out[k]) * r;
        }
        replaced += r;
        generated += r * (1 - trust);
      }
      writePremultiplied(data, i, out, toNative);
    }
  }
  return { image: { width, height, data, inkData: image.inkData },
    // A few pixels on the rim of a moved area are not worth a warning.
    warning: generated > replaced * 0.02
      ? 'Vùng xóa vật thể, xóa mụn, sao chép hoặc nắn có phần dùng mẫu 8 bit vì không tìm được nguồn 16 bit.' : undefined };
}

/** The photo without its subject, blurred by `radius`: a small sRGB copy, read through `samplePlane`. */
function* blurredHoles({ data, width, height }, cutoutAlpha, radius, toSrgb) {
  // As `blurredPixels` does without a canvas filter: a smaller copy looks the same.
  const scale = Math.min(1, 3 / radius, Math.sqrt(4_000_000 / (width * height)));
  const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
  const plane = new Float32Array(w * h * 4);
  const count = new Uint32Array(w * h);
  let hasBackground = false;
  for (let y = 0, p = 0; y < height; y++) {
    if (y % BAND === 0) yield;
    const row = Math.floor(y * h / height) * w;
    for (let x = 0; x < width; x++, p++) {
      const q = row + Math.floor(x * w / width);
      count[q]++;
      if (cutoutAlpha[p] === 255) continue;
      const a = data[p * 4 + 3] / 257 * (1 - cutoutAlpha[p] / 255) ** 3;
      if (a >= 0.5) hasBackground = true;
      for (let c = 0; c < 3; c++) plane[q * 4 + c] += data[p * 4 + c] / 257 * a;
      plane[q * 4 + 3] += a;
    }
  }
  if (!hasBackground) return null;
  for (let q = 0; q < count.length; q++) {
    const a = plane[q * 4 + 3];
    if (a) for (let c = 0; c < 3; c++) plane[q * 4 + c] /= a;
    plane[q * 4 + 3] /= count[q];
  }
  if (toSrgb) {
    const row = new Float64Array(w * 4);
    for (let i = 0; i < plane.length; i += row.length) {
      for (let j = 0; j < row.length; j++) row[j] = plane[i + j] * 257;
      toSrgb(row);
      for (let j = 0; j < row.length; j++) if (j % 4 < 3) plane[i + j] = row[j] / 257;
    }
  }
  gaussianBlur(plane, w, h, radius * scale);
  return { data: plane, xAxis: getSamplingAxis(w, width), yAxis: getSamplingAxis(h, height), width: w, height: h };
}

/** Bilinear associated colour (0..255) and alpha of a blurred plane at a pixel of the photo. */
function samplePlane({ data, width, height, xAxis, yAxis }, x, y, out) {
  const left = xAxis.indices[x], top = yAxis.indices[y];
  const tx = xAxis.weights[x], ty = yAxis.weights[y];
  out[0] = out[1] = out[2] = out[3] = 0;
  for (let k = 0; k < 4; k++) {
    const weight = (k & 1 ? tx : 1 - tx) * (k & 2 ? ty : 1 - ty);
    if (!weight) continue;
    const i = (Math.min(height - 1, top + (k >> 1)) * width + Math.min(width - 1, left + (k & 1))) * 4;
    const a = data[i + 3] * weight;
    for (let c = 0; c < 3; c++) out[c] += data[i + c] * a;
    out[3] += a;
  }
}

/**
 * What lies behind the subject, as `compositeWithBackground` draws it: a function that fills
 * `out` with the sRGB colour (words) and alpha (0..1) of a pixel, or null for nothing.
 */
function* backdropOf(image, options, toSrgb) {
  const { width, height } = image;
  const { cutoutAlpha, bgState: { mode, color, customBgImg: photo } } = options;
  if (mode === 'color') {
    const rgb = parseInt((color || '#ffffff').slice(1), 16);
    const words = [(rgb >> 16) * 257, ((rgb >> 8) & 255) * 257, (rgb & 255) * 257, 1];
    return (x, y, out) => out.set(words);
  }
  if (mode === 'image' && photo) {
    const scale = Math.max(width / photo.width, height / photo.height);
    const dw = photo.width * scale, dh = photo.height * scale;
    const rows = Math.min(height, 256);
    const canvas = createBlankCanvas(width, rows);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    let strip = -1, bytes;
    return (x, y, out) => {
      if (Math.floor(y / rows) !== strip) {
        strip = Math.floor(y / rows);
        ctx.clearRect(0, 0, width, rows);
        ctx.drawImage(photo, (width - dw) / 2, (height - dh) / 2 - strip * rows, dw, dh);
        bytes = ctx.getImageData(0, 0, width, rows).data;
      }
      const i = ((y - strip * rows) * width + x) * 4;
      for (let c = 0; c < 3; c++) out[c] = bytes[i + c] * 257;
      out[3] = bytes[i + 3] / 255;
    };
  }
  const blur = bokehBlur(options);
  const near = blur && (yield* blurredHoles(image, cutoutAlpha, blur, toSrgb));
  if (!near) return null;
  const far = yield* blurredHoles(image, cutoutAlpha, Math.max(blur * 4, Math.min(width, height) / 6), toSrgb);
  const wide = new Float64Array(4);
  return (x, y, out) => {
    samplePlane(near, x, y, out);
    samplePlane(far, x, y, wide);
    const close = out[3], reach = wide[3];
    const t = reach >= 0.5 ? Math.min(1, close / 40) : 1;
    for (let c = 0; c < 3; c++) out[c] = 257 * ((close && out[c] / close * t) + (reach && wide[c] / reach * (1 - t)));
    out[3] = close >= 0.5 || reach >= 0.5 ? image.data[(y * width + x) * 4 + 3] / 65535 : 0;
  };
}

/** The photo's pixels in 8-bit sRGB. */
function* screenPixels({ width, height, data }, toSrgb) {
  const out = new Uint8ClampedArray(data.length);
  const row = new Float64Array(width * 4);
  for (let y = 0, i = 0; y < height; y++) {
    if (y % BAND === 0) yield;
    row.set(data.subarray(i, i + row.length));
    toSrgb(row);
    for (let j = 0; j < row.length; j++, i++) out[i] = row[j] / 257;
  }
  return out;
}

/**
 * The cutout on its background, as `renderCompositeCanvas` draws it. The outline and the colour
 * that is cleaned out of it are worked out on the 8-bit pixels on screen and carried over as
 * differences. Where sRGB cuts colours off, such a difference means nothing, so there the colour is
 * cleaned in the photo's own space. `kept` are samples that must not be written to.
 */
function* composeCutout(image, options, workMask, kept, { toSrgb, toNative }) {
  const { width, height, data } = image;
  const { cutoutAlpha, bgState } = options;
  const cleaned = (pixels) => applyCutoutMatte({ width, height, data: pixels }, cutoutAlpha, matteOptions(options));
  const shown = toSrgb && (yield* screenPixels(image, toSrgb));
  const matte = cleaned(shown ? shown.slice() : changeDepth(data, 8));
  let native = null; // only made for a photo that needs it
  const backdrop = yield* backdropOf(image, options, toSrgb);
  const joint = bgState.mode === 'bokeh'; // both layers then share the coverage of one photo
  const mask = workMask?.width * workMask?.height === workMask?.data.length ? workMask : { data: cutoutAlpha, width, height };
  const xAxis = getSamplingAxis(mask.width, width), yAxis = getSamplingAxis(mask.height, height);
  // `native` is made on the way, from the whole photo.
  const output = data === kept || toSrgb ? new Uint16Array(data.length) : data;
  const behind = new Float64Array(4), colour = new Float64Array(4), change = [0, 0, 0];
  for (let y = 0, i = 0; y < height; y++) {
    if (y % BAND === 0) yield;
    const ty = yAxis.weights[y], top = yAxis.indices[y] * mask.width, bottom = ty ? top + mask.width : top;
    for (let x = 0; x < width; x++, i += 4) {
      const tx = xAxis.weights[x], left = xAxis.indices[x], right = tx ? left + 1 : left;
      const m = mask.data;
      const smooth = ((m[top + left] * (1 - tx) + m[top + right] * tx) * (1 - ty)
        + (m[bottom + left] * (1 - tx) + m[bottom + right] * tx) * ty) * data[i + 3] / 65535;
      // Where the outline was not refined, only the rounding of the mask is undone.
      const level = matte.data[i + 3];
      const front = (Math.abs(smooth - level) <= 0.5 ? smooth : level) / 255;
      let back = 0;
      if (backdrop && front < 1) {
        backdrop(x, y, behind);
        back = joint ? Math.max(0, behind[3] - front) : behind[3] * (1 - front);
      }
      const alpha = front + back;
      let changed = false, cut = false;
      for (let c = 0; c < 3; c++) {
        colour[c] = data[i + c];
        const now = matte.data[i + c], was = shown ? shown[i + c] : Math.round(colour[c] / 257);
        change[c] = (now - was) * 257;
        if (now !== was) changed = true;
        if (now === 0 || now === 255 || was === 0 || was === 255) cut = true;
      }
      const own = toSrgb && changed && cut;
      if (own) {
        native ??= cleaned(changeDepth(data, 8));
        for (let c = 0; c < 3; c++) change[c] = (native.data[i + c] - Math.round(colour[c] / 257)) * 257;
      }
      const convert = back || (changed && !own);
      if (convert && !own) toSrgb?.(colour);
      if (changed) for (let c = 0; c < 3; c++) colour[c] += change[c];
      if (!toSrgb || own) for (let c = 0; c < 3; c++) colour[c] = Math.min(65535, Math.max(0, colour[c]));
      if (convert && own) toSrgb(colour);
      if (back) {
        for (let c = 0; c < 3; c++) colour[c] = (colour[c] * front + behind[c] * back) / alpha;
      }
      if (convert) toNative?.(colour);
      for (let c = 0; c < 3; c++) output[i + c] = alpha ? Math.round(Math.min(65535, Math.max(0, colour[c]))) : 0;
      output[i + 3] = Math.round(alpha * 65535);
    }
  }
  return { width, height, data: output };
}

/** The photo in sRGB, and whether that cost colours that sRGB does not have. */
function* clippedToSrgb({ width, height, data }, toSrgb) {
  const out = new Uint16Array(data.length);
  const row = new Float64Array(width * 4);
  let outside = 0;
  for (let y = 0, i = 0; y < height; y++) {
    if (y % BAND === 0) yield;
    row.set(data.subarray(i, i + row.length));
    toSrgb(row);
    for (let j = 0; j < row.length; j += 4, i += 4) {
      let most = 0;
      for (let c = 0; c < 3; c++) {
        const value = row[j + c];
        const word = Math.min(65535, Math.max(0, value));
        most = Math.max(most, Math.abs(value - word));
        out[i + c] = Math.round(word);
      }
      out[i + 3] = row[j + 3];
      if (most > 257 && out[i + 3]) outside++;
    }
  }
  return { image: { width, height, data: out, colorSpace: 'srgb' }, clipped: outside >= VISIBLE_PIXELS };
}

/** Whether a photo has colours that sRGB cuts off. */
function* beyondSrgb({ width, height, data, colorSpace = 'srgb' }) {
  if (colorSpace === 'srgb') return false;
  const toSrgb = unclippedConversion(colorSpace, 'srgb');
  const scale = data instanceof Uint16Array ? 1 : 257;
  const row = new Float64Array(width * 4);
  let outside = 0;
  for (let y = 0, i = 0; y < height; y++) {
    if (y % BAND === 0) yield;
    for (let j = 0; j < row.length; j++, i++) row[j] = data[i] * scale;
    toSrgb(row);
    for (let j = 0; j < row.length; j += 4) {
      if (!row[j + 3] || (Math.min(row[j], row[j + 1], row[j + 2]) >= -257 && Math.max(row[j], row[j + 1], row[j + 2]) <= 65535 + 257)) continue;
      if (++outside >= VISIBLE_PIXELS) return true;
    }
  }
  return false;
}

/**
 * The photo's edits replayed on its 16-bit samples, for a PSD. `photo` holds what was rendered
 * (see `renderCompositeCanvas`), `geometry`, and from the working copy `retouch`
 * ({ workData, origData, replaceMask, originMap }) and `workMask` ({ data, width, height }), the cutout mask.
 */
function* photo16Steps(colorInfo, photo, bits) {
  const { workData, adjustments = DEFAULT_ADJUSTMENTS, beauty = {}, geometry = [], skinOverride, faces, workMask } = photo;
  const { width, height } = workData;
  const tone = hasBeautyEffect(beauty) || JSON.stringify(adjustments) !== JSON.stringify(DEFAULT_ADJUSTMENTS);
  const cutout = photo.cutoutAlpha && photo.bgState && cutoutOptions(photo);
  const retouch = photo.retouch && isRetouched(photo.retouch, width) ? photo.retouch : null;
  if (!tone && !geometry.length && !retouch && !cutout) return { colorInfo };
  const source = colorInfo?.base;
  const deep = source?.data instanceof Uint16Array;
  const space = source?.colorSpace ?? 'srgb';
  // The inks of a CMYK original stay beside the pixels they belong to. `writeInks` leaves out those of edited pixels.
  const inkData = source?.inkData?.length === source?.data.length ? source?.inkData : undefined;
  if (bits !== 16 && (cutout || !deep)) {
    // The rendered 8-bit picture is exported.
    const moved = inkData && !tone && !cutout && geometry.reduce(transform, { ...source, inkData });
    const base = moved?.inkData && moved.width === width && moved.height === height
      ? { width, height, data: workData.data, inkData: moved.inkData, colorSpace: 'srgb' } : undefined;
    return { colorInfo: colorInfo && { ...colorInfo, base }, warning: source && (yield* beyondSrgb(source)) ? GAMUT_WARNING : undefined };
  }
  let native = source ? geometry.reduce(transform, { ...pixelsFor(source, 16, space), colorSpace: space, inkData })
    : pixelsFor(workData, 16, 'srgb');
  native = sampleDepth(native, width, height);
  if (!tone && !retouch && !cutout) return { colorInfo: { ...colorInfo, base: native } };
  const warnings = [];
  let spaces = {};
  if (space !== 'srgb') spaces = { toSrgb: unclippedConversion(space, 'srgb'), toNative: unclippedConversion('srgb', space) };
  let base = native;
  if (retouch && source) {
    const { image, warning } = yield* applyRetouch(base, workData, retouch, spaces);
    base = { ...image, colorSpace: space };
    if (warning) warnings.push(warning);
  }
  let clipped = false;
  if (tone) {
    if (spaces.toSrgb) ({ image: base, clipped } = yield* clippedToSrgb(base, spaces.toSrgb));
    spaces = {};
    base = yield* processImage16Steps(base, adjustments, beauty, skinOverride, faces);
  }
  if (cutout) {
    base = { ...yield* composeCutout(base, cutout, workMask, native.data, spaces), colorSpace: base.colorSpace };
    if (cutout.bgState.mode === 'image' && cutout.bgState.customBgImg) warnings.push('Ảnh nền mới chỉ có 8 bit.');
  }
  if (bits !== 16 || !deep) warnings.length = 0;
  if (clipped) warnings.push(GAMUT_WARNING);
  return { colorInfo: { ...colorInfo, base }, warning: warnings.join(' ') || undefined };
}

export function preparePhoto16(colorInfo, photo, bits = colorInfo?.bits ?? 8) {
  const steps = photo16Steps(colorInfo, photo, bits);
  let step;
  do step = steps.next(); while (!step.done);
  return step.value;
}

/** `preparePhoto16` that lets the page react between bands of retouched rows. The photo must not be edited meanwhile. */
export async function preparePhoto16Async(colorInfo, photo, bits = colorInfo?.bits ?? 8) {
  const steps = photo16Steps(colorInfo, photo, bits);
  let step;
  while (!(step = steps.next()).done) await (step.value?.() ?? new Promise(resolve => setTimeout(resolve)));
  return step.value;
}

/**
 * Names of the tools whose 8-bit samples a 16-bit export of this photo would hold, from an
 * editing session (workData, origData, replaceMask, originMap, cutoutAlpha, bgState). Without an
 * origin map, whether moved content can be read from the photo again is only known at export, so
 * it is named as well.
 */
export function reducedDepthTools({ workData, origData, replaceMask, originMap, cutoutAlpha, bgState }) {
  const tools = [];
  if (workData && isOriginMap(originMap, workData) && origData?.data.length === workData.data.length) {
    const { width, height } = workData;
    let lost = 0, generated = 0;
    for (let y = 0, p = 0; y < height; y++) for (let x = 0; x < width; x++, p++) {
      if (!originMap[p * 3 + 2]) continue;
      const share = movedShare(originMap, p);
      const u = x + originMap[p * 3] / 8, v = y + originMap[p * 3 + 1] / 8;
      const found = u >= 0 && v >= 0 && u <= width - 1 && v <= height - 1;
      if (keptShare(originMap, p) + (found ? share : 0) >= 0.5) continue;
      if (share > 0.5) lost++;
      else generated++;
    }
    if (generated >= VISIBLE_PIXELS) tools.push('xóa vật thể hoặc xóa mụn');
    if (lost >= VISIBLE_PIXELS) tools.push('sao chép, dán hoặc nắn từ vùng đã cắt bỏ');
  } else if (replaceMask?.some(Boolean) || origData?.data.length !== workData?.data.length) tools.push('xóa, sao chép hoặc nắn vùng ảnh');
  if (cutoutAlpha && bgState?.mode === 'image' && bgState.customBgImg) tools.push('ảnh nền mới');
  return tools;
}
