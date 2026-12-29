// The BrickLink store: pricing, in-app discounts, price jumps and sync, against a fake BrickLink API.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brickvault-store-'));
let base; let close; let bl; let dbm;

// ---------------------------------------------------------------- fake BrickLink
const lots = new Map();
let nextLot = 500;
const known = { 3001: [5, 11, 1], 3023: [11, 86] };
const market = {}; // "TYPE/no/color/cond/guide" -> { prices: [[qty, price]...] }
const puts = [];
const blOrders = [];
let ordersDown = false;
const colorCount = {};
let dropNextCreate = false;
let rejectNumericQty = false;
const blItems = {}; const asked = []; // BrickLink's own items, and the numbers the app asked about
let lists = {}; let cdn; // Rebrickable's daily files
const setMarket = (type, no, color, cond, guide, prices) => { market[[type, no, color, cond, guide].join('/')] = prices; };

function guide(type, no, color, cond, kind) {
  const p = market[[type, no, color ?? -1, cond, kind].join('/')] || [];
  const prices = p.map(([, x]) => x);
  const units = p.reduce((n, [q]) => n + q, 0);
  return {
    item: { no, type }, new_or_used: cond, currency_code: 'USD',
    min_price: prices.length ? String(Math.min(...prices)) : '0.0000', max_price: prices.length ? String(Math.max(...prices)) : '0.0000',
    avg_price: prices.length ? String(prices.reduce((a, b) => a + b, 0) / prices.length) : '0.0000',
    qty_avg_price: units ? String(p.reduce((n, [q, x]) => n + q * x, 0) / units) : '0.0000',
    unit_quantity: p.length, total_quantity: units,
    price_detail: p.map(([q, x, daysAgo = 60]) => (kind === 'sold' ? { quantity: q, unit_price: String(x), date_ordered: new Date(Date.now() - daysAgo * 86400000).toISOString() } : { quantity: q, unit_price: String(x), shipping_available: true })),
  };
}

