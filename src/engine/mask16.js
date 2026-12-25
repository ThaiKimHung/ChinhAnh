import { createBlankCanvas } from './canvasUtils.js';
import { paintMask } from './layers.js';

// Painted masks in floating point, one row at a time, stored as 16-bit
// coverage. Geometry and painting order follow paintMask in layers.js.

const clamp = x => Math.min(1, Math.max(0, x));

function shapeRow(shape, w, h, y, row) {
  if (shape === 'rect') {
    const cover = (p, size) => Math.max(0, Math.min(p + 1, size * .9) - Math.max(p, size * .1));
    const vertical = cover(y, h);
    for (let x = 0; x < w; x++) row[x] = vertical * cover(x, w);
  } else if (shape === 'ellipse') {
    const rx = w / 2, ry = h / 2, v = (y + .5 - ry) / ry;
    for (let x = 0; x < w; x++) {
      const u = (x + .5 - rx) / rx, f = u * u + v * v;
      // Distance to the outline, from the slope of the implicit equation.
      row[x] = clamp(.5 + (1 - f) / (2 * Math.hypot(u / rx, v / ry) || 1e-9));
    }
  } else row.fill(1);
}

function prepareStroke({ points, size, restore }, w, h) {
  const radius = size * Math.min(w, h) / 200;
  const p = points.map(([x, y]) => [x * w / 100, y * h / 100]);
  const xs = p.map(q => q[0]), ys = p.map(q => q[1]);
  const least = list => list.reduce((a, b) => Math.min(a, b)), most = list => list.reduce((a, b) => Math.max(a, b));
  return { radius, restore, segments: p.map((a, i) => [...a, ...(p[i + 1] ?? a)]).slice(0, Math.max(1, p.length - 1)),
    left: Math.max(0, Math.floor(least(xs) - radius - 1)), right: Math.min(w, Math.ceil(most(xs) + radius + 1)),
    top: least(ys) - radius - 1, bottom: most(ys) + radius + 1 };
}

// Where a horizontal line crosses a round-capped segment, or null.
function crossing([ax, ay, bx, by], y, radius) {
  if (radius <= 0 || y < Math.min(ay, by) - radius || y > Math.max(ay, by) + radius) return null;
  let low = Infinity, high = -Infinity;
  for (const [x, cy] of [[ax, ay], [bx, by]]) {
    const d = radius * radius - (y - cy) ** 2;
    if (d >= 0) {
      low = Math.min(low, x - Math.sqrt(d));
      high = Math.max(high, x + Math.sqrt(d));
    }
  }
  const dx = bx - ax, dy = by - ay, length = Math.hypot(dx, dy);
  if (length) {
    // Between the caps, limited by the distance to the line and by both ends.
    let from = -Infinity, to = Infinity;
    if (dy) {
      const x = ax + (y - ay) * dx / dy, reach = radius * length / Math.abs(dy);
      from = x - reach;
      to = x + reach;
    }
    if (dx) {
      const start = ax - (y - ay) * dy / dx, end = start + length * length / dx;
      from = Math.max(from, Math.min(start, end));
      to = Math.min(to, Math.max(start, end));
    } else if (y < Math.min(ay, by) || y > Math.max(ay, by)) to = -Infinity;
    if (from <= to) {
      low = Math.min(low, from);
      high = Math.max(high, to);
    }
  }
  return low <= high ? [low, high] : null;
}

function strokeRow(stroke, y, brush, row) {
  const { radius, segments, left, right, restore } = stroke;
  brush.fill(0, left, right);
  for (const segment of segments) {
    const outer = crossing(segment, y, radius + .5);
    if (!outer) continue;
    const [ax, ay, bx, by] = segment, dx = bx - ax, dy = by - ay, squared = dx * dx + dy * dy || 1;
    const edge = (from, to) => {
      for (let x = from; x < to; x++) {
        const px = x + .5 - ax, py = y - ay, t = clamp((px * dx + py * dy) / squared);
        // A line thinner than a pixel never covers it completely.
        const cover = Math.min(2 * radius, radius + .5 - Math.hypot(px - t * dx, py - t * dy));
        if (cover > brush[x]) brush[x] = Math.min(1, cover);
      }
    };
    const start = Math.max(left, Math.ceil(outer[0] - .5)), end = Math.min(right, Math.floor(outer[1] - .5) + 1);
    const inner = crossing(segment, y, radius - .5);
    if (inner) {
      const a = Math.min(end, Math.max(start, Math.ceil(inner[0] - .5))), b = Math.max(a, Math.min(end, Math.floor(inner[1] - .5) + 1));
      edge(start, a);
      brush.fill(1, a, b);
      edge(b, end);
    } else edge(start, end);
  }
  for (let x = left; x < right; x++) {
    if (brush[x]) row[x] = restore ? row[x] + brush[x] * (1 - row[x]) : row[x] * (1 - brush[x]);
  }
}

