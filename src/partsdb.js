// The offline parts catalog: names, categories and years for every part, minifig and set,
// so lookups and name searches work with no API keys and no internet.
//
// Three layers, first one wins:
//  1. BrickLink catalog files you add in Settings (newer than the app's copy).
//  2. BrickLink's catalog that ships with the app (assets/catalog/bricklink.json.gz, built by
//     scripts/build-bricklink.mjs from BrickLink's Catalog Download files), so BrickLink numbers
//     like sw0002 or 3626cpb0300 are found exactly.
//  3. The Rebrickable catalog, for parts and sets BrickLink's files don't cover and for element ids: the copy
//     that ships with the app (assets/catalog/catalog.json.gz) or today's (see dailycatalog.js), whichever is newer.
// BrickLink is the one that's right. Rebrickable gives many parts numbers of its own (3626cpr0411), so what only
// it has comes last in searches and is marked in the app, and its minifigures (fig-000123) are left out.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { dataFile } from './db.js';
import { colorByName, inferCategory, partCategory, MINIFIG_CATEGORY } from './catalog.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const BUNDLED = path.join(here, '..', 'assets', 'catalog', 'catalog.json.gz');
export const BUNDLED_BL = path.join(here, '..', 'assets', 'catalog', 'bricklink.json.gz');
const KINDS = ['part', 'minifig', 'set'];
const SLICE = 3000;

let base = null; // the shipped catalog
let baseBL = null; // BrickLink's catalog as shipped: { built, part: [[no, name, category, year]], minifig: [...], set: [...] }
let index = null; // { part: Map, minifig: Map, set: Map, element: Map, list: {part:[], ...} }
let userFile = null;
let version = 0; // goes up when your BrickLink items change

const norm = (s) => String(s || '').toLowerCase().replace(/(\d)\s*x\s*(?=\d)/g, '$1x').replace(/\s+/g, ' ').trim();

// Rebrickable category names mapped to the categories BrickVault sorts by.
const CATEGORY_MAP = {
  Baseplates: 'Baseplates', 'Bricks Sloped': 'Slopes', 'Bricks Special': 'Bricks', 'Bricks Wedged': 'Wedges', Containers: 'Containers & Supports',
  'Technic Bricks': 'Technic Other', 'Plates Special': 'Plates', Bricks: 'Bricks', 'Technic Connectors': 'Technic Other', Plates: 'Plates',
  'Tiles Special': 'Tiles', 'Windows and Doors': 'Windows, Doors & Fences', 'Gear Parts': 'Technic Gears', 'Hinges, Arms and Turntables': 'Hinges, Brackets & Clips',
  Tiles: 'Tiles', 'Bricks Round and Cones': 'Arches & Round Bricks', 'Plates Round Curved and Dishes': 'Round Parts', Panels: 'Panels',
  'Animals / Creatures': 'Animals', 'Wheels and Tyres': 'Wheels & Tires', 'Bars, Ladders and Fences': 'Windows, Doors & Fences',
  'Supports, Girders and Cranes': 'Containers & Supports', 'Bricks Curved': 'Bricks', 'Technic Panels': 'Technic Other', 'Technic Axles': 'Technic Pins & Axles',
  'Windscreens and Fuselage': 'Windows, Doors & Fences', 'Plates Wedged': 'Wedge Plates', 'Technic Beams': 'Technic Beams', 'Technic Gears': 'Technic Gears',
  'Technic Pins': 'Technic Pins & Axles', 'Technic Bushes': 'Technic Pins & Axles', 'Technic Beams Special': 'Technic Beams', Stickers: 'Stickers',
  'Tiles Round and Curved': 'Tiles', 'Plants & Trees': 'Plants', 'Technic Steering, Suspension and Engine': 'Technic Other', 'Technic Special': 'Technic Other',
  'Animal / Creature Accessories': 'Animals', 'Animal / Creature Body Parts': 'Animals', Pneumatics: 'Technic Other',
  'Minifig Heads': MINIFIG_CATEGORY.Heads, 'Minifig Upper Body': MINIFIG_CATEGORY.Torsos, 'Minifig Lower Body': MINIFIG_CATEGORY.Legs,
  'Minifig Headwear': MINIFIG_CATEGORY['Hair and headgear'], 'Minifig Headwear Accessories': MINIFIG_CATEGORY['Hair and headgear'],
  'Minifig Hipwear': MINIFIG_CATEGORY['Capes, armor and backpacks'], 'Minifig Neckwear': MINIFIG_CATEGORY['Capes, armor and backpacks'],
  'Minifig Shields, Weapons, & Tools': MINIFIG_CATEGORY['Weapons and tools'], Tools: MINIFIG_CATEGORY['Weapons and tools'],
  'Minifig Accessories': MINIFIG_CATEGORY.Accessories,
};
// BrickLink's own category names start with the broad kind ("Minifigure, Head", "Plate, Round").
const BL_CATEGORY = [
  [/^minifigure, head/i, MINIFIG_CATEGORY.Heads], [/^minifigure, (torso|body)/i, MINIFIG_CATEGORY.Torsos], [/^minifigure, legs/i, MINIFIG_CATEGORY.Legs],
  [/^minifigure, (hair|headgear)/i, MINIFIG_CATEGORY['Hair and headgear']], [/^minifigure, weapon|^minifigure, utensil/i, MINIFIG_CATEGORY['Weapons and tools']],
  [/^minifigure, (body wear|neckwear|cape)/i, MINIFIG_CATEGORY['Capes, armor and backpacks']], [/^minifigure/i, MINIFIG_CATEGORY.Accessories],
];

