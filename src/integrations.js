// Clients for the outside services. Each one reads its API key from settings.
//  - Brickognize: image recognition of parts, sets and minifigs (free, no key)
//  - Rebrickable: catalog data (parts, sets, part lists, colors, categories)
//  - BrickEconomy: set & minifig values, growth, retirement, forecasts
//  - BrickLink: price guide (OAuth 1.0a), catalog items
import crypto from 'node:crypto';
import { getSetting, setSetting } from './db.js';
import { inferCategory, colorById } from './catalog.js';

const UA = 'BrickVault/1.0 (desktop collection manager)';

export class ApiError extends Error {
  constructor(service, message, status) { super(`${service}: ${message}`); this.service = service; this.status = status; }
}

async function getJson(service, url, init = {}) {
  let res;
  try {
    res = await fetch(url, { ...init, headers: { 'User-Agent': UA, Accept: 'application/json', ...(init.headers || {}) } });
  } catch (e) {
    throw new ApiError(service, `could not reach the server (${e.cause?.code || e.message}). Check your internet connection.`);
  }
  const text = await res.text();
  let body; try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  if (!res.ok) {
    const msg = body?.detail || body?.message || body?.error || body?.meta?.description || text.slice(0, 200) || res.statusText;
    throw new ApiError(service, `${res.status} ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`, res.status);
  }
  return body;
}

export const withSetSuffix = (no) => (/-\d+$/.test(no) ? no : `${no}-1`);

// ---------- BrickLink image CDN (no key needed) ----------
export function bricklinkImage(kind, itemNo, colorId) {
  if (kind === 'set') return `https://img.bricklink.com/ItemImage/SN/0/${withSetSuffix(itemNo)}.png`;
  if (kind === 'minifig') return `https://img.bricklink.com/ItemImage/MN/0/${itemNo}.png`;
  return `https://img.bricklink.com/ItemImage/PN/${colorId ?? 0}/${itemNo}.png`;
}

// ---------- Brickognize ----------
const BRICKOGNIZE = 'https://api.brickognize.com';
export async function brickognize(buffer, mimetype = 'image/jpeg', mode = 'all') {
  const path = { all: '/predict/', parts: '/predict/parts/', sets: '/predict/sets/', minifigs: '/predict/figs/' }[mode] || '/predict/';
  const form = new FormData();
  form.append('query_image', new Blob([buffer], { type: mimetype }), `scan.${mimetype.split('/')[1] || 'jpg'}`);
  const body = await getJson('Brickognize', BRICKOGNIZE + path, { method: 'POST', body: form });
  const items = (body?.items || []).map((it) => {
    const kind = it.type === 'set' ? 'set' : it.type === 'fig' || it.type === 'minifig' ? 'minifig' : 'part';
    return {
      kind,
      item_no: it.id,
      name: it.name,
      image_url: it.img_url,
      category: it.category || (kind === 'part' ? inferCategory(it.name) : null),
      score: it.score,
      links: (it.external_sites || []).map((s) => ({ name: s.name, url: s.url })),
    };
  });
  return { listing_id: body?.listing_id, bounding_box: body?.bounding_box || null, items };
}

// ---------- Rebrickable ----------
const RB = 'https://rebrickable.com/api/v3/lego';
function rbKey() {
  const k = getSetting('rebrickable_key');
  if (!k) throw new ApiError('Rebrickable', 'no API key set. Add one in Settings (free at rebrickable.com/api).');
  return k;
}
const rb = (path) => getJson('Rebrickable', RB + path, { headers: { Authorization: `key ${rbKey()}` } });

let rbCategoryCache = null;
async function rbCategories() {
  if (!rbCategoryCache) {
    const r = await rb('/part_categories/?page_size=1000');
    rbCategoryCache = new Map(r.results.map((c) => [c.id, c.name]));
  }
  return rbCategoryCache;
}