// Gaussian feather with transparent surroundings. Each line keeps a margin, so
// that repeated box passes do not lose coverage at the border. Boxes are too
// coarse for small radii, which use the kernel itself.
function blur(data, w, h, sigma) {
  const kernel = [], radii = [];
  if (sigma < 3) {
    const reach = Math.ceil(sigma * 4);
    for (let i = -reach; i <= reach; i++) kernel.push(Math.exp(-i * i / (2 * sigma * sigma)));
    const sum = kernel.reduce((a, b) => a + b);
    kernel.forEach((v, i) => { kernel[i] = v / sum; });
  } else {
    let variance = 12 * sigma * sigma;
    for (let left = 5; left > 0; left--) {
      const radius = Math.round((Math.sqrt(variance / left + 1) - 1) / 2);
      radii.push(radius);
      variance -= (2 * radius + 1) ** 2 - 1;
    }
  }
  const margin = radii.reduce((a, b) => a + b, kernel.length >> 1);
  let line = new Float64Array(Math.max(w, h) + 2 * margin), next = new Float64Array(line.length);
  function pass(count, length, step, stride) {
    const size = length + 2 * margin;
    for (let n = 0; n < count; n++) {
      line.fill(0);
      for (let i = 0; i < length; i++) line[margin + i] = data[n * stride + i * step];
      for (const radius of radii) {
        let sum = 0;
        for (let i = 0; i < radius; i++) sum += line[i];
        for (let i = 0; i < size; i++) {
          if (i + radius < size) sum += line[i + radius];
          if (i > radius) sum -= line[i - radius - 1];
          next[i] = sum / (2 * radius + 1);
        }
        [line, next] = [next, line];
      }
      for (let i = 0; i < length; i++) {
        let value = kernel.length ? 0 : line[margin + i];
        for (let k = 0; k < kernel.length; k++) value += kernel[k] * line[i + k];
        data[n * stride + i * step] = Math.min(65535, value + .5);
      }
    }
  }
  pass(h, w, 1, w);
  pass(w, h, w, 1);
}

// Photoshop keeps the pixels of a mask as they were painted. Feather is the sigma of a Gaussian, and density how much is
// hidden at most. What was drawn from the vector mask follows the settings of that one.
const settings = mask => {
  const [feather = 0, density = 1] = mask.fromVectorData ? [mask.vectorMaskFeather, mask.vectorMaskDensity] : [mask.userMaskFeather, mask.userMaskDensity];
  return { feather, density };
};
/** Whether feather or density change how a mask of a PSD looks. Drafts of older versions show it `hard`: see `originalMask`. */
export const isSoft = mask => !!mask && !mask.hard && (settings(mask).feather > 0 || settings(mask).density < 1);

/** Blurs 16-bit coverage in place, and lets some of what it hides through. */
export function soften(plane, width, height, { feather = 0, density = 1 }) {
  if (feather > 0) blur(plane, width, height, feather);
  if (density < 1) for (let i = 0; i < plane.length; i++) plane[i] = 65535 - density * (65535 - plane[i]) + .5;
  return plane;
}

