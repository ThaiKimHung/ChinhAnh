import { createLayer } from './layers.js';
import { isSupportedCanvasSize } from './exportImage.js';

const BEYOND = 512; // pixels around the page in which soft shapes go on, for when they are moved in

function hex(color) {
  const channels = color?.r != null ? [color.r, color.g, color.b]
    : color?.fr != null ? [color.fr, color.fg, color.fb].map(x => x * 255)
    : Array(3).fill(color?.k ?? 0);
  return '#' + channels.map(x => Math.min(255, Math.max(0, Math.round(x))).toString(16).padStart(2, '0')).join('');
}

function solid(value) {
  const n = parseInt(value.slice(1), 16);
  return { type: 'color', color: { r: n >> 16, g: (n >> 8) & 255, b: n & 255 } };
}

// PSD knots contain incoming handle, anchor, outgoing handle in document pixels.
function mapPaths(paths, map) {
  return paths.map(path => ({ ...path, knots: path.knots.map(knot => {
    const p = knot.points;
    return { ...knot, points: [...map(p[0], p[1]), ...map(p[2], p[3]), ...map(p[4], p[5])] };
  }) }));
}

function shapePaths(ellipse) {
  const k = (Math.SQRT2 - 1) * 2 / 3;
  const points = ellipse ? [
    [.5-k, 0, .5, 0, .5+k, 0], [1, .5-k, 1, .5, 1, .5+k],
    [.5+k, 1, .5, 1, .5-k, 1], [0, .5+k, 0, .5, 0, .5-k],
  ] : [[0,0], [1,0], [1,1], [0,1]].map(p => [...p, ...p, ...p]);
  return [{ open: false, operation: 'combine', fillRule: 'non-zero',
    knots: points.map(points => ({ linked: ellipse, points })) }];
}

export function editablePath(layer) {
  if (layer.nativeVector) return layer.nativeVector;
  // A new rectangle or ellipse starts in a unit square. Its frame applies
  // positioning, rotation and scale when drawn or written to PSD.
  return {
    left: 0, top: 0, w: 1, h: 1,
    mask: { paths: shapePaths(layer.type === 'ellipse') },
    color: layer.color, fill: solid(layer.color),
  };
}

export function moveAnchor(layer, pathIndex, knotIndex, dx, dy) {
  const v = editablePath(layer);
  const paths = v.mask.paths.map((path, i) => i !== pathIndex ? path : {
    ...path,
    knots: path.knots.map((knot, j) => {
      if (j !== knotIndex) return knot;
      const [x, y] = knot.points.slice(2, 4);
      const mx = Math.min(v.left + v.w - x, Math.max(v.left - x, dx * v.w / 100));
      const my = Math.min(v.top + v.h - y, Math.max(v.top - y, dy * v.h / 100));
      return { ...knot, points: knot.points.map((p, n) => p + (n % 2 ? my : mx)) };
    }),
  });
  return { ...layer, nativeVector: { ...v, origin: undefined, mask: { ...v.mask, paths } } };
}

/** Whether a shape is one color cut out by its path, so that feather and density of the path can be shown. */
export const isPlainShape = ({ vectorFill, vectorStroke }) => vectorFill?.type === 'color' && !vectorStroke?.strokeEnabled && vectorStroke?.fillEnabled !== false;

/** Feather and density of the path of a shape drawn `w` by `h` pixels large, or null if it has none that can be shown. */
export function softPath({ nativeVector: v }, w, h) {
  const { feather = 0, density = 1, disable, paths } = v?.mask ?? {};
  // Without a path the color is everywhere, and has no edge.
  return !disable && paths?.length > 0 && (feather > 0 || density < 1) && isPlainShape({ vectorFill: v.fill, vectorStroke: v.stroke }) ? { feather: feather * Math.min(w / v.w, h / v.h), density } : null;
}

// The file has the path of a turned shape as it lies on the page. Turned back, if it still fits the frame `box` it had when it
// was saved here, the layer is as it was, and so is the mask that was painted in that frame.
function turnedBack(mask, box, width, height) {
  if (!box?.rotation || !mask?.paths.length) return null;
  const angle = -box.rotation * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle), x = box.x * width / 100, y = box.y * height / 100;
  const halfWidth = box.width * width / 200 + 1, halfHeight = box.height * height / 200 + 1;
  const paths = mapPaths(mask.paths, (px, py) => [x + c * (px - x) - s * (py - y), y + s * (px - x) + c * (py - y)]);
  return paths.every(({ knots }) => knots.every(({ points: [, , px, py] }) => Math.abs(px - x) <= halfWidth && Math.abs(py - y) <= halfHeight)) ? paths : null;
}

