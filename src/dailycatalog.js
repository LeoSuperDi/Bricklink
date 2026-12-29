// The list of every part, minifigure and set, brought up to date once a day while the app is open.
// BrickLink decides what's right, but it has no list to download without signing in. So:
//  1. Rebrickable's free lists, refreshed every day and needing no key, tell which part and set numbers are new.
//  2. With BrickLink connected, the app asks BrickLink about each of those and keeps BrickLink's name, category
//     and year. Numbers BrickLink doesn't have yet are asked about again for a while.
//  3. Minifigures come from BrickLink only. It numbers each series in order (sw1553, sw1554…), so the app asks
//     for the next numbers until there are no more.
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { getSetting, setSetting, logActivity } from './db.js';
import * as api from './integrations.js';
import { minifigSeries, fullCategory, rememberBrickLinkAll, saveDailyCatalog } from './partsdb.js';

const CDN = process.env.REBRICKABLE_CDN || 'https://cdn.rebrickable.com/media/downloads';
const DAY = 20 * 3600 * 1000; // a little under a day, so opening the app at the same time each morning counts
const MISSES = 3; // numbers in a row that don't exist before a series is done
const MOST_CALLS = 500; // BrickLink lookups a day for this
const KEEP_CALLS = 1500; // left alone for syncing the store and checking prices
const ASK_FOR = 30 * 24 * 3600 * 1000; // how long to keep asking about a number BrickLink doesn't have yet

// ---------- Rebrickable's lists ----------
/** RFC 4180 CSV, a row at a time: quoted fields may hold commas, quotes ("") and newlines. */
export function* csvRows(text) {
  let row = []; let field = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; } else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      if (row.length > 1 || row[0]) yield row;
      row = []; field = '';
    } else field += c;
  }
  if (field || row.length) { row.push(field); yield row; }
}

/** Puts Rebrickable's files together into the app's catalog. `read(name)` gives a file's text. */
export async function buildCatalog(read, pause = () => {}) {
  const list = async (name, cols, shape) => {
    const out = []; let at = null;
    for (const row of csvRows(await read(name))) {
      if (!at) {
        at = cols.map((c) => row.indexOf(c));
        if (at.includes(-1)) throw new Error(`the ${name} list has changed its layout`);
        continue;
      }
      out.push(shape(...at.map((i) => row[i] ?? '')));
      if (out.length % 2000 === 0) await pause();
    }
    return out;
  };
  return {
    source: 'Rebrickable',
    built: new Date().toISOString().slice(0, 10),
    categories: Object.fromEntries(await list('part_categories', ['id', 'name'], (id, name) => [id, name])),
    themes: Object.fromEntries(await list('themes', ['id', 'name', 'parent_id'], (id, name, parent) => [id, [name, parent ? Number(parent) : null]])),
    colors: (await list('colors', ['id', 'name', 'rgb', 'is_trans'], (id, name, rgb, trans) => [Number(id), name, rgb, /^t/i.test(trans) ? 1 : 0])).filter((c) => c[0] >= 0),
    // [number, name, category id]
    parts: await list('parts', ['part_num', 'name', 'part_cat_id'], (no, name, cat) => [no, name, Number(cat)]),
    // [number, name, piece count]
    minifigs: await list('minifigs', ['fig_num', 'name', 'num_parts'], (no, name, n) => [no, name, Number(n) || 0]),
    // [number, name, year, theme id, piece count]
    sets: await list('sets', ['set_num', 'name', 'year', 'theme_id', 'num_parts'], (no, name, year, theme, n) => [no, name, Number(year) || null, Number(theme) || null, Number(n) || 0]),
    // [LEGO element id, part number, color id]: the number printed on LEGO's bags and in instruction parts lists.
    elements: await list('elements', ['element_id', 'part_num', 'color_id'], (id, part, color) => [id, part, Number(color)]),
  };
}

