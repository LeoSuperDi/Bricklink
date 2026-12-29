// Orders: what you sell and what you buy, with the drawer to pick each piece from, shipping and
// tracking, printable address labels and packing slips, and sync with BrickLink store orders.
import PDFDocument from 'pdfkit';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, hydrate, getSetting, setSetting, logActivity } from './db.js';
import { unitPath, conditionLabel } from './organizer.js';
import { colorById } from './catalog.js';
import { cachedImage } from './images.js';
import * as api from './integrations.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const FONT_DIR = path.join(here, '..', 'assets', 'fonts');
const IN = 72;

export const SALE_STEPS = ['pending', 'paid', 'packed', 'shipped', 'delivered'];
export const PURCHASE_STEPS = ['ordered', 'shipped', 'received'];
export const STATUS_LABEL = { pending: 'New', paid: 'Paid', packed: 'Packed', shipped: 'Shipped', delivered: 'Delivered', ordered: 'Ordered', received: 'Received', cancelled: 'Cancelled' };

// ---------------------------------------------------------------- tracking
const CARRIERS = [
  ['UPS', /^1Z[0-9A-Z]{16}$/i, (n) => `https://www.ups.com/track?tracknum=${n}`],
  ['USPS', /^(9[1-5]\d{18,20}|\d{20,22}|[A-Z]{2}\d{9}US)$/i, (n) => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${n}`],
  ['FedEx', /^(\d{12}|\d{15})$/, (n) => `https://www.fedex.com/fedextrack/?trknbr=${n}`],
  ['DHL', /^(\d{10}|JJD\d{16,18})$/i, (n) => `https://www.dhl.com/global-en/home/tracking/tracking-express.html?tracking-id=${n}`],
  ['Royal Mail', /^[A-Z]{2}\d{9}GB$/i, (n) => `https://www.royalmail.com/track-your-item#/tracking-results/${n}`],
  ['Canada Post', /^(\d{16}|[A-Z]{2}\d{9}CA)$/i, (n) => `https://www.canadapost-postescanada.ca/track-reperez/en#/search?searchFor=${n}`],
  ['Correos de México', /^[A-Z]{2}\d{9}MX$/i, (n) => `https://www.correosdemexico.gob.mx/SSLServicios/SeguimientoEnvio/Seguimiento.aspx?guia=${n}`],
];
export const CARRIER_NAMES = [...CARRIERS.map((c) => c[0]), 'Other'];

/** Which carrier a tracking number belongs to, and the page that tracks it. */
export function tracking(no, carrier) {
  const n = String(no || '').replace(/\s+/g, '');
  if (!n) return null;
  const named = CARRIERS.find((c) => c[0] === carrier);
  const guess = named || CARRIERS.find((c) => c[1].test(n));
  return { carrier: guess?.[0] || carrier || 'Other', number: n, url: guess ? guess[2](encodeURIComponent(n)) : `https://t.17track.net/en#nums=${encodeURIComponent(n)}` };
}

// ---------------------------------------------------------------- reading and writing
const ORDER_FIELDS = ['direction', 'platform', 'order_no', 'external_id', 'status', 'name', 'address', 'email', 'ordered_at', 'shipped_at', 'delivered_at', 'carrier', 'tracking_no', 'shipping_cost', 'total', 'notes', 'fee_platform', 'fee_payment', 'payment_method'];
const LINE_FIELDS = ['item_id', 'kind', 'item_no', 'name', 'color_id', 'color_name', 'condition', 'qty', 'unit_price', 'image_url'];

function lineView(l) {
  const item = l.item_id ? hydrate(db.get('SELECT * FROM items WHERE id = ?', l.item_id)) : null;
  return {
    ...l, picked: !!l.picked,
    location: item?.storage_id ? unitPath(item.storage_id) : l.location || null,
    in_stock: item ? item.qty : null,
    image_url: l.image_url || item?.image_url || api.bricklinkImage(l.kind, l.item_no, l.color_id),
  };
}

export function getOrder(id) {
  const o = db.get('SELECT * FROM orders WHERE id = ?', id);
  if (!o) return null;
  const items = db.all('SELECT * FROM order_items WHERE order_id = ? ORDER BY id', id).map(lineView);
  const subtotal = items.reduce((a, l) => a + (Number(l.unit_price) || 0) * l.qty, 0);
  return {
    ...o, stock_done: !!o.stock_done, items, subtotal,
    pieces: items.reduce((a, l) => a + l.qty, 0),
    picked: items.filter((l) => l.picked).length,
    tracking: tracking(o.tracking_no, o.carrier),
    fees: orderFees({ ...o, subtotal }),
    steps: o.direction === 'purchase' ? PURCHASE_STEPS : SALE_STEPS,
  };
}

export function listOrders({ direction, status } = {}) {
  const where = []; const p = [];
  if (direction) { where.push('direction = ?'); p.push(direction); }
  if (status === 'open') where.push("status NOT IN ('delivered','received','cancelled')");
  else if (status) { where.push('status = ?'); p.push(status); }
  return db.all(`SELECT o.*, (SELECT COUNT(*) FROM order_items l WHERE l.order_id = o.id) lots,
      (SELECT COALESCE(SUM(qty),0) FROM order_items l WHERE l.order_id = o.id) pieces,
      (SELECT COALESCE(SUM(qty * COALESCE(unit_price,0)),0) FROM order_items l WHERE l.order_id = o.id) subtotal,
      (SELECT image_url FROM order_items l WHERE l.order_id = o.id ORDER BY id LIMIT 1) image_url,
      (SELECT kind || '|' || item_no || '|' || COALESCE(color_id,'') FROM order_items l WHERE l.order_id = o.id ORDER BY id LIMIT 1) first_item
    FROM orders o ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY COALESCE(ordered_at, created_at) DESC, id DESC LIMIT 500`, ...p).map((o) => {
    const [kind, no, color] = String(o.first_item || '').split('|');
    return { ...o, stock_done: !!o.stock_done, tracking: tracking(o.tracking_no, o.carrier), image_url: o.image_url || (no ? api.bricklinkImage(kind, no, color || null) : null) };
  });
}

function cleanLine(b) {
  const l = {};
  for (const f of LINE_FIELDS) if (b[f] !== undefined) l[f] = b[f] === '' ? null : b[f];
  if (l.item_id) {
    const it = db.get('SELECT * FROM items WHERE id = ?', l.item_id);
    if (!it) l.item_id = null; // a piece that's gone from the inventory: keep the line, without the link
    else for (const f of ['kind', 'item_no', 'name', 'color_id', 'color_name', 'condition', 'image_url']) if (l[f] == null) l[f] = it[f];
  }
  if (l.color_id != null && !l.color_name) l.color_name = colorById(l.color_id)?.name ?? null;
  l.qty = Math.max(1, parseInt(l.qty, 10) || 1);
  if (l.unit_price != null) l.unit_price = Number(l.unit_price) || 0;
  if (!l.item_no) throw Object.assign(new Error('Each order line needs a part, set or minifig number.'), { status: 400 });
  return l;
}

function insertLine(orderId, b) {
  const l = cleanLine(b);
  const cols = ['order_id', ...Object.keys(l)];
  return db.run(`INSERT INTO order_items(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`, orderId, ...Object.values(l)).lastInsertRowid;
}

export function createOrder(body) {
  const o = {};
  for (const f of ORDER_FIELDS) if (body[f] !== undefined) o[f] = body[f] === '' ? null : body[f];
  o.direction = o.direction === 'purchase' ? 'purchase' : 'sale';
  o.status ||= o.direction === 'purchase' ? 'ordered' : 'pending';
  o.ordered_at ||= new Date().toISOString().slice(0, 10);
  const id = db.transaction(() => {
    const cols = Object.keys(o);
    const oid = db.run(`INSERT INTO orders(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`, ...Object.values(o)).lastInsertRowid;
    for (const l of body.items || []) insertLine(oid, l);
    return oid;
  });
  logActivity('order', `${o.direction === 'sale' ? 'Sale' : 'Purchase'} ${o.order_no || '#' + id} added`);
  return getOrder(id);
}

export function updateOrder(id, body) {
  const sets = []; const p = [];
  for (const f of ORDER_FIELDS) if (body[f] !== undefined && f !== 'status' && f !== 'direction') { sets.push(`${f} = ?`); p.push(body[f] === '' ? null : body[f]); }
  if (body.tracking_no && !body.carrier) {
    const t = tracking(body.tracking_no);
    if (t && t.carrier !== 'Other') { sets.push('carrier = ?'); p.push(t.carrier); }
  }
  if (sets.length) db.run(`UPDATE orders SET ${sets.join(', ')}, updated_at = datetime('now') WHERE id = ?`, ...p, id);
  return getOrder(id);
}

export function addLine(orderId, body) { insertLine(orderId, body); return getOrder(orderId); }
export function updateLine(orderId, lineId, body) {
  if (body.picked !== undefined) db.run('UPDATE order_items SET picked = ? WHERE id = ? AND order_id = ?', body.picked ? 1 : 0, lineId, orderId);
  for (const f of ['qty', 'unit_price']) if (body[f] !== undefined) db.run(`UPDATE order_items SET ${f} = ? WHERE id = ? AND order_id = ?`, f === 'qty' ? Math.max(1, parseInt(body[f], 10) || 1) : Number(body[f]) || 0, lineId, orderId);
  return getOrder(orderId);
}
export function removeLine(orderId, lineId) { db.run('DELETE FROM order_items WHERE id = ? AND order_id = ?', lineId, orderId); return getOrder(orderId); }
export function deleteOrder(id) { db.run('DELETE FROM orders WHERE id = ?', id); }

// A shipped sale: take its pieces out of the inventory, once.
function takeOutOfStock(o) {
  for (const l of o.items) {
    if (!l.item_id) continue;
    const it = db.get('SELECT qty FROM items WHERE id = ?', l.item_id);
    if (!it) continue;
    if (it.qty <= l.qty) db.run('DELETE FROM items WHERE id = ?', l.item_id);
    else db.run("UPDATE items SET qty = qty - ?, updated_at = datetime('now') WHERE id = ?", l.qty, l.item_id);
    db.run('UPDATE order_items SET location = ? WHERE id = ?', l.location, l.id);
  }
  db.run('UPDATE orders SET stock_done = 1 WHERE id = ?', o.id);
}

/**
 * Move an order to a status. A sale takes its pieces out of your inventory when it ships;
 * a purchase puts its pieces into your inventory (and drawers) when it's received.
 * `receive(line)` adds one line to the inventory and returns where it went.
 */
export function setStatus(id, status, { receive } = {}) {
  const o = getOrder(id);
  if (!o) throw Object.assign(new Error('No such order.'), { status: 404 });
  const valid = [...o.steps, 'cancelled'];
  if (!valid.includes(status)) throw Object.assign(new Error(`Unknown status ${status}.`), { status: 400 });
  const out = { putaway: [] };
  db.transaction(() => {
    const stamp = new Date().toISOString().slice(0, 10);
    if (o.direction === 'sale' && ['shipped', 'delivered'].includes(status) && !o.stock_done) takeOutOfStock(o);
    if (o.direction === 'sale' && status === 'cancelled' && o.stock_done && receive) {
      // Put the pieces back.
      for (const l of o.items) receive?.({ ...l, item_id: undefined });
      db.run('UPDATE orders SET stock_done = 0 WHERE id = ?', id);
    }
    if (o.direction === 'purchase' && status === 'received' && !o.stock_done) {
      for (const l of o.items) {
        const r = receive?.(l);
        if (r) out.putaway.push({ line_id: l.id, name: l.name || l.item_no, item_no: l.item_no, color_name: l.color_name, qty: l.qty, image_url: l.image_url, location: r.location, reason: r.reason });
      }
      db.run('UPDATE orders SET stock_done = 1 WHERE id = ?', id);
    }
    const dates = { shipped: 'shipped_at', delivered: 'delivered_at', received: 'delivered_at' };
    db.run(`UPDATE orders SET status = ?, ${dates[status] ? `${dates[status]} = COALESCE(${dates[status]}, '${stamp}'),` : ''} updated_at = datetime('now') WHERE id = ?`, status, id);
  });
  logActivity('order', `${o.direction === 'sale' ? 'Sale' : 'Purchase'} ${o.order_no || '#' + id}: ${STATUS_LABEL[status]}`);
  return { order: getOrder(id), ...out };
}

// ---------------------------------------------------------------- BrickLink
const BL_STATUS = { PENDING: 'pending', UPDATED: 'pending', PROCESSING: 'pending', READY: 'pending', PAID: 'paid', PACKED: 'packed', SHIPPED: 'shipped', RECEIVED: 'delivered', COMPLETED: 'delivered', CANCELLED: 'cancelled', PURGED: 'cancelled' };
const BL_KIND = { PART: 'part', MINIFIG: 'minifig', SET: 'set' };
const OUR_TO_BL = { paid: 'PAID', packed: 'PACKED', shipped: 'SHIPPED', delivered: 'COMPLETED' };

/** Bring in BrickLink store orders (sales) and purchases. New orders are added, known ones updated. */
let syncing = null;
export function syncBrickLink() {
  // One at a time, so the daily run and a sync you started never add the same order twice.
  if (syncing) return syncing;
  syncing = syncOrders().finally(() => { syncing = null; });
  return syncing;
}
async function syncOrders() {
  const counts = { added: 0, updated: 0 };
  const startedAt = new Date().toISOString();
  // Anything ordered after this is a sale BrickVault hasn't counted yet, even if it already shipped.
  const since = Date.parse(getSetting('orders_last_sync', null) || getSetting('store_last_push', null) || '');
  for (const [dir, direction] of [['in', 'sale'], ['out', 'purchase']]) {
    const list = await api.bricklinkOrders(dir);
    for (const s of list || []) {
      const ext = String(s.order_id);
      const known = db.get("SELECT id, status, stock_done, payment_method FROM orders WHERE platform = 'BrickLink' AND external_id = ?", ext);
      let status = BL_STATUS[s.status] || 'pending';
      if (direction === 'purchase') status = status === 'shipped' ? 'shipped' : status === 'delivered' ? 'received' : status === 'cancelled' ? 'cancelled' : 'ordered';
      if (known) {
        if (s.payment?.method && !known.payment_method) db.run('UPDATE orders SET payment_method = ? WHERE id = ?', s.payment.method, known.id);
        // Keep later progress made in BrickVault (for example after you pressed Shipped).
        // An order you cancelled here stays cancelled.
        const steps = direction === 'purchase' ? PURCHASE_STEPS : SALE_STEPS;
        if (known.status !== 'cancelled' && (steps.indexOf(status) > steps.indexOf(known.status) || status === 'cancelled')) {
          db.transaction(() => {
            // Shipped on BrickLink: its pieces leave the inventory, as when you press Shipped here.
            if (direction === 'sale' && ['shipped', 'delivered'].includes(status) && !known.stock_done) takeOutOfStock(getOrder(known.id));
            const col = { shipped: 'shipped_at', delivered: 'delivered_at', received: 'delivered_at' }[status];
            const today = new Date().toISOString().slice(0, 10);
            db.run(`UPDATE orders SET status = ?, ${col ? `${col} = COALESCE(${col}, '${today}'),` : ''} updated_at = datetime('now') WHERE id = ?`, status, known.id);
          });
        }
        counts.updated++;
        continue;
      }
      const { order, items } = await api.bricklinkOrder(ext);
      const addr = order.shipping?.address || {};
      const shipped = direction === 'sale' && ['shipped', 'delivered'].includes(status);
      const alreadyShipped = shipped && !(Date.parse(s.date_ordered || '') > since);
      const lines = items.map((it) => {
        const kind = BL_KIND[it.item?.type] || 'part';
        const condition = it.new_or_used === 'N' ? 'new' : 'used';
        const color = it.color_id ?? null;
        // Already shipped before BrickVault saw it: BrickLink's lots are already down by these pieces,
        // so the lines aren't linked to your inventory (nothing held back, nothing taken out twice).
        const own = direction === 'sale' && !alreadyShipped ? db.get(`SELECT id FROM items WHERE kind = ? AND lower(item_no) = lower(?) AND COALESCE(color_id,-1) = COALESCE(?,-1)
          AND (condition = ? OR (? = 'used' AND condition <> 'new')) AND damaged = 0 ORDER BY qty DESC LIMIT 1`, kind, it.item?.no, color, condition, condition) : null;
        return { item_id: own?.id ?? null, kind, item_no: it.item?.no, name: it.item?.name, color_id: color, color_name: it.color_name || colorById(color)?.name || null, condition, qty: it.quantity, unit_price: Number(it.unit_price_final ?? it.unit_price) || 0 };
      });
      // Another sync may have added it while this one waited for BrickLink.
      if (db.get("SELECT 1 FROM orders WHERE platform = 'BrickLink' AND external_id = ?", ext)) continue;
      const made = createOrder({
        direction, platform: 'BrickLink', order_no: ext, external_id: ext, status,
        name: direction === 'sale' ? (addr.name?.full || s.buyer_name) : s.seller_name,
        address: direction === 'sale' ? [addr.name?.full, addr.full].filter(Boolean).join('\n') : null,
        email: order.buyer_email || null,
        ordered_at: String(s.date_ordered || '').slice(0, 10) || null,
        tracking_no: order.shipping?.tracking_no || null,
        payment_method: order.payment?.method || null,
        shipping_cost: Number(order.cost?.shipping) || null, total: Number(order.cost?.grand_total) || null,
        items: lines,
      });
      if (shipped && !alreadyShipped) db.transaction(() => takeOutOfStock(getOrder(made.id)));
      if (alreadyShipped) db.run('UPDATE orders SET stock_done = 1 WHERE id = ?', made.id);
      counts.added++;
    }
  }
  setSetting('orders_last_sync', startedAt);
  return counts;
}

/** Tell BrickLink about a status change and tracking number on one of its orders. */
export async function pushToBrickLink(id) {
  const o = getOrder(id);
  if (!o || o.platform !== 'BrickLink' || !o.external_id || o.direction !== 'sale') return null;
  if (o.tracking_no) await api.bricklinkSetTracking(o.external_id, o.tracking_no, o.tracking?.url, o.shipped_at);
  if (OUR_TO_BL[o.status]) await api.bricklinkSetOrderStatus(o.external_id, OUR_TO_BL[o.status]);
  return true;
}

// ---------------------------------------------------------------- printing
function fonts(doc) {
  doc.registerFont('Heavy', path.join(FONT_DIR, 'archivo-latin-800-normal.woff'));
  doc.registerFont('Text', path.join(FONT_DIR, 'archivo-latin-500-normal.woff'));
}

// Code 128 (set B) barcode for the tracking number, so it can be scanned at a counter.
const C128 = ['212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213', '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132', '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211', '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313', '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331', '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111', '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214', '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111', '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141', '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141', '114131', '311141', '411131', '211412', '211214', '211232', '2331112'];
export function code128(text) {
  const codes = [104, ...[...String(text)].map((ch) => ch.charCodeAt(0) - 32).filter((c) => c >= 0 && c < 95)];
  const check = codes.reduce((a, c, i) => a + (i === 0 ? c : c * i), 0) % 103;
  return [...codes, check, 106].map((c) => C128[c]).join('');
}
function drawBarcode(doc, text, x, y, w, h) {
  const pattern = code128(text);
  const modules = [...pattern].reduce((a, d) => a + Number(d), 0) + 20;
  const m = w / modules;
  let cx = x + 10 * m;
  [...pattern].forEach((d, i) => { const bw = Number(d) * m; if (i % 2 === 0) doc.rect(cx, y, bw, h).fill('#000'); cx += bw; });
}

export const LABEL_SIZES = {
  '4x6': { name: '4 × 6 in shipping label (thermal printers)', page: [4 * IN, 6 * IN] },
  letter: { name: 'Letter paper, label in the top half', page: [8.5 * IN, 11 * IN] },
  a4: { name: 'A4 paper, label in the top half', page: [595.28, 841.89] },
  avery5163: { name: 'Avery 5163, 2 × 4 in, first label on the sheet', page: [8.5 * IN, 11 * IN] },
};

/** Address label: who it's from, who it's to, the order number and the tracking number. */
export function addressLabelPdf(out, id, size = getSetting('label_size', '4x6')) {
  const o = getOrder(id);
  if (!o) throw Object.assign(new Error('No such order.'), { status: 404 });
  const spec = LABEL_SIZES[size] || LABEL_SIZES['4x6'];
  const doc = new PDFDocument({ size: spec.page, margin: 0, info: { Title: `Label ${o.order_no || o.id}`, Creator: 'BrickVault' } });
  fonts(doc); doc.pipe(out);
  // The label box on the page.
  const box = size === '4x6' ? { x: 0.25 * IN, y: 0.25 * IN, w: 3.5 * IN, h: 5.5 * IN }
    : size === 'avery5163' ? { x: 0.16 * IN + 0.12 * IN, y: 0.5 * IN + 0.1 * IN, w: 4 * IN - 0.24 * IN, h: 2 * IN - 0.2 * IN }
      : { x: 0.75 * IN, y: 0.75 * IN, w: spec.page[0] - 1.5 * IN, h: spec.page[1] / 2 - 1.25 * IN };
  if (size === 'letter' || size === 'a4') {
    doc.save().lineWidth(0.5).dash(4, { space: 4 }).strokeColor('#A0A5A9').rect(box.x - 12, box.y - 12, box.w + 24, box.h + 24).stroke().restore();
  }
  const small = box.h < 3 * IN;
  const pad = small ? 6 : 12;
  let y = box.y + pad;
  const x = box.x + pad;
  const w = box.w - pad * 2;
  const sender = [getSetting('sender_name'), getSetting('sender_address')].filter(Boolean).join('\n');
  doc.fillColor('#6C6E68').font('Text').fontSize(small ? 6 : 8).text('FROM', x, y);
  y += small ? 8 : 11;
  doc.fillColor('#1B2A3A').font('Text').fontSize(small ? 7 : 10).text(sender || 'Add your return address in Settings', x, y, { width: w * (small ? 0.5 : 1) });
  y = small ? box.y + pad : doc.y + 14;
  const toX = small ? x + w * 0.52 : x;
  const toW = small ? w * 0.48 : w;
  if (!small) { doc.save().moveTo(x, y - 7).lineTo(x + w, y - 7).lineWidth(1.5).strokeColor('#1B2A3A').stroke().restore(); }
  doc.fillColor('#6C6E68').font('Text').fontSize(small ? 6 : 8).text('TO', toX, y);
  y += small ? 8 : 11;
  const to = shipTo(o);
  doc.fillColor('#1B2A3A').font('Heavy').fontSize(small ? 10 : 16).text(to || '(no address yet)', toX, y, { width: toW, lineGap: small ? 0 : 2 });
  // Bottom: order number and tracking barcode.
  const bottom = box.y + box.h - pad;
  if (o.tracking_no && !small) {
    drawBarcode(doc, o.tracking.number, x, bottom - 92, w, 60);
    doc.font('Text').fontSize(9).fillColor('#1B2A3A').text(`${o.tracking.carrier} ${o.tracking.number}`, x, bottom - 26, { width: w, align: 'center' });
  }
  doc.font('Text').fontSize(small ? 6 : 8).fillColor('#6C6E68').text(`Order ${o.platform ? o.platform + ' ' : ''}${o.order_no || '#' + o.id}  ·  ${o.pieces} pieces`, x, bottom - (small ? 7 : 10), { width: w, lineBreak: false });
  doc.end();
}

// The buyer's name on top of their address, unless the address already starts with it.
function shipTo(o) {
  const name = (o.name || '').trim(); const addr = (o.address || '').trim();
  if (!addr) return name;
  return name && !addr.toLowerCase().startsWith(name.toLowerCase()) ? `${name}\n${addr}` : addr;
}

/** Packing slip / pick list: every line with its picture, condition, price and the drawer it comes from. */
export async function packingSlipPdf(out, id) {
  const o = getOrder(id);
  if (!o) throw Object.assign(new Error('No such order.'), { status: 404 });
  const pics = await Promise.all(o.items.map((l) => cachedImage(l.image_url).catch(() => null)));
  const doc = new PDFDocument({ size: 'LETTER', margin: 0.6 * IN, info: { Title: `Packing slip ${o.order_no || o.id}`, Creator: 'BrickVault' } });
  fonts(doc); doc.pipe(out);
  const L = 0.6 * IN; const W = 8.5 * IN - 1.2 * IN;
  doc.font('Heavy').fontSize(24).fillColor('#1B2A3A').text(o.direction === 'sale' ? 'Packing slip' : 'Purchase', L, L);
  doc.font('Text').fontSize(10).fillColor('#6C6E68')
    .text(`${o.platform ? o.platform + ' order ' : 'Order '}${o.order_no || '#' + o.id}${o.ordered_at ? `, ordered ${o.ordered_at}` : ''}`, L, doc.y + 2);
  const top = doc.y + 14;
  const sender = [getSetting('sender_name'), getSetting('sender_address')].filter(Boolean).join('\n');
  doc.font('Text').fontSize(8).fillColor('#6C6E68').text('FROM', L, top).text(o.direction === 'sale' ? 'TO' : 'SELLER', L + W / 2, top);
  doc.font('Text').fontSize(10).fillColor('#1B2A3A').text(o.direction === 'sale' ? (sender || '') : (o.name || ''), L, top + 11, { width: W / 2 - 10 });
  const leftEnd = doc.y;
  doc.text(o.direction === 'sale' ? shipTo(o) : (sender || ''), L + W / 2, top + 11, { width: W / 2 });
  let y = Math.max(leftEnd, doc.y) + 18;
  const cols = [['', 40], ['Qty', 34], ['Piece', 210], ['Color', 92], ['Cond.', 52], ['Pick from', 0]];
  cols[5][1] = W - cols.slice(0, 5).reduce((a, c) => a + c[1], 0);
  const header = () => {
    let x = L;
    doc.font('Heavy').fontSize(8.5).fillColor('#1B2A3A');
    for (const [t, cw] of cols) { doc.text(t, x, y, { width: cw - 6 }); x += cw; }
    y += 14; doc.moveTo(L, y).lineTo(L + W, y).lineWidth(1.5).strokeColor('#1B2A3A').stroke(); y += 6;
  };
  header();
  o.items.forEach((l, i) => {
    const rowH = 38;
    if (y + rowH > 11 * IN - 0.9 * IN) { doc.addPage(); y = L; header(); }
    let x = L;
    if (pics[i]?.file && /png|jpe?g/.test(pics[i].type)) {
      try { doc.image(pics[i].file, x, y, { fit: [32, 32], align: 'center', valign: 'center' }); } catch { /* skip unreadable images */ }
    }
    x += cols[0][1];
    doc.font('Heavy').fontSize(11).fillColor('#1B2A3A').text(`${l.qty}`, x, y + 2, { width: cols[1][1] - 6 }); x += cols[1][1];
    doc.font('Text').fontSize(9.5).text(l.name || l.item_no, x, y + 1, { width: cols[2][1] - 8, height: 24, ellipsis: true });
    doc.fontSize(8).fillColor('#6C6E68').text(`${l.kind === 'part' ? '' : l.kind + ' '}${l.item_no}`, x, y + 25, { width: cols[2][1] - 8, lineBreak: false }); x += cols[2][1];
    doc.fontSize(9).fillColor('#1B2A3A').text(l.color_name || '', x, y + 2, { width: cols[3][1] - 6 }); x += cols[3][1];
    doc.text(conditionLabel(l.condition), x, y + 2, { width: cols[4][1] - 6 }); x += cols[4][1];
    if (o.direction === 'sale') doc.text(l.location || 'Not in inventory', x, y + 2, { width: cols[5][1] - 18 });
    if (o.direction === 'sale') doc.save().lineWidth(1).strokeColor('#A0A5A9').rect(L + W - 12, y + 2, 10, 10).stroke().restore();
    y += rowH;
    doc.moveTo(L, y - 4).lineTo(L + W, y - 4).lineWidth(0.5).strokeColor('#D9E6F2').stroke();
  });
  y += 6;
  const money = (n) => (n == null ? '' : Number(n).toFixed(2));
  const cur = getSetting('currency', 'USD');
  doc.font('Text').fontSize(10).fillColor('#1B2A3A')
    .text(`${o.pieces} pieces in ${o.items.length} lots`, L, y)
    .text(o.subtotal ? `Items ${money(o.subtotal)} ${cur}${o.shipping_cost ? `   Shipping ${money(o.shipping_cost)}` : ''}${o.total ? `   Total ${money(o.total)}` : ''}` : '', L, y, { width: W, align: 'right' });
  if (o.notes) doc.moveDown().fillColor('#6C6E68').text(o.notes, L, doc.y + 6, { width: W });
  doc.font('Text').fontSize(9).fillColor('#6C6E68').text('Thank you for your order!', L, 11 * IN - 0.8 * IN, { width: W, align: 'center' });
  doc.end();
}


/** Sales per day for the seller dashboard (sale orders, not cancelled), oldest first. */
export function salesByDay(days = 30) {
  const rows = db.all(`SELECT date(COALESCE(o.ordered_at, o.created_at)) d, COUNT(*) orders,
      SUM(COALESCE(o.total, (SELECT SUM(qty * COALESCE(unit_price,0)) FROM order_items l WHERE l.order_id = o.id), 0)) sales,
      SUM((SELECT COALESCE(SUM(qty),0) FROM order_items l WHERE l.order_id = o.id)) items
    FROM orders o WHERE o.direction = 'sale' AND o.status != 'cancelled'
      AND date(COALESCE(o.ordered_at, o.created_at)) >= date('now', ?)
    GROUP BY d`, `-${days - 1} days`);
  const by = Object.fromEntries(rows.map((r) => [r.d, r]));
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * 864e5).toISOString().slice(0, 10);
    const r = by[d];
    out.push({ date: d, sales: Math.round((r?.sales || 0) * 100) / 100, orders: r?.orders || 0, items: r?.items || 0 });
  }
  const open = db.get("SELECT COUNT(*) n FROM orders WHERE direction = 'sale' AND status IN ('pending','paid','packed')").n;
  return { days: out, to_ship: open };
}

