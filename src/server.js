import express from 'express';
import multer from 'multer';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { initDb, db, hydrate, getSetting, setSetting, isSecretKey, logActivity, flush, vaultStatus, vaultStart, vaultConfirm, vaultNewCode } from './db.js';
import { lockBackup, openBackup } from './vault.js';
import * as paypal from './paypal.js';
import * as files from './files.js';
import { COLORS, colorGroups, colorById, colorByName, inferCategory, commonPartName, COLOR_FAMILIES, SIZE_CLASSES, BROAD_GROUPS, MINIFIG_TYPES } from './catalog.js';
import { CONDITIONS } from './organizer.js';
import { STRATEGIES, activeStrategy, suggestLocation, applyPlacement, planReorganize, applyReorganize, unitPath, adviseStrategies, pileReport, takeOut, PILE_BY, pileSettings } from './organizer.js';
import * as api from './integrations.js';
import { SHEETS, stickerList, stickersPdf, renameToNumbers } from './stickers.js';
import * as orders from './orders.js';
import * as store from './store.js';
import * as autosync from './autosync.js';
import { cachedImage, savePhoto, photoFile, removePhoto, readPhoto } from './images.js';
import { rememberBrickLink, colorsFor, catalogFind, catalogResolve, catalogSearch, catalogStats, importBrickLink, clearBrickLink, warmCatalog } from './partsdb.js';
import { chat, resetChat, analyzePhoto, designStorage, previewPlan } from './claude.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

const SETTING_KEYS = ['anthropic_key', 'bricklink_consumer_key', 'bricklink_consumer_secret',
  'bricklink_token', 'bricklink_token_secret', 'currency', 'org_strategy', 'route_damaged', 'claude_model', 'claude_effort',
  'damage_discounts', 'auto_value', 'auto_place', 'pile_by', 'pile_threshold', 'group_condition', 'sender_name', 'sender_address', 'label_size'];

const ITEM_FIELDS = ['kind', 'item_no', 'name', 'color_id', 'color_name', 'category', 'theme', 'year', 'image_url', 'qty', 'condition',
  'sealed', 'damaged', 'damage_tags', 'damage_notes', 'damage_severity', 'storage_id', 'from_set', 'purchase_price', 'purchase_date',
  'current_value', 'value_source', 'value_updated_at', 'tags', 'notes', 'source', 'external'];

// A name and category from the built-in catalog, then the short list of common parts.
function catalogInfo(kind, no) {
  const hit = catalogFind(kind || 'part', no);
  return hit || (kind === 'part' && commonPartName(no) ? { name: commonPartName(no) } : null);
}

const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function normalizeItem(b) {
  const item = {};
  for (const f of ITEM_FIELDS) if (b[f] !== undefined) item[f] = b[f];
  if (item.item_no) item.item_no = String(item.item_no).trim();
  // An old part number BrickLink has merged into another (3069b is now 3069): file it under the current
  // one, so it joins the same lot and BrickLink prices and pictures work.
  if (item.item_no && (item.kind || 'part') === 'part') {
    const cur = catalogFind('part', item.item_no);
    if (cur?.source === 'BrickLink' && cur.item_no.toLowerCase() !== item.item_no.toLowerCase()) {
      if (item.image_url && item.image_url.includes(`/${item.item_no}.`)) item.image_url = item.image_url.replace(`/${item.item_no}.`, `/${cur.item_no}.`);
      item.item_no = cur.item_no;
    }
  }
  if (item.item_no && !item.name) {
    const hit = catalogInfo(item.kind || 'part', item.item_no);
    if (hit) {
      item.name = hit.name;
      if (!item.category && hit.category) item.category = hit.category;
      if (!item.theme && hit.theme) item.theme = hit.theme;
      if (!item.year && hit.year) item.year = hit.year;
    }
  }
  if (item.color_id !== undefined && item.color_id !== null && item.color_id !== '') {
    item.color_id = Number(item.color_id);
    if (!item.color_name) item.color_name = colorList().find((c) => c.id === item.color_id)?.name ?? colorById(item.color_id)?.name ?? null;
  } else if (item.color_name && item.color_id === undefined) {
    item.color_id = colorList().find((c) => c.name.toLowerCase() === String(item.color_name).toLowerCase())?.id ?? colorByName(item.color_name)?.id ?? null;
  }
  if (item.color_id === '') item.color_id = null;
  if (item.qty !== undefined) item.qty = Math.max(0, parseInt(item.qty, 10) || 0);
  for (const n of ['purchase_price', 'current_value', 'year']) if (item[n] === '') item[n] = null;
  for (const j of ['damage_tags', 'tags', 'external']) if (item[j] !== undefined && typeof item[j] !== 'string') item[j] = JSON.stringify(item[j]);
  for (const b2 of ['sealed', 'damaged']) if (item[b2] !== undefined) item[b2] = item[b2] ? 1 : 0;
  return item;
}

// Add an item and file it where the organizer says (unless a place is given or place=false).
function addAndPlace(input) {
  const body = { ...input };
  const place = body.place !== false && !body.storage_id;
  delete body.place;
  let suggestion = null;
  if (place) {
    const probe = normalizeItem(body);
    if (probe.kind === 'part' && !probe.category) probe.category = inferCategory(probe.name);
    suggestion = suggestLocation({ kind: 'part', qty: 1, ...probe });
    if (suggestion.unit) body.storage_id = suggestion.unit.id;
  }
  const { id, merged } = insertItem(body);
  if (suggestion?.unit) applyPlacement(id, suggestion);
  return { id, merged, suggestion };
}

// BrickLink's picture of a part in the color you picked, not whatever color its main picture is in.
function matchPicture(id) {
  const i = db.get('SELECT kind, item_no, color_id, image_url FROM items WHERE id = ?', id);
  if (i?.kind === 'part' && i.color_id != null && /^https:\/\/img\.bricklink\.com\/ItemImage\/P[NL]\//.test(i.image_url || '')) {
    const url = api.bricklinkImage('part', i.item_no, i.color_id);
    if (url !== i.image_url) db.run('UPDATE items SET image_url = ? WHERE id = ?', url, id);
  }
}

function insertItem(b) {
  const item = normalizeItem(b);
  if (!item.item_no) throw Object.assign(new Error('item_no is required'), { status: 400 });
  item.kind ||= 'part';
  if (item.kind === 'part' && !item.category) item.category = inferCategory(item.name);
  if (!item.image_url) item.image_url = api.bricklinkImage(item.kind, item.item_no, item.color_id);
  // Merge into an identical lot in the same place.
  const twin = item.storage_id ? db.get(`SELECT id FROM items WHERE kind=? AND lower(item_no)=lower(?) AND COALESCE(color_id,-1)=COALESCE(?,-1)
    AND condition=? AND damaged=? AND storage_id=? AND COALESCE(from_set,'')=COALESCE(?, '')`,
  item.kind, item.item_no, item.color_id ?? null, item.condition || 'used', item.damaged || 0, item.storage_id, item.from_set ?? null) : null;
  if (twin) {
    db.run("UPDATE items SET qty = qty + ?, updated_at=datetime('now') WHERE id=?", item.qty ?? 1, twin.id);
    return { id: twin.id, merged: true };
  }
  const cols = Object.keys(item);
  const r = db.run(`INSERT INTO items(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`, ...cols.map((c) => item[c]));
  matchPicture(r.lastInsertRowid);
  return { id: r.lastInsertRowid, merged: false };
}