/** The sorting category for a catalog part, from its catalog category and name. */
export function appCategory(catalogCategory, name) {
  if (catalogCategory && CATEGORY_MAP[catalogCategory]) return CATEGORY_MAP[catalogCategory];
  for (const [re, cat] of BL_CATEGORY) if (re.test(catalogCategory || '')) return cat;
  return inferCategory(name || catalogCategory);
}

function userCatalogPath() {
  const f = dataFile();
  return f ? path.join(path.dirname(f), 'bricklink-catalog.json') : null;
}

// Today's copy of the Rebrickable catalog, kept beside the database.
function dailyPath() {
  const f = dataFile();
  return f ? path.join(path.dirname(f), 'catalog-daily.json.gz') : null;
}
const builtOn = (text) => /"built":"([\d-]+)"/.exec(text.slice(0, 200))?.[1] || '';
/** The newer of the shipped catalog and today's, as text. */
const newest = (texts) => texts.filter(Boolean).sort((a, b) => builtOn(b).localeCompare(builtOn(a)))[0];
const gunzipped = (p) => { try { return p && fs.existsSync(p) ? zlib.gunzipSync(fs.readFileSync(p)).toString('utf8') : null; } catch { return null; } };

function readUser() {
  const p = userCatalogPath();
  userFile = p;
  try { return p && fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null; } catch { return null; }
}

let building = null; // the load in progress, done in slices
function load() {
  if (index && userFile === userCatalogPath()) return index;
  building ||= build();
  while (!building.next().done);
  building = null;
  return index;
}

/** Loads the catalog a slice at a time, so the app never freezes while it does. */
export async function warmCatalog() {
  const unzip = promisify(zlib.gunzip);
  const pause = () => new Promise((r) => { setTimeout(r, 4); });
  const read = async (p) => { try { return p && fs.existsSync(p) ? (await unzip(fs.readFileSync(p))).toString('utf8') : null; } catch { return null; } };
  try { const texts = [await read(dailyPath()), await read(BUNDLED)]; await pause(); base ||= JSON.parse(newest(texts)); await pause(); } catch { /* load() copes */ }
  try { const b = await unzip(fs.readFileSync(BUNDLED_BL)); baseBL ||= JSON.parse(b.toString('utf8')); await pause(); } catch { /* load() copes */ }
  if (index) return;
  building ||= build();
  // Something may need the catalog meanwhile: load() then finishes the job at once.
  while (building) { if (building.next().done) building = null; else await pause(); }
}

