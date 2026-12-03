#!/usr/bin/env node
// Builds the BrickLink catalog that ships inside the app (assets/catalog/bricklink.json.gz)
// from files downloaded on BrickLink's Catalog Download page (sign in on bricklink.com,
// Catalog Items, Tab-Delimited File, "Include Year" ticked) for Parts, Minifigures and Sets.
//
//   node scripts/build-bricklink.mjs Parts.txt Minifigures.txt Sets.txt
//
// Each file replaces that kind; kinds you don't pass are kept from the existing file.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { parseBrickLinkFile, BUNDLED_BL } from '../src/partsdb.js';

const files = process.argv.slice(2);
if (!files.length) { console.error('Usage: node scripts/build-bricklink.mjs <BrickLink catalog files…>'); process.exit(1); }

let out = {};
try { out = JSON.parse(zlib.gunzipSync(fs.readFileSync(BUNDLED_BL)).toString('utf8')); } catch { /* first build */ }
let categories = {};
const parsed = files.map((f) => parseBrickLinkFile(fs.readFileSync(f, 'utf8'), path.basename(f)));
for (const p of parsed) if (p.kind === 'categories') categories = { ...categories, ...p.categories };
for (const p of parsed) {
  if (!['part', 'minifig', 'set'].includes(p.kind)) continue;
  out[p.kind] = p.rows.map((r) => [r.no, r.name, categories[r.category] || r.category || null, r.year || null]);
  console.log(`${p.kind}: ${out[p.kind].length}`);
  if (p.kind === 'part') {
    // Old numbers BrickLink merged into another part, so people typing them still find it.
    const main = new Set(p.rows.map((r) => r.no.toLowerCase()));
    out.alias = {};
    for (const r of p.rows) for (const a of r.alt || []) if (!main.has(a.toLowerCase())) out.alias[a.toLowerCase()] = r.no.toLowerCase();
    console.log(`part aliases: ${Object.keys(out.alias).length}`);
  }
}
out.built = new Date().toISOString().slice(0, 10);
out.source = 'BrickLink Catalog Download';
fs.mkdirSync(path.dirname(BUNDLED_BL), { recursive: true });
const gz = zlib.gzipSync(JSON.stringify(out), { level: 9 });
fs.writeFileSync(BUNDLED_BL, gz);
console.log(`Wrote ${path.relative(process.cwd(), BUNDLED_BL)} (${(gz.length / 1048576).toFixed(1)} MB)`);