function getItem(id) {
  const i = hydrate(db.get('SELECT * FROM items WHERE id = ?', id));
  if (i) i.location = i.storage_id ? unitPath(i.storage_id) : null;
  return i;
}

/** What it was worth over time. A part has its own prices in each color. */
function priceHistory(kind, no, color) {
  const c = color == null || color === '' ? null : Number(color);
  return db.all("SELECT date, value_new, value_used, source FROM price_history WHERE kind = ? AND item_no = ? AND (kind <> 'part' OR color_id IS ?) ORDER BY date", kind, no, c);
}

async function refreshValue(item) {
  const v = await api.lookupValue(item);
  const unit = api.unitValue(item, v);
  db.run("UPDATE items SET current_value=?, value_source=?, value_updated_at=datetime('now') WHERE id=?", unit, v.source, item.id);
  db.run('INSERT INTO price_history(kind, item_no, color_id, value_new, value_used, source) VALUES(?,?,?,?,?,?)',
    item.kind, item.item_no, item.color_id ?? null, v.value_new, v.value_used, v.source);
  return { ...v, unit_value: unit };
}

function storageTree() {
  const units = db.all(`SELECT u.*, (SELECT COUNT(*) FROM items i WHERE i.storage_id=u.id) lots,
    (SELECT COALESCE(SUM(qty),0) FROM items i WHERE i.storage_id=u.id) pieces,
    (SELECT COUNT(*) FROM storage_units c WHERE c.parent_id=u.id) children,
    (SELECT GROUP_CONCAT(cid) FROM (SELECT DISTINCT COALESCE(i.color_id, -1) cid FROM items i WHERE i.storage_id=u.id LIMIT 12)) colors,
    (SELECT GROUP_CONCAT(image_url, '|') FROM (SELECT image_url FROM items i WHERE i.storage_id=u.id AND image_url IS NOT NULL ORDER BY qty DESC LIMIT 3)) pics
    FROM storage_units u ORDER BY sort_order, id`).map(hydrate);
  for (const u of units) u.path = unitPath(u.id);
  return units;
}

// BrickLink's own color list once synced, else the built-in one.
function colorList() {
  const bl = getSetting('bricklink_colors');
  if (!Array.isArray(bl) || !bl.length) return COLORS;
  const common = new Set(COLORS.filter((c) => c.common).map((c) => c.id));
  return bl.map((c) => ({ id: c.id, name: c.name, hex: c.hex, common: common.has(c.id) }));
}

function maskSecret(v) { return v ? `••••${String(v).slice(-4)}` : ''; }

