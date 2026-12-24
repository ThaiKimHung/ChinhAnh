import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendHistoryEntry,
  applyStyleToSession,
  historyBudgetBytes,
  historyBytes,
  HISTORY_MAX_ENTRIES,
  trimSessions,
} from '../src/engine/history.js';

const pixels = (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) });

function entry(workData, extra = {}) {
  return { workData, origData: null, cutoutAlpha: null, ...extra };
}

test('shared pixel buffers are only counted once', () => {
  const a = pixels(10, 10);
  const b = pixels(10, 10);
  assert.equal(historyBytes([entry(a), entry(a), entry(b)]), 800);
});

test('original data and masks are part of the memory cost', () => {
  const orig = pixels(10, 10);
  const alpha = new Uint8ClampedArray(100);
  const replaceMask = new Uint8ClampedArray(100);
  const skinOverride = { width: 3, height: 3, data: new Uint8ClampedArray(9) };
  const originMap = new Int16Array(300);
  const e = entry(pixels(10, 10), { origData: orig, cutoutAlpha: alpha, skinOverride, replaceMask, originMap });
  assert.equal(historyBytes([e, { ...e }]), 400 + 400 + 100 + 9 + 100 + 600);
});

test('a LUT file counts once however many steps keep its layer', () => {
  const adjustment = { type: 'color lookup', lut3DFileData: new Uint8Array(5000) }, work = pixels(10, 10);
  const step = opacity => entry(work, { designLayers: [{ type: 'adjustment', opacity, adjustment: { ...adjustment } }] });
  assert.equal(historyBytes([step(100), step(50)]), 400 + 5000);
});

test('appending drops the redo branch and moves the cursor to the new entry', () => {
  const a = entry(pixels(1, 1));
  const b = entry(pixels(1, 1));
  const c = entry(pixels(1, 1));
  const result = appendHistoryEntry([a, b], 0, c, { maxBytes: Infinity });
  assert.deepEqual(result.entries, [a, c]);
  assert.equal(result.index, 1);
});

test('oldest pixel snapshots are dropped once the memory budget is exceeded', () => {
  let entries = [];
  let index = -1;
  for (let i = 0; i < 10; i++) {
    ({ entries, index } = appendHistoryEntry(entries, index, entry(pixels(10, 10)), { maxBytes: 1200 }));
  }
  assert.equal(entries.length, 3);
  assert.equal(index, 2);
  assert.ok(historyBytes(entries) <= 1200);
});

test('at least one undo step survives even when a single snapshot is over budget', () => {
  let entries = [];
  let index = -1;
  for (let i = 0; i < 4; i++) {
    ({ entries, index } = appendHistoryEntry(entries, index, entry(pixels(100, 100)), { maxBytes: 10 }));
  }
  assert.equal(entries.length, 2);
  assert.equal(index, 1);
});

test('parameter-only steps share pixels and stay cheap', () => {
  const shared = pixels(10, 10);
  let entries = [];
  let index = -1;
  for (let i = 0; i < 40; i++) {
    ({ entries, index } = appendHistoryEntry(entries, index, entry(shared), { maxBytes: 1000 }));
  }
  assert.equal(entries.length, HISTORY_MAX_ENTRIES);
});

test('an applied batch style adds an undo step without copying the photo or its mask', () => {
  const work = pixels(10, 10);
  const latest = pixels(10, 10);
  const alpha = new Uint8ClampedArray(100);
  const skinOverride = { width: 2, height: 2, data: new Uint8ClampedArray([0, 128, 255, 120]) };
  const replaceMask = new Uint8ClampedArray(100).fill(255);
  const originMap = new Int16Array(300);
  const faceRefresh = { faces: [{ x: 0.2, y: 0.2, w: 0.4, h: 0.4 }], selected: 0 };
  const start = entry(work, {
    cutoutAlpha: alpha,
    activePreset: 'original',
    adjustments: { exposure: 0 },
    beauty: { skinSmooth: 0 },
    textConfig: { content: 'Trước khi lưu' },
  });
  const session = {
    ...start,
    workData: latest,
    skinOverride,
    replaceMask,
    originMap,
    faceRefresh,
    activePreset: 'custom',
    adjustments: { exposure: 16 },
    beauty: { skinSmooth: 10 },
    textConfig: { content: 'Bản nháp hiện tại' },
    history: [start, entry(pixels(10, 10))],
    historyIdx: 0,
  };
  const styled = applyStyleToSession(session, {
    activePreset: 'warm',
    adjustments: { exposure: 25 },
    beauty: { skinSmooth: 42 },
  });
  assert.equal(styled.historyIdx, 1);
  assert.equal(styled.history.length, 2);
  assert.equal(styled.history[0].adjustments.exposure, 16);
  assert.equal(styled.history[1].adjustments.exposure, 25);
  assert.equal(styled.beauty.skinSmooth, 42);
  assert.equal(styled.history[0].workData, latest);
  assert.equal(styled.history[1].workData, latest);
  assert.equal(styled.history[1].cutoutAlpha, alpha);
  assert.equal(styled.history[0].skinOverride, skinOverride);
  assert.equal(styled.history[1].skinOverride, skinOverride);
  assert.equal(styled.history[0].replaceMask, replaceMask);
  assert.equal(styled.history[1].replaceMask, replaceMask);
  assert.equal(styled.history[0].originMap, originMap);
  assert.equal(styled.history[1].originMap, originMap);
  assert.equal(styled.history[0].faceRefresh, faceRefresh);
  assert.equal(styled.history[1].faceRefresh, faceRefresh);
  assert.equal(styled.history[0].textConfig.content, 'Bản nháp hiện tại');
  assert.equal(styled.history[1].textConfig.content, 'Bản nháp hiện tại');
  assert.equal(session.history.length, 2);
});

