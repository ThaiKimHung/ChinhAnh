// Run after `vite build`: fails when the first load grows past the budget or
// pulls in a library that should only load when its feature is used.
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

// First-load scripts and styles, gzip, in kB (1000 bytes, as Vite prints).
// About 10% above the 240 kB measured on 23/12/2026 (228 JS + 12 CSS).
export const BUDGET_KB = 265;

// Text that survives minification. Chunk names are not enough: an inlined library has none.
const DEFERRED = {
  'lcms-wasm': /["'`]cmsDoTransform["'`]/,
  libraw: /new URL\(["'`]libraw\.wasm["'`],\s*import\.meta/,
  'ag-psd': /Placed layer ID must be in a GUID format/,
};

export function checkBundle(dist, budget = BUDGET_KB) {
  const assets = join(dist, 'assets');
  const files = new Map(readdirSync(assets).filter(name => /\.(js|css)$/.test(name)).map(name => {
    const bytes = readFileSync(join(assets, name));
    return [name, { name, text: bytes.toString(), raw: bytes.length, gzip: gzipSync(bytes).length }];
  }));
  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  const tags = html.match(/<(?:script\b[^>]*\bsrc|link\b[^>]*\brel="(?:stylesheet|modulepreload)")[^>]*>/g) ?? [];
  const queue = tags.map(tag => basename(tag.match(/\b(?:src|href)="([^"]+)"/)[1]));
  if (!queue.length) throw new Error('No script or stylesheet found in ' + join(dist, 'index.html'));
  const first = new Set();
  for (const name of queue) {
    const file = files.get(name);
    if (!file) throw new Error('index.html refers to a missing file: ' + name);
    if (first.has(file)) continue;
    first.add(file);
    // Static imports only: import("./x.js") is loaded on demand.
    for (const match of file.text.matchAll(/\b(?:from|import)\s*["'`]\.\/([^"'`]+\.js)["'`]/g)) queue.push(match[1]);
  }

  const total = [...first].reduce((sum, file) => sum + file.gzip, 0) / 1000;
  const errors = [];
  if (total > budget) errors.push(`First load is ${total.toFixed(1)} kB gzip, over the ${budget} kB budget.`);
  for (const [library, signature] of Object.entries(DEFERRED)) {
    const found = [...files.values()].filter(file => signature.test(file.text));
    if (!found.length) errors.push(`Cannot find ${library} in any file: update its signature in scripts/check-bundle.mjs.`);
    for (const file of found) if (first.has(file)) errors.push(`${library} is in the first load (${file.name}).`);
  }
  const onDemand = [...files.values()].filter(file => !first.has(file) && file.name.endsWith('.js'))
    .sort((a, b) => b.gzip - a.gzip).slice(0, 8);
  return { first: [...first], onDemand, total, errors };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { first, onDemand, total, errors } = checkBundle(process.argv[2] ?? 'dist');
  const row = file => `  ${(file.raw / 1000).toFixed(1).padStart(8)} ${(file.gzip / 1000).toFixed(1).padStart(8)}  ${file.name}`;
  console.log(['      raw     gzip  (kB)', 'First load', ...first.map(row),
    `  total gzip ${total.toFixed(1)} kB, budget ${BUDGET_KB} kB`, 'Largest on demand', ...onDemand.map(row)].join('\n'));
  for (const error of errors) console.error('FAIL: ' + error);
  if (errors.length) process.exitCode = 1;
}