export function createApp({ token = null } = {}) {
  const app = express();
  app.disable('x-powered-by');
  // Only BrickVault's own window may talk to it: not other web pages, and (in the Mac app) not other programs.
  app.use((req, res, next) => {
    const host = String(req.headers.host || '');
    const origin = req.headers.origin;
    const ok = /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)
      && (!origin || origin === `http://${host}`)
      && (!req.headers['sec-fetch-site'] || ['same-origin', 'none'].includes(req.headers['sec-fetch-site']) || !req.path.startsWith('/api'))
      && (!token || req.headers['x-brickvault'] === token);
    if (!ok) return res.status(403).json({ error: 'Not allowed' });
    res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Cross-Origin-Resource-Policy': 'same-origin' });
    if (req.path.startsWith('/api')) res.set('Cache-Control', 'no-store');
    next();
  });
  app.use(express.json({ limit: '25mb' }));
  app.use(express.static(path.join(here, '..', 'public')));

  // ---------- meta & settings ----------
  app.get('/api/meta', (req, res) => {
    res.json({
      colors: colorList(),
      color_groups: colorGroups(colorList()).map((g) => ({ family: g.family, ids: g.colors.map((c) => c.id) })),
      conditions: CONDITIONS,
      group_condition: getSetting('group_condition', true) !== false,
      strategies: Object.entries(STRATEGIES).map(([id, s]) => ({ id, label: s.label, description: s.description, best_for: s.best_for, pros: s.pros, cons: s.cons, storage: s.storage })),
      strategy: activeStrategy(),
      pile: { ...pileSettings(), options: PILE_BY },
      zones: { minifig: MINIFIG_TYPES, size: SIZE_CLASSES, group: BROAD_GROUPS(), color_family: COLOR_FAMILIES },
      currency: getSetting('currency', 'USD'),
      keys: {
        anthropic: !!(getSetting('anthropic_key') || process.env.ANTHROPIC_API_KEY),
        bricklink: !!getSetting('bricklink_consumer_key') && !!getSetting('bricklink_token'),
      },
      categories: db.all("SELECT DISTINCT category FROM items WHERE category IS NOT NULL ORDER BY category").map((r) => r.category),
      themes: db.all("SELECT DISTINCT theme FROM items WHERE theme IS NOT NULL ORDER BY theme").map((r) => r.theme),
    });
  });

  app.get('/api/settings', (req, res) => {
    const out = {};
    for (const k of SETTING_KEYS) out[k] = isSecretKey(k) ? maskSecret(getSetting(k)) : getSetting(k);
    out.org_strategy ??= 'category'; out.currency ??= 'USD'; out.route_damaged ??= true;
    out.claude_model ??= 'claude-opus-5-5'; out.claude_effort ??= 'medium';
    out.damage_discounts ??= { minor: 0.15, moderate: 0.4, severe: 0.75 };
    out.auto_value ??= true; out.auto_place ??= true;
    res.json(out);
  });

  app.put('/api/settings', (req, res) => {
    for (const [k, v] of Object.entries(req.body || {})) {
      if (!SETTING_KEYS.includes(k)) continue;
      if (isSecretKey(k) && typeof v === 'string' && v.startsWith('••••')) continue; // unchanged mask
      setSetting(k, typeof v === 'string' ? v.trim() : v);
    }
    res.json({ ok: true });
  });

  app.post('/api/settings/test/:service', ah(async (req, res) => {
    const s = req.params.service;
    if (s === 'bricklink') await api.bricklinkItem('part', '3001');
    else if (s === 'brickognize') {
      // 1x1 PNG just to check reachability
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
      await api.brickognize(png, 'image/png', 'parts');
    } else if (s === 'anthropic') {
      const r = await chat(null, 'Reply with the single word: ok');
      resetChat(r.conversation_id);
    } else return res.status(404).json({ error: 'unknown service' });
    res.json({ ok: true });
  }));

  // ---------- recognition ----------
  app.post('/api/identify', upload.single('image'), ah(async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No image uploaded' });
    res.json(await api.brickognize(req.file.buffer, req.file.mimetype, req.body?.mode || 'all'));
  }));

  // iPhone photos (HEIC) as JPEG, with the converter that comes with macOS.
  app.post('/api/photo/jpeg', upload.single('image'), ah(async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No image uploaded' });
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'brickvault-'));
    try {
      await fs.writeFile(path.join(dir, 'in.heic'), req.file.buffer);
      await promisify(execFile)('/usr/bin/sips', ['-s', 'format', 'jpeg', '-Z', '2000', path.join(dir, 'in.heic'), '--out', path.join(dir, 'out.jpg')], { timeout: 20000 });
      res.type('jpeg').send(await fs.readFile(path.join(dir, 'out.jpg')));
    } catch { res.status(422).json({ error: 'That photo couldn’t be opened. Save it as a JPEG and try again.' }); } finally { await fs.rm(dir, { recursive: true, force: true }); }
  }));

  app.post('/api/analyze', upload.single('image'), ah(async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No image uploaded' });
    res.json(await analyzePhoto(req.file.buffer, req.file.mimetype, String(req.body?.hint || '').slice(0, 1000)));
  }));

  // ---------- catalog lookups ----------
  app.get('/api/lookup/:kind/:no', ah(async (req, res) => {
    const { kind, no } = req.params;
    const out = { kind, item_no: no, image_url: api.bricklinkImage(kind, no), sources: {}, errors: [] };
    const tasks = [];
    if (getSetting('bricklink_consumer_key')) {
      tasks.push(api.bricklinkItem(kind, no).then((r) => { out.sources.bricklink = r; }).catch((e) => out.errors.push(e.message)));
      tasks.push(api.bricklinkPriceGuide(kind, no, req.query.color_id).then((r) => { out.sources.price_guide = r; }).catch((e) => out.errors.push(e.message)));
    }
    await Promise.all(tasks);
    const s = out.sources;
    if (s.bricklink?.name) {
      const cats = getSetting('bricklink_categories') || {};
      rememberBrickLink(kind, no, s.bricklink.name, cats[String(s.bricklink.category_id)] || null, s.bricklink.year);
    }
    const local = catalogInfo(kind, no);
    if (local?.source) out.sources.catalog = local;
    out.name = s.bricklink?.name || local?.name || null;
    out.theme = local?.theme || null;
    out.year = s.bricklink?.year || local?.year || null;
    out.category = kind === 'part' ? (local?.category || inferCategory(out.name)) : null;
    if (kind !== 'part' && local?.image_url && local.source !== 'BrickLink') out.image_url = local.image_url;
    out.history = priceHistory(kind, no, req.query.color_id);
    out.owned = db.all('SELECT * FROM items WHERE kind=? AND lower(item_no)=lower(?)', kind, no).map(hydrate).map((i) => ({ ...i, location: i.storage_id ? unitPath(i.storage_id) : null }));
    res.json(out);
  }));

  // Name search in the built-in catalog (instant, offline).
  app.get('/api/search', (req, res) => {
    const kind = ['part', 'minifig', 'set'].includes(req.query.kind) ? req.query.kind : 'any';
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 24, 1), 200);
    const found = catalogSearch(String(req.query.q || ''), { kind, limit })
      .map((r) => ({ ...r, image_url: r.image_url || (r.kind === 'part' ? `https://img.bricklink.com/ItemImage/PL/${r.item_no}.png` : api.bricklinkImage(r.kind, r.item_no)) }));
    res.json(found);
  });

  // What a typed number is: a part, minifig, set or LEGO element id.
  app.get('/api/catalog/resolve', (req, res) => {
    const r = catalogResolve(String(req.query.q || ''), String(req.query.kind || 'any'));
    res.json(r ? { ...r, image_url: r.image_url || api.bricklinkImage(r.kind, r.item_no, r.color_id) } : null);
  });
  app.get('/api/catalog', (req, res) => res.json(catalogStats()));
  // Files from BrickLink's Catalog Download page: [{ name, text, kind? }].
  app.post('/api/catalog/bricklink', (req, res) => {
    const files = Array.isArray(req.body?.files) ? req.body.files : [];
    if (!files.length) return res.status(400).json({ error: 'Choose at least one file from BrickLink’s Catalog Download page.' });
    const r = importBrickLink(files);
    logActivity('catalog', `Added BrickLink catalog files: ${Object.entries(r.added).map(([k, n]) => `${n} ${k}`).join(', ')}`);
    res.json(r);
  });
  app.delete('/api/catalog/bricklink', (req, res) => res.json(clearBrickLink()));
  // Desktop app: opens BrickLink's Catalog Download page in a window where you sign in;
  // every catalog file you download there is added automatically.
  app.post('/api/catalog/bricklink/open', (req, res) => {
    if (!desktop?.openBrickLinkCatalog) return res.json({ opened: false });
    desktop.openBrickLinkCatalog();
    res.json({ opened: true });
  });

  // ---------- pictures ----------
  // Catalog pictures go through a local cache: fast, and they keep working offline.
  app.get('/api/img', ah(async (req, res) => {
    const hit = await cachedImage(String(req.query.u || ''));
    if (!hit) return res.status(404).end();
    res.set('Cache-Control', 'public, max-age=604800').type(hit.type).sendFile(hit.file);
  }));
  app.get('/api/items/:id/photo', (req, res) => {
    const f = photoFile(req.params.id);
    if (!f) return res.status(404).end();
    res.set('Cache-Control', 'no-store').type(path.extname(f)).send(readPhoto(f));
  });
  app.post('/api/items/:id/photo', upload.single('image'), (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No photo uploaded' });
    if (!getItem(req.params.id)) return res.status(404).json({ error: 'Not found' });
    savePhoto(req.params.id, req.file.buffer, req.file.mimetype);
    res.json(getItem(req.params.id));
  });
  app.delete('/api/items/:id/photo', (req, res) => { removePhoto(req.params.id); res.json({ ok: true }); });

  // ---------- BrickLink catalog through the API ----------
  // The full BrickLink color list (needs BrickLink keys); stored so it works offline afterwards.
  app.post('/api/catalog/bricklink/sync', ah(async (req, res) => {
    const [colors, categories] = await Promise.all([api.bricklinkColors(), api.bricklinkCategories()]);
    setSetting('bricklink_colors', colors);
    setSetting('bricklink_categories', categories);
    logActivity('catalog', `Got ${colors.length} colors and ${Object.keys(categories).length} categories from BrickLink`);
    res.json({ colors: colors.length, categories: Object.keys(categories).length });
  }));
  // Which colors a part comes in: BrickLink when keys are set, else the built-in catalog.
  // Of several versions of a minifig or set, how many lots of each are for sale: the usual one has the most.
  app.get('/api/catalog/listed', ah(async (req, res) => {
    const nos = String(req.query.nos || '').split(',').filter(Boolean).slice(0, 5);
    const kind = req.query.kind === 'set' ? 'set' : 'minifig';
    if (!getSetting('bricklink_consumer_key') || !getSetting('bricklink_token') || api.bricklinkCallsLeft() < 500) return res.json({});
    const lots = await Promise.all(nos.map((no) => api.bricklinkLots(kind, no).catch(() => null)));
    // One missing count could crown the wrong one, so then there's no answer.
    res.json(lots.includes(null) ? {} : Object.fromEntries(nos.map((no, i) => [no, lots[i]])));
  }));
  app.get('/api/catalog/colors/:no', ah(async (req, res) => {
    if (getSetting('bricklink_consumer_key') && getSetting('bricklink_token')) {
      try {
        const cs = (await api.bricklinkColorCounts(req.params.no)).sort((a, b) => b.n - a.n);
        return res.json({ source: 'BrickLink', ids: cs.map((c) => c.id), common: cs.length > 1 && cs[0].n > cs[1].n ? cs[0].id : null });
      } catch { /* fall back */ }
    }
    res.json({ source: 'catalog', ids: colorsFor(req.params.no) });
  }));

  // ---------- orders ----------
  const receiveLine = (l) => {
    const r = addAndPlace({ kind: l.kind, item_no: l.item_no, name: l.name, color_id: l.color_id, color_name: l.color_name, condition: l.condition, qty: l.qty, purchase_price: l.unit_price, image_url: l.image_url, source: 'order' });
    return { location: getItem(r.id)?.location || null, reason: r.suggestion?.reason || null };
  };
  app.get('/api/sales', (req, res) => res.json(orders.salesByDay(Math.min(90, Math.max(1, parseInt(req.query.days, 10) || 30)))));
  app.get('/api/fees', (req, res) => res.json(orders.feeReport(req.query.year)));
  app.post('/api/fees', (req, res) => res.json(orders.addFee(req.body || {})));
  app.put('/api/fees/rates', (req, res) => res.json(orders.saveFeeRates(req.body || {})));
  app.delete('/api/fees/:id', (req, res) => { orders.deleteFee(req.params.id); res.json({ ok: true }); });
  app.get('/api/orders', (req, res) => res.json(orders.listOrders({ direction: req.query.direction, status: req.query.status })));
  // ---------- your BrickLink store ----------
  const storeAdd = (b) => { const r = addAndPlace(b); return { item: getItem(r.id) }; };
  app.get('/api/store', (req, res) => res.json({ summary: store.storeSummary(), settings: store.storeSettings(), listings: store.listListings({ filter: req.query.filter }) }));
  app.put('/api/store/settings', (req, res) => res.json(store.saveStoreSettings(req.body || {})));
  app.post('/api/store/list', (req, res) => {
    const b = req.body || {};
    let ids = Array.isArray(b.item_ids) ? b.item_ids.map(Number) : [];
    if (b.all_unlisted) {
      const kinds = Array.isArray(b.kinds) && b.kinds.length ? b.kinds : ['part', 'minifig', 'set'];
      ids = db.all(`SELECT id FROM items i WHERE qty > 0 AND kind IN (${kinds.map(() => '?').join(',')}) AND NOT EXISTS (SELECT 1 FROM listings l WHERE l.item_id = i.id)`, ...kinds).map((r) => r.id);
    }
    res.json({ listed: store.listItems(ids, b).length, item_ids: ids });
  });
  app.get('/api/store/listings/:id', (req, res) => { const l = store.listing(req.params.id); if (!l) return res.status(404).json({ error: 'Not found' }); res.json(l); });
  app.put('/api/store/listings/:id', (req, res) => res.json(store.listing(store.updateListing(req.params.id, req.body || {}).id)));
  app.post('/api/store/listings/:id/hold', (req, res) => res.json(store.resolveHold(req.params.id, req.body?.action)));
  app.delete('/api/store/listings/:id', (req, res) => { db.run('DELETE FROM listings WHERE id = ? AND bl_inventory_id IS NULL', req.params.id); db.run('UPDATE listings SET active = 0 WHERE id = ?', req.params.id); res.json({ ok: true }); });
  app.post('/api/store/refresh', ah(async (req, res) => res.json(await store.refreshPrices({ force: !!req.body?.force, itemIds: req.body?.item_ids }))));
  app.get('/api/store/progress', (req, res) => res.json(store.priceProgress));
  app.post('/api/store/pull', ah(async (req, res) => res.json(await store.pullStore())));
  app.get('/api/store/preview', (req, res) => res.json(store.previewSync()));
  app.post('/api/store/push', ah(async (req, res) => {
    const r = await store.pushSync({ listingIds: req.body?.listing_ids, syncOrders: () => orders.syncBrickLink() });
    autosync.reviewed();
    res.json(r);
  }));
  app.get('/api/sync', (req, res) => res.json(autosync.status()));
  app.post('/api/sync', ah(async (req, res) => { await autosync.run().catch((e) => { if (!e.review) throw e; }); res.json(autosync.status()); }));
  app.post('/api/store/import', (req, res) => res.json({ added: store.importLots(req.body?.inventory_ids || null, storeAdd) }));
  app.get('/api/store/alerts', (req, res) => res.json(store.priceAlerts()));
  app.delete('/api/store/alerts/:itemId', (req, res) => { store.dismissAlert(req.params.itemId); res.json({ ok: true }); });
  app.get('/api/store/market/:itemId', ah(async (req, res) => {
    const item = getItem(req.params.itemId);
    if (!item) return res.status(404).json({ error: 'Not found' });
    res.json(db.all("SELECT * FROM market_prices WHERE kind = ? AND item_no = ? AND color_id = ? AND cond = ? ORDER BY date", item.kind, item.item_no,
      item.kind === 'part' && item.color_id != null ? item.color_id : -1, item.condition === 'new' || item.sealed ? 'N' : 'U'));
  }));

  app.get('/api/orders/meta', (req, res) => res.json({ carriers: orders.CARRIER_NAMES, labels: orders.LABEL_SIZES, status: orders.STATUS_LABEL, sale_steps: orders.SALE_STEPS, purchase_steps: orders.PURCHASE_STEPS }));
  app.post('/api/orders', (req, res) => res.json(orders.createOrder(req.body || {})));
  app.post('/api/orders/sync/bricklink', ah(async (req, res) => res.json(await orders.syncBrickLink())));
  app.get('/api/orders/:id', (req, res) => { const o = orders.getOrder(req.params.id); if (!o) return res.status(404).json({ error: 'Not found' }); res.json(o); });
  app.put('/api/orders/:id', (req, res) => res.json(orders.updateOrder(req.params.id, req.body || {})));
  app.delete('/api/orders/:id', (req, res) => { orders.deleteOrder(req.params.id); res.json({ ok: true }); });
  app.post('/api/orders/:id/items', (req, res) => res.json(orders.addLine(req.params.id, req.body || {})));
  app.put('/api/orders/:id/items/:line', (req, res) => res.json(orders.updateLine(req.params.id, req.params.line, req.body || {})));
  app.delete('/api/orders/:id/items/:line', (req, res) => res.json(orders.removeLine(req.params.id, req.params.line)));
  app.post('/api/orders/:id/status', ah(async (req, res) => {
    const r = orders.setStatus(req.params.id, req.body?.status, { receive: receiveLine });
    let bricklink = null;
    if (r.order.platform === 'BrickLink' && req.body?.push !== false) {
      bricklink = await orders.pushToBrickLink(r.order.id).then(() => 'updated').catch((e) => `not updated: ${e.message}`);
    }
    res.json({ ...r, bricklink });
  }));
  app.get('/api/orders/:id/label.pdf', (req, res) => {
    res.type('application/pdf').set('Content-Disposition', `inline; filename="label-${req.params.id}.pdf"`);
    orders.addressLabelPdf(res, req.params.id, req.query.size);
  });
  app.get('/api/orders/:id/slip.pdf', ah(async (req, res) => {
    res.type('application/pdf').set('Content-Disposition', `inline; filename="packing-slip-${req.params.id}.pdf"`);
    await orders.packingSlipPdf(res, req.params.id);
  }));

  // ---------- items ----------
  app.get('/api/items', (req, res) => {
    const where = []; const p = [];
    // One value per filter, even if the query string repeats it.
    const query = Object.fromEntries(Object.entries(req.query).map(([k, v]) => [k, Array.isArray(v) ? String(v[0]) : String(v)]));
    if (query.q) {
      const q = `%${query.q}%`;
      where.push("(item_no LIKE ? OR name LIKE ? OR color_name LIKE ? OR category LIKE ? OR theme LIKE ? OR tags LIKE ? OR notes LIKE ?)");
      p.push(q, q, q, q, q, q, q);
    }
    if (query.kind) { where.push('kind = ?'); p.push(query.kind); }
    if (query.storage_id) { where.push('storage_id = ?'); p.push(Number(query.storage_id)); }
    if (query.damaged === '1') where.push('damaged = 1');
    if (query.damaged === '0') where.push('COALESCE(damaged, 0) = 0');
    if (query.condition) { where.push("COALESCE(condition, 'used') = ?"); p.push(query.condition); }
    const forSale = 'EXISTS (SELECT 1 FROM listings l WHERE l.item_id = items.id AND l.active = 1)';
    if (query.sale === '1') where.push(forSale);
    if (query.sale === '0') where.push(`NOT ${forSale}`);
    if (query.unsorted === '1') where.push('storage_id IS NULL');
    if (query.category) { where.push('category = ?'); p.push(query.category); }
    const sorts = { name: 'name COLLATE NOCASE', value: 'qty*COALESCE(current_value,0) DESC', recent: 'id DESC', qty: 'qty DESC', number: 'item_no' };
    const order = Object.hasOwn(sorts, query.sort) ? sorts[query.sort] : sorts.recent;
    const rows = db.all(`SELECT * FROM items ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${order} LIMIT 2000`, ...p).map(hydrate);
    const paths = new Map();
    for (const r of rows) {
      if (r.storage_id && !paths.has(r.storage_id)) paths.set(r.storage_id, unitPath(r.storage_id));
      r.location = r.storage_id ? paths.get(r.storage_id) : null;
    }
    res.json(rows);
  });

  app.post('/api/suggest', (req, res) => {
    const item = { qty: 1, kind: 'part', ...(req.body || {}) };
    if (!item.name && item.item_no) { const hit = catalogInfo(item.kind, item.item_no); if (hit) { item.name = hit.name; item.category ||= hit.category; } }
    if (item.color_id != null && !item.color_name) item.color_name = colorById(item.color_id)?.name;
    if (item.kind === 'part' && !item.category) item.category = inferCategory(item.name);
    res.json(suggestLocation(item, { excludeItemId: req.body?.id ?? null }));
  });

  // Add an item. If place=true (default) it's placed where the organizer says.
  app.post('/api/items', ah(async (req, res) => {
    const { id, merged, suggestion } = addAndPlace(req.body || {});
    const item = getItem(id);
    logActivity('add', `Added ${item.qty}x ${item.color_name ? item.color_name + ' ' : ''}${item.name || item.item_no} to ${item.location || 'Unsorted'}`);
    let value = null;
    if (getSetting('auto_value', true) && item.current_value == null) {
      value = await refreshValue(item).catch(() => null);
    }
    res.json({ item: getItem(id), merged, suggestion, value });
  }));

  app.get('/api/items/:id', (req, res) => {
    const i = getItem(req.params.id);
    if (!i) return res.status(404).json({ error: 'Not found' });
    i.history = priceHistory(i.kind, i.item_no, i.color_id);
    res.json(i);
  });

  app.put('/api/items/:id', (req, res) => {
    const before = getItem(req.params.id);
    if (!before) return res.status(404).json({ error: 'Not found' });
    const item = normalizeItem(req.body || {});
    const cols = Object.keys(item);
    if (cols.length) db.run(`UPDATE items SET ${cols.map((c) => c + '=?').join(',')}, updated_at=datetime('now') WHERE id=?`, ...cols.map((c) => item[c]), before.id);
    matchPicture(before.id);
    const after = getItem(before.id);
    if (before.damaged !== after.damaged) logActivity('damage', `${after.damaged ? 'Marked' : 'Cleared damage on'} ${after.name || after.item_no}${after.damaged ? ' as damaged' : ''}`);
    // Re-check placement when something that affects it changed (e.g. damage).
    const suggestion = suggestLocation(after, { excludeItemId: after.id });
    const needsMove = suggestion.unit && suggestion.unit.id !== after.storage_id && (before.damaged !== after.damaged);
    res.json({ item: after, suggestion: needsMove ? suggestion : null });
  });

  app.delete('/api/items/:id', (req, res) => {
    const i = getItem(req.params.id);
    db.run('DELETE FROM items WHERE id=?', req.params.id);
    if (i) logActivity('remove', `Removed ${i.name || i.item_no}`);
    res.json({ ok: true });
  });

  app.post('/api/items/:id/place', (req, res) => {
    const item = getItem(req.params.id);
    if (!item) return res.status(404).json({ error: 'Not found' });
    let s;
    if (req.body?.storage_id) {
      if (!db.get('SELECT id FROM storage_units WHERE id = ?', req.body.storage_id)) return res.status(400).json({ error: 'No such storage unit' });
      db.run("UPDATE items SET storage_id=?, updated_at=datetime('now') WHERE id=?", req.body.storage_id, item.id);
      s = { path: unitPath(req.body.storage_id) };
    } else {
      s = suggestLocation(item, { excludeItemId: item.id });
      if (!s.unit) return res.status(409).json({ error: s.reason, suggestion: s });
      applyPlacement(item.id, s);
    }
    logActivity('move', `Moved ${item.name || item.item_no} to ${s.path}`);
    res.json({ item: getItem(item.id), suggestion: s });
  });

  app.post('/api/items/:id/value', ah(async (req, res) => {
    const item = getItem(req.params.id);
    if (!item) return res.status(404).json({ error: 'Not found' });
    const v = await refreshValue(item);
    res.json({ item: getItem(item.id), value: v });
  }));

  // ---------- storage ----------
  app.get('/api/storage', (req, res) => res.json(storageTree()));

  // The side list: cabinets with how full they are, and the totals.
  app.get('/api/side', (req, res) => {
    const units = db.all(`SELECT id, name, parent_id, COALESCE(capacity, 0) capacity, (SELECT COALESCE(SUM(qty), 0) FROM items i WHERE i.storage_id = u.id) pieces FROM storage_units u ORDER BY sort_order, id`);
    const inside = (id) => units.filter((u) => u.parent_id === id);
    const leaves = (u) => { const kids = inside(u.id); return kids.length ? kids.flatMap(leaves) : [u]; };
    const add = (list) => ({ pieces: list.reduce((a, u) => a + u.pieces, 0), capacity: list.every((u) => u.capacity) ? list.reduce((a, u) => a + u.capacity, 0) : 0 });
    const roots = units.filter((u) => !u.parent_id);
    const loose = roots.filter((u) => !inside(u.id).length);
    res.json({
      cabinets: [...roots.filter((u) => inside(u.id).length).map((u) => ({ id: u.id, name: u.name, ...add(leaves(u)) })), ...(loose.length ? [{ id: 'loose', name: 'Bins and boxes', ...add(loose) }] : [])],
      total: db.get('SELECT COUNT(*) lots, COALESCE(SUM(qty), 0) pieces, COALESCE(SUM(qty * COALESCE(current_value, 0)), 0) value FROM items'),
    });
  });

  app.post('/api/storage', (req, res) => {
    const b = req.body || {};
    const r = db.run(`INSERT INTO storage_units(name,type,parent_id,capacity,accepts,rule,is_damaged_bin,color,notes,sort_order,strategy)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`, b.name || 'New bin', b.type || 'bin', b.parent_id || null, Number(b.capacity) || 0,
    b.accepts || 'parts', b.rule ? JSON.stringify(b.rule) : null, b.is_damaged_bin ? 1 : 0, b.color || null, b.notes || null, Number(b.sort_order) || 0,
    STRATEGIES[b.strategy] ? b.strategy : null);
    res.json({ id: r.lastInsertRowid });
  });

  // Create a cabinet with a grid of drawers (e.g. 4 rows × 8 = A1..D8).
  app.post('/api/storage/bulk', (req, res) => {
    res.json({ ids: addCabinet(req.body || {}) });
  });
  function addCabinet(b) {
    const rows = Math.min(Math.max(Number(b.rows) || 1, 1), 26);
    const cols = Math.min(Math.max(Number(b.cols) || 1, 1), 50);
    return db.transaction(() => {
      const parent = db.run('INSERT INTO storage_units(name,type,accepts,sort_order,strategy,rule,is_damaged_bin) VALUES(?,?,?,?,?,?,?)',
        b.name || 'Cabinet', b.type || 'cabinet', b.accepts || 'parts', Number(b.sort_order) || 0,
        STRATEGIES[b.strategy] ? b.strategy : null, b.rule && Object.keys(b.rule).length ? JSON.stringify(b.rule) : null, b.is_damaged_bin ? 1 : 0).lastInsertRowid;
      const out = [parent];
      let n = 0;
      for (let r = 0; r < rows; r++) {
        for (let c = 1; c <= cols; c++) {
          const label = rows > 1 ? `${String.fromCharCode(65 + r)}${c}` : `${c}`;
          out.push(db.run('INSERT INTO storage_units(name,type,parent_id,capacity,accepts,sort_order) VALUES(?,?,?,?,?,?)',
            `${b.child_label || 'Drawer'} ${label}`, b.child_type || 'drawer', parent, Number(b.capacity) || 0, b.accepts || 'parts', n++).lastInsertRowid);
        }
      }
      return out;
    });
  }

  app.put('/api/storage/:id', (req, res) => {
    const b = req.body || {};
    const fields = { name: b.name, type: b.type, parent_id: b.parent_id, capacity: b.capacity, accepts: b.accepts,
      rule: b.rule === undefined ? undefined : (b.rule && Object.keys(b.rule).length ? JSON.stringify(b.rule) : null),
      is_damaged_bin: b.is_damaged_bin === undefined ? undefined : (b.is_damaged_bin ? 1 : 0),
      color: b.color, notes: b.notes, sort_order: b.sort_order, slot_key: b.slot_key, slot_strategy: b.slot_key === null ? null : undefined,
      strategy: b.strategy === undefined ? undefined : (STRATEGIES[b.strategy] ? b.strategy : null) };
    // No loops: the new parent can't be this unit or anything inside it.
    for (let up = b.parent_id ? Number(b.parent_id) : null, n = 0; up && n < 100; n++) {
      if (up === Number(req.params.id)) return res.status(400).json({ error: 'A unit cannot contain itself' });
      up = db.get('SELECT parent_id FROM storage_units WHERE id = ?', up)?.parent_id ?? null;
    }
    const cols = Object.keys(fields).filter((k) => fields[k] !== undefined);
    if (cols.length) db.run(`UPDATE storage_units SET ${cols.map((c) => c + '=?').join(',')} WHERE id=?`, ...cols.map((c) => fields[c]), req.params.id);
    res.json({ ok: true });
  });

  // ---------- stickers ----------
  const stickerOpts = (q) => ({ scope: q.scope || 'all', numbering: ['name', 'sequential', 'cabinet'].includes(q.numbering) ? q.numbering : 'name' });
  app.get('/api/stickers', (req, res) => res.json({ sheets: Object.entries(SHEETS).map(([id, s]) => ({ id, ...s, per_page: s.cols * s.rows })), stickers: stickerList(stickerOpts(req.query)) }));
  app.get('/api/stickers.pdf', (req, res) => {
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="brickvault-stickers.pdf"');
    const off = (k) => req.query[k] === '0';
    stickersPdf(res, { ...stickerOpts(req.query), sheet: req.query.sheet, start: req.query.start, show: { label: !off('label'), colors: !off('colors'), cabinet: !off('cabinet') } });
  });
  app.post('/api/stickers/rename', (req, res) => {
    const n = renameToNumbers(stickerOpts(req.body || {}));
    logActivity('storage', `Renumbered ${n} drawers to match the stickers`);
    res.json({ renamed: n });
  });

  app.delete('/api/storage/:id', (req, res) => {
    // Items inside fall back to Unsorted (ON DELETE SET NULL); children cascade.
    db.run('DELETE FROM storage_units WHERE id=?', req.params.id);
    res.json({ ok: true });
  });

  // ---------- organization ----------
  app.get('/api/organize/advice', (req, res) => res.json(adviseStrategies()));
  app.get('/api/organize/piles', (req, res) => res.json(pileReport()));
  app.post('/api/organize/piles/take-out', (req, res) => {
    const b = req.body || {};
    const r = takeOut(b.from_id, b.key, b.to_id);
    logActivity('organize', `Took ${r.moved} ${r.key} out of ${r.from} into ${r.to}`);
    res.json(r);
  });

  app.post('/api/organize/design', ah(async (req, res) => {
    const current = Array.isArray(req.body?.current?.groups) ? req.body.current : null;
    res.json(await designStorage(String(req.body?.goals || '').slice(0, 3000), current));
  }));
  app.get('/api/organize/custom', (req, res) => { const p = getSetting('custom_plan', null); res.json(p ? { ...p, preview: previewPlan(p) } : null); });
  app.put('/api/organize/custom', (req, res) => {
    const p = req.body || {};
    if (!Array.isArray(p.groups) || !p.groups.length) return res.status(400).json({ error: 'The plan has no groups.' });
    const { preview, cabinets = [], ...plan } = p;
    // Cabinets you described are added once, when you say yes to the plan.
    for (const c of cabinets) addCabinet({ name: c.name, type: c.type, accepts: c.holds, rows: c.rows, cols: c.cols, capacity: c.capacity, is_damaged_bin: c.damaged_only });
    setSetting('custom_plan', plan);
    logActivity('organize', `Saved Claude's storage plan (${plan.groups.length} groups)`);
    res.json({ ok: true, added: cabinets.length });
  });
  app.get('/api/organize/plan', (req, res) => {
    const s = STRATEGIES[req.query.strategy] ? req.query.strategy : activeStrategy();
    res.json(planReorganize(s));
  });

  app.post('/api/organize/apply', (req, res) => {
    const s = STRATEGIES[req.body?.strategy] ? req.body.strategy : activeStrategy();
    const plan = planReorganize(s);
    applyReorganize(plan);
    setSetting('org_strategy', s);
    logActivity('reorganize', `Switched sorting style to ${STRATEGIES[s].label.toLowerCase()} (${plan.moves.length} moves)`);
    res.json({ ok: true, moves: plan.moves.length, unplaced: plan.unplaced.length });
  });

  app.post('/api/organize/place-unsorted', (req, res) => {
    const items = db.all('SELECT * FROM items WHERE storage_id IS NULL').map(hydrate);
    const placed = [];
    for (const item of items) {
      const s = suggestLocation(item, { excludeItemId: item.id });
      if (s.unit) { applyPlacement(item.id, s); placed.push({ item_no: item.item_no, name: item.name, to: s.path }); }
    }
    res.json({ placed, remaining: items.length - placed.length });
  });

  // ---------- sets: part-out ----------
  app.post('/api/sets/:no/partout', ah(async (req, res) => {
    const parts = await api.setParts(req.params.no);
    const setNo = api.withSetSuffix(req.params.no);
    const condition = req.body?.condition === 'new' ? 'new' : 'used';
    let placed = 0;
    db.transaction(() => {
      for (const p of parts) {
        const item = { ...p, condition, from_set: setNo, source: 'partout' };
        if (item.color_id == null && item.color_name) item.color_id = colorByName(item.color_name)?.id ?? null;
        const s = suggestLocation(item);
        if (s.unit) item.storage_id = s.unit.id;
        const { id } = insertItem(item);
        if (s.unit) { applyPlacement(id, s); placed++; }
      }
    });
    logActivity('partout', `Parted out set ${setNo} into ${parts.length} lots`);
    res.json({ lots: parts.length, placed });
  }));

  // ---------- Claude ----------
  app.post('/api/chat', ah(async (req, res) => {
    const msg = String(req.body?.message || '').trim();
    if (!msg) return res.status(400).json({ error: 'Empty message' });
    res.json(await chat(req.body.conversation_id, msg));
  }));
  app.delete('/api/chat/:id', (req, res) => { resetChat(req.params.id); res.json({ ok: true }); });

  // ---------- activity, export, import ----------
  app.get('/api/activity', (req, res) => res.json(db.all('SELECT * FROM activity ORDER BY id DESC LIMIT 200')));

  const everything = () => ({
      exported_at: new Date().toISOString(), version: 1,
      storage_units: db.all('SELECT * FROM storage_units'), items: db.all('SELECT * FROM items'),
      wishlist: db.all('SELECT * FROM wishlist'), price_history: db.all('SELECT * FROM price_history'),
      portfolio_snapshots: db.all('SELECT * FROM portfolio_snapshots'),
      orders: db.all('SELECT * FROM orders'), order_items: db.all('SELECT * FROM order_items'),
      listings: db.all('SELECT * FROM listings'), market_prices: db.all('SELECT * FROM market_prices'),
      fees: db.all('SELECT * FROM fees'),
  });
  app.get('/api/export.json', (req, res) => {
    res.setHeader('Content-Disposition', 'attachment; filename="brickvault-export.json"');
    res.json(everything());
  });
  // The same backup, locked with a password you choose.
  app.post('/api/export/locked', (req, res) => {
    res.setHeader('Content-Disposition', 'attachment; filename="brickvault-backup-locked.json"');
    res.json(lockBackup(everything(), req.body?.password));
  });

  // ---------- files on this Mac ----------
  app.get('/api/files', (req, res) => res.json({ ...files.filesReport(), can_open: !!desktop?.openFolder }));
  app.post('/api/files/open', (req, res) => { desktop?.openFolder?.(files.filesReport().folder); res.json({ opened: !!desktop?.openFolder }); });
  app.delete('/api/files/pictures', (req, res) => res.json(files.clearPictures()));
  app.delete('/api/files/leftovers', (req, res) => res.json(files.clearLeftovers()));
  app.post('/api/files/backups', (req, res) => res.json(files.backupNow()));
  app.post('/api/files/backups/:name/restore', (req, res) => {
    if (autosync.status().running) return res.status(409).json({ error: 'BrickLink is syncing. Try again in a minute.' });
    files.restoreBackup(req.params.name); res.json({ ok: true });
  });
  app.delete('/api/files/backups/:name', (req, res) => { files.deleteBackup(req.params.name); res.json({ ok: true }); });

  // ---------- encryption and PayPal ----------
  app.get('/api/vault', (req, res) => res.json(vaultStatus()));
  app.post('/api/vault/start', (req, res) => res.json(vaultStart()));
  app.post('/api/vault/confirm', (req, res) => res.json(vaultConfirm(req.body?.code)));
  app.post('/api/vault/new-code', (req, res) => res.json(vaultNewCode(req.body?.code)));
  app.get('/api/paypal', (req, res) => res.json(paypal.paypalStatus()));
  app.post('/api/paypal/connect', ah(async (req, res) => res.json(await paypal.connectPaypal(req.body))));
  app.post('/api/paypal/sync', ah(async (req, res) => res.json(await paypal.syncPaypal())));
  app.delete('/api/paypal', (req, res) => res.json(paypal.disconnectPaypal()));

  app.get('/api/export.csv', (req, res) => {
    const rows = db.all('SELECT * FROM items ORDER BY kind, item_no').map((i) => ({ ...i, location: i.storage_id ? unitPath(i.storage_id) : '' }));
    const cols = ['kind', 'item_no', 'name', 'color_name', 'category', 'theme', 'qty', 'condition', 'damaged', 'damage_severity', 'damage_tags', 'location', 'purchase_price', 'current_value', 'value_source', 'notes'];
    const esc = (v) => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="brickvault-inventory.csv"');
    res.send([cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n'));
  });

  // BrickLink XML (works for Wanted List upload and Mass Inventory upload).
  app.get('/api/export/bricklink.xml', (req, res) => {
    const rows = db.all('SELECT * FROM items ORDER BY kind, item_no');
    const x = (s) => String(s ?? '').replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
    const type = { part: 'P', set: 'S', minifig: 'M' };
    const body = rows.map((r) => `  <ITEM>\n    <ITEMTYPE>${type[r.kind] || 'P'}</ITEMTYPE>\n    <ITEMID>${x(r.kind === 'set' ? api.withSetSuffix(r.item_no) : r.item_no)}</ITEMID>\n` +
      (r.kind === 'part' && r.color_id != null ? `    <COLOR>${r.color_id}</COLOR>\n` : '') +
      `    <QTY>${r.qty}</QTY>\n    <CONDITION>${r.condition === 'new' ? 'N' : 'U'}</CONDITION>\n` +
      (r.damaged ? `    <REMARKS>${x(`Damaged: ${r.damage_notes || r.damage_severity || ''}`)}</REMARKS>\n` : '') + '  </ITEM>').join('\n');
    res.setHeader('Content-Type', 'application/xml');
    res.setHeader('Content-Disposition', 'attachment; filename="brickvault-bricklink.xml"');
    res.send(`<INVENTORY>\n${body}\n</INVENTORY>\n`);
  });

  app.post('/api/import', (req, res) => {
    let data = req.body || {};
    if (data.brickvault_locked) data = { ...openBackup(data, data.password), replace: data.replace };
    if (!Array.isArray(data.items)) return res.status(400).json({ error: 'That isn’t a BrickVault backup file.' });
    if (autosync.status().running) return res.status(409).json({ error: 'BrickLink is syncing. Try again in a minute.' });
    files.backupNow('before'); // so it can be undone
    // Only columns the table really has: the file's keys go into the SQL.
    const known = (table) => { const c = new Set(db.all(`PRAGMA table_info(${table})`).map((x) => x.name)); return (row) => Object.keys(row).filter((k) => c.has(k)); };
    const orderCols = known('orders'); const lineCols = known('order_items'); const listingCols = known('listings'); const marketCols = known('market_prices');
    db.transaction(() => {
      if (data.replace) { db.run('DELETE FROM listings'); db.run('DELETE FROM orders'); if (Array.isArray(data.fees)) db.run('DELETE FROM fees'); db.run('DELETE FROM items'); db.run('DELETE FROM storage_units'); db.run('DELETE FROM wishlist'); }
      const idMap = new Map();
      const itemMap = new Map();
      const units = [...(data.storage_units || [])].sort((a, b) => (a.parent_id ? 1 : 0) - (b.parent_id ? 1 : 0) || a.id - b.id);
      // Insert parents before children.
      const pending = [...units];
      let guard = 0;
      while (pending.length && guard++ < 10000) {
        const u = pending.shift();
        if (u.parent_id && !idMap.has(u.parent_id)) { pending.push(u); continue; }
        const r = db.run(`INSERT INTO storage_units(name,type,parent_id,capacity,accepts,rule,slot_key,slot_strategy,is_damaged_bin,color,notes,sort_order,strategy)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`, u.name, u.type, u.parent_id ? idMap.get(u.parent_id) : null, u.capacity || 0, u.accepts || 'parts',
        u.rule ?? null, u.slot_key ?? null, u.slot_strategy ?? null, u.is_damaged_bin ? 1 : 0, u.color ?? null, u.notes ?? null, u.sort_order || 0, u.strategy ?? null);
        idMap.set(u.id, r.lastInsertRowid);
      }
      for (const i of data.items) {
        const { id, created_at, updated_at, ...rest } = i;
        rest.storage_id = i.storage_id ? idMap.get(i.storage_id) ?? null : null;
        const cols = Object.keys(rest).filter((c) => ITEM_FIELDS.includes(c) || c === 'photo');
        itemMap.set(id, db.run(`INSERT INTO items(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`, ...cols.map((c) => rest[c])).lastInsertRowid);
      }
      const orderMap = new Map();
      for (const o of data.orders || []) {
        const { id, ...rest } = o;
        const cols = orderCols(rest);
        orderMap.set(id, db.run(`INSERT INTO orders(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`, ...cols.map((c) => rest[c])).lastInsertRowid);
      }
      for (const l of data.order_items || []) {
        const { id, ...rest } = l;
        if (!orderMap.has(rest.order_id)) continue;
        rest.order_id = orderMap.get(rest.order_id);
        rest.item_id = rest.item_id ? itemMap.get(rest.item_id) ?? null : null;
        const cols = lineCols(rest);
        db.run(`INSERT INTO order_items(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`, ...cols.map((c) => rest[c]));
      }
      for (const l of data.listings || []) {
        const { id, created_at, ...rest } = l;
        if (!itemMap.has(rest.item_id)) continue;
        rest.item_id = itemMap.get(rest.item_id);
        const cols = listingCols(rest);
        db.run(`INSERT INTO listings(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')}) ON CONFLICT(item_id) DO NOTHING`, ...cols.map((c) => rest[c]));
      }
      for (const m of data.market_prices || []) {
        const { id, ...rest } = m;
        const cols = marketCols(rest);
        db.run(`INSERT INTO market_prices(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')}) ON CONFLICT DO NOTHING`, ...cols.map((c) => rest[c]));
      }
      for (const f of data.fees || []) {
        if (f.date && Number(f.amount)) db.run('INSERT INTO fees(date, kind, label, amount) VALUES(?,?,?,?)', f.date, f.kind || 'other', f.label ?? null, Number(f.amount));
      }
      for (const w of data.wishlist || []) {
        db.run('INSERT INTO wishlist(kind,item_no,name,image_url,target_price,current_price,retail_price,retiring,notes) VALUES(?,?,?,?,?,?,?,?,?)',
          w.kind, w.item_no, w.name, w.image_url, w.target_price, w.current_price, w.retail_price, w.retiring, w.notes);
      }
    });
    setSetting('store_synced_once', false); // nothing goes to BrickLink until you've checked it
    logActivity('import', `Imported ${data.items.length} items`);
    res.json({ ok: true, items: data.items.length });
  });

  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    if (err.name === 'MulterError') err.status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: err.message || 'Something went wrong' });
  });

  return app;
}