before(async () => {
  bl = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      const p = u.pathname.replace(/^\/api\/store\/v1/, '');
      const ok = (data) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ meta: { code: 200, message: 'OK', description: 'OK' }, data })); };
      const bad = (code, message) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ meta: { code, message, description: message } })); };
      if (!/^OAuth /.test(req.headers.authorization || '')) return bad(401, 'BAD_OAUTH_REQUEST');
      let m;
      if ((m = /^\/items\/PART\/([^/]+)\/colors$/.exec(p))) return ok((known[m[1]] || []).map((id) => ({ color_id: id, quantity: colorCount[id] || 1 })));
      if ((m = /^\/items\/([A-Z]+)\/([^/]+)\/price$/.exec(p))) {
        const color = u.searchParams.get('color_id');
        return ok(guide(m[1], decodeURIComponent(m[2]), color == null ? -1 : Number(color), u.searchParams.get('new_or_used'), u.searchParams.get('guide_type')));
      }
      if (p === '/colors') return ok([{ color_id: 11, color_name: 'Black', color_code: '212121', color_type: 'Solid' }]);
      if (p === '/categories') return ok([{ category_id: 65, category_name: 'Star Wars Episode 1' }, { category_id: 5, category_name: 'Brick' }]);
      if ((m = /^\/items\/([A-Z]+)\/([^/]+)$/.exec(p))) { asked.push(m[2]); return blItems[m[2]] ? ok({ no: m[2], ...blItems[m[2]] }) : bad(404, 'RESOURCE_NOT_FOUND'); }
      if (p === '/orders') return ordersDown ? bad(500, 'INTERNAL_SERVER_ERROR') : ok(u.searchParams.get('direction') === 'in' ? blOrders : []);
      if ((m = /^\/orders\/(\d+)$/.exec(p))) return ok(blOrders.find((o) => o.order_id === Number(m[1])));
      if ((m = /^\/orders\/(\d+)\/items$/.exec(p))) return ok([blOrders.find((o) => o.order_id === Number(m[1])).lines]);
      if (p === '/inventories' && req.method === 'GET') return ok([...lots.values()]);
      if (p === '/inventories' && req.method === 'POST') {
        const lot = { ...JSON.parse(body), inventory_id: nextLot++ };
        lots.set(lot.inventory_id, lot);
        if (dropNextCreate) { dropNextCreate = false; return req.socket.destroy(); }
        return ok(lot);
      }
      if ((m = /^\/inventories\/(\d+)$/.exec(p))) {
        const lot = lots.get(Number(m[1]));
        if (!lot) return bad(404, 'RESOURCE_NOT_FOUND');
        if (req.method === 'DELETE') { lots.delete(lot.inventory_id); return ok(null); }
        const ch = JSON.parse(body);
        puts.push({ id: lot.inventory_id, ...ch });
        if (ch.quantity !== undefined) {
          if (rejectNumericQty && typeof ch.quantity === 'number') return bad(400, 'PARAMETER_MISSING_OR_INVALID');
          const q = lot.quantity + Number(ch.quantity);
          if (q <= 0) return bad(400, 'PARAMETER_MISSING_OR_INVALID');
          lot.quantity = q;
        }
        for (const k of ['unit_price', 'description', 'remarks', 'sale_rate']) if (ch[k] !== undefined) lot[k] = ch[k];
        return ok(lot);
      }
      return bad(404, 'NOT_FOUND ' + p);
    });
  }).listen(0);
  await new Promise((r) => bl.once('listening', r));
  process.env.BRICKLINK_API_BASE = `http://127.0.0.1:${bl.address().port}/api/store/v1`;
  cdn = http.createServer((req, res) => {
    const text = lists[/([a-z_]+)\.csv\.gz$/.exec(req.url)?.[1]];
    res.writeHead(text ? 200 : 503); res.end(text ? zlib.gzipSync(text) : '');
  }).listen(0);
  await new Promise((r) => cdn.once('listening', r));
  process.env.REBRICKABLE_CDN = `http://127.0.0.1:${cdn.address().port}`;
  process.env.BRICKVAULT_NO_SCHEDULER = '1';
  const { startServer } = await import('../src/server.js');
  dbm = await import('../src/db.js');
  const s = await startServer({ port: 0, dataDir });
  base = s.url + '/api'; close = s.close;
  await call('/settings', 'PUT', { bricklink_consumer_key: 'ck', bricklink_consumer_secret: 'cs', bricklink_token: 'tk', bricklink_token_secret: 'ts', auto_value: false });
  await call('/storage/bulk', 'POST', { name: 'Shop', rows: 2, cols: 4 });
});