/** A mask of a PSD with its feather and density worked in, for a page of this size. Its pixels are of the same depth. */
export function softMask(mask, width, height) {
  if (!isSoft(mask) || !mask.imageData) return mask;
  const { imageData, left = 0, top = 0, defaultColor = 0 } = mask, { feather, density } = settings(mask);
  // Blurred is the difference to what is outside, which is 0 there. Kept is what the page needs, and what the file has beyond it.
  const { data } = imageData, deep = data instanceof Uint16Array, factor = deep ? 1 : 257, outside = defaultColor * 257, reach = Math.ceil(feather * 3.5);
  const right = left + imageData.width, bottom = top + imageData.height;
  const x0 = Math.max(left - reach, Math.min(0, left)), y0 = Math.max(top - reach, Math.min(0, top));
  const w = Math.max(1, Math.min(right + reach, Math.max(width, right)) - x0), h = Math.max(1, Math.min(bottom + reach, Math.max(height, bottom)) - y0);
  const plane = new Uint16Array(w * h);
  for (let y = Math.max(0, top - y0); y < Math.min(h, top - y0 + imageData.height); y++) {
    for (let x = Math.max(0, left - x0); x < Math.min(w, left - x0 + imageData.width); x++) {
      plane[y * w + x] = Math.abs(data[((y + y0 - top) * imageData.width + x + x0 - left) * 4] * factor - outside);
    }
  }
  soften(plane, w, h, { feather });
  const out = new (deep ? Uint16Array : Uint8ClampedArray)(w * h * 4), dense = v => (65535 - density * (65535 - v)) / factor;
  for (let p = 0, i = 0; p < plane.length; p++, i += 4) {
    out[i] = out[i + 1] = out[i + 2] = dense(Math.abs(outside - plane[p])) + (deep ? .5 : 0);
    out[i + 3] = deep ? 65535 : 255;
  }
  return { left: x0, top: y0, right: x0 + w, bottom: y0 + h, disabled: mask.disabled, defaultColor: Math.round(255 - density * (255 - defaultColor)), imageData: { width: w, height: h, data: out } };
}

/** Coverage of a painted mask. `source` fills a row with the mask image, `painted` with finished coverage. */
export function paintMask16(mask, w, h, { source, painted, strokes = mask.strokes } = {}) {
  const out = new Uint16Array(w * h);
  const row = new Float32Array(w), brush = new Float32Array(w);
  const list = strokes.filter(stroke => stroke.points.length).map(stroke => prepareStroke(stroke, w, h));
  for (let y = 0; y < h; y++) {
    if (painted) painted(y, row);
    else {
      shapeRow(mask.shape, w, h, y, row);
      if (mask.invert) for (let x = 0; x < w; x++) row[x] = 1 - row[x];
      if (source) {
        source(y, brush);
        for (let x = 0; x < w; x++) row[x] *= brush[x];
      }
    }
    for (const stroke of list) if (y >= stroke.top && y < stroke.bottom) strokeRow(stroke, y + .5, brush, row);
    for (let x = 0, i = y * w; x < w; x++) out[i++] = row[x] * 65535 + .5;
  }
  if (mask.feather) blur(out, w, h, mask.feather * Math.min(w, h) / 1000);
  return out;
}

// Samples of an imported 16-bit mask in the current layer's own frame.
function nativeRows({ mask, width, height, x, y, w, h, rotation }, columns, rows) {
  const { imageData, left = 0, top = 0, defaultColor = 0 } = mask;
  const { data } = imageData, maximum = data instanceof Uint16Array ? 65535 : 255;
  const at = (u, v) => u < 0 || v < 0 || u >= imageData.width || v >= imageData.height
    ? defaultColor / 255 : data[(v * imageData.width + u) * 4] / maximum;
  const c = Math.cos(rotation * Math.PI / 180), s = Math.sin(rotation * Math.PI / 180);
  const snap = value => Math.abs(value - Math.round(value)) < 1e-6 ? Math.round(value) : value;
  return (line, row) => {
    const v = ((line + .5) / rows - .5) * h * height / 100;
    for (let i = 0; i < columns; i++) {
      const u = ((i + .5) / columns - .5) * w * width / 100;
      const px = snap(x * width / 100 + u * c - v * s - left - .5), py = snap(y * height / 100 + u * s + v * c - top - .5);
      const a = Math.floor(px), b = Math.floor(py), fx = px - a, fy = py - b;
      row[i] = !fx && !fy ? at(a, b) : (at(a, b) * (1 - fx) + at(a + 1, b) * fx) * (1 - fy) +
        (at(a, b + 1) * (1 - fx) + at(a + 1, b + 1) * fx) * fy;
    }
  };
}

