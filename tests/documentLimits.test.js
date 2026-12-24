import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ICC_BYTES, MiB, PSD_LIMITS, PSD_TOTAL_PIXELS, RAW_LIMITS } from '../src/engine/documentLimits.js';

// The checks keep their own numbers; this stops the text shown to users from drifting away from them.
function numbers(file, pattern) {
  const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
  const found = [...source.matchAll(pattern)].flatMap(match => match.slice(1));
  assert.ok(found.length, `${file}: no match for ${pattern}`);
  return found.map(value => Number(value.replaceAll('_', '')));
}
const agree = (file, pattern, ...expected) => assert.deepEqual(numbers(file, pattern), expected, `${file} ${pattern}`);

test('RAW limits match the decoder', () => {
  agree('engine/rawDecode.js', /file\.size > (\d+) \* 1024 \* 1024/g, RAW_LIMITS.bytes / MiB);
  agree('engine/rawDecode.worker.js', /Math\.max\(w, h\) <= (\d+) && w \* h <= ([\d_]+)/g, RAW_LIMITS.side, RAW_LIMITS.pixels);
});

test('PSD limits match import, export and the editor', () => {
  agree('engine/psdImport.js', /MAX_PIXELS = ([\d_]+)/g, PSD_LIMITS.pixels);
  agree('engine/psdImport.js', /Math\.max\(width, height\) > (\d+)/g, PSD_LIMITS.side);
  const sizes = numbers('engine/psdImport.js', /file\.size > (\d+) \* MB/g);
  assert.ok(sizes.every(size => size === PSD_LIMITS.bytes / MiB), `psdImport file sizes ${sizes}`);
  agree('engine/psdImport.js', /layers\.length >= (\d+)/g, PSD_LIMITS.layers);
  agree('engine/psdExport.js', /bytes\.length > (\d+) \* 1024 \* 1024/g, PSD_LIMITS.bytes / MiB);
  const [opened, saved] = [numbers('engine/psdImport.js', /totalMemoryLimit: (\d+) \* MB/g), numbers('engine/psdExport.js', /decoded > (\d+) \* 1024 \* 1024/g)];
  assert.deepEqual(saved, [Math.max(...opened)]);
  const totals = numbers('engine/psdExport.js', /(?:<=|>) (\d+_000_000)\b/g);
  assert.ok(totals.every(total => total === PSD_TOTAL_PIXELS + 4_000_000), `psdExport totals ${totals}`);
});

test('the printer profile limit matches the colour engine and the picker', () => {
  agree('engine/printColor.js', /limit = (\d+) \* 1024 \* 1024/g, ICC_BYTES / MiB);
  agree('components/PrintProof.jsx', /file\.size > (\d+) \* 1024 \* 1024/g, ICC_BYTES / MiB);
});
