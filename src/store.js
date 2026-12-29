// Your BrickLink store, run from BrickVault.
//
//  - Each inventory lot can be listed. Its price is the BrickLink 6-month sold average for that exact
//    part, color and condition (or a price you set), then BrickVault's own discounts. BrickLink's
//    store-wide sale is kept at 0, so the price buyers see is exactly the one worked out here.
//  - A color with no sales in the last 6 months, or one the part was never made in, is ignored rather
//    than priced from bad data. The lot keeps its price and is marked for you to look at.
//  - Minifigs whose price jumps are flagged and held, so they aren't sold at last month's price.
//  - Sync compares every listing with your BrickLink store and shows what would change before
//    anything is sent. Lots carry "BV#<id>" in BrickLink's private remarks, so a sync that was cut
//    off halfway never creates a lot twice.
import { db, hydrate, getSetting, setSetting, logActivity } from './db.js';
import { unitPath, conditionLabel } from './organizer.js';
import { colorsFor } from './partsdb.js';
import * as api from './integrations.js';

// ---------------------------------------------------------------- settings
export const STORE_DEFAULTS = {
  basis: 'avg', // 'avg': every sale counts once. 'qty_avg': weighted by how many pieces each sale had.
  ignore_outliers: true, // leave out single sales far from the rest (one odd sale can skew a 6-month average)
  use_recent: true, // when recent sales are clearly higher than the 6-month average, price from them
  recent_days: 30,
  recent_rise_pct: 15,
  recent_min_sales: 2,
  adjust_pct: 0, // + or - on top of the 6-month average, for every auto-priced lot
  condition_discounts: { new: 0, like_new: 0, good: 0, fair: 10, poor: 25, used: 0 },
  messages: { new: '', like_new: '', good: '', fair: '', poor: '', used: '', damaged: '' }, // what buyers read on each lot; empty: just the condition
  damaged_discount: true, // use the damage discounts from Settings for damaged pieces
  sale_pct: 0, // a store-wide sale, done in BrickVault (BrickLink's own sale stays at 0)
  sale_kinds: ['part', 'minifig', 'set'],
  sale_ends: null,
  min_price: 0.02,
  list_damaged: true,
  jump_pct: 20, // a minifig is flagged when its price rises this much
  jump_kinds: ['minifig'],
  max_drop_pct: 50, // a new price this much lower than the current one waits for you to confirm
  auto_refresh: true, // refresh prices once a day while the app is open
  auto_sync: true, // orders and store changes in both directions every few minutes (src/autosync.js)
  auto_push: true, // send changes to BrickLink without asking (only after your first sync)
  daily_budget: 4500, // BrickLink allows 5,000 API calls a day
};

export function storeSettings() {
  const s = { ...STORE_DEFAULTS, ...(getSetting('store', {}) || {}) };
  s.condition_discounts = { ...STORE_DEFAULTS.condition_discounts, ...(s.condition_discounts || {}) };
  s.messages = { ...STORE_DEFAULTS.messages, ...(s.messages || {}) };
  return s;
}
export function saveStoreSettings(patch) {
  const cur = getSetting('store', {}) || {};
  const next = { ...cur, ...patch };
  if (patch.messages) next.messages = Object.fromEntries(Object.keys(STORE_DEFAULTS.messages).map((k) => [k, String(patch.messages[k] || '').replace(/\s+/g, ' ').trim().slice(0, 200)]));
  for (const n of ['adjust_pct', 'sale_pct', 'min_price', 'jump_pct', 'max_drop_pct', 'daily_budget', 'recent_days', 'recent_rise_pct', 'recent_min_sales']) if (next[n] !== undefined) next[n] = Number(next[n]) || 0;
  next.adjust_pct = Math.max(-90, Math.min(500, next.adjust_pct || 0));
  next.sale_pct = Math.max(0, Math.min(95, next.sale_pct || 0));
  if (next.recent_days !== undefined) next.recent_days = Math.max(7, Math.min(150, next.recent_days || 30));
  if (next.recent_min_sales !== undefined) next.recent_min_sales = Math.max(1, next.recent_min_sales || 2);
  if (next.daily_budget) next.daily_budget = Math.max(100, Math.min(5000, next.daily_budget));
  setSetting('store', next);
  for (const l of db.all('SELECT id FROM listings')) reprice(l.id);
  return storeSettings();
}

const blCond = (item) => (item.condition === 'new' || item.sealed ? 'N' : 'U');
const colorKey = (item) => (item.kind === 'part' && item.color_id != null ? Number(item.color_id) : -1);
const today = () => new Date().toISOString().slice(0, 10);
const round = (p) => (p < 1 ? Math.round(p * 1000) / 1000 : Math.round(p * 100) / 100);
const hasKeys = () => !!(getSetting('bricklink_consumer_key') && getSetting('bricklink_token'));

// ---------------------------------------------------------------- market prices
const mean = (list, basis) => {
  const units = list.reduce((n, s) => n + s.qty, 0);
  return basis === 'qty_avg' ? list.reduce((n, s) => n + s.qty * s.price, 0) / units : list.reduce((n, s) => n + s.price, 0) / list.length;
};

/**
 * The price from BrickLink's individual sales over the last 6 months, leaving out odd ones if asked.
 * If the sales of the last few weeks are clearly higher than the 6-month average, the price follows
 * them, so a piece that's going up isn't sold at what it was worth months ago.
 */