function blColorFromRb(color) {
  const ext = color?.external_ids?.BrickLink;
  return {
    color_id: ext?.ext_ids?.[0] ?? null,
    color_name: ext?.ext_descrs?.[0]?.[0] || color?.name || null,
    hex: color?.rgb || null,
  };
}

export async function rebrickablePart(partNum) {
  const p = await rb(`/parts/${encodeURIComponent(partNum)}/`);
  const cats = await rbCategories().catch(() => new Map());
  return { kind: 'part', item_no: p.part_num, name: p.name, image_url: p.part_img_url, category: cats.get(p.part_cat_id) || inferCategory(p.name), year: p.year_from };
}

export async function rebrickableSet(setNum) {
  const s = await rb(`/sets/${encodeURIComponent(withSetSuffix(setNum))}/`);
  let theme = null;
  try { theme = (await rb(`/themes/${s.theme_id}/`)).name; } catch { /* optional */ }
  return { kind: 'set', item_no: s.set_num, name: s.name, year: s.year, theme, pieces: s.num_parts, image_url: s.set_img_url };
}

export async function rebrickableSetParts(setNum) {
  const out = [];
  let url = `/sets/${encodeURIComponent(withSetSuffix(setNum))}/parts/?page_size=1000&inc_color_details=1`;
  const cats = await rbCategories().catch(() => new Map());
  while (url) {
    const page = await rb(url);
    for (const r of page.results) {
      if (r.is_spare) continue;
      const c = blColorFromRb(r.color);
      out.push({
        kind: 'part', item_no: r.part.part_num, name: r.part.name, image_url: r.part.part_img_url,
        category: cats.get(r.part.part_cat_id) || inferCategory(r.part.name), qty: r.quantity, ...c,
      });
    }
    url = page.next ? page.next.replace(RB, '') : null;
  }
  return out;
}

export async function rebrickableSearch(query, kind = 'part') {
  const path = kind === 'set' ? '/sets/' : kind === 'minifig' ? '/minifigs/' : '/parts/';
  const r = await rb(`${path}?search=${encodeURIComponent(query)}&page_size=20`);
  return r.results.map((x) => ({
    kind,
    item_no: x.part_num || x.set_num,
    name: x.name,
    image_url: x.part_img_url || x.set_img_url,
    year: x.year,
  }));
}

// ---------- BrickEconomy ----------
const BE = 'https://www.brickeconomy.com/api/v1';
const pick = (o, ...names) => { for (const n of names) if (o?.[n] != null) return o[n]; return null; };

export async function brickeconomy(kind, itemNo) {
  const key = getSetting('brickeconomy_key');
  if (!key) throw new ApiError('BrickEconomy', 'no API key set. Add your BrickEconomy Premium API key in Settings.');
  const currency = getSetting('currency', 'USD');
  const path = kind === 'minifig' ? `/minifig/${encodeURIComponent(itemNo)}` : `/set/${encodeURIComponent(withSetSuffix(itemNo))}`;
  const body = await getJson('BrickEconomy', `${BE}${path}?currency=${currency}`, { headers: { 'x-apikey': key } });
  const d = body?.data || body;
  const history = pick(d, 'price_events_new', 'value_history', 'price_history') || [];
  return {
    kind,
    item_no: pick(d, 'set_number', 'minifig_number', 'number') || itemNo,
    name: pick(d, 'name'),
    theme: pick(d, 'theme'),
    subtheme: pick(d, 'subtheme'),
    year: pick(d, 'year'),
    pieces: pick(d, 'pieces_count', 'pieces'),
    minifigs: pick(d, 'minifigs_count'),
    retail: pick(d, `retail_price_${currency.slice(0, 2).toLowerCase()}`, 'retail_price_us', 'retail_price'),
    value_new: pick(d, 'current_value_new', 'value_new'),
    value_used: pick(d, 'current_value_used', 'value_used'),
    growth_12m: pick(d, 'rolling_growth_12months', 'growth_12_months'),
    growth_last_year: pick(d, 'rolling_growth_lastyear'),
    retired: pick(d, 'retired'),
    retired_date: pick(d, 'retired_date'),
    released_date: pick(d, 'released_date'),
    forecast_2y: pick(d, 'forecast_value_new_2_years'),
    forecast_5y: pick(d, 'forecast_value_new_5_years'),
    history: Array.isArray(history) ? history.map((h) => ({ date: pick(h, 'date'), value: pick(h, 'value', 'price') })).filter((h) => h.date) : [],
    image_url: bricklinkImage(kind, itemNo),
    currency,
  };
}

