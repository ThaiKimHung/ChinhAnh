// Layer styles on unassociated document RGB. Coverage stays in floating point
// and the isolated layer uses 16-bit channels, including its outer effects.
import { blendLimit } from './blendIf.js';
import { patternOf, patternSampler } from './pattern.js';

const clamp = x => Math.min(1, Math.max(0, x));
const word = x => Math.round(clamp(x) * 65535);
const active = effect => effect?.enabled && effect.present !== false;
const radians = angle => angle * Math.PI / 180;

const burn = (a, b) => a >= 1 ? 1 : b <= 0 ? 0 : 1 - Math.min(1, (1 - a) / b);
const dodge = (a, b) => a <= 0 ? 0 : b >= 1 ? 1 : Math.min(1, a / (1 - b));

// Backdrop a, source b. Modes with a canvas equivalent follow the W3C
// compositing formulas, so the 8-bit preview and this composite agree.
const separable = {
  multiply: (a, b) => a * b,
  screen: (a, b) => a + b - a * b,
  overlay: (a, b) => a < .5 ? 2 * a * b : 1 - 2 * (1 - a) * (1 - b),
  'hard light': (a, b) => b < .5 ? 2 * a * b : 1 - 2 * (1 - a) * (1 - b),
  'soft light': (a, b) => b <= .5 ? a - (1 - 2 * b) * a * (1 - a)
    : a + (2 * b - 1) * ((a <= .25 ? ((16 * a - 12) * a + 4) * a : Math.sqrt(a)) - a),
  darken: Math.min,
  lighten: Math.max,
  difference: (a, b) => Math.abs(a - b),
  exclusion: (a, b) => a + b - 2 * a * b,
  'color burn': burn,
  'color dodge': dodge,
  'linear dodge': (a, b) => a + b,
  'linear burn': (a, b) => a + b - 1,
  'vivid light': (a, b) => b <= .5 ? burn(a, 2 * b) : dodge(a, 2 * b - 1),
  'linear light': (a, b) => a + 2 * b - 1,
  'pin light': (a, b) => b <= .5 ? Math.min(a, 2 * b) : Math.max(a, 2 * b - 1),
  'hard mix': (a, b) => a + b >= 1 ? 1 : 0,
  subtract: (a, b) => a - b,
  divide: (a, b) => b > 0 ? a / b : a > 0 ? 1 : 0,
};

const mixed = [0, 0, 0];
const luma = (r, g, b) => .3 * r + .59 * g + .11 * b;
const range = (r, g, b) => Math.max(r, g, b) - Math.min(r, g, b);

// SetLum with ClipColor from the W3C specification.
function relight(r, g, b, light) {
  const shift = light - luma(r, g, b);
  const low = Math.min(r, g, b) + shift, high = Math.max(r, g, b) + shift;
  const k = low < 0 ? light / (light - low) : high > 1 ? (1 - light) / (high - light) : 1;
  mixed[0] = light + (r + shift - light) * k;
  mixed[1] = light + (g + shift - light) * k;
  mixed[2] = light + (b + shift - light) * k;
}

function resaturate(r, g, b, amount, light) {
  const low = Math.min(r, g, b), k = amount / (range(r, g, b) || 1);
  relight((r - low) * k, (g - low) * k, (b - low) * k, light);
}

const pick = (r, g, b) => { mixed[0] = r; mixed[1] = g; mixed[2] = b; };
const wholeColor = {
  hue: (r, g, b, x, y, z) => resaturate(x, y, z, range(r, g, b), luma(r, g, b)),
  saturation: (r, g, b, x, y, z) => resaturate(r, g, b, range(x, y, z), luma(r, g, b)),
  color: (r, g, b, x, y, z) => relight(x, y, z, luma(r, g, b)),
  luminosity: (r, g, b, x, y, z) => relight(r, g, b, luma(x, y, z)),
  'darker color': (r, g, b, x, y, z) => luma(x, y, z) < luma(r, g, b) ? pick(x, y, z) : pick(r, g, b),
  'lighter color': (r, g, b, x, y, z) => luma(x, y, z) > luma(r, g, b) ? pick(x, y, z) : pick(r, g, b),
};

export const blends16 = mode => !mode || mode === 'normal' || Object.hasOwn(separable, mode) || Object.hasOwn(wholeColor, mode);