export function soldAverage(sales, opts = {}) {
  const { basis = 'avg', ignore_outliers = true, use_recent = true, recent_days = 30, recent_rise_pct = 15, recent_min_sales = 2, now = Date.now() } = opts;
  let use = sales.filter((s) => s.price > 0 && s.qty > 0);
  let ignored = 0;
  if (ignore_outliers && use.length >= 4) {
    const sorted = use.map((s) => s.price).sort((a, b) => a - b);
    const mid = sorted.length / 2;
    const median = sorted.length % 2 ? sorted[Math.floor(mid)] : (sorted[mid - 1] + sorted[mid]) / 2;
    const kept = use.filter((s) => s.price <= median * 3 && s.price >= median / 3);
    ignored = use.length - kept.length;
    use = kept;
  }
  if (!use.length) return { avg: null, six_avg: null, sales: 0, units: 0, ignored, recent_avg: null, recent_sales: 0, used_recent: false };
  const units = use.reduce((n, s) => n + s.qty, 0);
  const six = mean(use, basis);
  const since = now - recent_days * 86400000;
  const recent = use.filter((s) => s.date && Date.parse(s.date) >= since);
  const recentAvg = recent.length ? mean(recent, basis) : null;
  const usedRecent = !!(use_recent && recentAvg && recent.length >= recent_min_sales && recent.length < use.length && recentAvg >= six * (1 + recent_rise_pct / 100));
  return { avg: usedRecent ? recentAvg : six, six_avg: six, sales: use.length, units, ignored, recent_avg: recentAvg, recent_sales: recent.length, used_recent: usedRecent };
}

/** Colors this part is made in: BrickLink's list when your keys are set (kept for 30 days), else the catalog's. */
async function knownColors(itemNo) {
  const row = db.get("SELECT colors FROM known_colors WHERE item_no = ? AND fetched_at > datetime('now', '-30 days')", itemNo);
  if (row) return JSON.parse(row.colors);
  if (hasKeys()) {
    try {
      const ids = await api.bricklinkKnownColors(itemNo);
      db.run("INSERT INTO known_colors(item_no, colors, fetched_at) VALUES(?, ?, datetime('now')) ON CONFLICT(item_no) DO UPDATE SET colors = excluded.colors, fetched_at = excluded.fetched_at", itemNo, JSON.stringify(ids));
      return ids;
    } catch { /* fall back to the catalog */ }
  }
  return colorsFor(itemNo);
}

/**
 * Today's market price for one item, color and condition, from BrickLink (once a day; later calls
 * use the saved one). status: 'ok', 'no_sales' (nothing sold in that color and condition in 6 months)
 * or 'wrong_color' (BrickLink doesn't list the part in that color).
 */
export async function marketPrice(item, { stock = false, force = false } = {}) {
  const key = [item.kind, item.item_no, colorKey(item), blCond(item)];
  const saved = db.get('SELECT * FROM market_prices WHERE kind = ? AND item_no = ? AND color_id = ? AND cond = ? AND date = ?', ...key, today());
  if (saved && !force && (!stock || saved.stock_lots != null || saved.status !== 'ok')) return saved;
  const s = storeSettings();
  const row = { status: 'ok', avg: null, six_avg: null, recent_avg: null, recent_sales: 0, used_recent: 0, bl_avg: null, bl_qty_avg: null, sales: 0, units: 0, ignored: 0, min: null, max: null, stock_min: null, stock_avg: null, stock_lots: null };
  if (item.kind === 'part' && colorKey(item) >= 0) {
    const known = await knownColors(item.item_no);
    if (known.length && !known.includes(colorKey(item))) row.status = 'wrong_color';
  }
  if (row.status === 'ok') {
    const g = await api.bricklinkGuide(item.kind, item.item_no, colorKey(item), blCond(item), 'sold');
    const a = soldAverage(g.detail.length ? g.detail : (g.avg ? [{ qty: g.units || 1, price: g.avg }] : []), s);
    Object.assign(row, { avg: a.avg, six_avg: a.six_avg, recent_avg: a.recent_avg, recent_sales: a.recent_sales, used_recent: a.used_recent ? 1 : 0, bl_avg: g.avg, bl_qty_avg: g.qty_avg, sales: a.sales, units: a.units, ignored: a.ignored, min: g.min, max: g.max });
    if (!a.avg) row.status = 'no_sales';
    if (stock && row.status === 'ok') {
      const st = await api.bricklinkGuide(item.kind, item.item_no, colorKey(item), blCond(item), 'stock');
      Object.assign(row, { stock_min: st.min, stock_avg: st.avg, stock_lots: st.lots });
    }
  }
  db.run(`INSERT INTO market_prices(kind, item_no, color_id, cond, date, status, avg, bl_avg, bl_qty_avg, sales, units, ignored, min, max, stock_min, stock_avg, stock_lots, six_avg, recent_avg, recent_sales, used_recent)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(kind, item_no, color_id, cond, date) DO UPDATE SET status=excluded.status, avg=excluded.avg, bl_avg=excluded.bl_avg,
    six_avg=excluded.six_avg, recent_avg=excluded.recent_avg, recent_sales=excluded.recent_sales, used_recent=excluded.used_recent,
    bl_qty_avg=excluded.bl_qty_avg, sales=excluded.sales, units=excluded.units, ignored=excluded.ignored, min=excluded.min, max=excluded.max,
    stock_min=excluded.stock_min, stock_avg=excluded.stock_avg, stock_lots=excluded.stock_lots`,
  ...key, today(), row.status, row.avg, row.bl_avg, row.bl_qty_avg, row.sales, row.units, row.ignored, row.min, row.max, row.stock_min, row.stock_avg, row.stock_lots, row.six_avg, row.recent_avg, row.recent_sales, row.used_recent);
  return db.get('SELECT * FROM market_prices WHERE kind = ? AND item_no = ? AND color_id = ? AND cond = ? AND date = ?', ...key, today());
}

