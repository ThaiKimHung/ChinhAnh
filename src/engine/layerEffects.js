import { createBlankCanvas, drawAsOpaque } from './canvasUtils.js';
import { patternFill, patternOf } from './pattern.js';

export const effectNames = {
  dropShadow: 'Đổ bóng', stroke: 'Viền', outerGlow: 'Phát sáng', solidFill: 'Phủ màu',
  gradientOverlay: 'Phủ màu chuyển sắc', innerShadow: 'Bóng bên trong',
  innerGlow: 'Sáng mép trong', bevel: 'Dập nổi', satin: 'Bóng lụa (Satin)',
};

export const singleEffect = kind => ['outerGlow', 'innerGlow', 'bevel', 'satin', 'patternOverlay'].includes(kind);
export const pixels = value => ({ units: 'Pixels', value });

export const contours = {
  Linear: { label: 'Đều', points: [0, 255] },
  Cone: { label: 'Đỉnh sáng', points: [0, 255, 0] },
  Ring: { label: 'Viền sáng đôi', points: [0, 255, 0, 255, 0] },
  Rounded: { label: 'Mềm', points: [0, 115, 200, 240, 255] },
};

export function makeContour(name) {
  return { name, curve: contours[name].points.map((y, i, points) => ({
    x: Math.round(i * 255 / (points.length - 1)), y, curved: name === 'Rounded',
  })) };
}

export function contourTable(contour, invert = false) {
  const points = contour?.curve?.length ? contour.curve : makeContour('Linear').curve;
  return Uint8ClampedArray.from({ length: 256 }, (_, x) => {
    const i = points.findIndex(p => p.x >= x);
    const b = i < 0 ? points.at(-1) : points[i];
    const a = i > 0 ? points[i - 1] : b;
    const y = a.y + (b.y - a.y) * (x - a.x) / (b.x - a.x || 1);
    return invert ? 255 - y : y;
  });
}

/** Calls `read` with the context of a copy to read pixels from. Reading a canvas itself makes browsers move it off the GPU, and all that is drawn with it later slow. */
function withCopy(source, read) {
  const copy = createBlankCanvas(source.width, source.height);
  try {
    const ctx = copy.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(source, 0, 0);
    return read(ctx);
  } finally {
    copy.width = 0;
  }
}

function mapAlpha(ctx, contour, invert, surface, p) {
  if (!invert && !contour?.curve?.length) return;
  const table = contourTable(contour, invert);
  const { width, height } = surface;
  withCopy(ctx.canvas, copy => {
    for (let y = 0; y < height; y += 128) {
      const strip = copy.getImageData(p, p + y, width, Math.min(height - y, 128));
      for (let i = 3; i < strip.data.length; i += 4) strip.data[i] = table[strip.data[i]];
      copy.putImageData(strip, p, p + y);
    }
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.drawImage(copy.canvas, 0, 0);
    ctx.restore();
  });
}

export function defaultEffect(kind) {
  const common = {
    enabled: true, present: true, showInDialog: true, blendMode: 'normal',
    opacity: 1, color: { r: 255, g: 255, b: 255 },
  };
  switch (kind) {
    case 'satin':
      return { ...common, color: { r: 36, g: 20, b: 58 }, blendMode: 'multiply', opacity: 0.55,
        size: pixels(18), distance: pixels(24), angle: 35, antialiased: true, invert: false,
        contour: makeContour('Cone') };
    case 'innerShadow':
      return { ...common, color: { r: 0, g: 0, b: 0 }, blendMode: 'multiply', opacity: 0.6,
        size: pixels(12), distance: pixels(8), angle: 120, useGlobalLight: false, choke: pixels(0) };
    case 'innerGlow':
      return { ...common, size: pixels(22), blendMode: 'screen', technique: 'softer',
        source: 'edge', range: 0.5, opacity: 0.8, choke: pixels(0) };
    case 'bevel':
      return { enabled: true, present: true, showInDialog: true, style: 'inner bevel',
        technique: 'smooth', size: pixels(10), soften: pixels(2), strength: 1, direction: 'up',
        useGlobalLight: false, angle: 120, altitude: 30, highlightColor: common.color,
        shadowColor: { r: 0, g: 0, b: 0 }, highlightOpacity: 0.8, shadowOpacity: 0.65,
        highlightBlendMode: 'screen', shadowBlendMode: 'multiply' };
    case 'gradientOverlay':
      return { enabled: true, present: true, showInDialog: true, blendMode: 'normal', opacity: 1,
        angle: 90, scale: 1, align: true, reverse: false, type: 'linear',
        gradient: { type: 'solid', name: 'Hoàng hôn', smoothness: 1, colorStops: [
          { location: 0, midpoint: 0.5, color: { r: 225, g: 63, b: 99 } },
          { location: 1, midpoint: 0.5, color: { r: 255, g: 194, b: 87 } },
        ], opacityStops: [0, 1].map(location => ({ location, midpoint: 0.5, opacity: 1 })) } };
    case 'patternOverlay': // only of an opened PSD, which has the picture
      return { enabled: true, present: true, showInDialog: true, blendMode: 'normal', opacity: 1, scale: 1, align: true };
    case 'dropShadow':
      return { ...common, color: { r: 0, g: 0, b: 0 }, blendMode: 'multiply', opacity: 0.55,
        size: pixels(16), distance: pixels(10), angle: 120, useGlobalLight: false,
        layerConceals: true, choke: pixels(0) };
    case 'stroke':
      return { ...common, size: pixels(5), position: 'outside', fillType: 'color' };
    case 'outerGlow':
      return { ...common, size: pixels(24), blendMode: 'screen', technique: 'softer',
        color: { r: 255, g: 208, b: 70 }, range: 0.5, opacity: 0.85, choke: pixels(0) };
    case 'solidFill':
      return { ...common, color: { r: 245, g: 163, b: 35 }, opacity: 0.5 };
  }
}