// "atop" blends as if the target were opaque and keeps its coverage, as
// Photoshop does for clipped layers, adjustments and interior effects.
export function over(target, i, source, j, alpha, mode, atop) {
  if (alpha <= 0) return;
  const old = atop ? 1 : target[i + 3] / 65535;
  const remain = old * (1 - alpha), sum = remain + alpha;
  const one = old && separable[mode], all = old && wholeColor[mode];
  if (one) {
    for (let c = 0; c < 3; c++) mixed[c] = one(target[i + c] / 65535, source[j + c] / 65535);
  } else if (all) {
    all(target[i] / 65535, target[i + 1] / 65535, target[i + 2] / 65535,
      source[j] / 65535, source[j + 1] / 65535, source[j + 2] / 65535);
  }
  for (let c = 0; c < 3; c++) {
    let b = source[j + c];
    if (one || all) b = (1 - old) * b + old * 65535 * clamp(mixed[c]);
    target[i + c] = (target[i + c] * remain + b * alpha) / sum + .5;
  }
  if (!atop) target[i + 3] = sum * 65535 + .5;
}

function color(value = {}) {
  return ['r', 'g', 'b'].map(key => word(value['f' + key] ?? (value[key] ?? 0) / 255));
}

function ramp(stops, key, x) {
  if (!stops?.length) return x;
  let i = 0;
  while (i < stops.length - 1 && stops[i].location < x) i++;
  const a = stops[Math.max(0, i - 1)], b = stops[i];
  const t = clamp((x - a.location) / (b.location - a.location || 1));
  const mid = Math.max(.001, Math.min(.999, a.midpoint ?? .5));
  const f = t < mid ? .5 * t / mid : .5 + .5 * (t - mid) / (1 - mid);
  return a[key] * (1 - f) + b[key] * f;
}

function paint(effect, width, height, place) {
  const pattern = patternOf(effect);
  if (pattern) return patternSampler(pattern, place.page, place.anchor, place.scale);
  const { gradient } = effect;
  if (!gradient?.colorStops?.length) {
    const solid = [...color(effect.color), 1];
    return () => solid;
  }
  const stops = gradient.colorStops.map(stop => ({ ...stop, ...color(stop.color) }));
  const angle = radians(effect.angle ?? 0), dx = Math.cos(angle), dy = -Math.sin(angle);
  const scale = Math.max(.01, effect.scale ?? 1);
  const radius = (effect.type === 'radial' ? Math.min(width, height) :
    Math.abs(dx) * width + Math.abs(dy) * height) * scale / 2;
  const sample = [0, 0, 0, 1];
  return (x, y) => {
    x += .5 - (.5 + (effect.offset?.x ?? 0)) * width;
    y += .5 - (.5 + (effect.offset?.y ?? 0)) * height;
    let t = (dx * x + dy * y) / radius;
    switch (effect.type) {
      case 'reflected': t = Math.abs(t); break;
      case 'radial': t = Math.hypot(x, y) / radius; break;
      case 'angle': t = (2 - (Math.atan2(y, x) + angle) / (2 * Math.PI)) % 1; break;
      default: t = (1 + t) / 2;
    }
    t = clamp(effect.reverse ? 1 - t : t);
    for (let c = 0; c < 3; c++) sample[c] = ramp(stops, c, t);
    sample[3] = gradient.opacityStops?.length ? ramp(gradient.opacityStops, 'opacity', t) : 1;
    return sample;
  };
}

// Separable running sums or monotonic queues for blur, dilation and erosion.
// Only one line of scratch space is needed for in-place passes.
function spread(data, w, h, radius, kind) {
  const n = Math.max(w, h);
  const line = new Float32Array(n + radius * 2);
  const queue = kind ? new Int32Array(line.length) : null;
  const span = 2 * radius + 1;
  function pass(count, length, step, stride) {
    for (let y = 0; y < count; y++) {
      const start = y * stride;
      line.fill(0, radius + length);
      for (let x = 0; x < length; x++) line[x + radius] = data[start + x * step];
      let sum = 0, first = 0, end = 0;
      for (let i = 0; i < length + 2 * radius; i++) {
        if (kind) {
          if (first < end && queue[first] <= i - span) first++;
          while (first < end && kind * line[queue[end - 1]] <= kind * line[i]) end--;
          queue[end++] = i;
        } else {
          sum += line[i];
          if (i >= span) sum -= line[i - span];
        }
        if (i >= span - 1) data[start + (i - span + 1) * step] = kind ? line[queue[first]] : sum / span;
      }
    }
  }
  pass(h, w, 1, w);
  pass(w, h, w, 1);
}

const sizer = fx => s => Math.max(0, Math.min(512, (s?.value || 0) * (fx.scale ?? 1)));

/** How far from a pixel its styles depend on the layer. */
export function reach16({ effects: fx }) {
  const px = sizer(fx);
  const soft = [...(fx.dropShadow ?? []), ...(fx.innerShadow ?? []), fx.outerGlow, fx.innerGlow, fx.satin].filter(active);
  return 2 + Math.ceil(Math.max(0, ...soft.map(s => 2 * px(s.size) + px(s.distance)),
    ...(fx.stroke ?? []).filter(active).map(s => px(s.size)), active(fx.bevel) ? 2 * px(fx.bevel.size) + px(fx.bevel.soften) : 0));
}

