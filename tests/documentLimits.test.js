import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ICC_BYTES, MiB, PSD_EXPORT_PIXELS, PSD_LIMITS, RAW_LIMITS } from '../src/engine/documentLimits.js';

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
  agree('App.jsx', /size\.width \* size\.height > ([\d_]+)/g, PSD_EXPORT_PIXELS);
});

test('the printer profile limit matches the colour engine and the picker', () => {
  agree('engine/printColor.js', /limit = (\d+) \* 1024 \* 1024/g, ICC_BYTES / MiB);
  agree('components/PrintProof.jsx', /file\.size > (\d+) \* 1024 \* 1024/g, ICC_BYTES / MiB);
});