// A PSD can have multiple strokes or shadows. Keep extra instances and any
// unsupported data (contours, gradients, bevels, etc.) untouched.
export function editEffect(effects, kind, changes, index = 0) {
  const single = singleEffect(kind);
  const current = single ? effects?.[kind] : effects?.[kind]?.[index];
  const updated = { ...(current ?? defaultEffect(kind)), ...changes };
  const entries = [...(single ? [] : effects?.[kind] ?? [])];
  entries[index] = updated;
  return { ...effects, disabled: false, [kind]: single ? updated : entries };
}

export function hexColor(color) {
  return '#' + ['r', 'g', 'b'].map(k => {
    const channel = color?.[k] ?? (color?.['f' + k] ?? 0) * 255;
    return Math.min(255, Math.max(0, Math.round(channel))).toString(16).padStart(2, '0');
  }).join('');
}

/**
 * The same styles for the document at another size, as styledSurface scales them.
 * Choke stays: Photoshop stores that percentage in a field for pixels.
 */
export function scaleEffects(effects, factor) {
  if (!effects || factor === 1) return effects;
  const resize = effect => {
    if (!effect || typeof effect !== 'object') return effect;
    const result = { ...effect };
    for (const key of ['size', 'distance', 'soften']) {
      if (effect[key]) result[key] = { ...effect[key], value: effect[key].value * factor };
    }
    return result;
  };
  const pattern = paint => paint && { ...paint, scale: (paint.scale ?? 1) * factor,
    ...(paint.phase && { phase: { x: paint.phase.x * factor, y: paint.phase.y * factor } }) };
  const scaled = Object.fromEntries(Object.entries(effects).map(([kind, value]) =>
    [kind, Array.isArray(value) ? value.map(resize) : resize(value)]));
  if (scaled.patternOverlay) scaled.patternOverlay = pattern(scaled.patternOverlay);
  if (scaled.stroke) scaled.stroke = scaled.stroke.map(stroke => stroke.pattern ? { ...stroke, pattern: pattern(stroke.pattern) } : stroke);
  return scaled;
}

const enabled = fx => fx?.enabled && fx.present !== false;
const limit = value => Math.max(0, Math.min(512, value || 0));

const enabledStyles = fx => !fx || fx.disabled ? [] : Object.entries(fx).filter(([kind, value]) => kind !== 'patternOverlay' || patternOf(value)).flatMap(([, value]) => value).filter(enabled);
export const hasStyles = fx => enabledStyles(fx).length > 0;

/** The patterns that effects paint with. */
export const patternsIn = fx => enabledStyles(fx).map(patternOf).filter(Boolean);

/** How far from a pixel its styles depend on the layer, at a scale. */
export const styleReach = (fx, scale) => Math.ceil(Math.max(0, ...enabledStyles(fx).map(({ size, distance, soften }) =>
  [size, size, distance, soften].reduce((sum, value) => sum + limit(value?.value * scale * (fx.scale ?? 1)), 0))));

