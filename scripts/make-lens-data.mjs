// Makes src/engine/lensData.js from the lens database of Lensfun (https://github.com/lensfun/lensfun, data/db,
// CC BY-SA 3.0). Usage: node scripts/make-lens-data.mjs <folder with the XML files>
// Each calibration is fitted with the single bend that perspective.js uses, see bendOf.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const [folder] = process.argv.slice(2);
if (!folder) throw new Error('Usage: node scripts/make-lens-data.mjs <data/db of Lensfun>');

const plain = text => text.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").trim();
const all = (xml, tag) => [...xml.matchAll(new RegExp(`<${tag}(\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g'))].map(([, attributes = '', body]) => ({ attributes, body }));
const first = (xml, tag) => { const [found] = all(xml, tag).filter(({ attributes }) => !attributes.includes('lang=')); return found && plain(found.body); };
const english = (xml, tag) => { const found = all(xml, tag).find(({ attributes }) => attributes.includes('lang="en"')); return found && plain(found.body); };

const curves = {
  ptlens: ({ a = 0, b = 0, c = 0 }) => r => a * r ** 4 + b * r ** 3 + c * r * r + (1 - a - b - c) * r,
  poly3: ({ k1 = 0 }) => r => r * (1 - k1 + k1 * r * r),
  poly5: ({ k1 = 0, k2 = 0 }) => r => r * (1 + k1 * r * r + k2 * r ** 4),
};
/** The `bend` for which r - bend * r ** 3, times a constant, comes nearest to the curve; r is 1 at the corners. */
function bendOf(curve, corner) {
  let s11 = 0, s13 = 0, s33 = 0, t1 = 0, t3 = 0;
  for (let i = 1; i <= 40; i++) {
    const r = i / 40, y = curve(r * corner);
    s11 += r * r * r; s13 += r ** 5; s33 += r ** 7; t1 += r * r * y; t3 += r ** 4 * y;
  }
  return (s13 * t1 - s11 * t3) / (s33 * t1 - s13 * t3);
}

const cameras = {}, lenses = [], fixed = new Map(), mounts = new Map();
for (const file of readdirSync(folder).filter(name => name.endsWith('.xml')).sort()) {
  const xml = readFileSync(path.join(folder, file), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  for (const { body } of all(xml, 'lens')) {
    if ((first(body, 'type') ?? 'rectilinear') !== 'rectilinear') continue;
    const [w, h = 1] = (first(body, 'aspect-ratio') ?? '3:2').split(':').map(Number), corner = Math.hypot(w / h, 1);
    const points = [...body.matchAll(/<distortion\s([^>]*)\/>/g)].map(([, text]) => {
      const { model, focal, ...terms } = Object.fromEntries([...text.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [key, key === 'model' ? value : Number(value)]));
      return [focal, Math.round(bendOf(curves[model](terms), corner) * 1e4) / 1e4];
    }).sort((a, b) => a[0] - b[0]);
    if (!points.length) continue;
    const maker = first(body, 'maker'), name = first(body, 'model'), label = english(body, 'model');
    const mount = first(body, 'mount'), fixedLens = /^[a-z]/.test(mount);
    const shown = fixedLens || !label ? name : label;
    lenses.push([shown.toLowerCase().startsWith(maker.toLowerCase()) ? shown : `${maker} ${shown}`, Number(first(body, 'cropfactor')), points.flat(), ...(name === shown ? [] : [name])]);
    // A camera whose lens cannot be changed needs no name of a lens. With an adapter in front there are several.
    if (fixedLens && !(fixed.has(mount) && /standard/i.test(lenses[fixed.get(mount)][0]))) fixed.set(mount, lenses.length - 1);
  }
  for (const { body } of all(xml, 'camera')) {
    const name = first(body, 'model');
    cameras[name] = [Number(first(body, 'cropfactor'))];
    mounts.set(name, first(body, 'mount'));
  }
}
for (const [name, mount] of mounts) if (fixed.has(mount)) cameras[name].push(fixed.get(mount));

writeFileSync(new URL('../src/engine/lensData.js', import.meta.url),
  '// From Lensfun (https://lensfun.github.io), CC BY-SA 3.0. Made by scripts/make-lens-data.mjs, do not edit.\nexport default ' + JSON.stringify({ cameras, lenses }) + ';\n');
console.log(`${lenses.length} lenses, ${Object.keys(cameras).length} cameras`);
