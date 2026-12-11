// Game icons for the recorded-games timeline, copied from the Kries-Dev/BuildOrders icon folders.
//
//   node scripts/sync-icons.mjs ../BuildOrders
//
// src/data/icon-catalog.json lists every icon a rec can refer to (units, buildings, techs, god powers),
// read from the game's own tables inside a .mythrec. This copies each one that exists in BuildOrders
// to public/icons/<name>.webp (64 px) and writes the ones still missing to src/data/icons-missing.json.
// Add the missing PNGs to BuildOrders (same file name) and run it again. Existing icons are kept unless --force.
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import sharp from 'sharp';

const repo = resolve(process.argv[2] || '../BuildOrders');
const force = process.argv.includes('--force');
const site = resolve(new URL('..', import.meta.url).pathname);
const catalog = JSON.parse(readFileSync(join(site, 'src/data/icon-catalog.json'), 'utf8'));
const out = join(site, 'public/icons');
mkdirSync(out, { recursive: true });

const sources = new Map();
for (const dir of ['Build Orders/Icons', 'Icons']) {
  const full = join(repo, dir);
  if (!existsSync(full)) continue;
  for (const f of readdirSync(full)) if (/\.png$/i.test(f)) {
    const key = f.replace(/\.png$/i, '').toLowerCase();
    if (!sources.has(key)) sources.set(key, join(full, f));
  }
}

const present = [], missing = [];
for (const [name, kind] of Object.entries(catalog)) {
  const src = sources.get(name);
  if (!src) { missing.push({ name, kind }); continue; }
  const dest = join(out, `${name}.webp`);
  if (force || !existsSync(dest)) {
    await sharp(src).resize(64, 64, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).webp({ quality: 80 }).toFile(dest);
  }
  present.push(name);
}
writeFileSync(join(site, 'src/data/icons-present.json'), JSON.stringify(present.sort()) + '\n');
writeFileSync(join(site, 'src/data/icons-missing.json'), JSON.stringify(missing, null, 2) + '\n');
console.log(`${present.length} icons in public/icons, ${missing.length} missing (src/data/icons-missing.json)`);