// Alpha has no minimum or maximum on a canvas, so the many copies of translucent artwork would add up to an outline all
// over it. Colors have, and the outline is where the shape differs from the lowest or highest alpha around.
function translucentOutline(ctx, source, x, y, radius, inside) {
  const { width, height } = ctx.canvas, canvas = createBlankCanvas(width, height), spread = createBlankCanvas(width, height);
  try {
    const shape = canvas.getContext('2d'), around = spread.getContext('2d');
    shape.drawImage(source, x, y);
    shape.globalCompositeOperation = 'source-in';
    shape.fillStyle = '#fff';
    shape.fillRect(0, 0, width, height);
    shape.globalCompositeOperation = 'destination-over';
    shape.fillStyle = '#000';
    shape.fillRect(0, 0, width, height);
    around.drawImage(canvas, 0, 0);
    around.globalCompositeOperation = inside ? 'darken' : 'lighten';
    eachStep(radius, (dx, dy) => around.drawImage(canvas, dx, dy));
    around.globalCompositeOperation = 'difference';
    around.drawImage(canvas, 0, 0);
    for (let top = 0; top < height; top += 128) {
      const strip = around.getImageData(0, top, width, Math.min(height - top, 128)), { data } = strip;
      for (let i = 0; i < data.length; i += 4) data[i + 3] = data[i];
      ctx.putImageData(strip, 0, top);
    }
  } finally {
    canvas.width = 0;
    spread.width = 0;
  }
}

// The smooth edges of solid artwork are steep, also those of small letters and of a cutout shown larger than it is. A see-through
// part has a square of three by three pixels with the same alpha in it, a soft one of five by five that are almost the same.
// Nearly clear and nearly solid pixels do not count: smoothing leaves wide bands of them along an enlarged edge.
const hasTranslucentPart = source => withCopy(source, ctx => {
  const { width, height } = source, rows = Math.max(1, Math.floor(524288 / width));
  const above = new Uint8Array(width), even = new Uint8Array(width), soft = new Uint8Array(width); // the alpha above, and how many like it before that
  for (let top = 0; top < height; top += rows) {
    const { data } = ctx.getImageData(0, top, width, Math.min(rows, height - top));
    for (let i = 3, x = 0, evenRun = 0, softRun = 0; i < data.length; i += 4) {
      const a = data[i];
      if (a > 31 && a < 224) {
        const up = Math.abs(a - above[x]), before = x ? Math.abs(a - data[i - 4]) : 255;
        even[x] = up <= 1 ? Math.min(2, even[x] + 1) : 0;
        soft[x] = up <= 8 ? Math.min(4, soft[x] + 1) : 0;
        evenRun = even[x] === 2 && before <= 1 ? evenRun + 1 : 0;
        softRun = soft[x] === 4 && before <= 8 ? softRun + 1 : 0;
        if (evenRun === 2 || softRun === 4) return true;
      } else even[x] = soft[x] = evenRun = softRun = 0;
      above[x] = a;
      if (++x === width) x = evenRun = softRun = 0;
    }
  }
  return false;
});

// Changes the pixels of a canvas some rows at a time.
function eachStrip(ctx, change) {
  const { width, height } = ctx.canvas, rows = Math.max(1, Math.floor(524288 / width));
  for (let top = 0; top < height; top += rows) {
    const strip = ctx.getImageData(0, top, width, Math.min(rows, height - top));
    change(strip.data, top, strip.height);
    ctx.putImageData(strip, 0, top);
  }
}

function eachStep(radius, draw) {
  const steps = Math.min(48, Math.max(8, Math.ceil(radius * 0.8) * 4));
  for (let i = 0; i < steps; i++) {
    const angle = i * Math.PI * 2 / steps;
    draw(Math.cos(angle) * radius, Math.sin(angle) * radius);
  }
}

function outline(ctx, source, x, y, radius, inside) {
  ctx.drawImage(source, x, y);
  // Intersection of translated silhouettes erodes the alpha; union expands it.
  ctx.globalCompositeOperation = inside ? 'destination-in' : 'source-over';
  eachStep(radius, (dx, dy) => ctx.drawImage(source, x + dx, y + dy));
  ctx.globalCompositeOperation = inside ? 'source-out' : 'destination-out';
  ctx.drawImage(source, x, y);
}