/** The layer for a shape of a PSD. `box` is the frame it had when it was saved here. */
export function importVector(node, width, height, box) {
  if (!node.vectorFill && !node.vectorStroke) return null;
  let mask = node.vectorMask;
  const turned = turnedBack(mask, box, width, height), paths = mask?.paths ?? [];
  if (turned) mask = { ...mask, paths: turned };
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const path of paths) for (const { points } of path.knots) {
    if (points.length !== 6 || !points.every(Number.isFinite)) return null;
    for (let i = 0; i < 6; i += 2) {
      left = Math.min(left, points[i]); right = Math.max(right, points[i]);
      top = Math.min(top, points[i+1]); bottom = Math.max(bottom, points[i+1]);
    }
  }
  const outline = [left, top, right, bottom];
  // A rendered bound includes stroke bleed and is also the reference for raster masks.
  const drawn = node.right > node.left && node.bottom > node.top;
  if (drawn) {
    ({ left, top, right, bottom } = node);
  } else if (!(right > left && bottom > top)) {
    left = top = 0; right = width; bottom = height;
  }
  const kept = box && { left: (box.x - box.width / 2) * width / 100, top: (box.y - box.height / 2) * height / 100, right: (box.x + box.width / 2) * width / 100, bottom: (box.y + box.height / 2) * height / 100 };
  if (turned || (kept && drawn && !box.rotation && left >= kept.left - 1 && top >= kept.top - 1 && right <= kept.right + 1 && bottom <= kept.bottom + 1)) {
    // Saved here before: its mask is painted in this frame, of which the file leaves out empty rows.
    ({ left, top, right, bottom } = kept);
  } else if (mask && !mask.disable && (mask.feather > 0 || mask.density < 1) && isPlainShape(node)) {
    // The color fills the page, and shows as far as the soft edge goes, or everywhere if the path does not hide all around it. What is far
    // beyond the page is left out, and all of it if the frame gets too large to draw.
    const reach = Math.ceil((mask.feather || 0) * 3.5), all = mask.density < 1 || mask.invert || mask.fillStartsWithAllPixels || !(outline[2] >= outline[0]);
    const within = (value, size, beyond) => Math.max(-beyond, Math.min(size + beyond, value)) || 0; // not -0
    for (const beyond of [BEYOND, 0]) {
      const soft = [within(Math.floor(outline[0] - reach), width, beyond), within(Math.floor(outline[1] - reach), height, beyond),
        within(Math.ceil(outline[2] + reach), width, beyond), within(Math.ceil(outline[3] + reach), height, beyond)];
      const frame = all ? [Math.min(0, soft[0]), Math.min(0, soft[1]), Math.max(width, soft[2]), Math.max(height, soft[3])] : soft;
      if (!(frame[2] > frame[0] && frame[3] > frame[1])) break; // nothing of it is near the page
      [left, top, right, bottom] = frame;
      if (isSupportedCanvasSize({ width: right - left, height: bottom - top })) break;
    }
  }
  const w = right - left, h = bottom - top;
  const color = hex(node.vectorFill?.color ?? node.vectorFill?.colorStops?.[0]?.color);
  const frame = { x: (left + right) * 50 / width, y: (top + bottom) * 50 / height, width: w * 100 / width, height: h * 100 / height };
  const nativeVector = {
    mask, fill: node.vectorFill, stroke: node.vectorStroke, origin: node.vectorOrigination,
    frame, color, width, height, left, top, w, h,
  };
  return createLayer('rect', { ...frame, ...(turned && { rotation: box.rotation }), color, name: node.name || 'Hình vector', nativeVector });
}

function unchanged(layer, v, width, height) {
  return v && !layer.rotation && width === v.width && height === v.height &&
    Object.keys(v.frame).every(key => layer[key] === v.frame[key]);
}

function fillFor(layer) {
  const v = layer.nativeVector;
  return v && v.color === layer.color ? v.fill : solid(layer.color);
}

