// Layer styles on unassociated document RGB. Coverage stays in floating point
// and the isolated layer uses 16-bit channels, including its outer effects.
const clamp = x => Math.min(1, Math.max(0, x));
const word = x => Math.round(clamp(x) * 65535);
const active = effect => effect?.enabled && effect.present !== false;
const radians = angle => angle * Math.PI / 180;

function blend(a, b, mode) {
  switch (mode) {
    case 'multiply': return a * b;
    case 'screen': return a + b - a * b;
    case 'overlay': return a < .5 ? 2 * a * b : 1 - 2 * (1 - a) * (1 - b);
    case 'hard light': return b < .5 ? 2 * a * b : 1 - 2 * (1 - a) * (1 - b);
    case 'darken': return Math.min(a, b);
    case 'lighten': return Math.max(a, b);
    case 'difference': return Math.abs(a - b);
    case 'linear dodge': return Math.min(1, a + b);
    default: return b;
  }
}

function over(target, i, source, j, alpha, mode) {
  if (alpha <= 0) return;
  const old = target[i + 3] / 65535;
  const remain = old * (1 - alpha);
  for (let c = 0; c < 3; c++) {
    const a = target[i + c] / 65535, b = source[j + c] / 65535;
    const mixed = (1 - old) * b + old * blend(a, b, mode);
    target[i + c] = word((a * remain + mixed * alpha) / (remain + alpha));
  }
  target[i + 3] = word(remain + alpha);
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

function paint(effect, width, height) {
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

export function compositeEffects16(out, width, height, child, weight) {
  if (child.hidden || child.opacity === 0) return;
  const fx = child.effects?.disabled ? {} : child.effects ?? {};
  const { imageData: source, left = 0, top = 0 } = child;
  const px = s => Math.max(0, Math.min(512, (s?.value || 0) * (fx.scale ?? 1)));
  const shadows = [...(fx.dropShadow ?? []), fx.outerGlow].filter(active);
  const strokes = (fx.stroke ?? []).filter(active);
  const bevel = active(fx.bevel) ? fx.bevel : null;
  const pad = Math.ceil(Math.max(0, ...shadows.map(s => 2 * px(s.size) + px(s.distance)),
    ...strokes.map(s => px(s.size)), bevel && bevel.style !== 'inner bevel' ? 2 * px(bevel.size) + px(bevel.soften) : 0));
  const ox = Math.max(0, left - pad), oy = Math.max(0, top - pad);
  const w = Math.min(width, left + source.width + pad) - ox;
  const h = Math.min(height, top + source.height + pad) - oy;
  if (w <= 0 || h <= 0) return;
  const alpha = new Float32Array(w * h);
  const local = new Uint16Array(w * h * 4);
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
    const sample = paint(effect, source.width, source.height);
    const contour = effect.contour?.curve?.map(p => ({ location: p.x / 255, value: p.y / 255 }));
    for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
      if (inside && !alpha[i]) continue;
      let value = clamp(amount(i, x, y));
      if (contour) value = ramp(contour, 'value', value);
      if (effect.invert) value = 1 - value;
      if (!value) continue;
      const ink = sample(x + ox - left, y + oy - top);
      const a = clamp(value * ink[3] * (effect.opacity ?? 1));
      if (inside) {
        for (let c = 0; c < 3; c++) {
          const old = local[4 * i + c] / 65535;
          local[4 * i + c] = word(old * (1 - a) + a * blend(old, ink[c] / 65535, effect.blendMode));
        }
      } else over(local, 4 * i, ink, 0, a, effect.blendMode);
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
  for (const s of shadows) edge(s, false);
  if (bevel && bevel.style !== 'inner bevel') relief(false);
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    if (!alpha[i]) continue;
    const j = 4 * ((y + oy - top) * source.width + x + ox - left);
    over(local, 4 * i, source.data, j, alpha[i] * (child.fillOpacity ?? 1));
  }
  for (const fill of [...(fx.gradientOverlay ?? []), ...(fx.solidFill ?? [])].filter(active)) style(fill, () => 1, true);
  if (active(fx.satin)) edge(fx.satin, true, true);
  for (const s of [...(fx.innerShadow ?? []), fx.innerGlow].filter(active)) edge(s, true);
  if (bevel && bevel.style !== 'outer bevel') relief(true);
  for (const stroke of strokes) {
    const radius = px(stroke.size) / (stroke.position === 'center' ? 2 : 1);
    if (!radius) continue;
    if (stroke.position !== 'inside') {
      const grown = shape(radius, 1);
      style(stroke, i => grown[i] - alpha[i], false);
    }
    if (stroke.position !== 'outside') {
      const shrunk = shape(radius, -1);
      style(stroke, i => alpha[i] - shrunk[i], true);
    }
  }
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    over(out, 4 * ((y + oy) * width + x + ox), local, 4 * i, local[4 * i + 3] / 65535 * (child.opacity ?? 1), child.blendMode);
  }
}
