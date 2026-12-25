// Small software canvas for pixel assertions without a browser: affine
// transforms, filled and round-stroked paths, images and compositing on
// premultiplied floats. Edges use 8 x 8 samples per pixel. No filter support.
const N = 8;
const multiply = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const invert = ([a, b, c, d, e, f]) => {
  const k = a * d - b * c;
  return [d / k, -b / k, -c / k, a / k, (c * f - d * e) / k, (b * e - a * f) / k];
};
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const blends = {
  multiply: (a, b) => a * b, screen: (a, b) => a + b - a * b, difference: (a, b) => Math.abs(a - b),
  darken: Math.min, lighten: Math.max, 'source-over': (a, b) => b,
};
// Porter-Duff weights of source and backdrop for each operator.
const operators = {
  'destination-in': s => [0, s], 'destination-out': s => [0, 1 - s], 'source-in': (s, b) => [b, 0],
  'source-out': (s, b) => [1 - b, 0], 'source-atop': (s, b) => [b, 1 - s], 'destination-over': (s, b) => [1 - b, 1],
  xor: (s, b) => [1 - b, 1 - s], lighter: () => [1, 1],
};

export class SoftPath {
  polygons = [];
  moveTo(x, y) { this.polygons.push([[x, y]]); }
  lineTo(x, y) { this.polygons.at(-1).push([x, y]); }
  bezierCurveTo(ax, ay, bx, by, x, y) {
    const line = this.polygons.at(-1), [sx, sy] = line.at(-1);
    for (let i = 1; i <= 32; i++) {
      const t = i / 32, u = 1 - t;
      line.push([sx * u ** 3 + 3 * ax * t * u * u + 3 * bx * t * t * u + x * t ** 3,
        sy * u ** 3 + 3 * ay * t * u * u + 3 * by * t * t * u + y * t ** 3]);
    }
  }
  rect(x, y, w, h) { this.polygons.push([[x, y], [x + w, y], [x + w, y + h], [x, y + h]]); }
  ellipse(x, y, rx, ry) {
    this.polygons.push(Array.from({ length: 256 }, (_, i) =>
      [x + rx * Math.cos(i * Math.PI / 128), y + ry * Math.sin(i * Math.PI / 128)]));
  }
  arc(x, y, r) { this.ellipse(x, y, r, r); }
  closePath() {}
  inside(x, y, rule) {
    let winding = 0;
    for (const line of this.polygons) for (let i = 0; i < line.length; i++) {
      const [ax, ay] = line[i], [bx, by] = line[(i + 1) % line.length];
      if ((ay <= y) === (by <= y)) continue;
      if (ax + (y - ay) * (bx - ax) / (by - ay) > x) winding += by > ay ? 1 : -1;
    }
    return rule === 'evenodd' ? winding % 2 !== 0 : winding !== 0;
  }
  near(x, y, radius) {
    return this.polygons.some(line => line.some(([ax, ay], i) => {
      const [bx, by] = line[Math.min(i + 1, line.length - 1)], dx = bx - ax, dy = by - ay;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(x - ax - t * dx, y - ay - t * dy) <= radius;
    }));
  }
}

const hex = color => [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255);

