// Layer Comps: named states of a document, of which layers show and where they are.
//
// Each layer keeps its own part of every comp in `comps`, in the order of the comps:
//   { id, name, captured, comment, expanded, visible, x, y, own, mask, native }
// `visible` counts the groups around the layer, as `layer.visible` does. `own` says that only a group hides it. A layer
// that is not in a comp was made later, and is hidden there. `native` is what Photoshop also recorded, which is only kept.
// `mask` is where the vector mask is, when it does not simply go along with the layer: see `maskAnchor`.
import { scaleEffects } from './layerEffects.js';

const VISIBILITY = 1, POSITION = 2, APPEARANCE = 4;

/** What the comps of a PSD say about a layer or group, by the id of the comp. */
export function readComps({ comps }) {
  const states = new Map();
  let enabled = true; // written only where it changes from one comp to the next
  for (const { compList = [], enabled: now, offset, vectorMaskOffset, effectsReferencePoint: _, ...native } of comps?.settings ?? []) {
    enabled = now ?? enabled;
    for (const id of compList) states.set(id, { enabled, offset, vectorMaskOffset, ...(Object.keys(native).length && { native }) });
  }
  // The state of the document itself has the id 0. Offsets count from where the layer is then.
  const now = states.get(0), from = (offset, { x = 0, y = 0 } = {}) => ({ x: (offset?.x ?? 0) - x, y: (offset?.y ?? 0) - y });
  states.delete(0);
  for (const state of states.values()) {
    state.offset = from(state.offset, now?.offset);
    if (state.vectorMaskOffset) state.vectorMaskOffset = from(state.vectorMaskOffset, now?.vectorMaskOffset);
  }
  return states;
}

/** Whether a layer looks the same in all comps, so that it can be the photo at the bottom. */
export const stays = node => [...readComps(node).values()].every(({ enabled, offset, native }) => enabled && !offset.x && !offset.y && !native);

// What a vector mask moves with: its layer, or the page when Photoshop unlinked the two.
const maskAnchor = ({ vectorMask, x, y }) => vectorMask?.notLink ? { x: 0, y: 0 } : { x, y };

/** The `comps` of an opened layer. `groups` hold what `readComps` gives for them. */
export function compsOf(node, layer, groups, list, width, height) {
  const states = readComps(node);
  return list.filter(({ id }) => states.has(id)).map(({ id, name, comment, expanded, capturedInfo }) => {
    const { enabled, offset, vectorMaskOffset, native } = states.get(id), captured = capturedInfo ?? 0;
    const place = ({ x, y }, by) => ({ x: x + by.x * 100 / width, y: y + by.y * 100 / height });
    const along = layer.vectorMask?.notLink ? { x: 0, y: 0 } : offset, apart = vectorMaskOffset && (vectorMaskOffset.x !== along.x || vectorMaskOffset.y !== along.y);
    const visible = enabled && groups.every(group => group.comps?.get(id)?.enabled ?? true);
    return {
      id, name: name ?? '', captured, ...(comment && { comment }), ...(expanded !== undefined && { expanded }),
      ...(captured & VISIBILITY && { visible, ...(enabled && !visible && { own: true }) }),
      ...(captured & POSITION && { ...place(layer, offset), ...(apart && { mask: place(maskAnchor(layer), vectorMaskOffset) }) }),
      ...(native && { native: { ...native, width } }),
    };
  });
}

/** All comps in their order, though layers may lack some. */
export function listComps(layers) {
  const list = [];
  for (const { comps = [] } of layers) {
    let at = list.length;
    for (const { id, name, comment, expanded, captured } of [...comps].reverse()) {
      const known = list.findIndex(comp => comp.id === id);
      if (known >= 0) at = known;
      else list.splice(at, 0, { id, name, captured, ...(comment && { comment }), ...(expanded !== undefined && { expanded }) });
    }
  }
  return list;
}

// The mask of an adjustment stays on the page, so a comp does not move it. What the file says of its place is only kept.
const placeIn = (layer, state) => layer.type === 'adjustment' ? layer : { x: state?.x ?? layer.x, y: state?.y ?? layer.y };
const stateIn = (layer, id) => layer.comps?.find(comp => comp.id === id);
const showsIn = (layer, { id, captured }) => captured & VISIBILITY ? !!stateIn(layer, id)?.visible : layer.visible;