after(() => { close?.(); bl?.close(); cdn?.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

const call = async (p, method = 'GET', body) => {
  const r = await fetch(base + p, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  return j;
};
const add = async (b) => (await call('/items', 'POST', b)).item;
const listingFor = async (itemId) => (await call('/store')).listings.find((l) => l.item.id === itemId);

test('prices are the 6-month sold average, leaving out an odd sale, then BrickVault discounts', async () => {
  setMarket('PART', '3001', 5, 'U', 'sold', [[10, 0.10], [4, 0.12], [2, 0.11], [6, 0.09], [1, 5.00]]);
  const brick = await add({ item_no: '3001', color_id: 5, qty: 20, condition: 'used' });
  await call('/store/list', 'POST', { item_ids: [brick.id] });
  const r = await call('/store/refresh', 'POST', {});
  assert.equal(r.checked, 1);
  let l = await listingFor(brick.id);
  assert.equal(l.market.status, 'ok');
  assert.equal(l.market.ignored, 1, 'the 5.00 sale is left out');
  assert.equal(l.price, 0.105);
  // A store sale is done in BrickVault.
  await call('/store/settings', 'PUT', { sale_pct: 20 });
  l = await listingFor(brick.id);
  assert.equal(l.price, 0.084);
  assert.match(l.price_note.steps.map((s) => s[0]).join(' | '), /Store sale −20%/);
  await call('/store/settings', 'PUT', { sale_pct: 0 });
});

test('when recent sales are clearly higher than the 6-month average, the price follows them', async () => {
  // Sold for about 1.00 months ago; the last weeks went for about 1.50.
  setMarket('PART', '3001', 1, 'U', 'sold', [[1, 1.0, 150], [1, 1.05, 120], [1, 0.95, 90], [1, 1.0, 70], [1, 1.5, 12], [1, 1.45, 5]]);
  const white = await add({ item_no: '3001', color_id: 1, qty: 4 });
  await call('/store/list', 'POST', { item_ids: [white.id] });
  await call('/store/refresh', 'POST', { item_ids: [white.id] });
  let l = await listingFor(white.id);
  assert.equal(l.market.used_recent, 1);
  assert.equal(l.price, 1.48);
  assert.match(l.price_note.steps[1][0], /Recent sales are higher/);
  // Switched off, it's the plain 6-month average.
  await call('/store/settings', 'PUT', { use_recent: false });
  await call('/store/refresh', 'POST', { item_ids: [white.id], force: true });
  l = await listingFor(white.id);
  assert.equal(l.price, 1.16);
  await call('/store/settings', 'PUT', { use_recent: true });
  await call(`/store/listings/${l.id}`, 'PUT', { active: false });
});

test('a color with no sales, or one the part was never made in, is ignored', async () => {
  const wrong = await add({ item_no: '3001', color_id: 86, qty: 3 });
  const unsold = await add({ item_no: '3023', color_id: 86, qty: 3 });
  await call('/store/list', 'POST', { item_ids: [wrong.id, unsold.id] });
  const r = await call('/store/refresh', 'POST', {});
  assert.equal(r.wrong_color, 1);
  assert.equal(r.no_sales, 1);
  const a = await listingFor(wrong.id);
  const b = await listingFor(unsold.id);
  assert.equal(a.price, null);
  assert.match(a.price_note.note, /doesn’t list this part in this color/);
  assert.match(b.price_note.note, /No sales in this color/);
  assert.equal(a.change.op, 'skip');
  // Setting your own price lists it anyway.
  await call(`/store/listings/${b.id}`, 'PUT', { manual_price: 0.25 });
  assert.equal((await listingFor(unsold.id)).price, 0.25);
  await call(`/store/listings/${a.id}`, 'PUT', { active: false });
});

test('sync creates lots once, with BrickLink’s own sale at 0, then sends quantity changes as differences', async () => {
  let pv = await call('/store/preview');
  assert.equal(pv.create, 2);
  const r = await call('/store/push', 'POST', {});
  assert.equal(r.created, 2);
  assert.equal(r.failed.length, 0);
  assert.equal(lots.size, 2);
  for (const lot of lots.values()) {
    assert.equal(lot.sale_rate, 0);
    assert.equal(typeof lot.unit_price, 'string');
    assert.match(lot.remarks, /^Shop › Drawer [A-Z]?\d BV#\d+$/);
  }
  pv = await call('/store/preview');
  assert.equal(pv.ops.filter((o) => o.op !== 'skip').length, 0, 'nothing left to change');

  // More of the same piece merges into the lot: BrickLink gets +5.
  const brick = (await call('/store')).listings.find((l) => l.item.item_no === '3001' && l.item.color_id === 5);
  await add({ item_no: '3001', color_id: 5, qty: 5, condition: 'used' });
  await call('/store/push', 'POST', {});
  assert.deepEqual(puts.at(-1), { id: brick.bl_inventory_id, quantity: 5 });
  assert.equal(lots.get(brick.bl_inventory_id).quantity, 25);

  // A sale that hasn't shipped takes its pieces off BrickLink: −2.
  const o = await call('/orders', 'POST', { direction: 'sale', name: 'Buyer' });
  await call(`/orders/${o.id}/items`, 'POST', { item_id: brick.item.id, qty: 2 });
  await call('/store/push', 'POST', {});
  assert.equal(lots.get(brick.bl_inventory_id).quantity, 23);

  // If BrickLink only takes "+3" as text, the update is sent again that way.
  rejectNumericQty = true;
  await add({ item_no: '3001', color_id: 5, qty: 3, condition: 'used' });
  const out = await call('/store/push', 'POST', {});
  rejectNumericQty = false;
  assert.equal(out.failed.length, 0);
  assert.equal(puts.at(-1).quantity, '+3');
  assert.equal(lots.get(brick.bl_inventory_id).quantity, 26);
});

test('a sale switched on at BrickLink is undone, since discounts are done in BrickVault', async () => {
  const lot = [...lots.values()].find((x) => x.item.no === '3001');
  lot.sale_rate = 15;
  const pv = (await call('/store/pull', 'POST', {}), await call('/store/preview'));
  const op = pv.ops.find((o) => o.bl.id === lot.inventory_id);
  assert.match(op.why, /BrickLink sale 15% → 0/);
  await call('/store/push', 'POST', {});
  assert.equal(lots.get(lot.inventory_id).sale_rate, 0);
});

test('a lot whose answer got lost is found by its BV# note, not made twice', async () => {
  setMarket('PART', '3001', 11, 'U', 'sold', [[3, 0.2], [3, 0.2]]);
  const black = await add({ item_no: '3001', color_id: 11, qty: 4 });
  await call('/store/list', 'POST', { item_ids: [black.id] });
  await call('/store/refresh', 'POST', {});
  dropNextCreate = true;
  const first = await call('/store/push', 'POST', {});
  assert.equal(first.failed.length, 1);
  const before = lots.size;
  const second = await call('/store/push', 'POST', {});
  assert.equal(second.created, 0);
  assert.equal(lots.size, before, 'no duplicate lot');
  assert.ok((await listingFor(black.id)).bl_inventory_id);
});

test('lots only on BrickLink can be brought in, and duplicates are shown', async () => {
  lots.set(900, { inventory_id: 900, item: { no: '3023', type: 'PART', name: 'Plate 1 x 2' }, color_id: 11, color_name: 'Black', quantity: 12, new_or_used: 'U', unit_price: '0.0300', remarks: '', description: '', sale_rate: 0 });
  const pulled = await call('/store/pull', 'POST', {});
  assert.equal(pulled.only_on_bricklink.length, 1);
  const r = await call('/store/import', 'POST', { inventory_ids: [900] });
  assert.equal(r.added.length, 1);
  const l = await listingFor(r.added[0].id);
  assert.equal(l.bl_inventory_id, 900);
  assert.equal(l.price, 0.03);
  assert.deepEqual(l.change, { op: 'update', why: 'drawer note' }, 'only its drawer and BV# note get added');
  // A second BrickLink lot carrying the same BV# note is shown as a duplicate, not merged.
  const linked = [...lots.values()].find((x) => x.item.no === '3001' && x.color_id === 5);
  lots.set(901, { ...linked, inventory_id: 901, quantity: 1 });
  const again = await call('/store/pull', 'POST', {});
  const dup = again.only_on_bricklink.find((x) => x.inventory_id === 901);
  assert.equal(dup.duplicate, true);
  assert.equal((await listingFor(l.item.id)).bl_inventory_id, 900);
  lots.delete(901);
});

test('a minifig whose price jumps is flagged and held at its old price', async () => {
  const fig = await add({ kind: 'minifig', item_no: 'sw0002', qty: 1, condition: 'used' });
  // What it sold for a week ago.
  dbm.db.run("INSERT INTO market_prices(kind, item_no, color_id, cond, date, status, avg, sales) VALUES('minifig', 'sw0002', -1, 'U', date('now', '-7 days'), 'ok', 10, 5)");
  await call('/store/list', 'POST', { item_ids: [fig.id] });
  assert.equal((await listingFor(fig.id)).price, 10);
  setMarket('MINIFIG', 'sw0002', -1, 'U', 'sold', [[1, 14], [1, 15], [1, 16]]);
  setMarket('MINIFIG', 'sw0002', -1, 'U', 'stock', [[1, 18], [1, 22]]);
  const r = await call('/store/refresh', 'POST', {});
  assert.equal(r.flagged.length, 1);
  assert.equal(r.flagged[0].pct, 50);
  let l = await listingFor(fig.id);
  assert.equal(l.price, 10, 'held at the old price until you decide');
  assert.equal(l.hold.reason, 'jump');
  assert.equal(l.flag.suggested, 17.46);
  assert.equal(l.change.op, 'skip', 'not put up for sale until you choose its price');
  const alerts = await call('/store/alerts');
  assert.equal(alerts[0].item.item_no, 'sw0002');
  await call(`/store/listings/${l.id}/hold`, 'POST', { action: 'accept' });
  l = await listingFor(fig.id);
  assert.equal(l.price, 17.46);
  assert.equal(l.flag, null);
});

test('a big price drop waits for you', async () => {
  setMarket('PART', '3001', 5, 'U', 'sold', [[5, 0.02], [5, 0.02]]);
  await call('/store/refresh', 'POST', { force: true });
  const l = (await call('/store')).listings.find((x) => x.item.item_no === '3001' && x.item.color_id === 5);
  assert.equal(l.hold.reason, 'drop');
  assert.equal(l.price, 0.105);
  await call(`/store/listings/${l.id}/hold`, 'POST', { action: 'accept' });
  assert.equal((await listingFor(l.item.id)).price, 0.02);
});

test('API calls are counted against the daily budget', async () => {
  const s = await call('/store');
  assert.ok(s.summary.calls_today > 10);
  assert.equal(s.summary.calls_left, 4500 - s.summary.calls_today);
});

// ---------------------------------------------------------------- automatic sync
const lotOf = (itemId) => [...lots.values()].find((l) => l.remarks?.includes(`BV#${itemId}`) );
const sell = (order_id, lot, qty, status) => {
  lot.quantity -= qty; if (!lot.quantity) lots.delete(lot.inventory_id);
  blOrders.push({ order_id, status, date_ordered: new Date(Date.now() + 1000).toISOString(), buyer_name: 'Ana', cost: {}, shipping: {},
    lines: [{ item: { ...lot.item, name: 'x' }, color_id: lot.color_id, new_or_used: lot.new_or_used, quantity: qty, unit_price: '0.10' }] });
};

test('automatic sync sends changes and counts BrickLink sales, even ones already shipped', async () => {
  setMarket('PART', '3020', 2, 'U', 'sold', [[5, 0.10], [5, 0.10], [5, 0.10]]);
  const it = await add({ item_no: '3020', color_id: 2, qty: 40, condition: 'used' });
  assert.match(it.image_url, /\/PN\/2\/3020\.png$/, 'its picture is in its own color');
  await call('/store/list', 'POST', { item_ids: [it.id], price_mode: 'manual', manual_price: 0.1 });
  await call('/sync', 'POST');
  assert.equal(lotOf(it.id).quantity, 40);
  sell(901, lotOf(it.id), 4, 'PAID');
  sell(902, lotOf(it.id), 6, 'SHIPPED');
  await call('/sync', 'POST');
  assert.equal(lotOf(it.id).quantity, 30, 'sold pieces are not put back up for sale');
  assert.equal((await call('/items/' + it.id)).qty, 34, 'the shipped 6 left the inventory, the 4 to ship are still here');
  await call('/sync', 'POST');
  assert.equal(lotOf(it.id).quantity, 30);
});

test('automatic sync sends nothing when orders can’t be read', async () => {
  const it = (await call('/items?q=3020')).find((i) => i.color_id === 2);
  await call('/items/' + it.id, 'PUT', { qty: 50 });
  ordersDown = true;
  await assert.rejects(call('/sync', 'POST'));
  assert.equal(lotOf(it.id).quantity, 30);
  assert.ok((await call('/sync')).error);
  ordersDown = false;
  assert.equal((await call('/sync', 'POST')).error, null);
  assert.equal(lotOf(it.id).quantity, 46);
});

test('a piece that’s gone here is taken down on BrickLink, but many at once wait for you', async () => {
  const it = (await call('/items?q=3020')).find((i) => i.color_id === 2);
  await call('/items/' + it.id, 'DELETE');
  await call('/sync', 'POST');
  assert.equal(lotOf(it.id), undefined);
  const ids = [];
  for (let n = 0; n < 8; n++) ids.push((await add({ kind: 'minifig', item_no: 'cty000' + (n + 1), qty: 1 })).id);
  await call('/store/list', 'POST', { item_ids: ids, price_mode: 'manual', manual_price: 5 });
  await call('/sync', 'POST');
  assert.ok(ids.every(lotOf));
  for (const id of ids) await call('/items/' + id, 'DELETE');
  assert.match((await call('/sync', 'POST')).review, /8 lots would be removed/);
  assert.ok(ids.every(lotOf), 'still for sale until you check');
  await call('/store/push', 'POST', {});
  assert.ok(!ids.some(lotOf));
  assert.equal((await call('/sync')).review, null);
});

test('checking the price of one piece leaves the daily price check due', async () => {
  const before = (await call('/store')).summary.last_refresh;
  const one = (await call('/store')).listings[0];
  await call('/store/refresh', 'POST', { item_ids: [one.item.id] });
  assert.equal((await call('/store')).summary.last_refresh, before);
  await call('/store/refresh', 'POST', {});
  assert.notEqual((await call('/store')).summary.last_refresh, before);
});

test('the version of a minifig most sellers list, and the most common color of a part', async () => {
  market[['MINIFIG', 'zz001', -1, 'U', 'stock'].join('/')] = [[1, 5], [1, 6]];
  market[['MINIFIG', 'zz001a', -1, 'U', 'stock'].join('/')] = [[1, 5], [1, 6], [2, 7]];
  assert.deepEqual(await call('/catalog/listed?kind=minifig&nos=zz001,zz001a'), { zz001: 2, zz001a: 3 });
  colorCount[11] = 9; known.zz3001 = [5, 11, 1];
  const c = await call('/catalog/colors/zz3001');
  assert.equal(c.common, 11);
  assert.equal(c.ids.length, 3);
});

test('a message for each condition goes on the lot, and inventory filters', async () => {
  const add = async (b) => (await call('/items', 'POST', { kind: 'part', item_no: '3024', color_id: 5, qty: 2, ...b })).item;
  const good = await add({ condition: 'good' });
  const bad = await add({ condition: 'good', damaged: true, damage_severity: 'minor', damage_tags: ['Scratched'] });
  await call('/store/list', 'POST', { item_ids: [good.id, bad.id], price_mode: 'manual', manual_price: 1 });
  const text = async (id) => (await call('/store')).listings.find((l) => l.item.id === id).want.description;
  assert.equal(await text(good.id), 'Good condition');
  await call('/store/settings', 'PUT', { messages: { good: 'Clean and tight!', damaged: 'See the notes.' } });
  assert.equal(await text(good.id), 'Clean and tight!');
  assert.equal(await text(bad.id), 'Clean and tight! Damaged (Scratched). See the notes.');
  await call('/store/settings', 'PUT', { sale_pct: 0 });
  assert.equal(await text(good.id), 'Clean and tight!', 'other settings leave the messages alone');
  await call('/store/settings', 'PUT', { messages: {} });
  assert.equal(await text(good.id), 'Good condition');

  const ids = async (qs) => (await call('/items?q=3024&' + qs)).map((i) => i.id);
  assert.deepEqual(await ids('damaged=1'), [bad.id]);
  assert.ok((await ids('damaged=0')).includes(good.id) && !(await ids('damaged=0')).includes(bad.id));
  assert.equal((await ids('condition=new')).length, 0);
  assert.ok((await ids('sale=1&condition=good')).includes(good.id));
  assert.ok(!(await ids('sale=0')).includes(good.id));
  assert.equal((await ids('kind=set')).length, 0);
});

test('the list of pieces and minifigures updates itself, in BrickLink’s words', async () => {
  const shipped = JSON.parse(zlib.gunzipSync(fs.readFileSync(new URL('../assets/catalog/catalog.json.gz', import.meta.url))));
  const csv = (head, rows) => [head, ...rows.map((r) => r.map((v) => (/[",\n]/.test(String(v ?? '')) ? `"${String(v).replaceAll('"', '""')}"` : v ?? '')).join(','))].join('\n') + '\n';
  const full = {
    part_categories: csv('id,name', Object.entries(shipped.categories)),
    themes: csv('id,name,parent_id', Object.entries(shipped.themes).map(([id, [name, parent]]) => [id, name, parent])),
    colors: csv('id,name,rgb,is_trans', shipped.colors.map(([id, name, rgb, t]) => [id, name, rgb, t ? 'True' : 'False'])),
    parts: csv('part_num,name,part_cat_id,part_material', [...shipped.parts, ['zz99901', 'Wrong name, "from" Rebrickable', 11], ['zz99902', 'Only Rebrickable has it', 11], ['zz99901pr0001', 'A print', 11]]),
    minifigs: csv('fig_num,name,num_parts', shipped.minifigs),
    sets: csv('set_num,name,year,theme_id,num_parts', shipped.sets),
    elements: csv('element_id,part_num,color_id', shipped.elements),
  };
  const { minifigSeries } = await import('../src/partsdb.js');
  const sw = minifigSeries().find((s) => s.prefix === 'sw');
  const fig = (n) => 'sw' + String(sw.last + n).padStart(sw.digits, '0');
  const total = (await call('/catalog')).parts;

  // A download that breaks off changes nothing.
  lists = { ...full, parts: full.parts.slice(0, 50000) };
  let r = await call('/catalog/update', 'POST', {});
  assert.match(r.error, /parts list came in short/);
  assert.equal((await call('/catalog')).parts, total);

  lists = full; asked.length = 0;
  blItems[fig(1)] = { name: 'Battle Droid &#40;New&#41;', category_id: 65, year_released: 2026 };
  blItems[fig(3)] = { name: 'Clone Trooper', category_id: 65, year_released: 2026 }; // a number is skipped in between
  blItems.zz99901 = { name: 'The right name', category_id: 5, year_released: 2026 };
  r = await call('/catalog/update', 'POST', {});
  assert.equal(r.error, null);
  assert.ok(r.lists && r.bricklink);
  assert.ok(r.news.includes('2 new minifigures'), r.news.join());
  const droid = await call(`/catalog/resolve?q=${fig(1)}`);
  assert.equal(droid.name, 'Battle Droid (New)');
  assert.equal(droid.theme, 'Star Wars');
  assert.equal((await call(`/catalog/resolve?q=${fig(3)}`)).name, 'Clone Trooper');
  assert.ok(asked.length <= 500, `${asked.length} lookups`);
  assert.ok(!asked.includes('zz99901pr0001'), 'Rebrickable’s own print numbers aren’t worth asking about');

  assert.ok(asked.includes('zz99902'), 'new parts are asked about right away');
  const right = await call('/catalog/resolve?q=zz99901&kind=part');
  assert.deepEqual([right.name, right.source], ['The right name', 'BrickLink']);
  assert.equal((await call('/catalog/resolve?q=zz99902&kind=part')).source, 'Rebrickable', 'marked as not on BrickLink');

  // BrickLink's pieces come first, and Rebrickable's own minifigure numbers never show.
  const found = await call('/search?limit=200&q=' + encodeURIComponent('minifig head'));
  const firstOther = found.findIndex((x) => x.source !== 'BrickLink');
  assert.ok(firstOther === -1 || found.slice(firstOther).every((x) => x.source !== 'BrickLink'));
  assert.ok(!(await call('/search?limit=200&kind=minifig&q=fig-0')).length);
});