// ---------- BrickLink (OAuth 1.0a, HMAC-SHA1) ----------
const BL = process.env.BRICKLINK_API_BASE || 'https://api.bricklink.com/api/store/v1';

// BrickLink allows 5,000 API calls a day per store. Count them, and stop before the limit
// so a big price refresh never locks you out of syncing orders.
export function bricklinkCallsToday() {
  const c = getSetting('bricklink_calls', null);
  const today = new Date().toISOString().slice(0, 10);
  return c?.date === today ? c.n : 0;
}
export function bricklinkCallsLeft() {
  const budget = Number(getSetting('store', {})?.daily_budget) || 4500;
  return Math.max(0, budget - bricklinkCallsToday());
}
function countCall() {
  if (bricklinkCallsLeft() <= 0) throw new ApiError('BrickLink', 'today’s API call budget is used up. BrickLink allows 5,000 calls a day; the rest waits until tomorrow.', 429);
  setSetting('bricklink_calls', { date: new Date().toISOString().slice(0, 10), n: bricklinkCallsToday() + 1 });
}
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

function bricklinkAuthHeader(method, url, query) {
  const ck = getSetting('bricklink_consumer_key');
  const cs = getSetting('bricklink_consumer_secret');
  const tk = getSetting('bricklink_token');
  const ts = getSetting('bricklink_token_secret');
  if (!ck || !cs || !tk || !ts) throw new ApiError('BrickLink', 'API credentials missing. Add all four BrickLink keys in Settings.');
  const oauth = {
    oauth_consumer_key: ck, oauth_token: tk, oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: String(Math.floor(Date.now() / 1000)), oauth_nonce: crypto.randomBytes(12).toString('hex'), oauth_version: '1.0',
  };
  const all = { ...query, ...oauth };
  const paramStr = Object.keys(all).sort().map((k) => `${enc(k)}=${enc(String(all[k]))}`).join('&');
  const base = [method.toUpperCase(), enc(url), enc(paramStr)].join('&');
  const sig = crypto.createHmac('sha1', `${enc(cs)}&${enc(ts)}`).update(base).digest('base64');
  oauth.oauth_signature = sig;
  return 'OAuth realm="", ' + Object.entries(oauth).map(([k, v]) => `${k}="${enc(v)}"`).join(', ');
}

async function bl(path, query = {}) {
  countCall();
  const url = BL + path;
  const qs = new URLSearchParams(query).toString();
  const body = await getJson('BrickLink', qs ? `${url}?${qs}` : url, { headers: { Authorization: bricklinkAuthHeader('GET', url, query) } });
  if (body?.meta && body.meta.code !== 200) throw new ApiError('BrickLink', `${body.meta.message}: ${body.meta.description}`, body.meta.code);
  return body.data;
}

async function blSend(method, path, payload) {
  countCall();
  const url = BL + path;
  const init = { method, headers: { Authorization: bricklinkAuthHeader(method, url, {}) } };
  if (payload !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(payload); }
  const body = await getJson('BrickLink', url, init);
  if (body?.meta && body.meta.code !== 200) throw new ApiError('BrickLink', `${body.meta.message}: ${body.meta.description}`, body.meta.code);
  return body.data;
}

