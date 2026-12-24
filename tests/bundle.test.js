import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkBundle } from '../scripts/check-bundle.mjs';

const lazy = {
  'lcms.js': 'F(`cmsDoTransform`)', 'libraw.js': 'new URL("libraw.wasm",import.meta.url)',
  'psd.js': '"Placed layer ID must be in a GUID format"',
};

async function dist(t, entry) {
  const dir = await mkdtemp(join(tmpdir(), 'bundle-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'assets'));
  await writeFile(join(dir, 'index.html'), '<script type="module" crossorigin src="/sub/assets/index.js"></script>\n' +
    '<link rel="icon" href="/favicon.svg"><link rel="stylesheet" crossorigin href="/sub/assets/index.css">');
  for (const [name, text] of Object.entries({ 'index.js': entry, 'index.css': 'a{}', 'shared.js': '1', ...lazy })) {
    await writeFile(join(dir, 'assets', name), text);
  }
  return dir;
}

test('dynamic imports stay out of the first load, static imports count', async t => {
  const result = checkBundle(await dist(t, 'import{a}from"./shared.js";import("./psd.js")'));
  assert.deepEqual(result.first.map(f => f.name), ['index.js', 'index.css', 'shared.js']);
  assert.deepEqual(result.errors, []);
});

test('over budget, a deferred library in the first load and a lost signature all fail', async t => {
  const dir = await dist(t, 'import"./lcms.js"');
  assert.match(checkBundle(dir).errors.join(), /lcms-wasm is in the first load/);
  assert.match(checkBundle(dir, 0).errors.join(), /over the 0 kB budget/);
  await writeFile(join(dir, 'assets', 'psd.js'), 'renamed');
  assert.match(checkBundle(dir).errors.join(), /Cannot find ag-psd/);
});

test('the print proof dialog belongs to the first load', async t => {
  assert.deepEqual(checkBundle(await dist(t, 'F(`Mô phỏng màu giấy`)')).errors, []);
});