function latestMarket(item) {
  return db.get('SELECT * FROM market_prices WHERE kind = ? AND item_no = ? AND color_id = ? AND cond = ? ORDER BY date DESC LIMIT 1',
    item.kind, item.item_no, colorKey(item), blCond(item));
}

/** Has this item's price jumped? Compares today's price with the last one from an earlier day. */
export function priceJump(item, now, s = storeSettings()) {
  if (!now || now.status !== 'ok' || !now.avg || !s.jump_kinds.includes(item.kind)) return null;
  const before = db.get("SELECT * FROM market_prices WHERE kind = ? AND item_no = ? AND color_id = ? AND cond = ? AND date < ? AND status = 'ok' AND avg > 0 ORDER BY date DESC LIMIT 1",
    item.kind, item.item_no, colorKey(item), blCond(item), now.date);
  const limit = 1 + s.jump_pct / 100;
  const avgJump = before && now.avg >= before.avg * limit;
  const askJump = now.stock_min && now.stock_min >= now.avg * limit; // even the cheapest one for sale is well above what they sold for
  if (!avgJump && !askJump) return null;
  const suggested = round(Math.max(now.avg, now.stock_min ? now.stock_min * 0.97 : 0));
  return {
    at: now.date, from: before?.avg ?? null, to: now.avg, pct: before ? Math.round((now.avg / before.avg - 1) * 100) : null,
    cheapest_for_sale: now.stock_min, for_sale: now.stock_lots, suggested,
    why: avgJump ? `6-month average went from ${before.avg.toFixed(2)} to ${now.avg.toFixed(2)}` : `the cheapest one for sale is ${now.stock_min.toFixed(2)}, well above the ${now.avg.toFixed(2)} average`,
  };
}

// ---------------------------------------------------------------- listings and prices
function itemRow(id) { return hydrate(db.get('SELECT * FROM items WHERE id = ?', id)); }

/** Pieces in sales that haven't shipped yet: still on the shelf, but no longer for sale. */
function reserved(itemId) {
  return db.get(`SELECT COALESCE(SUM(oi.qty), 0) AS n FROM order_items oi JOIN orders o ON o.id = oi.order_id
    WHERE oi.item_id = ? AND o.direction = 'sale' AND o.status <> 'cancelled' AND o.stock_done = 0`, itemId).n;
}

/** Works out a listing's price from its base price, step by step, so the app can show how it got there. */
export function priceFor(item, listing, market, s = storeSettings()) {
  const steps = [];
  let p;
  if (listing.price_mode === 'manual') {
    if (listing.manual_price == null) return { price: null, steps, note: 'Set a price' };
    p = Number(listing.manual_price);
    steps.push(['Your price', p]);
  } else {
    if (!market) return { price: null, steps, note: 'No price yet: refresh prices' };
    if (market.status === 'wrong_color') return { price: null, steps, note: 'BrickLink doesn’t list this part in this color, so its prices are ignored. Check the color, or set a price.' };
    if (market.status === 'no_sales') return { price: null, steps, note: 'No sales in this color and condition in the last 6 months, so there’s no average to use. Set a price.' };
    p = market.avg;
    const left = market.ignored ? `, ${market.ignored} unusual left out` : '';
    if (market.used_recent) {
      steps.push([`6-month sold average (${market.sales} sale${market.sales === 1 ? '' : 's'}${left})`, market.six_avg]);
      steps.push([`Recent sales are higher: last ${s.recent_days} days' average (${market.recent_sales} sales, +${Math.round((market.recent_avg / market.six_avg - 1) * 100)}%)`, p]);
    } else steps.push([`6-month sold average (${market.sales} sale${market.sales === 1 ? '' : 's'}${left})`, p]);
    if (s.adjust_pct) { p *= 1 + s.adjust_pct / 100; steps.push([`${s.adjust_pct > 0 ? '+' : ''}${s.adjust_pct}% on all auto prices`, p]); }
  }
  const cd = Number(s.condition_discounts[item.condition] || 0);
  if (cd) { p *= 1 - cd / 100; steps.push([`${conditionLabel(item.condition)} condition −${cd}%`, p]); }
  if (item.damaged && s.damaged_discount) {
    const d = api.damageDiscount(item.damage_severity || 'moderate');
    p *= 1 - d; steps.push([`Damaged (${item.damage_severity || 'moderate'}) −${Math.round(d * 100)}%`, p]);
  }
  const saleOn = s.sale_pct > 0 && s.sale_kinds.includes(item.kind) && (!s.sale_ends || today() <= s.sale_ends);
  if (saleOn) { p *= 1 - s.sale_pct / 100; steps.push([`Store sale −${s.sale_pct}%`, p]); }
  if (p < s.min_price) { p = s.min_price; steps.push(['Lowest price', p]); }
  p = round(p);
  return { price: p, steps };
}

/** Recalculates one listing's price. A big drop, or a minifig whose price jumped, waits for you. */
export function reprice(listingId, market) {
  const l = db.get('SELECT * FROM listings WHERE id = ?', listingId);
  if (!l) return null;
  const item = itemRow(l.item_id);
  const s = storeSettings();
  const m = market || latestMarket(item);
  const r = priceFor(item, l, m, s);
  let hold = l.hold ? JSON.parse(l.hold) : null;
  let price = r.price;
  const current = l.price ?? l.bl_price;
  if (hold) price = current ?? r.price; // waiting for you: keep the current price
  else if (r.price != null && l.price_mode === 'auto' && current && r.price < current * (1 - s.max_drop_pct / 100)) {
    hold = { reason: 'drop', from: current, to: r.price, at: today() };
    price = current;
  }
  // No usable market price: keep the price the lot already has, rather than guessing.
  if (price == null && l.price_mode === 'auto') price = l.price ?? l.bl_price ?? null;
  db.run('UPDATE listings SET price = ?, price_note = ?, hold = ? WHERE id = ?', price, JSON.stringify({ steps: r.steps, note: r.note || null, market: m?.status || null, computed: r.price }), hold ? JSON.stringify(hold) : null, listingId);
  return db.get('SELECT * FROM listings WHERE id = ?', listingId);
}