class SoftContext {
  state = { globalAlpha: 1, globalCompositeOperation: 'source-over', fillStyle: '#000000', m: [1, 0, 0, 1, 0, 0], clips: [] };
  stack = [];
  path = new SoftPath();
  constructor(canvas) {
    this.canvas = canvas;
    for (const key of ['globalAlpha', 'globalCompositeOperation', 'fillStyle']) {
      Object.defineProperty(this, key, { get: () => this.state[key], set: value => { this.state[key] = value; } });
    }
    for (const key of ['moveTo', 'lineTo', 'bezierCurveTo', 'rect', 'ellipse', 'arc', 'closePath']) {
      this[key] = (...args) => this.path[key](...args);
    }
  }
  save() { this.stack.push({ ...this.state }); }
  restore() { if (this.stack.length) this.state = this.stack.pop(); }
  transform(...m) { this.state.m = multiply(this.state.m, m); }
  translate(x, y) { this.transform(1, 0, 0, 1, x, y); }
  scale(x, y) { this.transform(x, 0, 0, y, 0, 0); }
  rotate(a) { this.transform(Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0); }
  beginPath() { this.path = new SoftPath(); }
  clip(path) { this.state.clips = [...this.state.clips, [path, invert(this.state.m)]]; }
  sample(test) {
    const inverse = invert(this.state.m);
    return (px, py) => {
      let count = 0;
      for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
        if (test(...apply(inverse, px + (i + .5) / N, py + (j + .5) / N))) count++;
      }
      return count / (N * N);
    };
  }
  fill(path = this.path, rule) {
    if (typeof path === 'string') [path, rule] = [this.path, path];
    // Only pixels at an edge need samples: not those beyond all points, or well inside an upright rectangle.
    const points = path.polygons.flat().map(point => apply(this.state.m, ...point)), sample = this.sample((x, y) => path.inside(x, y, rule));
    const [left, top, right, bottom] = [[0, Math.min], [1, Math.min], [0, Math.max], [1, Math.max]].map(([i, most]) => points.reduce((v, point) => most(v, point[i]), points[0]?.[i] ?? 0));
    const upright = path.upright && !this.state.m[1] && !this.state.m[2];
    this.paint((x, y) => x + 1 <= left || y + 1 <= top || x >= right || y >= bottom ? 0
      : upright && x >= left && y >= top && x + 1 <= right && y + 1 <= bottom ? 1 : sample(x, y), this.fillStyle);
  }
  createPattern({ width, height, pixels }) {
    pixels = pixels.slice(); // later changes of the canvas do not show
    const wrap = (v, size) => ((v % size) + size) % size, at = (u, v, c) => pixels[(wrap(v, height) * width + wrap(u, width)) * 4 + c];
    return { setTransform({ a, b, c, d, e, f }) {
      const inverse = invert([a, b, c, d, e, f]);
      this.color = (x, y) => {
        const [u, v] = apply(inverse, x + .5, y + .5).map(n => Math.round((n - .5) * 1e6) / 1e6);
        const i = Math.floor(u), j = Math.floor(v), s = u - i, t = v - j;
        return [0, 1, 2, 3].map(c => (at(i, j, c) * (1 - s) + at(i + 1, j, c) * s) * (1 - t) +
          (at(i, j + 1, c) * (1 - s) + at(i + 1, j + 1, c) * s) * t);
      };
    } };
  }
  stroke() { this.paint(this.sample((x, y) => this.path.near(x, y, this.lineWidth / 2)), '#000000'); }
  fillRect(x, y, w, h) {
    const path = new SoftPath();
    path.rect(x, y, w, h);
    path.upright = true;
    this.fill(path);
  }
  clearRect(...args) {
    this.save();
    Object.assign(this.state, { globalCompositeOperation: 'destination-out', globalAlpha: 1 });
    this.fillRect(...args);
    this.restore();
  }
  paint(coverage, style) {
    const color = style.color ?? (() => [...solid, 1]), solid = style.color ? null : hex(style);
    this.composite((x, y) => {
      const a = coverage(x, y);
      return color(x, y).map(v => v * a);
    });
  }
  drawImage(image, ...box) {
    const part = box.length === 8; // as in browsers, its last pixels do not mix with what is around it
    if (part) {
      const [left, top, width, height] = box.splice(0, 4), pixels = [];
      for (let v = top; v < top + height; v++) pixels.push(...image.pixels.slice((v * image.width + left) * 4, (v * image.width + left + width) * 4));
      image = { width, height, pixels };
    }
    const [x, y, w = image.width, h = image.height] = box;
    const iw = image.naturalWidth ?? image.width, ih = image.naturalHeight ?? image.height;
    const inverse = invert(multiply(this.state.m, [w / iw, 0, 0, h / ih, x, y]));
    const data = image.pixels.slice(); // a canvas may draw itself
    const inside = (v, size) => Math.max(0, Math.min(size - 1, v));
    const at = (u, v, c) => part ? data[(inside(v, ih) * iw + inside(u, iw)) * 4 + c] : u < 0 || v < 0 || u >= iw || v >= ih ? 0 : data[(v * iw + u) * 4 + c];
    this.composite((px, py) => {
      let [u, v] = apply(inverse, px + .5, py + .5);
      if (part && (u < 0 || v < 0 || u > iw || v > ih)) return [0, 0, 0, 0];
      u = Math.round((u - .5) * 1e6) / 1e6; v = Math.round((v - .5) * 1e6) / 1e6;
      const i = Math.floor(u), j = Math.floor(v), s = u - i, t = v - j;
      return [0, 1, 2, 3].map(c => (at(i, j, c) * (1 - s) + at(i + 1, j, c) * s) * (1 - t) +
        (at(i, j + 1, c) * (1 - s) + at(i + 1, j + 1, c) * s) * t);
    });
  }
  composite(source) {
    const { width, height, pixels } = this.canvas;
    const { globalAlpha, globalCompositeOperation: mode, clips } = this.state;
    const operator = operators[mode], blend = blends[mode];
    if (!operator && !blend) throw new Error('Soft canvas has no ' + mode);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      if (clips.some(([path, inverse]) => !path.inside(...apply(inverse, x + .5, y + .5)))) continue;
      const i = (y * width + x) * 4, s = source(x, y).map(v => v * globalAlpha), b = pixels[i + 3], a = s[3];
      for (let c = 0; c < 4; c++) {
        if (operator) {
          const [f, g] = operator(a, b);
          pixels[i + c] = Math.min(1, s[c] * f + pixels[i + c] * g);
        } else if (c === 3 || !a || !b) pixels[i + c] = s[c] + pixels[i + c] * (1 - a);
        else pixels[i + c] = s[c] * (1 - b) + pixels[i + c] * (1 - a) + a * b * blend(pixels[i + c] / b, s[c] / a);
      }
    }
  }
  createImageData(width, height) { return { width, height, data: new Uint8ClampedArray(width * height * 4) }; }
  getImageData(left, top, width, height) {
    const image = this.createImageData(width, height), { pixels, width: w } = this.canvas;
    for (let i = 0; i < image.data.length; i += 4) {
      const x = left + i / 4 % width, y = top + Math.floor(i / 4 / width);
      if (x < 0 || y < 0 || x >= w || y >= this.canvas.height) continue;
      const p = (y * w + x) * 4, a = pixels[p + 3];
      for (let c = 0; c < 3; c++) image.data[i + c] = a ? pixels[p + c] / a * 255 : 0;
      image.data[i + 3] = a * 255;
    }
    return image;
  }
  putImageData({ width, data }, left, top) {
    for (let i = 0; i < data.length; i += 4) {
      const p = ((top + Math.floor(i / 4 / width)) * this.canvas.width + left + i / 4 % width) * 4, a = data[i + 3] / 255;
      for (let c = 0; c < 3; c++) this.canvas.pixels[p + c] = data[i + c] / 255 * a;
      this.canvas.pixels[p + 3] = a;
    }
  }
}