/** A layer with its styles, isolated before its own opacity and blend mode. `child.page` is where the page starts. */
export function styled16(width, height, child, weight) {
  const fx = child.effects?.disabled ? {} : child.effects ?? {};
  const { imageData: source, left = 0, top = 0 } = child;
  const { page = { x: 0, y: 0 }, referencePoint: anchor = { x: 0, y: 0 } } = child;
  const place = { page: { x: page.x - left, y: page.y - top }, anchor, scale: fx.scale ?? 1 };
  const px = sizer(fx);
  const shadows = [...(fx.dropShadow ?? []), fx.outerGlow].filter(active);
  const strokes = (fx.stroke ?? []).filter(active);
  const bevel = active(fx.bevel) ? fx.bevel : null;
  const pad = Math.ceil(Math.max(0, ...shadows.map(s => 2 * px(s.size) + px(s.distance)),
    ...strokes.map(s => px(s.size)), bevel && bevel.style !== 'inner bevel' ? 2 * px(bevel.size) + px(bevel.soften) : 0));
  // The layer continues outside the document, where its styles must not see an edge.
  const reach = reach16({ effects: fx });
  const ox = Math.max(-reach, left - pad), oy = Math.max(-reach, top - pad);
  const w = Math.min(width + reach, left + source.width + pad) - ox;
  const h = Math.min(height + reach, top + source.height + pad) - oy;
  if (w <= 0 || h <= 0) return null;
  const alpha = new Float32Array(w * h);
  let local = new Uint16Array(w * h * 4);
  // With less than all of the artwork, what is inside its shape is put together as if the shape were solid, and cut out at the end.
  const fill = child.fillOpacity ?? 1, solid = fill < 1 ? new Uint16Array(w * h * 4) : null;
  let scratch;
  function shape(radius, kind = 0) {
    if (!radius) return alpha;
    scratch ??= new Float32Array(alpha.length);
    scratch.set(alpha);
    const size = Math.max(1, Math.round(radius / (kind ? 1 : 2)));
    spread(scratch, w, h, size, kind);
    if (!kind) spread(scratch, w, h, size, kind);
    return scratch;
  }
  const at = (data, x, y) => x < 0 || x >= w || y < 0 || y >= h ? 0 : data[y * w + x];
  function style(effect, amount, inside) {
    const sample = paint(effect, source.width, source.height, place);
    const contour = effect.contour?.curve?.map(p => ({ location: p.x / 255, value: p.y / 255 }));
    for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
      if (inside && !alpha[i]) continue;
      let value = clamp(amount(i, x, y));
      if (contour) value = ramp(contour, 'value', value);
      if (effect.invert) value = 1 - value;
      if (!value) continue;
      const ink = sample(x + ox - left, y + oy - top);
      const a = clamp(value * ink[3] * (effect.opacity ?? 1));
      over(inside && solid ? solid : local, 4 * i, ink, 0, a, effect.blendMode, inside && !solid);
    }
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const sx = x + ox - left, sy = y + oy - top;
    if (sx < 0 || sx >= source.width || sy < 0 || sy >= source.height) continue;
    const sample = source.data[4 * (sy * source.width + sx) + 3] / 65535;
    alpha[y * w + x] = sample * (weight ? weight(x + ox, y + oy) : 1);
  }
  function edge(effect, inside, satin = false) {
    const mask = shape(px(effect.size));
    const angle = radians(effect.angle ?? 120), distance = px(effect.distance);
    const dx = Math.round(Math.cos(angle) * distance), dy = -Math.round(Math.sin(angle) * distance);
    style(effect, (_, x, y) => {
      const a = at(mask, x + dx, y + dy);
      if (satin) return Math.abs(a - at(mask, x - dx, y - dy));
      return inside && effect.source !== 'center' ? 1 - a : a;
    }, inside);
  }
  function relief(inside) {
    const angle = (bevel.angle ?? 120) + (bevel.direction === 'down' ? 180 : 0) +
      (!inside && bevel.style !== 'pillow emboss' ? 180 : 0);
    const distance = px(bevel.size) * Math.min(1, (bevel.strength ?? 1) / 2) * Math.cos(radians(bevel.altitude ?? 30));
    const blur = px(bevel.size) * (bevel.technique === 'chisel hard' ? 0 : .6) + px(bevel.soften);
    for (const key of ['shadow', 'highlight']) edge({
      color: bevel[key + 'Color'], opacity: bevel[key + 'Opacity'], blendMode: bevel[key + 'BlendMode'],
      angle: angle + (key === 'shadow' ? 180 : 0), distance: { value: distance / (fx.scale || 1) },
      size: { value: blur / (fx.scale || 1) }, contour: bevel.contour,
    }, inside);
  }
  const showsThrough = s => solid && s.layerConceals === false;
  for (const s of shadows) if (!showsThrough(s)) edge(s, false);
  if (bevel && bevel.style !== 'inner bevel') relief(false);
  // Fills color the artwork before it covers the shadows, which show through translucent parts in their own color.
  const fills = [...(patternOf(fx.patternOverlay) ? [fx.patternOverlay] : []), ...(fx.gradientOverlay ?? []), ...(fx.solidFill ?? [])].filter(active)
    .map(effect => ({ effect, sample: paint(effect, source.width, source.height, place) }));
  const filled = new Uint16Array(4);
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    if (!alpha[i]) continue;
    const sx = x + ox - left, sy = y + oy - top, j = 4 * (sy * source.width + sx);
    for (let c = 0; c < 3; c++) filled[c] = source.data[j + c];
    filled[3] = word(fill);
    for (const { effect, sample } of fills) {
      const ink = sample(sx, sy);
      over(filled, 0, ink, 0, clamp(ink[3] * (effect.opacity ?? 1)), effect.blendMode, !solid);
    }
    if (solid) solid.set(filled, 4 * i);
    else over(local, 4 * i, filled, 0, alpha[i]);
  }
  if (active(fx.satin)) edge(fx.satin, true, true);
  for (const s of [...(fx.innerShadow ?? []), fx.innerGlow].filter(active)) edge(s, true);
  if (bevel && bevel.style !== 'outer bevel') relief(true);
  function strokeAll(outside, inside) {
    for (const stroke of strokes) {
      const radius = px(stroke.size) / (stroke.position === 'center' ? 2 : 1);
      if (!radius) continue;
      if (outside && stroke.position !== 'inside') {
        const grown = shape(radius, 1);
        style(stroke, i => grown[i] - alpha[i], false);
      }
      if (inside && stroke.position !== 'outside') {
        const shrunk = shape(radius, -1);
        style(stroke, i => (alpha[i] - shrunk[i]) / (solid ? alpha[i] : 1), true);
      }
    }
  }
  if (solid) {
    strokeAll(false, true);
    // Shadows and glows do not show through the shape, unless a shadow is set to.
    for (let i = 0; i < alpha.length; i++) {
      const j = 4 * i, a = local[j + 3] * (1 - alpha[i]), b = solid[j + 3] * alpha[i], sum = a + b;
      for (let c = 0; c < 3; c++) local[j + c] = sum ? (local[j + c] * a + solid[j + c] * b) / sum + .5 : 0;
      local[j + 3] = Math.min(65535, sum + .5);
    }
    const through = shadows.filter(showsThrough);
    if (through.length) {
      const front = local;
      local = new Uint16Array(front.length);
      for (const s of through) edge(s, false);
      for (let j = 0; j < front.length; j += 4) over(local, j, front, j, front[j + 3] / 65535);
    }
  }
  strokeAll(true, !solid);
  return { imageData: { width: w, height: h, data: local }, left: ox, top: oy };
}