export function listItems(itemIds, opts = {}) {
  const s = storeSettings();
  const added = [];
  for (const id of itemIds) {
    const item = itemRow(id);
    if (!item || (item.damaged && !s.list_damaged && !opts.include_damaged)) continue;
    db.run(`INSERT INTO listings(item_id, active, price_mode, manual_price) VALUES(?, 1, ?, ?)
      ON CONFLICT(item_id) DO UPDATE SET active = 1`, id, opts.price_mode || 'auto', opts.manual_price ?? null);
    const l = db.get('SELECT id FROM listings WHERE item_id = ?', id);
    reprice(l.id);
    added.push(l.id);
  }
  if (added.length) logActivity('store', `Listed ${added.length} lot${added.length === 1 ? '' : 's'} in the store`);
  return added;
}

export function updateListing(id, b) {
  const l = db.get('SELECT * FROM listings WHERE id = ?', id);
  if (!l) throw Object.assign(new Error('No such listing.'), { status: 404 });
  if (b.active !== undefined) db.run('UPDATE listings SET active = ? WHERE id = ?', b.active ? 1 : 0, id);
  if (b.keep_qty !== undefined) db.run('UPDATE listings SET keep_qty = ? WHERE id = ?', Math.max(0, parseInt(b.keep_qty, 10) || 0), id);
  if (b.price_mode !== undefined) db.run('UPDATE listings SET price_mode = ?, hold = NULL WHERE id = ?', b.price_mode === 'manual' ? 'manual' : 'auto', id);
  if (b.manual_price !== undefined) db.run("UPDATE listings SET manual_price = ?, price_mode = 'manual', hold = NULL WHERE id = ?", b.manual_price === '' || b.manual_price == null || !Number.isFinite(Number(b.manual_price)) ? null : Math.max(0, Number(b.manual_price)), id);
  return reprice(id);
}

/** Answer a held listing: 'accept' the new or suggested price, or 'keep' the current one. */
export function resolveHold(id, action) {
  const l = db.get('SELECT * FROM listings WHERE id = ?', id);
  if (!l) throw Object.assign(new Error('No such listing.'), { status: 404 });
  const hold = l.hold ? JSON.parse(l.hold) : null;
  const flag = l.flag ? JSON.parse(l.flag) : null;
  if (action === 'accept') {
    if (flag?.suggested) db.run("UPDATE listings SET price_mode = 'manual', manual_price = ? WHERE id = ?", flag.suggested, id);
    db.run('UPDATE listings SET hold = NULL, flag = NULL WHERE id = ?', id);
    if (!flag?.suggested && hold?.to != null) {
      db.run('UPDATE listings SET price = ? WHERE id = ?', hold.to, id);
      return listing(id);
    }
  } else {
    // Keep the current price. It already has the condition, damage and sale discounts in it, so the
    // price you set is the one before them; otherwise they'd be taken off a second time.
    if (l.price != null) {
      const item = itemRow(l.item_id);
      const one = priceFor(item, { price_mode: 'manual', manual_price: 1 }, null);
      const factor = one.steps.filter(([label]) => label !== 'Lowest price').at(-1)?.[1] || 1;
      db.run("UPDATE listings SET price_mode = 'manual', manual_price = ? WHERE id = ?", Math.round((l.price / factor) * 10000) / 10000, id);
    }
    db.run('UPDATE listings SET hold = NULL, flag = NULL WHERE id = ?', id);
  }
  reprice(id);
  return listing(id);
}

function wantedLot(item, l) {
  const qty = Math.max(0, (item?.qty || 0) - reserved(item.id) - (l.keep_qty || 0));
  const desc = [];
  const { messages } = storeSettings();
  if (item.sealed) desc.push('Sealed');
  const message = messages[item.condition || 'used'];
  if (message) desc.push(message);
  else if (!item.sealed && !['new', 'used'].includes(item.condition)) desc.push(`${conditionLabel(item.condition)} condition`);
  if (item.damaged) desc.push(['Damaged', item.damage_tags?.length ? `(${item.damage_tags.join(', ')})` : '', item.damage_notes ? `: ${item.damage_notes}` : ''].join(' ').replace(/\s+:/, ':').trim());
  if (item.damaged && messages.damaged) desc.push(messages.damaged);
  const where = item.storage_id ? unitPath(item.storage_id) : '';
  return { qty, price: l.price, description: desc.reduce((a, b) => (a ? `${a}${/[.!?]$/.test(a) ? ' ' : '. '}${b}` : b), ''), remarks: [where, `BV#${item.id}`].filter(Boolean).join(' ') };
}

export function listing(id) {
  const l = db.get('SELECT * FROM listings WHERE id = ?', id);
  if (!l) return null;
  const item = itemRow(l.item_id);
  const m = latestMarket(item);
  const want = wantedLot(item, l);
  return {
    ...l, item, market: m || null, want,
    price_note: l.price_note ? JSON.parse(l.price_note) : null, hold: l.hold ? JSON.parse(l.hold) : null, flag: l.flag ? JSON.parse(l.flag) : null,
    location: item.storage_id ? unitPath(item.storage_id) : null, change: changeFor(l, item, want),
  };
}