export function exportVector(layer, width, height) {
  if (!['rect', 'ellipse'].includes(layer.type)) return {};
  const v = layer.nativeVector;
  const data = { vectorFill: fillFor(layer) };
  if (v?.stroke) data.vectorStroke = v.stroke;
  if (unchanged(layer, v, width, height)) {
    if (v.mask) data.vectorMask = v.mask;
    if (v.origin) data.vectorOrigination = v.origin;
    return data;
  }

  const angle = layer.rotation * Math.PI / 180;
  const c = Math.cos(angle), s = Math.sin(angle);
  const paths = v?.mask?.paths ?? shapePaths(layer.type === 'ellipse');
  const w = width * layer.width / 100, h = height * layer.height / 100;
  const ox = width * layer.x / 100, oy = height * layer.y / 100;
  const transformed = mapPaths(paths, (px, py) => {
    const x = ((v?.mask ? (px - v.left) / v.w : px) - .5) * w;
    const y = ((v?.mask ? (py - v.top) / v.h : py) - .5) * h;
    return [ox + c*x - s*y, oy + s*x + c*y];
  });
  data.vectorMask = { ...v?.mask, ...(v?.mask?.feather && { feather: v.mask.feather * Math.min(w / v.w, h / v.h) }), paths: transformed };
  if (v?.stroke?.lineWidth) {
    const scale = Math.min(w / v.w, h / v.h);
    data.vectorStroke = { ...v.stroke, lineWidth: { ...v.stroke.lineWidth, value: v.stroke.lineWidth.value * scale } };
  }
  return data;
}

function paint(ctx, content, w, h) {
  if (content?.type !== 'solid' || !content.colorStops?.length) return hex(content?.color);
  const a = (content.angle ?? 0) * Math.PI / 180;
  const dx = Math.cos(a), dy = -Math.sin(a);
  const radius = (Math.abs(dx) * w + Math.abs(dy) * h) * (content.scale ?? 100) / 200;
  const brush = content.style === 'radial' ? ctx.createRadialGradient(w/2, h/2, 0, w/2, h/2, radius)
    : ctx.createLinearGradient(w/2-dx*radius, h/2-dy*radius, w/2+dx*radius, h/2+dy*radius);
  for (const stop of content.colorStops) {
    const t = Math.max(0, Math.min(1, stop.location));
    brush.addColorStop(content.reverse ? 1-t : t, hex(stop.color));
  }
  return brush;
}

// Draw in local coordinates. Preserve original PSD boolean operators for export,
// even where the canvas preview approximates compound paths with even-odd fill.
export function drawVector(ctx, layer, w, h) {
  const v = layer.nativeVector;
  const { mask, stroke } = v;
  const paths = mask?.disable ? [] : mask?.paths ?? [];
  const path = new Path2D();
  const odd = mask?.invert || paths.some(p => p.operation === 'exclude' || p.operation === 'subtract' || p.fillRule === 'even-odd');
  if (!paths.length || mask?.invert) path.rect(0, 0, w, h);
  for (const curve of mapPaths(paths, (x,y) => [(x-v.left)*w/v.w, (y-v.top)*h/v.h])) {
    const knots = curve.knots;
    if (!knots.length) continue;
    path.moveTo(knots[0].points[2], knots[0].points[3]);
    for (let i = 1; i < knots.length + (curve.open ? 0 : 1); i++) {
      const a = knots[i-1].points, b = knots[i % knots.length].points;
      path.bezierCurveTo(a[4], a[5], b[0], b[1], b[2], b[3]);
    }
    if (!curve.open) path.closePath();
  }
  const rule = odd ? 'evenodd' : 'nonzero';
  if (stroke?.fillEnabled !== false && fillFor(layer)) {
    ctx.fillStyle = paint(ctx, fillFor(layer), w, h);
    ctx.fill(path, rule);
  }
  if (!stroke?.strokeEnabled) return;
  ctx.save();
  const scale = Math.min(w/v.w, h/v.h);
  ctx.lineWidth = (stroke.lineWidth?.value ?? 1) * scale;
  if (stroke.lineAlignment === 'inside') {
    ctx.clip(path, rule);
    ctx.lineWidth *= 2;
  }
  ctx.lineJoin = stroke.lineJoinType ?? 'miter';
  ctx.lineCap = stroke.lineCapType ?? 'butt';
  ctx.globalAlpha *= stroke.opacity ?? 1;
  ctx.strokeStyle = paint(ctx, stroke.content, w, h);
  if (stroke.lineDashSet?.length) ctx.setLineDash(stroke.lineDashSet.map(unit => unit.value * scale));
  ctx.stroke(path);
  ctx.restore();
}