/** Puts a fresh catalog in place a slice at a time. Lookups keep using the old one until the new one is ready. */
async function rebuild() {
  for (let v = -1; v !== version;) {
    v = version;
    const job = build();
    while (!job.next().done) await new Promise((r) => { setTimeout(r, 4); });
  }
}

/**
 * Use today's catalog from now on. Returns the parts and sets to ask BrickLink about: [{ kind, no }]. Those are the
 * new ones, and the `first` time also this year's sets, which may have come out after BrickLink's own list was made.
 */
export async function saveDailyCatalog(next, first = false) {
  if (!index) await warmCatalog(); // a slice at a time, so the app doesn't stop
  load();
  const was = base;
  // A list that comes in short is a broken download, not LEGO giving up on parts.
  for (const k of ['parts', 'minifigs', 'sets', 'elements']) if (next[k].length < was[k].length * 0.95) throw new Error(`the ${k} list came in short`);
  const p = dailyPath();
  if (p) {
    const gz = await promisify(zlib.gzip)(JSON.stringify(next));
    fs.writeFileSync(`${p}.new`, gz);
    fs.renameSync(`${p}.new`, p);
  }
  base = next;
  await rebuild();
  const fresh = []; const recent = [];
  for (const [kind, list] of [['part', 'parts'], ['set', 'sets']]) {
    const had = new Set(was[list].map((r) => r[0]));
    for (const [no, , year] of next[list]) {
      const isNew = !had.has(no);
      if (!isNew && !(first && kind === 'set' && year >= new Date().getFullYear())) continue;
      if (/(pr|pat|upn)\d/.test(no)) continue; // Rebrickable's own numbers for prints
      if (load()[kind].get(no.toLowerCase())?.source === 'Rebrickable') (isNew ? fresh : recent).push({ kind, no });
    }
  }
  return [...fresh, ...recent];
}

/** BrickLink's minifigure series that still get new ones, busiest first: { prefix: 'sw', last: 1554, digits: 4, theme }. */
export function minifigSeries() {
  const all = new Map(); const figs = load().list.minifig;
  const recent = figs.reduce((y, e) => Math.max(y, e.year || 0), 0) - 1;
  for (const e of figs) {
    const m = e.source === 'BrickLink' && /^([a-z_]+)(\d+)[a-z]*$/.exec(e._no);
    if (!m) continue;
    const s = all.get(m[1]) || { prefix: m[1], last: 0, digits: 3, theme: null, news: 0 };
    if (Number(m[2]) > s.last) { s.last = Number(m[2]); s.digits = m[2].length; s.theme = String(e.catalog_category || '').split(' / ')[0] || null; }
    if (e.year >= recent) s.news++;
    all.set(m[1], s);
  }
  return [...all.values()].filter((s) => s.news).sort((a, b) => b.news - a.news);
}

/** BrickLink's API gives only the last part of a category ("Star Wars Episode 1"): find the full one ("Star Wars / Star Wars Episode 1"). */
export function fullCategory(kind, name, theme = null) {
  if (!name || name === theme) return theme;
  const full = load().list[kind].find((e) => e.source === 'BrickLink' && (e.catalog_category === name || e.catalog_category?.endsWith(` / ${name}`)));
  return full ? full.catalog_category : [theme, name].filter(Boolean).join(' / ');
}