test('the budget shrinks on low-memory devices', () => {
  assert.ok(historyBudgetBytes(2) < historyBudgetBytes(8));
  assert.equal(historyBudgetBytes(undefined), historyBudgetBytes(8));
  assert.ok(historyBudgetBytes(64) <= 512 * 1024 * 1024);
});

test('sameSettings compares nested values and treats images by identity', async () => {
  const { sameSettings } = await import('../src/engine/history.js');
  const settings = () => ({ exposure: 10, hsl: { red: [1, 2, 3] }, perFace: { 0: { skinSmooth: 5 } } });
  assert.ok(sameSettings(settings(), settings()));
  assert.ok(!sameSettings(settings(), { ...settings(), hsl: { red: [1, 2, 4] } }));
  assert.ok(!sameSettings(settings(), { ...settings(), extra: undefined }));
  assert.ok(!sameSettings({ a: undefined }, { b: undefined }));
  class Picture {}
  const img = new Picture();
  assert.ok(sameSettings({ img }, { img }));
  assert.ok(!sameSettings({ img }, { img: new Picture() }));
});

test('photos that are not open share one undo budget, oldest photo first', () => {
  const steps = (n) => Array.from({ length: n }, () => entry(pixels(10, 10))); // 400 bytes each
  const sessions = { first: { history: steps(4), historyIdx: 2, name: 'a' }, second: { history: steps(3), historyIdx: 2 } };
  assert.deepEqual(trimSessions(sessions, 10_000), sessions, 'within budget');

  const trimmed = trimSessions(sessions, 2000); // 5 of the 7 steps
  assert.deepEqual(trimmed.first.history, sessions.first.history.slice(2));
  assert.equal(trimmed.first.historyIdx, 0);
  assert.equal(trimmed.first.name, 'a');
  assert.deepEqual(trimmed.second, sessions.second);
  assert.equal(sessions.first.history.length, 4, 'the input is untouched');

  // The step being shown, and what can be redone from it, are always kept.
  const tight = trimSessions(sessions, 0);
  assert.deepEqual(tight.first.history, sessions.first.history.slice(2));
  assert.deepEqual(tight.second.history, sessions.second.history.slice(2));
  assert.equal(tight.second.historyIdx, 0);
});

// A design layer as RAW and PSD import build it: 16-bit source, CMYK ink and PSD mask samples.
const deepLayer = (words) => ({
  highDepth: { data: new Uint16Array(words) },
  nativeInks: { inkData: new Uint16Array(words) },
  nativeMask: { mask: { imageData: { data: new Uint16Array(words) } } },
  filterMask: { source: 'm'.repeat(7) },
});

test('16-bit layer buffers count by byte length, once however many snapshots share them', () => {
  const layer = deepLayer(100);
  const entries = Array.from({ length: 10 }, () => entry(null, { designLayers: [layer, { ...layer }] }));
  assert.equal(historyBytes(entries), 3 * 200 + 7);
  assert.equal(historyBytes([...entries, entry(null, { designLayers: [deepLayer(100)] })]), 6 * 200 + 7);
  assert.equal(historyBytes([entry({ width: 2, height: 2, data: new Uint16Array(16) })]), 32);
});

test('a current state larger than the whole budget does not use up the undo steps', () => {
  const layer = deepLayer(1000);
  const shared = pixels(10, 10);
  let entries = [];
  let index = -1;
  for (let i = 0; i < 10; i++) {
    const snapshot = entry(shared, { designLayers: [{ ...layer, opacity: i }] });
    ({ entries, index } = appendHistoryEntry(entries, index, snapshot, { maxBytes: 800 }));
  }
  assert.equal(entries.length, 10, 'dropping steps that share every buffer would free nothing');
  // Separate pixel copies still have to go.
  for (let i = 0; i < 10; i++) {
    ({ entries, index } = appendHistoryEntry(entries, index, entry(pixels(20, 20), { designLayers: [layer] }), { maxBytes: 800 }));
  }
  assert.equal(entries.length, 2);
  assert.equal(index, 1);

  const sessions = { raw: { history: Array.from({ length: 4 }, () => entry(shared, { designLayers: [layer] })), historyIdx: 3 } };
  assert.equal(trimSessions(sessions, 800).raw.history.length, 4);
});
