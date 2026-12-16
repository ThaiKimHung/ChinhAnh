import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_ADJUSTMENTS as defaults } from '../src/engine/imagePipeline.js';
import { albumEdit, mixColor } from '../src/engine/colorEdits.js';

test('strength is absolute, including each HSL channel, with exact end points', () => {
  const base = { ...defaults, exposure: -10, hsl: { ...defaults.hsl, red: [2, -4, 0] } };
  const target = { ...defaults, exposure: 20, hsl: { ...defaults.hsl, red: [-4, 2, 50] } };
  assert.equal(mixColor(base, target, 0), base);
  assert.equal(mixColor(base, target, 100), target);
  const half = mixColor(base, target, 50);
  assert.equal(half.exposure, 5);
  assert.deepEqual(half.hsl.red, [-1, -1, 25]);
  assert.equal(base.exposure, -10);
});

test('group undo restores earlier pending styles, retains personal beauty and skips later edits', () => {
  const beauty = { skinSmooth: 30, perFace: { 0: { skinSmooth: 20 } } };
  const orig = { beauty, adjustments: defaults, activePreset: 'original' };
  const saved = { ...orig, history: [orig], historyIdx: 0 };
  const input = { activeId: 'a', active: saved, sessions: { b: saved, c: saved }, pending: { d: [orig] } };
  const results = ['a','b','c','d','e'].map(id => ({ id, adjustments: { ...defaults, exposure: 17 }, albumEditId: 'first' }));
  const next = albumEdit({ ...input, results });
  assert.equal(next.live.adjustments.exposure, 17);
  assert.equal(next.pending.d.at(-1).beauty, beauty);
  assert.equal(next.sessions.b.beauty, beauty);
  assert.equal(next.sessions.b.historyIdx, 1);
  assert.equal(input.sessions.b.historyIdx, 0);
  const later = { ...next.sessions.c, adjustments: { ...defaults, contrast: 8 } };
  const undone = albumEdit({ ...input, sessions: { ...next.sessions, c: later }, pending: next.pending, results: next.changes, undo: true });
  assert.equal(undone.live, null);
  assert.deepEqual(undone.sessions.b.adjustments, defaults);
  assert.equal(undone.sessions.c, later);
  assert.deepEqual(undone.pending, input.pending);
  assert.equal(undone.changes.length, 3);
});