export function listListings({ filter } = {}) {
  const rows = db.all('SELECT id FROM listings ORDER BY id DESC').map((r) => listing(r.id));
  const by = {
    active: (l) => l.active, attention: (l) => l.hold || l.flag || l.price == null || l.sync_error || l.price_note?.market === 'wrong_color' || l.price_note?.market === 'no_sales',
    changes: (l) => l.change, flagged: (l) => l.flag, off: (l) => !l.active, rising: (l) => l.market?.used_recent && l.price_mode === 'auto',
  }[filter];
  return by ? rows.filter(by) : rows;
}

// ---------------------------------------------------------------- refreshing prices
let refreshing = null;
/**
 * Gets today's BrickLink prices for every listed lot (and every minifig you own, to catch price jumps),
 * oldest first, within today's API budget.
 */
/** How far a price check has got, for the progress text. */
export const priceProgress = { done: 0, total: 0 };
export function refreshPrices(opts = {}) {
  // A few pieces you just put up for sale wait their turn instead of being skipped.
  if (refreshing) return opts.itemIds ? refreshing.catch(() => {}).then(() => refreshPrices(opts)) : refreshing;
  refreshing = (async () => {
    const s = storeSettings();
    const out = { checked: 0, repriced: 0, flagged: [], no_sales: 0, wrong_color: 0, errors: [], stopped: null };
    if (!hasKeys()) { out.stopped = 'Add your BrickLink API keys in Settings to get prices.'; return out; }
    const listed = db.all('SELECT l.id, l.item_id FROM listings l WHERE l.active = 1');
    const watch = s.jump_kinds.length ? db.all(`SELECT id AS item_id FROM items WHERE qty > 0 AND kind IN (${s.jump_kinds.map(() => '?').join(',')})`, ...s.jump_kinds) : [];
    const byItem = new Map();
    for (const r of [...listed, ...watch]) if (!byItem.has(r.item_id)) byItem.set(r.item_id, r.id || null);
    for (const r of listed) byItem.set(r.item_id, r.id);
    const ids = opts.itemIds ? [...byItem.keys()].filter((id) => opts.itemIds.includes(id)) : [...byItem.keys()];
    const done = new Set();
    Object.assign(priceProgress, { done: 0, total: ids.length });
    for (const itemId of ids) {
      priceProgress.done++;
      const item = itemRow(itemId);
      if (!item) continue;
      const k = [item.kind, item.item_no, colorKey(item), blCond(item)].join('|');
      const watched = s.jump_kinds.includes(item.kind);
      // Leave some of the day's calls for orders and changes.
      const keep = s.auto_sync ? Math.min(700, Math.round(s.daily_budget * 0.15)) : 0;
      if (api.bricklinkCallsLeft() < keep + (watched ? 3 : 2)) { out.stopped = 'Stopped at today’s BrickLink API budget. The rest is refreshed tomorrow.'; break; }
      let m;
      try { m = await marketPrice(item, { stock: watched, force: opts.force && !done.has(k) }); } catch (e) { out.errors.push(`${item.item_no}: ${e.message}`); if (e.status === 429) { out.stopped = e.message; break; } continue; }
      done.add(k);
      out.checked++;
      if (m.status === 'no_sales') out.no_sales++;
      if (m.status === 'wrong_color') out.wrong_color++;
      const lid = byItem.get(itemId);
      const jump = priceJump(item, m, s);
      if (jump) out.flagged.push({ item_id: itemId, listing_id: lid, item_no: item.item_no, name: item.name, ...jump });
      if (lid) {
        const before = db.get('SELECT price, flag FROM listings WHERE id = ?', lid);
        if (jump && !before.flag) db.run('UPDATE listings SET flag = ?, hold = ? WHERE id = ?', JSON.stringify(jump), JSON.stringify({ reason: 'jump', at: jump.at }), lid);
        const after = reprice(lid, m);
        if (after.price !== before.price) out.repriced++;
      } else if (jump) {
        saveWatchFlag(itemId, jump);
      }
    }
    if (!opts.itemIds) setSetting('store_last_refresh', new Date().toISOString()); // checking a few isn't the daily check
    logActivity('store', `Checked ${out.checked} BrickLink prices: ${out.repriced} changed, ${out.flagged.length} price jump${out.flagged.length === 1 ? '' : 's'}`);
    return out;
  })().finally(() => { refreshing = null; priceProgress.total = 0; });
  return refreshing;
}

// Price jumps on minifigs you own but don't sell, so you know before you list them.
function saveWatchFlag(itemId, jump) {
  const w = getSetting('price_watch', {}) || {};
  w[itemId] = jump;
  setSetting('price_watch', w);
}
export function priceAlerts() {
  const w = getSetting('price_watch', {}) || {};
  const owned = Object.entries(w).map(([id, j]) => ({ item: itemRow(Number(id)), ...j })).filter((a) => a.item);
  const listed = listListings({ filter: 'flagged' }).map((l) => ({ item: l.item, listing_id: l.id, price: l.price, ...l.flag }));
  return [...listed, ...owned].sort((a, b) => String(b.at).localeCompare(String(a.at)));
}
export function dismissAlert(itemId) {
  const w = getSetting('price_watch', {}) || {};
  delete w[itemId];
  setSetting('price_watch', w);
}