// ---------------------------------------------------------------- fees
const cents = (n) => Math.round(n * 100) / 100;
export const feeRates = () => ({ payment_pct: 3.49, payment_fixed: 0.49, ...(getSetting('fee_rates', null) || {}) });
export function saveFeeRates(b) {
  const next = feeRates();
  for (const k of Object.keys(next)) if (b[k] !== undefined && b[k] !== '' && Number(b[k]) >= 0) next[k] = Number(b[k]);
  setSetting('fee_rates', next);
  return next;
}

/** BrickLink's fee on one order's pieces: 3% up to $500, 2% of the next $500, 1% after that (bricklink.com/help.asp?helpID=38). */
export const bricklinkFee = (n) => cents(Math.min(n, 500) * 0.03 + Math.min(Math.max(n - 500, 0), 500) * 0.02 + Math.max(n - 1000, 0) * 0.01);

/** What one sale cost in fees. What you typed in wins; otherwise it's an estimate. Null for purchases and orders not paid yet. */
export function orderFees(o, rates = feeRates()) {
  if (o.direction !== 'sale' || ['pending', 'cancelled'].includes(o.status)) return null;
  const total = Number(o.total) || o.subtotal || 0;
  const byHand = /cash|che(ck|que)|money order|bank|iban|wire/i.test(o.payment_method || '');
  const online = o.payment_method ? !byHand : o.platform === 'BrickLink';
  const platform = o.fee_platform ?? (o.platform === 'BrickLink' ? bricklinkFee(o.subtotal || 0) : 0);
  const payment = o.fee_payment ?? (online && total ? cents(total * rates.payment_pct / 100 + rates.payment_fixed) : 0);
  return {
    platform, payment, total: cents(platform + payment), kept: cents(total - platform - payment),
    platform_estimated: o.fee_platform == null && platform > 0, payment_estimated: o.fee_payment == null && payment > 0,
  };
}