// ---------- BrickLink catalog and orders ----------
/** BrickLink's full color list: [{ id, name, hex, type }]. */
export async function bricklinkColors() {
  const d = await bl('/colors');
  return d.map((c) => ({ id: c.color_id, name: c.color_name, hex: String(c.color_code || 'CCCCCC').toUpperCase(), type: c.color_type }));
}
/** BrickLink's categories: { id: name }. */
export async function bricklinkCategories() {
  const d = await bl('/categories');
  return Object.fromEntries(d.map((c) => [String(c.category_id), c.category_name]));
}
/** The colors a part is made in, as BrickLink color ids. */
export async function bricklinkKnownColors(itemNo) {
  const d = await bl(`/items/PART/${encodeURIComponent(itemNo)}/colors`);
  return d.map((c) => c.color_id);
}
/** Orders: direction 'in' (you sold) or 'out' (you bought). */
export async function bricklinkOrders(direction = 'in') {
  return bl('/orders', { direction });
}
export async function bricklinkOrder(id) {
  const [order, batches] = await Promise.all([bl(`/orders/${id}`), bl(`/orders/${id}/items`)]);
  return { order, items: (batches || []).flat() };
}
export async function bricklinkSetOrderStatus(id, status) {
  return blSend('PUT', `/orders/${id}/status`, { field: 'status', value: status });
}
export async function bricklinkSetTracking(id, trackingNo, link, dateShipped) {
  return blSend('PUT', `/orders/${id}`, { shipping: { tracking_no: trackingNo || '', tracking_link: link || '', date_shipped: dateShipped || new Date().toISOString() } });
}

const blType = (kind) => ({ set: 'SET', minifig: 'MINIFIG', part: 'PART' }[kind] || 'PART');
const blNo = (kind, no) => (kind === 'set' ? withSetSuffix(no) : no);

export async function bricklinkItem(kind, itemNo) {
  const d = await bl(`/items/${blType(kind)}/${encodeURIComponent(blNo(kind, itemNo))}`);
  return { kind, item_no: itemNo, name: d.name, year: d.year_released, image_url: d.image_url ? 'https:' + d.image_url.replace(/^https?:/, '') : bricklinkImage(kind, itemNo), category_id: d.category_id };
}

export async function bricklinkPriceGuide(kind, itemNo, colorId) {
  const currency = getSetting('currency', 'USD');
  const one = async (cond) => {
    const q = { guide_type: 'sold', new_or_used: cond, currency_code: currency };
    if (kind === 'part' && colorId != null) q.color_id = String(colorId);
    const d = await bl(`/items/${blType(kind)}/${encodeURIComponent(blNo(kind, itemNo))}/price`, q);
    return { avg: Number(d.qty_avg_price || d.avg_price) || null, min: Number(d.min_price) || null, max: Number(d.max_price) || null, sold: d.total_quantity };
  };
  const [n, u] = await Promise.all([one('N').catch(() => null), one('U').catch(() => null)]);
  if (!n && !u) throw new ApiError('BrickLink', 'no price guide data for this item.');
  return { value_new: n?.avg ?? null, value_used: u?.avg ?? null, new: n, used: u, currency };
}

/**
 * One BrickLink price guide: guide 'sold' (the last 6 months of sales) or 'stock' (for sale now).
 * Returns BrickLink's numbers plus every sale or listing in price_detail.
 */
export async function bricklinkGuide(kind, itemNo, colorId, cond, guide = 'sold') {
  const q = { guide_type: guide, new_or_used: cond, currency_code: getSetting('currency', 'USD') };
  if (kind === 'part' && colorId != null && colorId >= 0) q.color_id = String(colorId);
  const d = await bl(`/items/${blType(kind)}/${encodeURIComponent(blNo(kind, itemNo))}/price`, q);
  const num = (v) => (v == null || v === '' ? null : Number(v));
  return {
    min: num(d.min_price), max: num(d.max_price), avg: num(d.avg_price), qty_avg: num(d.qty_avg_price),
    lots: Number(d.unit_quantity) || 0, units: Number(d.total_quantity) || 0, currency: d.currency_code,
    detail: (d.price_detail || []).map((x) => ({ qty: Number(x.quantity) || 0, price: num(x.unit_price), date: x.date_ordered || null })),
  };
}

