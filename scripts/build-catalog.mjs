#!/usr/bin/env node
// Builds the offline parts catalog that ships inside the app (assets/catalog/catalog.json.gz).
// Source: Rebrickable's free CSV downloads, which use BrickLink-style part numbers for most parts.
//
//   node scripts/build-catalog.mjs            download the latest CSVs and rebuild
//   node scripts/build-catalog.mjs <dir>      build from *.csv.gz files already in <dir>
//
// If a download fails, the catalog already in the repo is kept, so builds never break.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(here, '..', 'assets', 'catalog', 'catalog.json.gz');
const FILES = ['parts', 'part_categories', 'colors', 'minifigs', 'sets', 'themes', 'elements'];
const CDN = 'https://cdn.rebrickable.com/media/downloads';

// RFC 4180 CSV: quoted fields may hold commas, quotes ("") and newlines.
export function parseCsv(text) {
  const rows = [];
  let row = []; let field = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; } else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const [head, ...body] = rows.filter((r) => r.length > 1 || r[0]);
  return body.map((r) => Object.fromEntries(head.map((k, j) => [k, r[j] ?? ''])));
}

async function load(name, dir) {
  let buf;
  if (dir) buf = fs.readFileSync(path.join(dir, `${name}.csv.gz`));
  else {
    const res = await fetch(`${CDN}/${name}.csv.gz`);
    if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
    buf = Buffer.from(await res.arrayBuffer());
  }
  return parseCsv(zlib.gunzipSync(buf).toString('utf8'));
}

async function main() {
  const dir = process.argv[2];
  const t = {};
  try {
    for (const f of FILES) t[f] = await load(f, dir);
  } catch (e) {
    if (fs.existsSync(OUT)) { console.warn(`Catalog download failed (${e.message}); keeping the existing catalog.`); return; }
    throw e;
  }

  const catalog = {
    source: 'Rebrickable',
    built: new Date().toISOString().slice(0, 10),
    categories: Object.fromEntries(t.part_categories.map((c) => [c.id, c.name])),
    themes: Object.fromEntries(t.themes.map((x) => [x.id, [x.name, x.parent_id ? Number(x.parent_id) : null]])),
    colors: t.colors.filter((c) => Number(c.id) >= 0).map((c) => [Number(c.id), c.name, c.rgb, c.is_trans === 'True' ? 1 : 0]),
    // [number, name, category id]
    parts: t.parts.map((p) => [p.part_num, p.name, Number(p.part_cat_id)]),
    // [number, name, piece count]
    minifigs: t.minifigs.map((m) => [m.fig_num, m.name, Number(m.num_parts) || 0]),
    // [number, name, year, theme id, piece count]
    sets: t.sets.map((s) => [s.set_num, s.name, Number(s.year) || null, Number(s.theme_id) || null, Number(s.num_parts) || 0]),
    // [LEGO element id, part number, color id]: the number printed on LEGO's bags and in instruction parts lists.
    elements: t.elements.map((e) => [e.element_id, e.part_num, Number(e.color_id)]),
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const gz = zlib.gzipSync(JSON.stringify(catalog), { level: 9 });
  fs.writeFileSync(OUT, gz);
  console.log(`Catalog: ${catalog.parts.length} parts, ${catalog.minifigs.length} minifigs, ${catalog.sets.length} sets, ${catalog.elements.length} element ids, ${(gz.length / 1048576).toFixed(1)} MB`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