/** Whether the layers are as a comp has them. */
export const isApplied = (layers, comp) => !!(comp.captured & (VISIBILITY | POSITION)) && layers.every(layer => {
  const { x, y } = placeIn(layer, stateIn(layer, comp.id));
  return layer.visible === showsIn(layer, comp) && Math.abs(layer.x - x) < 1e-6 && Math.abs(layer.y - y) < 1e-6;
});

/** Shows, hides and moves the layers as a comp has them. */
export function applyComp(layers, comp) {
  const visible = layers.map(layer => showsIn(layer, comp));
  // A layer that is shown would leave a hidden group, so the group is shown as well.
  const shown = new Map();
  layers.forEach(({ nativeProperties: props }, i) => {
    if (visible[i]) for (const group of props?.groups ?? []) if (group.hidden && !shown.has(group.key)) shown.set(group.key, { ...group, hidden: false });
  });
  return layers.map((layer, i) => {
    const state = stateIn(layer, comp.id), { x, y } = placeIn(layer, state), result = { ...layer, x, y, visible: visible[i] };
    const props = layer.nativeProperties;
    if (props?.groups && comp.captured & VISIBILITY) {
      const groups = props.groups.map(group => shown.get(group.key) ?? group);
      const own = groups.some(group => group.hidden) && (state ? state.own : !props.original.hidden); // only a group hides it
      const original = { ...props.original, hidden: !visible[i] && !own };
      result.nativeProperties = { ...props, groups, original, visible: visible[i] };
    }
    return result;
  });
}

// Photoshop may write a kept value only where it changes, so the next comp that has such values takes over what goes away.
function withoutNative(comps, at) {
  const { native, ...rest } = comps[at], next = comps.find((comp, i) => i > at && comp.captured & APPEARANCE);
  return comps.map((comp, i) => i === at ? rest : native && comp === next ? { ...comp, native: { ...native, ...comp.native } } : comp);
}

// The same for the groups of the layers.
function groupsWithoutNative(layers, id) {
  const list = listComps(layers), at = list.findIndex(comp => comp.id === id), next = list.find((comp, i) => i > at && comp.captured & APPEARANCE), changed = new Map();
  const change = group => {
    const native = group.comps?.get(id)?.native;
    if (!native) return group;
    if (!changed.has(group)) {
      const comps = new Map(group.comps), after = next && comps.get(next.id);
      comps.set(id, { ...comps.get(id), native: undefined });
      if (after) comps.set(next.id, { ...after, native: { ...native, ...after.native } });
      changed.set(group, { ...group, comps });
    }
    return changed.get(group);
  };
  return layers.map(layer => {
    const props = layer.nativeProperties;
    return props?.groups?.some(group => group.comps?.get(id)?.native) ? { ...layer, nativeProperties: { ...props, groups: props.groups.map(change) } } : layer;
  });
}

// Whether a layer is hidden by a group, and would show without it.
const hiddenByGroup = ({ visible, nativeProperties: props }) =>
  !visible && !!props?.groups?.some(group => group.hidden) && !props.visible && !props.original?.hidden;

/** Records how the layers are now: in a new comp, or again in one that exists. */
export function captureComp(layers, { id, ...info }) {
  const list = listComps(layers), known = list.find(comp => comp.id === id);
  while (!id || (!known && list.some(comp => comp.id === id))) id = 2 + Math.floor(Math.random() * 0x7ffffff0);
  const order = [...list.map(comp => comp.id), ...(known ? [] : [id])];
  return groupsWithoutNative(layers, id).map(layer => {
    const at = layer.comps?.findIndex(comp => comp.id === id) ?? -1;
    const others = (at < 0 ? layer.comps ?? [] : withoutNative(layer.comps, at)).filter(comp => comp.id !== id);
    const state = { ...known, ...info, id, captured: VISIBILITY | POSITION, visible: layer.visible, ...(hiddenByGroup(layer) && { own: true }), x: layer.x, y: layer.y };
    return { ...layer, comps: [...others, state].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id)) };
  });
}

export const renameComp = (layers, id, name) => layers.map(layer => stateIn(layer, id)
  ? { ...layer, comps: layer.comps.map(comp => comp.id === id ? { ...comp, name } : comp) } : layer);