function gradientPaint(ctx, effect, { left = 0, top = 0, width, height }, p) {
  const radial = effect.type === 'radial';
  const angle = (effect.angle ?? 0) * Math.PI / 180;
  const dx = Math.cos(angle), dy = -Math.sin(angle);
  const x = p + left + (0.5 + (effect.offset?.x ?? 0)) * width;
  const y = p + top + (0.5 + (effect.offset?.y ?? 0)) * height;
  const span = radial ? Math.min(width, height) : Math.abs(dx) * width + Math.abs(dy) * height;
  const radius = span * Math.max(0.01, effect.scale ?? 1) / 2;
  const make = (stops, paint) => {
    const conic = effect.type === 'angle' && ctx.createConicGradient;
    const gradient = radial ? ctx.createRadialGradient(x, y, 0, x, y, radius)
      : conic ? ctx.createConicGradient(-angle, x, y)
      : ctx.createLinearGradient(x - dx * radius, y - dy * radius, x + dx * radius, y + dy * radius);
    for (const stop of stops) {
      const t = Math.min(1, Math.max(0, effect.reverse ? 1 - stop.location : stop.location));
      if (effect.type === 'reflected') {
        gradient.addColorStop((1 - t) / 2, paint(stop));
        gradient.addColorStop((1 + t) / 2, paint(stop));
      } else gradient.addColorStop(conic ? 1 - t : t, paint(stop));
    }
    return gradient;
  };
  const { opacityStops, colorStops } = effect.gradient;
  if (opacityStops?.some(stop => stop.opacity < 1)) {
    ctx.fillStyle = make(opacityStops, stop => 'rgba(0,0,0,' + stop.opacity + ')');
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  }
  return make(colorStops, stop => hexColor(stop.color));
}

/** Approximate PSD styles on isolated pixels, on a page this wide. Returns a new canvas with room around the surface, or the
 * surface itself without styles. Gradients span `layer.area` of the surface, or all of it.
 * Patterns lie on the page: `page` is the matrix from there to the surface, `anchor` where those linked with the layer start.
 * `layer.fill` is how much of the artwork shows, in percent. As in Photoshop it leaves the styles alone.
 * `layer.translucent` tells that parts of the artwork were drawn with less than full opacity, however small they are. */