// Things only the desktop app can do (set by electron/main.js), such as opening BrickLink in its own window.
let desktop = null;

export async function startServer({ port = Number(process.env.PORT) || 4321, host = '127.0.0.1', dataDir, codec, recoveryCode = process.env.BRICKVAULT_RECOVERY_CODE, token = null, desktop: hooks = null, scheduler = !process.env.BRICKVAULT_NO_SCHEDULER } = {}) {
  desktop = hooks;
  await initDb({ dataDir, codec, recoveryCode });
  for (const i of db.all("SELECT id FROM items WHERE kind = 'part' AND color_id IS NOT NULL AND image_url LIKE 'https://img.bricklink.com/ItemImage/P%'")) matchPicture(i.id);
  // The same for pieces in orders.
  db.run(`UPDATE order_items SET image_url = 'https://img.bricklink.com/ItemImage/PN/' || CAST(color_id AS INTEGER) || '/' || item_no || '.png'
    WHERE kind = 'part' AND color_id IS NOT NULL AND image_url LIKE 'https://img.bricklink.com/ItemImage/PN/0/%'`);
  const app = createApp({ token });
  return new Promise((resolve, reject) => {
    // Express 5 calls back with the error when listening fails (e.g. the port is already in use).
    const server = app.listen(port, host, (err) => {
      if (err) return reject(err);
      const p = server.address().port;
      // While the app is open: prices once a day, and BrickLink kept in step (see autosync.js).
      const daily = () => store.dailyRun(() => orders.syncBrickLink()).catch((e) => logActivity('store', `Daily store update stopped: ${e.message}`));
      const sync = () => autosync.tick().catch((e) => logActivity('store', `BrickLink sync stopped: ${e.message}`));
      const pay = () => paypal.paypalDaily().catch((e) => logActivity('paypal', `PayPal check stopped: ${e.message}`));
      const backup = () => { try { files.dailyBackup(); } catch (e) { logActivity('backup', `Daily backup failed: ${e.message}`); } };
      const timers = scheduler ? [setTimeout(sync, 5 * 1000), setInterval(sync, 60 * 1000), setTimeout(daily, 90 * 1000), setInterval(daily, 30 * 60 * 1000), setTimeout(pay, 120 * 1000), setInterval(pay, 60 * 60 * 1000), setTimeout(backup, 3000), setInterval(backup, 60 * 60 * 1000)] : [];
      if (scheduler) timers.push(setTimeout(() => warmCatalog().catch(() => {}), 300));
      for (const t of timers) t.unref?.();
      resolve({ server, port: p, url: `http://${host}:${p}`, close: () => { for (const t of timers) clearTimeout(t); flush(); server.close(); } });
    });
  });
}

// Run directly: `node src/server.js` (browser mode, handy for development)
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startServer().then(({ url }) => console.log(`BrickVault running at ${url}`), (e) => { console.error(e); process.exit(1); });
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { flush(); process.exit(0); });
}