// ---------------------------------------------------------------- BrickLink sync
function changeFor(l, item, want) {
  if (!item) return l.bl_inventory_id ? { op: 'delete', why: 'The piece is gone from your inventory' } : null;
  if (!l.active || want.qty <= 0) {
    if (!l.bl_inventory_id) return null;
    return { op: 'delete', why: !l.active ? 'Taken out of the store' : want.qty <= 0 && item.qty > 0 ? 'All of them are in open orders or kept back' : 'None left' };
  }
  if (want.price == null) return { op: 'skip', why: 'No price yet' };
  // A minifig whose price jumped isn't put up for sale until you've chosen its price.
  if (!l.bl_inventory_id && l.hold && JSON.parse(l.hold).reason === 'jump') return { op: 'skip', why: 'Price jumped: choose its price first' };
  if (!l.bl_inventory_id) return { op: 'create', why: `New: ${want.qty} at ${want.price}` };
  const diff = [];
  if (l.bl_qty !== want.qty) diff.push(`quantity ${l.bl_qty} → ${want.qty}`);
  if (l.bl_price == null || Math.abs(l.bl_price - want.price) > 0.0005) diff.push(`price ${l.bl_price ?? '–'} → ${want.price}`);
  if ((l.bl_description || '') !== want.description) diff.push('description');
  if ((l.bl_remarks || '') !== want.remarks) diff.push('drawer note');
  if (l.bl_sale_rate) diff.push(`BrickLink sale ${l.bl_sale_rate}% → 0 (discounts are done in BrickVault)`);
  return diff.length ? { op: 'update', why: diff.join(', ') } : null;
}

const lotKey = (type, no, color, cond) => [type, String(no).toLowerCase(), Number(color) || 0, cond].join('|');
const itemLotKey = (item) => lotKey(api.bricklinkItemType(item.kind), api.bricklinkItemNo(item.kind, item.item_no), item.kind === 'part' ? item.color_id || 0 : 0, blCond(item));

/**
 * Reads your BrickLink store and matches each lot to a listing: by the lot it was linked to, then by the
 * "BV#<id>" note in its private remarks, then by the same item, color and condition.
 * Returns the lots that are only on BrickLink.
 */
export async function pullStore({ guard = false } = {}) {
  const lots = await api.bricklinkInventories();
  // An answer without a list isn't an empty store: unlinking everything would make every lot twice.
  if (!Array.isArray(lots)) throw Object.assign(new Error('BrickLink didn’t send your store’s lots. Try again in a few minutes.'), { status: 502 });
  if (guard && !lots.length && db.get('SELECT COUNT(*) n FROM listings WHERE bl_inventory_id IS NOT NULL').n > 5) {
    throw Object.assign(new Error('BrickLink says your store is empty. Check it before anything is sent.'), { review: true, status: 409 });
  }
  const now = new Date().toISOString();
  const listings = db.all('SELECT * FROM listings');
  const byBl = new Map(listings.filter((l) => l.bl_inventory_id).map((l) => [Number(l.bl_inventory_id), l]));
  const seen = new Set();
  const onlyOnBl = [];
  const items = db.all('SELECT * FROM items WHERE qty > 0').map(hydrate);
  const byKey = new Map();
  for (const it of items) { const k = itemLotKey(it); byKey.set(k, [...(byKey.get(k) || []), it]); }
  const allIds = new Set((lots || []).map((x) => Number(x.inventory_id)));
  for (const lot of lots || []) {
    const id = Number(lot.inventory_id);
    let l = byBl.get(id);
    const tag = /BV#(\d+)/.exec(lot.remarks || '');
    if (!l && tag) {
      const itemId = Number(tag[1]);
      l = db.get('SELECT * FROM listings WHERE item_id = ?', itemId);
      if (!l && itemRow(itemId)) { db.run('INSERT INTO listings(item_id, active) VALUES(?, 1)', itemId); l = db.get('SELECT * FROM listings WHERE item_id = ?', itemId); }
    }
    if (!l) {
      // The same item, color and condition, if exactly one of your lots isn't linked to a BrickLink lot yet.
      const cands = (byKey.get(lotKey(lot.item?.type, lot.item?.no, lot.color_id, lot.new_or_used)) || [])
        .filter((it) => !db.get('SELECT bl_inventory_id FROM listings WHERE item_id = ?', it.id)?.bl_inventory_id);
      if (cands.length === 1) {
        db.run('INSERT INTO listings(item_id, active) VALUES(?, 1) ON CONFLICT(item_id) DO NOTHING', cands[0].id);
        l = db.get('SELECT * FROM listings WHERE item_id = ?', cands[0].id);
      }
    }
    // A second BrickLink lot for a piece that already has one is a duplicate: show it, don't merge it.
    const duplicate = !!(l?.bl_inventory_id && Number(l.bl_inventory_id) !== id && allIds.has(Number(l.bl_inventory_id)));
    if (!l || duplicate) {
      onlyOnBl.push({ duplicate, inventory_id: id, type: lot.item?.type, no: lot.item?.no, name: lot.item?.name, color_id: lot.color_id, color_name: lot.color_name, new_or_used: lot.new_or_used, qty: lot.quantity, price: Number(lot.unit_price) || null, remarks: lot.remarks || '' });
      continue;
    }
    seen.add(id);
    db.run('DELETE FROM orphan_lots WHERE bl_inventory_id = ?', id); // its piece is back
    db.run(`UPDATE listings SET bl_inventory_id = ?, bl_qty = ?, bl_price = ?, bl_description = ?, bl_remarks = ?, bl_sale_rate = ?, bl_pulled_at = ?,
      sync_state = CASE WHEN sync_state = 'unknown' THEN NULL ELSE sync_state END WHERE id = ?`,
    id, Number(lot.quantity) || 0, Number(lot.unit_price) || null, lot.description || '', lot.remarks || '', Number(lot.sale_rate) || 0, now, l.id);
    reprice(l.id);
  }
  // Linked lots that are gone from BrickLink (sold out or deleted there).
  for (const l of listings) {
    // Only if it still points at the gone lot: a listing re-linked above (by its BV# note) keeps its new lot.
    if (l.bl_inventory_id && !seen.has(Number(l.bl_inventory_id))) db.run('UPDATE listings SET bl_inventory_id = NULL, bl_qty = NULL, bl_price = NULL, bl_description = NULL, bl_remarks = NULL, bl_sale_rate = NULL, bl_pulled_at = ? WHERE id = ? AND bl_inventory_id = ?', now, l.id, l.bl_inventory_id);
  }
  // Lots of deleted pieces that are gone from BrickLink too need nothing more.
  for (const o of db.all('SELECT bl_inventory_id id FROM orphan_lots')) if (!allIds.has(o.id)) db.run('DELETE FROM orphan_lots WHERE bl_inventory_id = ?', o.id);
  setSetting('store_last_pull', now);
  setSetting('store_only_on_bricklink', onlyOnBl);
  return { lots: (lots || []).length, matched: seen.size, only_on_bricklink: onlyOnBl };
}