export const removeComp = (layers, id) => groupsWithoutNative(layers, id).map(layer => {
  const at = layer.comps?.findIndex(comp => comp.id === id) ?? -1;
  if (at < 0) return layer;
  const comps = withoutNative(layer.comps, at).filter(comp => comp.id !== id);
  return { ...layer, comps: comps.length ? comps : undefined };
});

const kept = ({ width: from, ...native } = {}, width) => {
  if (!from || from === width) return native;
  const { text: _, ...rest } = native; // the shape of a text is in pixels of the old size
  if (rest.effects) rest.effects = scaleEffects(rest.effects, width / from);
  return rest;
};

/**
 * Gives the layers and groups of a PSD their part of the comps, and returns the list for the document.
 * `layerOf` tells which layer a child was made from, if any, and `paths` the groups it is in.
 */
export function writeComps(layers, children, layerOf, paths, width, height) {
  const list = listComps(layers);
  if (!list.length) {
    // The comps that the groups were opened with have been removed.
    for (const group of [...paths.values()].flat()) delete group.comps;
    return undefined;
  }
  const groups = new Map(); // the comps in which something in a group shows
  for (const child of children) {
    const layer = layerOf(child);
    for (const group of paths.get(child) ?? []) {
      if (!groups.has(group)) groups.set(group, new Set());
      for (const { id } of list) if (stateIn(layer, id)?.visible) groups.get(group).add(id);
    }
  }
  const reference = ({ referencePoint: { x, y } = { x: 0, y: 0 } }) => ({ x, y });
  const write = (node, state) => {
    const point = reference(node), natives = list.map(({ id }) => state(id).native).filter(Boolean);
    // The document itself has what the comps have a value of.
    const now = Object.fromEntries(['opacity', 'fillOpacity', 'blendMode', 'effects'].filter(key => node[key] !== undefined && natives.some(native => native[key] !== undefined)).map(key => [key, node[key]]));
    node.comps = { originalEffectsReferencePoint: point, settings: [...list.map(({ id, captured }) => {
      const { enabled, x = 0, y = 0, mask, native } = state(id), moves = captured & POSITION && (x || y);
      return { compList: [id], ...(captured & VISIBILITY && { enabled }), ...kept(native, width),
        ...(captured & POSITION && { offset: { x, y }, ...(mask && { vectorMaskOffset: mask }) }), ...(moves && { effectsReferencePoint: { x: point.x + x, y: point.y + y } }) };
    }), { compList: [0], enabled: !node.hidden, ...now }] };
  };
  for (const child of children) {
    const layer = layerOf(child), around = paths.get(child) ?? [];
    write(child, id => {
      if (!layer) return { enabled: true };
      const { visible = false, own, x = layer.x, y = layer.y, mask, native } = stateIn(layer, id) ?? {}, anchor = maskAnchor(layer);
      const pixels = (to, from) => ({ x: Math.round((to.x - from.x) * width / 100), y: Math.round((to.y - from.y) * height / 100) });
      const offset = pixels({ x, y }, layer);
      return { enabled: visible || (!!own && around.some(group => !groups.get(group).has(id))), native, ...offset,
        mask: child.vectorMask && (mask ? pixels(mask, anchor) : layer.vectorMask?.notLink ? { x: 0, y: 0 } : offset) };
    });
  }
  for (const [group, shown] of groups) {
    const states = group.comps, scale = width / group.compsWidth, sized = point => point && { x: Math.round(point.x * scale), y: Math.round(point.y * scale) };
    // A group has no place in the app, and its mask stays where it is, so the offsets are still right.
    write(group, id => {
      const { offset, vectorMaskOffset, native } = states?.get(id) ?? {};
      return { enabled: shown.has(id), native: native && { ...native, width: group.compsWidth }, ...sized(offset), mask: sized(vectorMaskOffset) };
    });
  }
  const applied = list.find(comp => isApplied(layers, comp));
  return { list: list.map(({ captured, ...comp }) => ({ ...comp, capturedInfo: captured })), ...(applied && { lastApplied: applied.id }) };
}

/** Whether comps hold more than the app can show: another place of the vector mask alone, styles, opacity, blending or the state of a Smart Object. */
export const keepsAppearance = layers => layers.some(({ comps = [], nativeProperties }) => comps.some(({ native, mask }) => native || mask) ||
  nativeProperties?.groups?.some(({ comps }) => comps && [...comps.values()].some(({ native }) => native)));