export function styledSurface(layer, surface, pageWidth, { page = [1, 0, 0, 1, 0, 0], anchor = { x: 0, y: 0 } } = {}) {
  const fx = layer.effects;
  const shadows = [...(fx?.dropShadow ?? []), fx?.outerGlow].filter(enabled);
  const strokes = (fx?.stroke ?? []).filter(enabled);
  const fills = [...(patternOf(fx?.patternOverlay) ? [fx.patternOverlay] : []), ...(fx?.gradientOverlay ?? []).filter(f => f.gradient?.colorStops?.length),
    ...(fx?.solidFill ?? [])].filter(enabled);
  const inner = [...(fx?.innerShadow ?? []), fx?.innerGlow].filter(enabled);
  const bevel = enabled(fx?.bevel) ? fx.bevel : null;
  const satin = enabled(fx?.satin) ? fx.satin : null;
  const masked = strokes.length || fills.length || inner.length || bevel || satin;
  if (fx?.disabled || !(shadows.length || masked)) return { canvas: surface, padding: 0 };
  const scale = (fx.scale ?? 1) * (layer.effectWidth ? pageWidth / layer.effectWidth : 1);
  const px = size => limit(size?.value * scale);
  const outerBevel = bevel && ['outer bevel', 'emboss', 'pillow emboss'].includes(bevel.style);
  const padding = Math.ceil(Math.max(outerBevel ? 2 * px(bevel.size) + px(bevel.soften) : 0,
    ...shadows.map(s => px(s.size) * 2 + px(s.distance)), ...strokes.map(s => px(s.size))));
  const width = surface.width + 2 * padding, height = surface.height + 2 * padding;
  const result = createBlankCanvas(width, height);
  const buffer = masked ? createBlankCanvas(width, height) : null;
  // With less than all of the artwork, what is inside its shape is put together as if the shape were solid, and cut out at the end.
  const fill = (layer.fill ?? 100) / 100, inside = fill < 1 ? createBlankCanvas(width, height) : null;
  let done = false;
  try {
    const target = result.getContext('2d');
    const mask = buffer?.getContext('2d');
    const p = padding;
    const translucent = strokes.length && (layer.translucent || hasTranslucentPart(surface));
    const core = inside?.getContext('2d') ?? target;
    core.drawImage(surface, p, p);
    if (inside) eachStrip(core, data => {
      for (let i = 3; i < data.length; i += 4) if (data[i]) data[i] = 255 * fill;
    });
    for (const paint of fills) tint(paint);
    // Shadows go below the artwork. Drawn first, they would be filled as well.
    target.globalCompositeOperation = 'destination-over';
    const showsThrough = shadow => inside && shadow.layerConceals === false;
    for (const shadow of [...shadows].reverse()) if (!showsThrough(shadow)) cast(shadow);
    function cast(shadow) {
      const angle = (shadow.angle ?? 120) * Math.PI / 180;
      const distance = px(shadow.distance);
      target.save();
      target.shadowColor = hexColor(shadow.color);
      target.shadowBlur = px(shadow.size);
      // Place the silhouette outside the bitmap so only the shadow is painted.
      target.shadowOffsetX = width - distance * Math.cos(angle);
      target.shadowOffsetY = distance * Math.sin(angle);
      target.globalAlpha = shadow.opacity ?? 1;
      target.drawImage(surface, p - width, p);
      target.restore();
    }
    target.globalCompositeOperation = 'source-over';
    function tint(effect, radius, inner) {
      mask.save();
      mask.clearRect(0, 0, width, height);
      if (radius) (translucent ? translucentOutline : outline)(mask, surface, p, p, radius, inner);
      else mask.fillRect(0, 0, width, height); // cut to the artwork below, once, or translucent pixels would keep some of their own color
      mask.globalCompositeOperation = 'source-in';
      const pattern = patternOf(effect);
      mask.fillStyle = pattern ? patternFill(mask, pattern, [...page.slice(0, 4), page[4] + p, page[5] + p], anchor, scale)
        : effect.gradient?.colorStops?.length
        ? gradientPaint(mask, radius ? { ...effect.gradient, type: effect.gradient.style, gradient: effect.gradient,
          scale: (effect.gradient.scale ?? 100) / 100 } : effect, layer.area ?? surface, p)
        : hexColor(effect.color);
      mask.fillRect(0, 0, width, height);
      mask.restore();
      if (radius) return put(effect.opacity, inner ? 'source-atop' : 'source-over', !inner);
      const mode = effect.blendMode && effect.blendMode !== 'normal' && effect.blendMode.replaceAll(' ', '-');
      if (inside) solidFill(mode || 'source-over');
      else if (mode) drawAsOpaque(target, () => solidFill(mode));
      else solidFill('source-atop');
      function solidFill(operation) {
        core.save();
        core.globalAlpha = effect.opacity ?? 1;
        core.globalCompositeOperation = operation; // unknown ones stay normal
        core.drawImage(buffer, 0, 0);
        core.restore();
      }
    }
    // Puts what is in the buffer on the artwork, or around it.
    function put(opacity = 1, operation, outside) {
      const ctx = outside ? target : core;
      if (inside && !outside) {
        // The buffer was cut to the artwork, which is done for all of the inside later.
        eachStrip(mask, (data, top, rows) => {
          const shape = shapeOf(top, rows);
          for (let i = 3; i < data.length; i += 4) if (data[i] && shape[i] < 255) data[i] = shape[i] ? data[i] * 255 / shape[i] : 0;
        });
        if (operation === 'source-atop') operation = 'source-over';
      }
      ctx.save();
      ctx.globalAlpha = opacity;
      ctx.globalCompositeOperation = operation;
      ctx.drawImage(buffer, 0, 0);
      ctx.restore();
    }
    // The pixels of the artwork at some rows of the result.
    function shapeOf(top, rows) {
      return surface.getContext('2d').getImageData(-p, top - p, width, rows).data;
    }
    if (satin) {
      // Compare the two offset, softened silhouettes, then remap their
      // difference through the PSD contour and clip to the artwork.
      const angle = (satin.angle ?? 0) * Math.PI / 180;
      mask.save();
      mask.clearRect(0, 0, width, height);
      mask.shadowBlur = px(satin.size);
      mask.shadowColor = '#000';
      for (const sign of [1, -1]) {
        mask.shadowOffsetX = width + sign * Math.cos(angle) * px(satin.distance);
        mask.shadowOffsetY = -sign * Math.sin(angle) * px(satin.distance);
        mask.drawImage(surface, p - width, p);
        mask.globalCompositeOperation = 'xor';
      }
      mask.restore();
      mapAlpha(mask, satin.contour, satin.invert, surface, p);
      mask.save();
      mask.globalCompositeOperation = 'destination-in';
      mask.drawImage(surface, p, p);
      mask.globalCompositeOperation = 'source-in';
      mask.fillStyle = hexColor(satin.color);
      mask.fillRect(0, 0, width, height);
      mask.restore();
      put(satin.opacity, satin.blendMode === 'multiply' ? 'multiply' : 'source-atop');
    }
    // Subtract the offset, blurred silhouette from the original alpha. Opposite
    // offsets give the light and dark edges of a raised or recessed bevel.
    function edge(color, opacity, angle, distance, blur, center = false, contour, outside = false) {
      const a = angle * Math.PI / 180;
      mask.save();
      mask.clearRect(0, 0, width, height);
      if (!center && !outside) mask.drawImage(surface, p, p);
      mask.globalCompositeOperation = center || outside ? 'source-over' : 'destination-out';
      mask.shadowColor = '#000';
      mask.shadowBlur = blur;
      mask.shadowOffsetX = width - distance * Math.cos(a);
      mask.shadowOffsetY = distance * Math.sin(a);
      mask.drawImage(surface, p - width, p);
      mask.restore();
      mask.save();
      if (!outside) mapAlpha(mask, contour, false, surface, p);
      if (center || outside || contour) {
        mask.globalCompositeOperation = outside ? 'destination-out' : 'destination-in';
        mask.drawImage(surface, p, p);
      }
      mask.globalCompositeOperation = 'source-in';
      mask.fillStyle = hexColor(color);
      mask.fillRect(0, 0, width, height);
      mask.restore();
      put(opacity, outside ? 'destination-over' : 'source-atop', outside);
    }
    for (const s of inner) {
      edge(s.color ?? s.gradient?.colorStops?.[0]?.color, s.opacity ?? 1, s.angle ?? 120,
        px(s.distance), px(s.size), s.source === 'center', s.contour);
    }
    if (bevel && px(bevel.size)) {
      const angle = (bevel.angle ?? 120) + (bevel.direction === 'down' ? 180 : 0);
      const elevation = Math.cos((bevel.altitude ?? 30) * Math.PI / 180);
      const depth = px(bevel.size) * Math.min(1, (bevel.strength ?? 1) / 2) * elevation;
      const softness = bevel.technique === 'chisel hard' ? 0 : bevel.technique === 'chisel soft' ? 0.25 : 0.6;
      const blur = px(bevel.size) * softness + px(bevel.soften);
      function relief(light, outside) {
        edge(bevel.shadowColor, bevel.shadowOpacity ?? 0.75, light + 180, depth, blur, false, bevel.contour, outside);
        edge(bevel.highlightColor ?? { r: 255, g: 255, b: 255 }, bevel.highlightOpacity ?? 0.75, light, depth, blur, false, bevel.contour, outside);
      }
      if (bevel.style !== 'outer bevel') relief(angle, false);
      if (outerBevel) relief(angle + (bevel.style === 'pillow emboss' ? 0 : 180), true);
    }
    const strokeWidth = stroke => px(stroke.size) / (stroke.position === 'center' ? 2 : 1);
    if (inside) {
      for (const stroke of strokes) if (strokeWidth(stroke) && stroke.position !== 'outside') tint(stroke, strokeWidth(stroke), true);
      core.globalCompositeOperation = 'destination-in';
      core.drawImage(surface, p, p);
      // Shadows and glows do not show through the shape, unless a shadow is set to.
      target.globalCompositeOperation = 'destination-out';
      target.drawImage(surface, p, p);
      target.globalCompositeOperation = 'lighter';
      target.drawImage(inside, 0, 0);
      target.globalCompositeOperation = 'destination-over';
      for (const shadow of [...shadows].reverse()) if (showsThrough(shadow)) cast(shadow);
      target.globalCompositeOperation = 'source-over';
    }
    for (const stroke of strokes) {
      if (!strokeWidth(stroke)) continue;
      if (stroke.position !== 'inside') tint(stroke, strokeWidth(stroke), false);
      if (!inside && stroke.position !== 'outside') tint(stroke, strokeWidth(stroke), true);
    }
    done = true;
    return { canvas: result, padding };
  } finally {
    if (!done) result.width = 0;
    if (buffer) buffer.width = 0;
    if (inside) inside.width = 0;
  }
}