/** What a sync would change, lot by lot. */
export function previewSync() {
  const ops = [];
  for (const l of listListings()) if (l.change) ops.push({ listing_id: l.id, item: l.item, ...l.change, want: l.want, bl: { id: l.bl_inventory_id, qty: l.bl_qty, price: l.bl_price } });
  // Pieces you no longer have (the last one sold elsewhere, or deleted) whose lot is still for sale.
  for (const o of db.all('SELECT * FROM orphan_lots')) ops.push({ listing_id: `lot:${o.bl_inventory_id}`, lot_id: o.bl_inventory_id, item: JSON.parse(o.item), op: 'delete', why: 'The piece is gone from your inventory', want: { qty: 0, price: null }, bl: { id: o.bl_inventory_id, qty: o.bl_qty, price: o.bl_price } });
  const count = (op) => ops.filter((o) => o.op === op).length;
  return { ops, create: count('create'), update: count('update'), delete: count('delete'), skip: count('skip'), calls_left: api.bricklinkCallsLeft(), last_pull: getSetting('store_last_pull', null), only_on_bricklink: getSetting('store_only_on_bricklink', []) };
}

async function updateQty(id, delta, rest) {
  try {
    return await api.bricklinkUpdateInventory(id, delta ? { ...rest, quantity: delta } : rest);
  } catch (e) {
    // Some BrickLink setups only take the change written with its sign, as text ("+5").
    if (delta && /PARAMETER/i.test(e.message)) return api.bricklinkUpdateInventory(id, { ...rest, quantity: `${delta > 0 ? '+' : ''}${delta}` });
    throw e;
  }
}

let pushing = null;
/** Sends the changes to BrickLink, one lot at a time. Reads the store first, so nothing is based on old numbers. */
export function pushSync({ listingIds = null, syncOrders = null, pulled = false } = {}) {
  if (pushing) return pushing;
  pushing = (async () => {
    const out = { created: 0, updated: 0, deleted: 0, failed: [], skipped: 0 };
    if (!hasKeys()) throw Object.assign(new Error('Add your BrickLink API keys in Settings first.'), { status: 400 });
    // The store first, then new orders: a piece sold in between is counted as sold, never put back up for sale.
    if (!pulled) await pullStore();
    if (syncOrders) { try { await syncOrders(); } catch (e) { out.orders_error = e.message; } }
    const plan = previewSync().ops.filter((o) => !listingIds || listingIds.includes(o.listing_id));
    for (const o of plan) {
      if (o.op === 'skip') { out.skipped++; continue; }
      if (api.bricklinkCallsLeft() < 1) { out.stopped = 'Stopped at today’s BrickLink API budget. Run the sync again tomorrow.'; break; }
      if (o.lot_id) {
        try {
          await api.bricklinkDeleteInventory(o.lot_id);
          db.run('DELETE FROM orphan_lots WHERE bl_inventory_id = ?', o.lot_id);
          out.deleted++;
        } catch (e) {
          out.failed.push({ listing_id: o.listing_id, item_no: o.item.item_no, op: o.op, error: e.message });
          if (e.status === 429) { out.stopped = e.message; break; }
        }
        continue;
      }
      const l = db.get('SELECT * FROM listings WHERE id = ?', o.listing_id);
      const item = itemRow(l.item_id);
      try {
        if (o.op === 'create') {
          db.run("UPDATE listings SET sync_state = 'creating' WHERE id = ?", l.id);
          const lot = {
            item: { no: api.bricklinkItemNo(item.kind, item.item_no), type: api.bricklinkItemType(item.kind) },
            color_id: item.kind === 'part' ? item.color_id || 0 : 0, quantity: o.want.qty, unit_price: String(o.want.price),
            new_or_used: blCond(item), description: o.want.description, remarks: o.want.remarks, sale_rate: 0, is_retain: false,
          };
          if (item.kind === 'set') lot.completeness = item.sealed ? 'S' : 'C';
          let made;
          try { made = await api.bricklinkCreateInventory(lot); } catch (e) {
            // No answer at all: the lot may exist. The next sync finds it by its BV# note instead of making another.
            db.run('UPDATE listings SET sync_state = ? WHERE id = ?', e.status ? null : 'unknown', l.id);
            throw e;
          }
          db.run(`UPDATE listings SET bl_inventory_id = ?, bl_qty = ?, bl_price = ?, bl_description = ?, bl_remarks = ?, bl_sale_rate = 0, sync_state = NULL, sync_error = NULL, synced_at = datetime('now') WHERE id = ?`,
            made?.inventory_id ?? null, o.want.qty, o.want.price, o.want.description, o.want.remarks, l.id);
          out.created++;
        } else if (o.op === 'update') {
          const rest = {};
          if (l.bl_price == null || Math.abs(l.bl_price - o.want.price) > 0.0005) rest.unit_price = String(o.want.price);
          if ((l.bl_description || '') !== o.want.description) rest.description = o.want.description;
          if ((l.bl_remarks || '') !== o.want.remarks) rest.remarks = o.want.remarks;
          if (l.bl_sale_rate) rest.sale_rate = 0;
          await updateQty(l.bl_inventory_id, o.want.qty - (l.bl_qty || 0), rest);
          db.run(`UPDATE listings SET bl_qty = ?, bl_price = ?, bl_description = ?, bl_remarks = ?, bl_sale_rate = 0, sync_error = NULL, synced_at = datetime('now') WHERE id = ?`,
            o.want.qty, o.want.price, o.want.description, o.want.remarks, l.id);
          out.updated++;
        } else if (o.op === 'delete') {
          await api.bricklinkDeleteInventory(l.bl_inventory_id);
          db.run("UPDATE listings SET bl_inventory_id = NULL, bl_qty = NULL, bl_price = NULL, bl_description = NULL, bl_remarks = NULL, sync_error = NULL, synced_at = datetime('now') WHERE id = ?", l.id);
          out.deleted++;
        }
      } catch (e) {
        db.run('UPDATE listings SET sync_error = ? WHERE id = ?', e.message, l.id);
        out.failed.push({ listing_id: l.id, item_no: item?.item_no, op: o.op, error: e.message });
        if (e.status === 429) { out.stopped = e.message; break; }
      }
    }
    setSetting('store_synced_once', true);
    setSetting('store_last_push', new Date().toISOString());
    logActivity('store', `BrickLink store sync: ${out.created} added, ${out.updated} updated, ${out.deleted} removed${out.failed.length ? `, ${out.failed.length} failed` : ''}`);
    return out;
  })().finally(() => { pushing = null; });
  return pushing;
}