const unzip = promisify(zlib.gunzip);
export async function download(name) {
  const res = await fetch(`${CDN}/${name}.csv.gz`, { headers: { 'User-Agent': api.UA }, signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  return (await unzip(Buffer.from(await res.arrayBuffer()))).toString('utf8');
}

// ---------- what's new, in BrickLink's words ----------
const queue = () => getSetting('catalog_to_ask', null) || []; // [{ kind, no, since, asked }]

async function askBrickLink() {
  const found = []; let calls = 0;
  const cats = getSetting('bricklink_categories', null) || {};
  const more = () => calls < MOST_CALLS && api.bricklinkCallsLeft() > KEEP_CALLS;
  const ask = async (kind, no, theme) => {
    calls++;
    const d = await api.bricklinkItemOrNull(kind, no);
    if (d) found.push({ kind, no, name: d.name, category: fullCategory(kind, cats[String(d.category_id)], theme), year: d.year });
    return !!d;
  };
  const waiting = queue().sort((a, b) => (a.asked || '').localeCompare(b.asked || '')); // never asked first
  const today = new Date().toISOString();
  try {
    for (const s of minifigSeries()) {
      for (let n = s.last + 1, missed = 0; missed < MISSES && more(); n++) {
        missed = await ask('minifig', s.prefix + String(n).padStart(s.digits, '0'), s.theme) ? 0 : missed + 1;
      }
    }
    for (const w of waiting) {
      if (!more()) break;
      if (await ask(w.kind, w.no)) w.done = true; else w.asked = today;
    }
  } finally {
    // Cut off halfway: keep what was found, and go on from there next time.
    setSetting('catalog_to_ask', waiting.filter((w) => !w.done && !(w.asked && Date.now() - Date.parse(w.since) > ASK_FOR)));
    await rememberBrickLinkAll(found);
  }
  return found;
}

// ---------- once a day ----------
let running = null; let tried = 0;
const connected = () => !!getSetting('bricklink_consumer_key') && !!getSetting('bricklink_token');
const old = (iso) => !iso || Date.now() - Date.parse(iso) >= DAY;

export function catalogUpdate() {
  const d = getSetting('catalog_daily', null) || {};
  return { running: !!running, lists: d.lists || null, bricklink: d.bricklink || null, error: d.error || null };
}

/** Bring the list up to date now. What worked is kept even when the other half didn't. */
export function updateCatalog({ force = true } = {}) {
  if (running) return running;
  running = (async () => {
    const d = getSetting('catalog_daily', null) || {};
    const pause = () => new Promise((r) => { setTimeout(r, 4); });
    const errors = []; const news = [];
    if (force || old(d.lists)) {
      try {
        const fresh = await saveDailyCatalog(await buildCatalog(download, pause), !d.lists);
        d.lists = new Date().toISOString();
        const have = new Set(queue().map((w) => `${w.kind} ${w.no}`));
        setSetting('catalog_to_ask', [...queue(), ...fresh.filter((f) => !have.has(`${f.kind} ${f.no}`)).map((f) => ({ ...f, since: d.lists }))].slice(0, 5000));
      } catch (e) { errors.push(`The parts and sets list didn’t update: ${e.message}`); }
    }
    if (connected() && (force || old(d.bricklink))) {
      try {
        const [colors, categories] = await Promise.all([api.bricklinkColors(), api.bricklinkCategories()]);
        if (colors.length) setSetting('bricklink_colors', colors);
        if (Object.keys(categories).length) setSetting('bricklink_categories', categories);
        const found = await askBrickLink();
        d.bricklink = new Date().toISOString();
        for (const [kind, w] of [['minifig', 'minifigure'], ['set', 'set'], ['part', 'part']]) {
          const n = found.filter((f) => f.kind === kind).length;
          if (n) news.push(`${n} new ${w}${n === 1 ? '' : 's'}`);
        }
      } catch (e) { errors.push(`BrickLink’s new items didn’t update: ${e.message}`); }
    }
    d.error = errors.join(' ') || null;
    setSetting('catalog_daily', d);
    if (news.length) logActivity('catalog', `Pieces and minifigures updated: ${news.join(', ')}`);
    return { news, ...catalogUpdate(), running: false };
  })().finally(() => { running = null; });
  return running;
}

/** Called every few minutes: updates once a day, and after a failure tries again an hour later. */
export async function tick() {
  const d = getSetting('catalog_daily', null) || {};
  if (!(old(d.lists) || (connected() && old(d.bricklink))) || Date.now() - tried < 3600 * 1000) return;
  tried = Date.now();
  await updateCatalog({ force: false });
}