/** A document mask, stored in the pixels of a `from` document, resized with it. Gray 16-bit pixels. */
export function scaleMask16(mask, from, width, height) {
  const { imageData: { data, width: columns, height: rows }, left = 0, top = 0, defaultColor = 0 } = mask;
  const factor = data instanceof Uint16Array ? 1 : 257, outside = defaultColor * 257;
  // For each output pixel along one side: the two samples, their mix, and how much of the pixel the mask covers.
  function side(start, count, scale) {
    const first = Math.floor(start * scale + 1e-8), last = Math.ceil((start + count) * scale - 1e-8);
    const steps = Array.from({ length: Math.max(1, last - first) }, (_, i) => {
      const p = first + i, at = Math.min(count - 1, Math.max(0, (p + .5) / scale - start - .5)), low = Math.floor(at + 1e-6);
      return [low, Math.min(count - 1, low + 1), Math.max(0, at - low),
        clamp(Math.min(p + 1, (start + count) * scale) - Math.max(p, start * scale))];
    });
    return [first, steps];
  }
  const [l, across] = side(left, columns, width / from.width), [t, down] = side(top, rows, height / from.height);
  const out = new Uint16Array(across.length * down.length * 4);
  let i = 0;
  for (const [a, b, fy, tall] of down) for (const [c, d, fx, wide] of across) {
    const at = (x, y) => data[(y * columns + x) * 4];
    const value = ((at(c, a) * (1 - fx) + at(d, a) * fx) * (1 - fy) + (at(c, b) * (1 - fx) + at(d, b) * fx) * fy) * factor;
    out[i] = out[i + 1] = out[i + 2] = outside + (value - outside) * wide * tall + .5;
    out[i + 3] = 65535;
    i += 4;
  }
  return { left: l, top: t, right: l + across.length, bottom: t + down.length,
    imageData: { width: across.length, height: down.length, data: out } };
}

function imageRows(mask, w, h) {
  const canvas = createBlankCanvas(w, h);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  paintMask(ctx, { source: mask.source, shape: 'none', strokes: [] }, w, h);
  const count = Math.max(1, Math.floor(524288 / w));
  let start = 0, strip;
  return (y, row) => {
    if (!strip || y >= start + count) {
      start = y - y % count;
      strip = ctx.getImageData(0, start, w, Math.min(count, h - start)).data;
      if (start + count >= h) canvas.width = 0;
    }
    for (let x = 0, i = (y - start) * w * 4 + 3; x < w; x++, i += 4) row[x] = strip[i] / 255;
  };
}

function startingPoint({ mask, nativeMask }, w, h) {
  if (!mask.source) return {};
  const initial = nativeMask?.initial;
  if (mask.source !== initial?.source) return { source: imageRows(mask, w, h) };
  const rows = nativeRows({ ...nativeMask, mask: nativeMask.soft ? softMask(nativeMask.mask, nativeMask.width, nativeMask.height) : nativeMask.mask }, w, h);
  const { strokes, shape, invert, feather } = initial;
  if (!strokes.length && shape === 'none' && !invert && !feather) return { source: rows };
  // The file holds the finished mask, including strokes made here before saving.
  if (!feather && !mask.feather && shape === mask.shape && !invert === !mask.invert &&
      JSON.stringify(mask.strokes.slice(0, strokes.length)) === JSON.stringify(strokes)) {
    return { painted: rows, strokes: mask.strokes.slice(strokes.length) };
  }
  return { source: imageRows(mask, w, h) };
}

/** Mask of a layer in document space, as gray 16-bit pixels for ag-psd. */
export function layerMask16(layer, g) {
  const [w, h] = [g.w, g.h].map(size => Math.max(1, Math.ceil(size - 1e-8))); // as drawIsolated
  const local = paintMask16(layer.mask, w, h, startingPoint(layer, w, h));
  const { rw: width, rh: height } = g;
  const data = new Uint16Array(width * height * 4);
  const direct = g.s === 0 && g.c === 1 && w === g.w && h === g.h && g.left === g.x - w / 2 && g.top === g.y - h / 2;
  for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i += 4) {
    let value;
    if (direct) value = local[y * w + x];
    else {
      const dx = x + .5 + g.left - g.x, dy = y + .5 + g.top - g.y;
      const u = dx * g.c + dy * g.s + g.w / 2, v = dy * g.c - dx * g.s + g.h / 2;
      const inside = clamp(u + .5) * clamp(g.w - u + .5) * clamp(v + .5) * clamp(g.h - v + .5);
      if (inside) {
        const px = Math.max(0, Math.min(w - 1, u * w / g.w - .5)), py = Math.max(0, Math.min(h - 1, v * h / g.h - .5));
        const a = Math.floor(px), b = Math.floor(py), fx = px - a, fy = py - b;
        const p = b * w + a, right = a + 1 < w ? 1 : 0, below = b + 1 < h ? w : 0;
        value = inside * ((local[p] * (1 - fx) + local[p + right] * fx) * (1 - fy) +
          (local[p + below] * (1 - fx) + local[p + below + right] * fx) * fy) + .5;
      } else value = 0;
    }
    data[i] = data[i + 1] = data[i + 2] = value;
    data[i + 3] = 65535;
  }
  return { width, height, data };
}
