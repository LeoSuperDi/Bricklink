#!/usr/bin/env node
// Builds the offline parts catalog that ships inside the app (assets/catalog/catalog.json.gz).
// Source: Rebrickable's free CSV downloads, which use BrickLink-style part numbers for most parts.
// The app itself gets the same lists once a day (src/dailycatalog.js); this is the copy it starts with.
//
//   node scripts/build-catalog.mjs            download the latest CSVs and rebuild
//   node scripts/build-catalog.mjs <dir>      build from *.csv.gz files already in <dir>
//
// If a download fails, the catalog already in the repo is kept, so builds never break.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { buildCatalog, download } from '../src/dailycatalog.js';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'catalog', 'catalog.json.gz');
const dir = process.argv[2];

try {
  const catalog = await buildCatalog(dir ? (name) => zlib.gunzipSync(fs.readFileSync(path.join(dir, `${name}.csv.gz`))).toString('utf8') : download);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const gz = zlib.gzipSync(JSON.stringify(catalog), { level: 9 });
  fs.writeFileSync(OUT, gz);
  console.log(`Catalog: ${catalog.parts.length} parts, ${catalog.minifigs.length} minifigs, ${catalog.sets.length} sets, ${catalog.elements.length} element ids, ${(gz.length / 1048576).toFixed(1)} MB`);
} catch (e) {
  if (!fs.existsSync(OUT)) { console.error(e.message); process.exit(1); }
  console.warn(`Catalog download failed (${e.message}); keeping the existing catalog.`);
}