// ---------- BrickLink store inventory ----------
export const bricklinkItemType = blType;
export const bricklinkItemNo = blNo;
/** A set's contents from BrickLink (parts and minifigs, without extras or alternates). */
export async function bricklinkSetParts(setNo) {
  const groups = await bl(`/items/SET/${encodeURIComponent(withSetSuffix(setNo))}/subsets?break_minifigs=false`);
  const kinds = { PART: 'part', MINIFIG: 'minifig' };
  const out = [];
  for (const g of groups || []) for (const e of g.entries || []) {
    const kind = kinds[e.item?.type];
    if (!kind || e.is_alternate || e.is_counterpart) continue;
    const color = e.color_id ? colorById(e.color_id) : null;
    out.push({ kind, item_no: e.item.no, name: e.item.name, qty: e.quantity, color_id: kind === 'part' ? (e.color_id ?? null) : null,
      color_name: kind === 'part' ? (color?.name ?? null) : null, image_url: bricklinkImage(kind, e.item.no, kind === 'part' ? e.color_id : null),
      category: kind === 'part' ? inferCategory(e.item.name) : null });
  }
  return out;
}

/** Set contents from whichever source is connected: BrickLink first, Rebrickable if that's what you have. */
export async function setParts(setNo) {
  if (['bricklink_consumer_key', 'bricklink_consumer_secret', 'bricklink_token', 'bricklink_token_secret'].every((k) => getSetting(k))) return bricklinkSetParts(setNo);
  if (getSetting('rebrickable_key')) return rebrickableSetParts(setNo);
  throw new Error('Connect BrickLink in Settings to see what is in a set.');
}

export async function bricklinkInventories() { return bl('/inventories'); }
export async function bricklinkCreateInventory(lot) { return blSend('POST', '/inventories', lot); }
export async function bricklinkUpdateInventory(id, changes) { return blSend('PUT', `/inventories/${id}`, changes); }
export async function bricklinkDeleteInventory(id) { return blSend('DELETE', `/inventories/${id}`); }

// ---------- Unified valuation ----------
export async function lookupValue(item) {
  const errors = [];
  if (item.kind === 'set' || item.kind === 'minifig') {
    if (getSetting('brickeconomy_key')) {
      try {
        const be = await brickeconomy(item.kind, item.item_no);
        return { value_new: be.value_new, value_used: be.value_used, source: 'BrickEconomy', detail: be };
      } catch (e) { errors.push(e.message); }
    }
  }
  if (getSetting('bricklink_consumer_key')) {
    try {
      const pg = await bricklinkPriceGuide(item.kind, item.item_no, item.color_id);
      return { value_new: pg.value_new, value_used: pg.value_used, source: 'BrickLink price guide', detail: pg };
    } catch (e) { errors.push(e.message); }
  }
  throw new ApiError('Pricing', errors.length ? errors.join(' | ') : 'add a BrickEconomy or BrickLink API key in Settings to get values.');
}

export function damageDiscount(severity) {
  const d = getSetting('damage_discounts', { minor: 0.15, moderate: 0.4, severe: 0.75 });
  return d[severity] ?? d.moderate ?? 0.4;
}

export function unitValue(item, lookup) {
  const base = item.condition === 'new' || item.sealed ? (lookup.value_new ?? lookup.value_used) : (lookup.value_used ?? lookup.value_new);
  if (base == null) return null;
  return item.damaged ? +(base * (1 - damageDiscount(item.damage_severity || 'moderate'))).toFixed(4) : +Number(base).toFixed(4);
}