class SoftCanvas {
  size = [0, 0];
  get width() { return this.size[0]; }
  get height() { return this.size[1]; }
  set width(value) { this.resize(value, this.height); }
  set height(value) { this.resize(this.width, value); }
  resize(...size) {
    this.size = size;
    this.pixels = new Float64Array(size[0] * size[1] * 4);
    this.context = null;
  }
  getContext() { return this.context ??= new SoftContext(this); }
}

export function softCanvas(width, height, color) {
  const canvas = new SoftCanvas();
  canvas.resize(width, height);
  if (color) {
    const ctx = canvas.getContext();
    ctx.save();
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }
  return canvas;
}

/** Install the browser globals the engine uses. `images` maps data URLs to soft canvases. */
export function useSoftCanvas(t, images = {}) {
  globalThis.document = { createElement: () => new SoftCanvas() };
  globalThis.Path2D = SoftPath;
  globalThis.ImageData = class { constructor(data, width, height) { Object.assign(this, { data, width, height }); } };
  globalThis.Image = class {
    set src(url) {
      this.url = url;
      const { width, height, pixels } = images[url];
      Object.assign(this, { width, height, naturalWidth: width, naturalHeight: height, pixels });
      this.onload();
    }
    get src() { return this.url; }
    async decode() {}
  };
  t.after(() => { for (const key of ['document', 'Path2D', 'ImageData', 'Image']) delete globalThis[key]; });
}