function* build() {
  if (!base) {
    try { base = JSON.parse(newest([gunzipped(dailyPath()), gunzipped(BUNDLED)])); } catch { base = { parts: [], minifigs: [], sets: [], elements: [], categories: {}, themes: {}, colors: [] }; }
  }
  if (!baseBL) {
    try { baseBL = JSON.parse(zlib.gunzipSync(fs.readFileSync(BUNDLED_BL)).toString('utf8')); } catch { baseBL = {}; }
  }
  const user = readUser();
  const themeName = (id) => base.themes[id]?.[0] || null;
  const topTheme = (id) => { let t = base.themes[id]; let g = 0; while (t?.[1] && base.themes[t[1]] && g++ < 5) t = base.themes[t[1]]; return t?.[0] || null; };
  const idx = { part: new Map(), minifig: new Map(), set: new Map(), element: new Map(), list: { part: [], minifig: [], set: [] }, user };
  const add = (kind, e) => {
    const key = e.item_no.toLowerCase();
    const had = idx[kind].get(key);
    if (had && had.source === 'BrickLink') return;
    if (had) idx.list[kind][had._i] = null;
    e._i = idx.list[kind].length;
    e._n = norm(e.name);
    e._no = key;
    idx[kind].set(key, e);
    idx.list[kind].push(e);
  };
  let n = 0;
  // BrickLink's files first, so they take priority over the shipped catalog.
  if (user) {
    for (const kind of KINDS) {
      for (const [no, [name, category, year]] of Object.entries(user[kind] || {})) {
        if (++n % SLICE === 0) yield;
        add(kind, { kind, item_no: no, name, catalog_category: category || null, year: year || null, source: 'BrickLink' });
      }
    }
  }
  for (const kind of KINDS) {
    for (const [no, name, category, year] of baseBL[kind] || []) {
      if (++n % SLICE === 0) yield;
      add(kind, { kind, item_no: no, name, catalog_category: category || null, year: year || null, source: 'BrickLink' });
    }
  }
  // Old numbers BrickLink has merged into another (3069b is now 3069, 3626c is now 3626).
  idx.alias = new Map(Object.entries(baseBL.alias || {}).filter(([, to]) => idx.part.has(to)).map(([from, to]) => [from, idx.part.get(to)]));
  const cat = (id) => base.categories[id] || null;
  for (const [no, name, c] of base.parts) {
    if (++n % SLICE === 0) yield;
    if (!idx.alias.has(no.toLowerCase())) add('part', { kind: 'part', item_no: no, name, catalog_category: cat(c), source: 'Rebrickable' });
  }
  for (const [no, name, pcs] of baseBL.minifig?.length ? [] : base.minifigs) {
    if (++n % SLICE === 0) yield;
    add('minifig', { kind: 'minifig', item_no: no, name, pieces: pcs, source: 'Rebrickable' });
  }
  for (const [no, name, year, theme, pcs] of base.sets) {
    if (++n % SLICE === 0) yield;
    add('set', { kind: 'set', item_no: no, name, year, theme: topTheme(theme), subtheme: themeName(theme), pieces: pcs, source: 'Rebrickable' });
  }
  const colors = new Map(base.colors.map(([id, name, rgb]) => [id, { name, rgb }]));
  idx.partColors = new Map();
  for (const [el, part, color] of base.elements) {
    if (++n % SLICE === 0) yield;
    idx.element.set(String(el), { part, color: colors.get(color) || null });
    const k = part.toLowerCase();
    if (!idx.partColors.has(k)) idx.partColors.set(k, new Set());
    if (colors.get(color)) idx.partColors.get(k).add(colors.get(color).name);
  }
  for (const k of KINDS) idx.list[k] = idx.list[k].filter(Boolean);
  index = idx;
}

function present(e) {
  if (!e) return null;
  const out = { kind: e.kind, item_no: e.item_no, name: e.name, source: e.source };
  if (e.kind === 'part') out.category = partCategory({ kind: 'part', item_no: e.item_no, name: e.name, category: appCategory(e.catalog_category, e.name) });
  if (e.catalog_category) out.catalog_category = e.catalog_category;
  // BrickLink files the minifigs and sets by theme: "Star Wars / Star Wars Episode 1".
  if (e.kind !== 'part' && e.source === 'BrickLink' && e.catalog_category && !e.theme) {
    const [top, ...rest] = e.catalog_category.split(' / ');
    out.theme = top;
    if (rest.length) out.subtheme = rest.join(' / ');
  }
  for (const k of ['year', 'theme', 'subtheme', 'pieces']) if (e[k] != null) out[k] = e[k];
  if (e.kind !== 'part' && e.source === 'Rebrickable') out.image_url = `https://cdn.rebrickable.com/media/sets/${e.item_no}.jpg`;
  return out;
}

