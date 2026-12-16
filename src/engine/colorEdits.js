import { DEFAULT_ADJUSTMENTS } from './imagePipeline.js';
import { applyStyleToSession, HISTORY_MAX_ENTRIES, sameSettings } from './history.js';

export function mixColor(base, target, amount) {
  if (amount === 0) return base;
  if (amount === 100) return target;
  const mix = (a = 0, b = 0) => Math.round(a + (b - a) * (amount / 100));
  const result = {};
  for (const key of Object.keys(DEFAULT_ADJUSTMENTS)) {
    if (key !== 'hsl') result[key] = mix(base[key], target[key]);
  }
  result.hsl = {};
  for (const key of Object.keys(DEFAULT_ADJUSTMENTS.hsl)) {
    result.hsl[key] = [0, 1, 2].map(i => mix(base.hsl?.[key]?.[i], target.hsl?.[key]?.[i]));
  }
  return result;
}

export function queuedStyles(value) {
  if (Array.isArray(value)) return value;
  return value ? [value] : [];
}

// Plan a whole transaction before publishing anything. The undo receipt holds
// only color values, never sessions, history stacks or full-resolution pixels.
export function albumEdit({ results, activeId, active, sessions, pending, undo = false }) {
  const nextSessions = { ...sessions };
  const nextPending = { ...pending };
  const changes = [];
  let live = null;
  for (const item of results) {
    const { id, adjustments } = item;
    const session = id === activeId ? active : sessions[id];
    const queue = queuedStyles(pending[id]);
    const last = session ?? queue.at(-1);
    const before = last?.adjustments ?? DEFAULT_ADJUSTMENTS;
    const preset = last?.activePreset ?? 'original';
    if (undo) {
      // A newer edit may have been made while another photo was open.
      const marker = session ? session.history[session.historyIdx]?.albumEditId : last?.albumEditId;
      if (marker !== item.albumEditId || !sameSettings(before, item.applied) || preset !== 'custom') continue;
    }
    if (sameSettings(before, adjustments)) continue;
    const edit = { adjustments, activePreset: undo ? item.activePreset : 'custom' };
    if (!undo) edit.albumEditId = item.albumEditId;
    changes.push({ id, adjustments: before, activePreset: preset, applied: adjustments, albumEditId: item.albumEditId });
    if (id === activeId) live = edit;
    else if (session) nextSessions[id] = applyStyleToSession(session, edit);
    else if (undo) {
      if (queue.length <= 1) delete nextPending[id];
      else nextPending[id] = queue.slice(0, -1);
    } else {
      // Batch export of an unopened image uses only the last queued style.
      // Preserve the beauty settings of a previous "apply to all".
      const style = last?.beauty ? { ...edit, beauty: last.beauty } : edit;
      nextPending[id] = [...queue, style].slice(1 - HISTORY_MAX_ENTRIES);
    }
  }
  return { sessions: nextSessions, pending: nextPending, changes, live };
}
