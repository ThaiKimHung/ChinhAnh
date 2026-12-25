// Undo/redo history with a memory budget.
//
// Pixel edits (erase, liquify, brushes, crop…) store a full copy of the working
// pixels. On a 24 MP photo each copy is ~96 MB, so a fixed step count alone can
// exhaust the tab's memory. Entries that only change parameters reuse the
// previous entry's buffers and cost almost nothing.

export const HISTORY_MAX_ENTRIES = 25;
const MIN_ENTRIES = 2; // current state + one undo step
const MB = 1024 * 1024;

/** Memory allowed for undo snapshots, scaled by `navigator.deviceMemory` (GB, capped at 8 by browsers). */
export function historyBudgetBytes(deviceMemoryGB) {
  const gb = Number.isFinite(deviceMemoryGB) && deviceMemoryGB > 0 ? deviceMemoryGB : 8;
  return Math.min(512, Math.max(128, gb * 48)) * MB;
}

function addBuffer(seen, key, bytes) {
  if (!key || seen.has(key)) return 0;
  seen.add(key);
  return bytes;
}

// Typed arrays report their real size, whatever the sample depth.
function addArray(seen, array) {
  return array ? addBuffer(seen, array, array.byteLength ?? array.length) : 0;
}

/** Bytes held by the entries, counting every shared buffer once. */
export function historyBytes(entries) {
  const seen = new Set();
  let total = 0;
  for (const e of entries) {
    for (const image of [e.workData, e.origData]) {
      if (image) total += addBuffer(seen, image.data ?? image, image.data?.byteLength ?? image.width * image.height * 4);
    }
    total += addArray(seen, e.cutoutAlpha) + addArray(seen, e.replaceMask) + addArray(seen, e.originMap) +
      addArray(seen, e.skinOverride?.data);
    for (const layer of [...(e.designLayers ?? []), ...(e.savedMasks ?? [])]) {
      if (layer.source) total += addBuffer(seen, layer.source, layer.source.length);
      if (layer.embeddedPsd) total += addBuffer(seen, layer.embeddedPsd, layer.embeddedPsd.size);
      if (layer.smartFile) total += addBuffer(seen, layer.smartFile, layer.smartFile.size);
      if (layer.mask?.source) total += addBuffer(seen, layer.mask.source, layer.mask.source.length);
      if (layer.filterMask?.source) total += addBuffer(seen, layer.filterMask.source, layer.filterMask.source.length);
      total += addArray(seen, layer.highDepth?.data) + addArray(seen, layer.nativeInks?.inkData) +
        addArray(seen, layer.nativeMask?.mask.imageData?.data) + addArray(seen, layer.adjustment?.lut3DFileData) + addArray(seen, layer.effects?.patternOverlay?.pattern?.source?.data);
    }
  }
  return total;
}

// The steps in `kept` stay whatever happens. When they alone exceed the budget,
// trimming to it would discard undo steps that share their buffers and free
// nothing, so allow a little on top.
const trimLimit = (kept, maxBytes) => Math.max(maxBytes, historyBytes(kept) + maxBytes / 8);

/**
 * Appends `entry` after `index` (dropping any redo branch), then trims the
 * oldest entries until both the step limit and the memory budget are met.
 */
export function appendHistoryEntry(
  entries,
  index,
  entry,
  { maxEntries = HISTORY_MAX_ENTRIES, maxBytes = historyBudgetBytes() } = {}
) {
  const next = entries.slice(0, index + 1);
  next.push(entry);
  while (next.length > maxEntries) next.shift();
  const limit = trimLimit([entry], maxBytes);
  while (next.length > MIN_ENTRIES && historyBytes(next) > limit) next.shift();
  return { entries: next, index: next.length - 1 };
}

/** Whether two settings objects hold the same values (images, blobs and other non-plain objects by identity). */
export function sameSettings(a, b) {
  if (Object.is(a, b)) return true;
  const plain = (v) => Array.isArray(v) || (v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype);
  if (!plain(a) || !plain(b) || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && sameSettings(a[k], b[k]));
}

/** Record a parameter-only edit on an inactive photo without copying its pixels. */
export function applyStyleToSession(session, rawStyle) {
  // Per-person skin levels belong to that photo's people: keep the photo's own.
  const perFace = session.beauty?.perFace;
  const style = rawStyle.beauty && perFace ? { ...rawStyle, beauty: { ...rawStyle.beauty, perFace } } : rawStyle;
  const preceding = session.history.slice(0, session.historyIdx);
  const before = {
    workData: session.workData,
    origData: session.origData,
    cutoutAlpha: session.cutoutAlpha,
    skinOverride: session.skinOverride,
    replaceMask: session.replaceMask,
    originMap: session.originMap,
    faces: session.faces,
    faceRefresh: session.faceRefresh,
    selectedFace: session.selectedFace,
    adjustments: session.adjustments,
    activePreset: session.activePreset,
    beauty: session.beauty,
    bgState: session.bgState,
    textConfig: session.textConfig,
    frameConfig: session.frameConfig,
    logoConfig: session.logoConfig,
    designLayers: session.designLayers,
    savedMasks: session.savedMasks,
    geometry: session.geometry,
  };
  preceding.push(before);
  const next = appendHistoryEntry(preceding, preceding.length - 1, { ...before, ...style }, {
    maxBytes: historyBudgetBytes(globalThis.navigator?.deviceMemory),
  });
  return { ...session, ...style, history: next.entries, historyIdx: next.index };
}

/**
 * Keeps the undo steps of photos that are not open within one shared budget:
 * the oldest steps of the photos left longest ago go first. `sessions` is
 * { id: session }, ordered from the least to the most recently open.
 */
export function trimSessions(sessions, maxBytes = historyBudgetBytes(globalThis.navigator?.deviceMemory) / 2) {
  const result = { ...sessions };
  const ids = Object.keys(result);
  const total = () => historyBytes(ids.flatMap((id) => result[id].history ?? []));
  const limit = trimLimit(ids.flatMap((id) => result[id].history?.slice(result[id].historyIdx) ?? []), maxBytes);
  for (const id of ids) {
    while (result[id].historyIdx > 0 && total() > limit) {
      const { history, historyIdx } = result[id];
      result[id] = { ...result[id], history: history.slice(1), historyIdx: historyIdx - 1 };
    }
  }
  return result;
}
