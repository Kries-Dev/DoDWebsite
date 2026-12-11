// Map images for the recorded-games page, taken from the DoD Draft map list.
//
//   node scripts/sync-maps.mjs ../DoDDraft        (path to a local clone of DeitiesOfDeath/DoDDraft)
//
// Reads src/data/maps.ts in DoDDraft, copies local images from its public/ folder or downloads the
// wiki ones, writes 320px WebP files to public/maps/<id>.webp and the list to src/data/maps.json.
// Run it again after adding maps to the draft tool. Existing images are kept unless --force.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import sharp from 'sharp';

const draft = resolve(process.argv[2] || '../DoDDraft');
const force = process.argv.includes('--force');
const site = resolve(new URL('..', import.meta.url).pathname);
const src = readFileSync(join(draft, 'src/data/maps.ts'), 'utf8');
const outDir = join(site, 'public/maps');
mkdirSync(outDir, { recursive: true });

const entries = [...src.matchAll(/\{\s*id:\s*'([^']+)',\s*name:\s*'([^']+)',\s*image:\s*'([^']+)'/g)]
  .map(([, id, name, image]) => ({ id, name, image }));
if (!entries.length) throw new Error('No maps found in ' + join(draft, 'src/data/maps.ts'));

const maps = [];
for (const m of entries) {
  const file = join(outDir, `${m.id}.webp`);
  try {
    if (force || !existsSync(file)) {
      let buf;
      if (/^https?:/.test(m.image)) {
        const res = await fetch(m.image);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        buf = Buffer.from(await res.arrayBuffer());
      } else {
        buf = readFileSync(join(draft, 'public', m.image.replace(/^\//, '')));
      }
      await sharp(buf).resize({ width: 320, height: 320, fit: 'inside', withoutEnlargement: true }).webp({ quality: 82 }).toFile(file);
    }
    maps.push({ id: m.id, name: m.name, image: `/maps/${m.id}.webp` });
    console.log('ok  ', m.id);
  } catch (e) {
    maps.push({ id: m.id, name: m.name, image: null });
    console.warn('skip', m.id, '-', e.message);
  }
}
maps.sort((a, b) => a.name.localeCompare(b.name));
writeFileSync(join(site, 'src/data/maps.json'), JSON.stringify(maps, null, 2) + '\n');
console.log(`${maps.filter((m) => m.image).length}/${maps.length} maps with images → src/data/maps.json`);