/** Look up one item by its exact number. Sets also match without the "-1". */
export function catalogFind(kind, no) {
  const idx = load();
  const n = String(no || '').trim().toLowerCase();
  if (!n) return null;
  if (kind === 'element') return elementLookup(n);
  const map = idx[kind];
  if (!map) return null;
  let e = map.get(n);
  if (kind === 'part' && (!e || e.source !== 'BrickLink')) {
    // BrickLink's current number for an old one, including printed heads (3626cpb0300 is now 3626pb0300).
    const to = idx.alias.get(n) || idx.alias.get(n.replace(/^(3626)[bc](p.+)$/, '$1$2')) || map.get(n.replace(/^(3626)[bc](p.+)$/, '$1$2'));
    if (to) e = to;
  }
  if (!e && kind === 'set' && !n.includes('-')) e = map.get(`${n}-1`);
  // BrickLink's plain numbers (973, 3062) are often split by mold version in the catalog (973c01, 3062b).
  if (!e && kind === 'part' && /^\d+$/.test(n)) e = ['b', 'a', 'c', 'c01'].map((s) => map.get(n + s)).find(Boolean);
  return present(e);
}

/** A LEGO element id (the 6 or 7 digit number on bags and in instruction part lists) is one part in one color. */
export function elementLookup(id) {
  const e = load().element.get(String(id).trim());
  if (!e) return null;
  const part = catalogFind('part', e.part) || { kind: 'part', item_no: e.part, name: null };
  const bl = e.color ? colorByName(e.color.name) : null;
  return { ...part, element_id: String(id).trim(), color_name: e.color?.name || null, color_id: bl?.id ?? null };
}

/**
 * Work out what a typed number is. `kind` narrows it ('any' tries everything).
 * Returns the best match plus other kinds the number also matches.
 */
export function catalogResolve(q, kind = 'any') {
  const n = String(q || '').trim();
  if (!n) return null;
  if (kind && kind !== 'any') {
    const hit = catalogFind(kind, n) || (kind === 'part' && /^\d{6,7}$/.test(n) ? elementLookup(n) : null);
    return hit ? { ...hit, others: [] } : null;
  }
  const order = /^\d{6,7}$/.test(n) ? ['element', 'set', 'part', 'minifig']
    : /^\d{5}(-\d+)?$/.test(n) || /-\d+$/.test(n) ? ['set', 'part', 'minifig']
      : /^[a-z]{2,4}\d{3,4}[a-z]?$/i.test(n) ? ['minifig', 'part', 'set'] : ['part', 'minifig', 'set'];
  const hits = order.map((k) => catalogFind(k, n)).filter(Boolean);
  if (!hits.length) return null;
  return { ...hits[0], others: hits.slice(1).map((x) => ({ kind: x.kind, item_no: x.item_no, name: x.name })) };
}