/** Brings lots that are only on BrickLink into BrickVault, priced as they are there. */
export function importLots(inventoryIds, addItem) {
  const only = getSetting('store_only_on_bricklink', []) || [];
  const kindOf = { PART: 'part', MINIFIG: 'minifig', SET: 'set' };
  const added = [];
  for (const lot of only.filter((x) => !inventoryIds || inventoryIds.includes(x.inventory_id))) {
    const kind = kindOf[lot.type];
    if (!kind) continue;
    const r = addItem({ kind, item_no: kind === 'set' ? lot.no.replace(/-1$/, '') : lot.no, color_id: kind === 'part' ? lot.color_id : null, qty: lot.qty, condition: lot.new_or_used === 'N' ? 'new' : 'used', source: 'BrickLink store' });
    const itemId = r.item?.id ?? r.id;
    db.run(`INSERT INTO listings(item_id, active, price_mode, manual_price, bl_inventory_id, bl_qty, bl_price, bl_remarks) VALUES(?, 1, 'manual', ?, ?, ?, ?, ?)
      ON CONFLICT(item_id) DO UPDATE SET bl_inventory_id = excluded.bl_inventory_id, bl_qty = excluded.bl_qty, bl_price = excluded.bl_price`, itemId, lot.price, lot.inventory_id, lot.qty, lot.price, lot.remarks);
    reprice(db.get('SELECT id FROM listings WHERE item_id = ?', itemId).id);
    added.push({ ...r.item, location: r.item?.location ?? r.placement?.location });
  }
  setSetting('store_only_on_bricklink', only.filter((x) => inventoryIds && !inventoryIds.includes(x.inventory_id)));
  return added;
}

export function storeSummary() {
  const all = listListings();
  const active = all.filter((l) => l.active);
  return {
    listed: active.length,
    pieces: active.reduce((n, l) => n + l.want.qty, 0),
    value: Math.round(active.reduce((n, l) => n + (l.price || 0) * l.want.qty, 0) * 100) / 100,
    on_bricklink: all.filter((l) => l.bl_inventory_id).length,
    changes: all.filter((l) => l.change && l.change.op !== 'skip').length,
    attention: listListings({ filter: 'attention' }).length,
    alerts: priceAlerts().length,
    rising: all.filter((l) => l.active && l.price_mode === 'auto' && l.market?.used_recent).length,
    last_refresh: getSetting('store_last_refresh', null), last_pull: getSetting('store_last_pull', null), last_push: getSetting('store_last_push', null),
    only_on_bricklink: (getSetting('store_only_on_bricklink', []) || []).filter((x) => !x.duplicate).length,
    synced_once: !!getSetting('store_synced_once', false), calls_today: api.bricklinkCallsToday(), calls_left: api.bricklinkCallsLeft(), keys: hasKeys(),
    unlisted: db.get('SELECT COUNT(*) AS n FROM items i WHERE qty > 0 AND NOT EXISTS (SELECT 1 FROM listings l WHERE l.item_id = i.id)').n,
  };
}

/** Daily: refresh prices, then send changes (after you've done one sync yourself). */
export async function dailyRun(syncOrders) {
  const s = storeSettings();
  if (!s.auto_refresh || !hasKeys()) return null;
  const last = getSetting('store_last_refresh', null);
  if (last && Date.now() - Date.parse(last) < 20 * 3600 * 1000) return null;
  const r = await refreshPrices();
  if (!s.auto_sync && s.auto_push && getSetting('store_synced_once', false)) r.sync = await pushSync({ syncOrders });
  return r;
}