/** A year of fees by month. A month's real bill replaces the estimates it covers, so nothing counts twice. */
export function feeReport(year) {
  const rates = feeRates();
  const day = 'COALESCE(o.ordered_at, o.created_at)';
  const years = db.all(`SELECT DISTINCT y FROM (SELECT substr(${day}, 1, 4) y FROM orders o WHERE o.direction = 'sale' UNION SELECT substr(date, 1, 4) FROM fees) WHERE y IS NOT NULL ORDER BY y DESC`).map((r) => Number(r.y));
  const now = new Date().getFullYear();
  if (!years.includes(now)) years.unshift(now);
  const y = /^\d{4}$/.test(String(year)) ? Number(year) : now;
  const months = Array.from({ length: 12 }, (_, i) => ({ month: `${y}-${String(i + 1).padStart(2, '0')}`, orders: 0, sales: 0, bricklink: 0, payment: 0, other: 0, bricklink_estimated: false, payment_estimated: false }));
  const at = (d) => months[Number(String(d).slice(5, 7)) - 1];
  const rows = db.all(`SELECT o.*, ${day} day, (SELECT COALESCE(SUM(qty * COALESCE(unit_price,0)),0) FROM order_items l WHERE l.order_id = o.id) subtotal
    FROM orders o WHERE o.direction = 'sale' AND substr(${day}, 1, 4) = ?`, String(y));
  for (const o of rows) {
    const f = orderFees(o, rates); const m = at(o.day);
    if (!f || !m) continue;
    m.orders += 1; m.sales += Number(o.total) || o.subtotal || 0; m.payment += f.payment;
    m[o.platform === 'BrickLink' ? 'bricklink' : 'other'] += f.platform;
    if (o.platform === 'BrickLink' && f.platform_estimated) m.bricklink_estimated = true;
    if (f.payment_estimated) m.payment_estimated = true;
  }
  const entries = db.all('SELECT * FROM fees WHERE substr(date, 1, 4) = ? ORDER BY date DESC, id DESC', String(y));
  for (const kind of ['bricklink', 'payment']) {
    for (const m of months) {
      const bills = entries.filter((e) => e.kind === kind && e.date.startsWith(m.month));
      if (bills.length) { m[kind] = bills.reduce((a, e) => a + e.amount, 0); m[`${kind}_estimated`] = false; }
    }
  }
  for (const e of entries) if (e.kind === 'other' && at(e.date)) at(e.date).other += e.amount;
  for (const m of months) { for (const k of ['sales', 'bricklink', 'payment', 'other']) m[k] = cents(m[k]); m.total = cents(m.bricklink + m.payment + m.other); }
  const sum = (k) => cents(months.reduce((a, m) => a + m[k], 0));
  const totals = Object.fromEntries(['orders', 'sales', 'bricklink', 'payment', 'other', 'total'].map((k) => [k, sum(k)]));
  return { year: y, years, rates, totals: { ...totals, kept: cents(totals.sales - totals.total), estimated: months.some((m) => m.bricklink_estimated || m.payment_estimated) }, months, entries };
}

export function addFee(b) {
  const amount = Number(b.amount);
  if (!(amount > 0)) throw Object.assign(new Error('Type how much the fee was.'), { status: 400 });
  const date = /^\d{4}-(0[1-9]|1[0-2])(-\d{2})?$/.test(b.date || '') ? (b.date.length === 7 ? `${b.date}-01` : b.date) : new Date().toISOString().slice(0, 10);
  const kind = ['bricklink', 'payment'].includes(b.kind) ? b.kind : 'other';
  return { id: db.run('INSERT INTO fees(date, kind, label, amount) VALUES(?,?,?,?)', date, kind, String(b.label || '').trim().slice(0, 100) || null, cents(amount)).lastInsertRowid };
}
export const deleteFee = (id) => db.run('DELETE FROM fees WHERE id = ?', id);