/** Blend If for a pixel of 16-bit words on another one. */
export const limited16 = (limit, a, j, b, i, alpha) => limit(a[j] / 257, a[j + 1] / 257, a[j + 2] / 257, b[i] / 257, b[i + 1] / 257, b[i + 2] / 257, alpha);

export function place16(out, width, height, child, weight, atop) {
  const { imageData: source, left = 0, top = 0, blendMode } = child;
  const opacity = (child.opacity ?? 1) * (child.fillOpacity ?? 1), limit = blendLimit(child.blendIf);
  for (let y = Math.max(0, top); y < Math.min(height, top + source.height); y++) {
    for (let x = Math.max(0, left); x < Math.min(width, left + source.width); x++) {
      const i = (y * width + x) * 4, j = ((y - top) * source.width + x - left) * 4;
      if (!source.data[j + 3] || (atop && !out[i + 3])) continue;
      let alpha = source.data[j + 3] / 65535 * opacity * (weight ? weight(x, y) : 1);
      if (limit && alpha) alpha *= limited16(limit, source.data, j, out, i, atop ? 1 : out[i + 3] / 65535);
      over(out, i, source.data, j, alpha, blendMode, atop);
    }
  }
}

export function compositeEffects16(out, width, height, child, weight, atop) {
  if (child.hidden || child.opacity === 0) return;
  const { opacity, blendMode, blendIf } = child;
  const styled = styled16(width, height, child, weight);
  if (styled) place16(out, width, height, { ...styled, opacity, blendMode, blendIf }, null, atop);
}