/** Search by number or by words in the name ("2x4 brick", "darth vader", "head smile"). */
export function catalogSearch(q, { kind = 'any', limit = 24 } = {}) {
  const idx = load();
  const ql = String(q || '').trim().toLowerCase();
  if (!ql) return [];
  const words = norm(ql).split(' ').filter(Boolean);
  const kinds = kind && kind !== 'any' ? [kind] : KINDS;
  const scored = [];
  for (const k of kinds) {
    for (const e of idx.list[k]) {
      let s = -1;
      if (e._no === ql) s = 1000;
      else if (ql.length >= 3 && e._no.startsWith(ql)) s = 600 - (e._no.length - ql.length);
      else if (words.every((w) => e._n.includes(w))) {
        s = 200 - Math.min(150, e._n.length / 2);
        if (e._n.startsWith(words[0])) s += 25;
        if (words.every((w) => new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`).test(e._n))) s += 40;
        if (k === 'part' && /sticker|^duplo|^\d+ pattern/i.test(e.name)) s -= 60;
      }
      if (s > 0) scored.push([e.source === 'BrickLink' ? s + 400 : s, e]); // BrickLink's own before anything else
    }
  }
  scored.sort((a, b) => b[0] - a[0]);
  return scored.slice(0, limit).map(([, e]) => present(e));
}

/** BrickLink color ids a part is made in, from LEGO's element list. Empty if unknown. */
export function colorsFor(no) {
  const names = load().partColors.get(String(no || '').toLowerCase());
  return names ? [...names].map((n) => colorByName(n)?.id).filter((id) => id != null) : [];
}

/** A name for a number, or null. */
export function catalogName(kind, no) {
  return catalogFind(kind || 'part', no)?.name || null;
}

export function catalogStats() {
  const idx = load();
  const u = idx.user;
  return {
    built: base?.built || null,
    source: base?.source || null,
    parts: idx.list.part.length, minifigs: idx.list.minifig.length, sets: idx.list.set.length, elements: idx.element.size,
    bricklink_builtin: baseBL?.built ? { built: baseBL.built, parts: baseBL.part?.length || 0, minifigs: baseBL.minifig?.length || 0, sets: baseBL.set?.length || 0 } : null,
    bricklink: u?.files || Object.keys(u?.part || {}).length > 5000 ? { imported: u.imported, parts: Object.keys(u.part || {}).length, minifigs: Object.keys(u.minifig || {}).length, sets: Object.keys(u.set || {}).length } : null,
  };
}

// ---------------------------------------------------------------- BrickLink catalog files
const TYPE_LETTER = { P: 'part', M: 'minifig', S: 'set', G: 'gear', B: 'book', C: 'catalog', I: 'instructions', O: 'box' };

function guessKind(filename, rows) {
  const f = String(filename || '').toLowerCase();
  if (/minifig/.test(f)) return 'minifig';
  if (/set/.test(f)) return 'set';
  if (/part/.test(f)) return 'part';
  const nos = rows.slice(0, 50).map((r) => r.no);
  if (nos.filter((n) => /^[a-z]{2,4}\d{3,4}/i.test(n)).length > nos.length / 2) return 'minifig';
  if (nos.filter((n) => /-\d+$/.test(n)).length > nos.length / 2) return 'set';
  return 'part';
}

const decode = (s) => String(s).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)));

/**
 * Parse a file from BrickLink's Catalog Download page (tab-delimited text or XML) for parts, minifigures,
 * sets or categories. Returns { kind, rows: [{no, name, category, year}] } or { categories }.
 */
export function parseBrickLinkFile(text, filename = '') {
  text = String(text || '').replace(/^﻿/, '');
  if (/<ITEM>/i.test(text)) {
    const rows = [];
    const tag = (block, t) => { const m = new RegExp(`<${t}>([\\s\\S]*?)</${t}>`, 'i').exec(block); return m ? decode(m[1].trim()) : ''; };
    for (const m of text.matchAll(/<ITEM>([\s\S]*?)<\/ITEM>/gi)) {
      const b = m[1];
      rows.push({ type: TYPE_LETTER[tag(b, 'ITEMTYPE').toUpperCase()] || null, no: tag(b, 'ITEMID'), name: tag(b, 'ITEMNAME'), category: tag(b, 'CATEGORYNAME') || tag(b, 'CATEGORY'), year: Number(tag(b, 'ITEMYEAR')) || null });
    }
    const kind = rows.find((r) => r.type)?.type || guessKind(filename, rows);
    return { kind, rows: rows.filter((r) => r.no && (!r.type || r.type === kind)) };
  }
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return { kind: null, rows: [] };
  const head = lines[0].split('\t').map((h) => h.trim().toLowerCase());
  const col = (...res) => head.findIndex((h) => res.some((re) => re.test(h)));
  const cNo = col(/^number$/, /^item ?no/, /^item ?id/, /^item number/);
  const cName = col(/^name$/, /^item ?name/, /^description/);
  const cCatName = col(/^category name/);
  const cCatId = col(/^category id/, /^category$/);
  const cYear = col(/year/);
  const cAlt = col(/^alternate/);
  if (cNo < 0 && cCatId >= 0 && cCatName >= 0) {
    // The categories file: id -> name.
    return { kind: 'categories', categories: Object.fromEntries(lines.slice(1).map((l) => l.split('\t')).filter((c) => c[cCatId]?.trim()).map((c) => [c[cCatId].trim(), decode((c[cCatName] || '').trim())])) };
  }
  if (cNo < 0 || cName < 0) throw Object.assign(new Error('This doesn’t look like a BrickLink catalog file. On BrickLink, use Catalog Download with "Tab-Delimited File" or "XML", for Parts, Minifigures or Sets.'), { status: 400 });
  const rows = lines.slice(1).map((l) => l.split('\t')).filter((c) => c[cNo]).map((c) => ({
    no: c[cNo].trim(), name: decode((c[cName] || '').trim()),
    category: cCatName >= 0 ? decode((c[cCatName] || '').trim()) : (cCatId >= 0 ? (c[cCatId] || '').trim() : ''),
    year: cYear >= 0 ? Number(c[cYear]) || null : null,
    alt: cAlt >= 0 && c[cAlt] ? c[cAlt].split(',').map((a) => a.trim()).filter(Boolean) : [],
  }));
  return { kind: guessKind(filename, rows), rows };
}

/** Add BrickLink catalog files to the app's catalog. Each file replaces earlier ones of the same kind. */
export function importBrickLink(files) {
  const p = userCatalogPath();
  if (!p) throw new Error('The database is not open yet.');
  const user = readUser() || { part: {}, minifig: {}, set: {}, categories: {} };
  const added = {};
  const parsed = files.map((f) => ({ ...parseBrickLinkFile(f.text, f.name), forced: f.kind }));
  for (const f of parsed) if (f.kind === 'categories') Object.assign(user.categories ||= {}, f.categories);
  for (const f of parsed) {
    if (f.kind === 'categories') { added.categories = Object.keys(f.categories).length; continue; }
    const kind = KINDS.includes(f.forced) ? f.forced : f.kind;
    if (!KINDS.includes(kind)) continue;
    const map = {};
    for (const r of f.rows) map[r.no] = [r.name, user.categories?.[r.category] || r.category || null, r.year || null];
    user[kind] = map;
    added[kind] = (added[kind] || 0) + f.rows.length;
  }
  user.imported = new Date().toISOString().slice(0, 10);
  user.files = true;
  fs.writeFileSync(p, JSON.stringify(user));
  index = null; building = null; version++;
  return { added, stats: catalogStats() };
}

/** Keep an item looked up through the BrickLink API, so it's found offline next time. */
export function rememberBrickLink(kind, no, name, category, year) {
  if (!KINDS.includes(kind) || !no || !name) return;
  const p = userCatalogPath();
  if (!p) return;
  const user = readUser() || { part: {}, minifig: {}, set: {}, categories: {} };
  user[kind] ||= {};
  name = decode(name);
  if (user[kind][no]?.[0] === name) return;
  user[kind][no] = [name, category || null, year || null];
  user.imported ||= new Date().toISOString().slice(0, 10);
  fs.writeFileSync(p, JSON.stringify(user));
  index = null; building = null; version++;
}

/** The same for many at once, without stopping the app while the catalog is put together again. */
export async function rememberBrickLinkAll(rows) {
  const p = userCatalogPath();
  if (!p || !rows.length) return;
  const user = readUser() || { part: {}, minifig: {}, set: {}, categories: {} };
  for (const r of rows) (user[r.kind] ||= {})[r.no] = [decode(r.name), r.category || null, r.year || null];
  user.imported ||= new Date().toISOString().slice(0, 10);
  fs.writeFileSync(p, JSON.stringify(user));
  version++;
  await rebuild();
}

export function clearBrickLink() {
  const p = userCatalogPath();
  if (p && fs.existsSync(p)) fs.unlinkSync(p);
  index = null; building = null; version++;
  return catalogStats();
}
