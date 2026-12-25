import { cameraRawForPsd } from './cameraRaw.js';
import { grainForPsd } from './smartFilters.js';

/** Native Smart Filter descriptors. Preserve filters the editor cannot preview. */
const forPsd = { 'camera raw': cameraRawForPsd, 'add noise': grainForPsd };
const keys = ['brightness', 'contrast', 'saturation', 'blur'];
const base = {
  enabled: true, hasOptions: true, opacity: 1, blendMode: 'normal',
  foregroundColor: { r: 0, g: 0, b: 0 }, backgroundColor: { r: 255, g: 255, b: 255 },
};
const clamp = (n, low = -100) => Math.round(Math.min(100, Math.max(low, n ?? 0)));

function property(filter) {
  if (filter.enabled === false || filter.blendMode !== 'normal' || filter.opacity !== 1) return null;
  if (filter.type === 'brightness/contrast') return 'tone';
  if (filter.type === 'gaussian blur') return 'blur';
  if (filter.type === 'camera raw' && filter.filter?.saturation != null) return 'saturation';
  return null;
}

export function importFilters(native, shortSide) {
  const result = {};
  if (native?.enabled) {
    for (const item of native.list) {
      const key = property(item);
      if (key === 'tone') {
        result.brightness = clamp(item.filter.brightness);
        result.contrast = clamp(item.filter.contrast);
      }
      if (key === 'saturation') result.saturation = clamp(item.filter.saturation);
      if (key === 'blur') result.blur = clamp(item.filter.radius.value * 2500 / shortSide, 0);
    }
  }
  return result;
}

export function exportFilters(layer, shortSide) {
  // An explicit empty stack means the user removed even the last filter.
  if (layer.smartFilters) {
    const { list } = layer.smartFilters;
    const grown = item => forPsd[item.type] && item.filter?.scale; // other filters have a `scale` of their own
    if (!list.some(grown)) return list.length ? layer.smartFilters : undefined;
    return { ...layer.smartFilters, list: list.map(item => grown(item) ? { ...item, filter: forPsd[item.type](item.filter) } : item) };
  }
  const native = layer.nativeSmart?.placed.filter;
  const previous = layer.nativeSmart?.filters ?? {};
  const current = layer.filters ?? {};
  const changed = keys.filter(k => (previous[k] ?? 0) !== (current[k] ?? 0));
  if (!changed.length) return native;
  const { brightness = 0, contrast = 0, saturation = 0, blur = 0 } = current;
  const updates = new Map();
  if (changed.includes('brightness') || changed.includes('contrast')) {
    updates.set('tone', { type: 'brightness/contrast', name: 'Brightness/Contrast',
      filter: { brightness, contrast, useLegacy: false } });
  }
  if (changed.includes('saturation')) {
    updates.set('saturation', { type: 'camera raw', name: 'Camera Raw Filter', filter: { saturation } });
  }
  if (changed.includes('blur')) {
    updates.set('blur', { type: 'gaussian blur', name: 'Gaussian Blur',
      filter: { radius: { units: 'Pixels', value: Math.max(0.1, blur * shortSide / 2500) } } });
  }
  const list = [...(native?.list ?? [])];
  for (const [key, update] of updates) {
    const i = list.findLastIndex(item => property(item) === key);
    const enabled = key === 'tone' ? brightness || contrast : current[key];
    if (i < 0) {
      if (enabled) list.push({ ...base, ...update });
    } else if (!enabled && key !== 'saturation') list.splice(i, 1);
    else list[i] = { ...list[i], filter: { ...list[i].filter, ...update.filter } };
  }
  return list.length ? {
    validAtPosition: true, maskEnabled: false, maskLinked: true, maskExtendWithWhite: true,
    ...native, enabled: true, list,
  } : undefined;
}

// Convert each original corner into the source frame, then to the edited
// frame. A perspective quadrilateral must not silently become a rectangle.
function remap(corners, origin, layer, width, height) {
  if (!corners) return undefined;
  const angle = origin.rotation * Math.PI / 180;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const rot = layer.rotation * Math.PI / 180;
  const result = [];
  for (let i = 0; i < corners.length; i += 2) {
    const dx = corners[i] - origin.cx, dy = corners[i + 1] - origin.cy;
    const u = (cos * dx + sin * dy) * layer.width * width / (100 * origin.w) * (!!layer.flipX === origin.flipX ? 1 : -1);
    const v = (-sin * dx + cos * dy) * layer.height * height / (100 * origin.h) * (!!layer.flipY === origin.flipY ? 1 : -1);
    result.push(layer.x * width / 100 + u * Math.cos(rot) - v * Math.sin(rot),
      layer.y * height / 100 + u * Math.sin(rot) + v * Math.cos(rot));
  }
  return result;
}

export function rememberPlacement(layer, node, file, width, height) {
  const { data, blob, ...info } = file ?? {};
  const origin = {
    cx: layer.x * width / 100, cy: layer.y * height / 100,
    w: layer.width * width / 100, h: layer.height * height / 100,
    rotation: layer.rotation, flipX: !!layer.flipX, flipY: !!layer.flipY, fit: layer.fit,
  };
  const placed = node.placedLayer;
  const filters = importFilters(placed.filter, Math.min(origin.w, origin.h));
  // Native filters take priority when Photoshop has modified an earlier export.
  layer.filters = placed.filter ? filters : layer.filters ?? {};
  if (placed.filter) Object.assign(layer, { smartFilters: placed.filter, filterPage: { width, height } });
  layer.nativeSmart = { placed, origin, info, filters, masks: node.filterEffectsMasks };
  // Linked layers share one Blob, so the file is held in memory once.
  if (data && !layer.embeddedPsd) layer.smartFile = file.blob = blob ?? new Blob([data]);
}

export function exportPlacement(layer, width, height, fresh) {
  const native = layer.nativeSmart;
  const filter = exportFilters(layer, Math.min(width * layer.width, height * layer.height) / 100);
  if (!native) return { ...fresh, filter };
  const { placed, origin } = native;
  const placement = { ...fresh, ...placed, id: fresh.id, placed: fresh.placed, filter };
  if (origin.fit === layer.fit) {
    placement.transform = remap(placed.transform, origin, layer, width, height);
    placement.nonAffineTransform = remap(placed.nonAffineTransform, origin, layer, width, height);
  } else {
    placement.transform = fresh.transform;
    placement.nonAffineTransform = fresh.transform;
  }
  return placement;
}
