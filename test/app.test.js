import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brickvault-test-'));
let base; let close; let fake; const fakeRequests = [];

// A fake Anthropic Messages API: first asks to call tag_damage, then answers.
before(async () => {
  fake = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const j = JSON.parse(body);
      fakeRequests.push(j);
      const last = j.messages[j.messages.length - 1];
      const isToolResult = Array.isArray(last.content) && last.content[0]?.type === 'tool_result';
      if (j.output_config?.format?.schema?.properties?.groups) {
        const plan = { summary: 'Plates split by color, the rest by category.', storage: 'Your drawers fit it.', cabinets: /two cabinets/.test(JSON.stringify(j.messages)) ? [{ name: 'Left cabinet', type: 'cabinet', holds: 'parts', rows: 11, cols: 4, capacity: 80, damaged_only: false }, { name: 'Repair box', type: 'case', holds: 'any', rows: 1, cols: 400, capacity: -5, damaged_only: true }] : [], tips: ['Label each drawer.'], groups: [
          { name: 'Plates', match: { kind: '', group: '', category: 'Plates', color_family: '', color: '', size: '', minifig: '', theme: '', condition: '', name_contains: '' }, split: 'color', why: 'You have lots of plates.' },
          { name: 'Everything else', match: { kind: '', group: '', category: '', color_family: '', color: '', size: '', minifig: '', theme: '', condition: '', name_contains: '' }, split: 'category', why: 'Small groups.' }] };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ id: 'msg_p', type: 'message', role: 'assistant', model: j.model, content: [{ type: 'text', text: JSON.stringify(plan) }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 } }));
      }
      const content = isToolResult
        ? [{ type: 'text', text: 'Tagged it as damaged.' }]
        : [{ type: 'tool_use', id: 'toolu_1', name: 'tag_damage', input: { item_id: 1, damaged: true, tags: ['Cracked'], severity: 'severe', move_to_damaged_bin: true } }];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'msg_1', type: 'message', role: 'assistant', model: j.model, content,
        stop_reason: isToolResult ? 'end_turn' : 'tool_use', stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 10 },
      }));
    });
  }).listen(0);
  await new Promise((r) => fake.once('listening', r));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${fake.address().port}`;
  process.env.ANTHROPIC_API_KEY = 'test-key';

  const { startServer } = await import('../src/server.js');
  const s = await startServer({ port: 0, dataDir });
  base = s.url + '/api'; close = s.close;
});

after(() => { close?.(); fake?.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

const call = async (p, method = 'GET', body) => {
  const r = await fetch(base + p, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  return j;
};

test('items get placed by category, lots merge, damaged go to repair bin', async () => {
  await call('/storage/bulk', 'POST', { name: 'Cab', rows: 1, cols: 4 });
  await call('/storage', 'POST', { name: 'Repair', is_damaged_bin: true, accepts: 'any' });
  await call('/storage', 'POST', { name: 'Shelf', type: 'shelf', accepts: 'sets' });

  const a = await call('/items', 'POST', { item_no: '3020', color_id: 5, qty: 10 });
  assert.equal(a.item.name, 'Plate 2 x 4');
  assert.equal(a.item.location, 'Cab › Drawer 1');
  assert.equal(a.suggestion.action, 'claim_new');

  const b = await call('/items', 'POST', { item_no: '3023', color_id: 11, qty: 5 });
  assert.equal(b.item.location, 'Cab › Drawer 1', 'another plate joins the Plates drawer');

  const c = await call('/items', 'POST', { item_no: '3001', color_id: 5 });
  assert.equal(c.item.location, 'Cab › Drawer 2', 'bricks claim a new drawer');

  const d = await call('/items', 'POST', { item_no: '3020', color_id: 5, qty: 4 });
  assert.equal(d.merged, true);
  assert.equal(d.item.qty, 14);

  const e = await call('/items', 'POST', { item_no: '3068b', color_id: 1, damaged: true, damage_severity: 'minor' });
  assert.equal(e.item.location, 'Repair');

  const f = await call('/items', 'POST', { kind: 'set', item_no: '10305', theme: 'Icons' });
  assert.equal(f.item.location, 'Shelf');
});

test('capacity overflow claims the next drawer', async () => {
  const units = await call('/storage');
  const d1 = units.find((u) => u.path === 'Cab › Drawer 1');
  await call(`/storage/${d1.id}`, 'PUT', { capacity: 20 });
  const s = await call('/suggest', 'POST', { item_no: '3022', color_id: 5, qty: 10 });
  assert.equal(s.action, 'claim_new');
  assert.match(s.reason, /full/);
});

test('pinned rule beats the strategy', async () => {
  const units = await call('/storage');
  const d4 = units.find((u) => u.path === 'Cab › Drawer 4');
  await call(`/storage/${d4.id}`, 'PUT', { rule: { color: 'Blue' } });
  const s = await call('/suggest', 'POST', { item_no: '3003', color_id: 7 });
  assert.equal(s.path, 'Cab › Drawer 4');
  assert.equal(s.action, 'rule');
});

test('reorganize plan keeps groups where most of them already are', async () => {
  const plan = await call('/organize/plan?strategy=color');
  // Red has 14 pcs in Drawer 1 + 1 in Drawer 2; Red should stay in Drawer 1, so 3001 moves there.
  const red = plan.labels.find((l) => l.key === 'Red');
  assert.equal(red.path, 'Cab › Drawer 1');
  assert.ok(plan.moves.some((m) => m.item_no === '3001' && m.to === 'Cab › Drawer 1'));
  const r = await call('/organize/apply', 'POST', { strategy: 'color' });
  assert.equal(r.moves, plan.moves.length);
  const after = await call('/organize/plan?strategy=color');
  assert.equal(after.moves.length, 0, 'applying the plan leaves nothing to move');
});

test('the side list says how full each cabinet is and adds everything up', async () => {
  const [side, units, items] = await Promise.all([call('/side'), call('/storage'), call('/items')]);
  const cab = side.cabinets.find((c) => c.id !== 'loose');
  const inside = units.filter((u) => u.parent_id === cab.id);
  assert.equal(cab.pieces, inside.reduce((a, u) => a + u.pieces, 0));
  assert.equal(cab.capacity, inside.every((u) => u.capacity) ? inside.reduce((a, u) => a + u.capacity, 0) : 0);
  assert.equal(side.total.lots, items.length);
  assert.equal(side.total.pieces, items.reduce((a, i) => a + i.qty, 0));
});

test('a part keeps a separate price line for each color', async () => {
  const { db } = await import('../src/db.js');
  const add = (color, used) => db.run('INSERT INTO price_history(kind, item_no, color_id, value_used) VALUES(?,?,?,?)', 'part', '99999', color, used);
  add(5, 0.1); add(11, 0.9);
  const { item } = await call('/items', 'POST', { kind: 'part', item_no: '99999', name: 'Test part', color_id: 5, color_name: 'Red', qty: 1 });
  assert.deepEqual((await call('/items/' + item.id)).history.map((h) => h.value_used), [0.1]);
  await call('/items/' + item.id, 'DELETE');
  db.run("DELETE FROM price_history WHERE item_no = '99999'");
});

test('exports', async () => {
  const xml = await (await fetch(base + '/export/bricklink.xml')).text();
  assert.match(xml, /<ITEMID>10305-1<\/ITEMID>/);
  const csv = await (await fetch(base + '/export.csv')).text();
  assert.match(csv.split('\n')[0], /^kind,item_no/);
});

test('settings hide secrets', async () => {
  await call('/settings', 'PUT', { bricklink_token_secret: 'abcdef123456' });
  const s = await call('/settings');
  assert.equal(s.bricklink_token_secret, '••••3456');
  await call('/settings', 'PUT', { bricklink_token_secret: '••••3456' }); // unchanged mask is ignored
  assert.equal((await call('/settings')).bricklink_token_secret, '••••3456');
  const meta = await call('/meta');
  assert.equal(meta.keys.rebrickable, undefined);
  await call('/settings', 'PUT', { bricklink_token_secret: '' });
});

test('Claude chat runs tools against the inventory', async () => {
  const r = await call('/chat', 'POST', { message: 'The 2x4 red plates are cracked, tag them' });
  assert.equal(r.text, 'Tagged it as damaged.');
  assert.equal(r.actions[0].tool, 'tag_damage');
  assert.equal(r.actions[0].result.moved_to, 'Repair');
  const item = await call('/items/1');
  assert.equal(item.damaged, true);
  assert.deepEqual(item.damage_tags, ['Cracked']);
  // Request shape: model, refusal fallback, tools, and the tool result sent back on turn 2.
  assert.equal(fakeRequests[0].model, 'claude-opus-5-5');
  assert.equal(fakeRequests[0].fallbacks, 'default');
  assert.ok(fakeRequests[0].tools.some((t) => t.name === 'search_inventory'));
  assert.equal(fakeRequests[1].messages[2].content[0].type, 'tool_result');
});

test('cabinets can have their own style and take only some pieces', async () => {
  const { ids } = await call('/storage/bulk', 'POST', { name: 'Tiny case', type: 'case', rows: 1, cols: 3, strategy: 'part', rule: { size: 'Tiny' } });
  const s = await call('/suggest', 'POST', { item_no: '3024', color_id: 5 }); // Plate 1 x 1: tiny
  assert.equal(s.path, 'Tiny case › Drawer 1');
  assert.equal(s.key, '3024 Plate 1 x 1', 'the case sorts by exact part');
  assert.match(s.reason, /Tiny case is where these go/);
  const big = await call('/suggest', 'POST', { item_no: '3032', color_id: 5 }); // Plate 4 x 6: not tiny
  assert.ok(!big.path?.startsWith('Tiny case'), 'big pieces stay out of the tiny case');
  await call(`/storage/${ids[0]}`, 'DELETE');
});

test('sorting advice ranks every style with reasons', async () => {
  const a = await call('/organize/advice');
  const meta = await call('/meta');
  assert.equal(a.ranked.length, meta.strategies.filter((s) => s.id !== 'custom').length, 'the Claude-designed style is only ranked once there is a plan');
  assert.ok(a.ranked[0].score >= a.ranked.at(-1).score);
  assert.ok(a.ranked.every((r) => r.reasons.length > 0));
  assert.match(a.summary, /works best/);
});

test('sticker PDF and numbering', async () => {
  const list = await call('/stickers?numbering=cabinet');
  assert.equal(list.stickers[0].code, '1-01');
  const r = await fetch(base + '/stickers.pdf?sheet=avery5167&numbering=sequential');
  assert.equal(r.headers.get('content-type'), 'application/pdf');
  const buf = Buffer.from(await r.arrayBuffer());
  assert.equal(buf.subarray(0, 5).toString(), '%PDF-');
});

test('minifig collections: parts by type, figures one per slot, and the advice notices', async () => {
  const { ids } = await call('/storage/bulk', 'POST', { name: 'Frame', type: 'case', rows: 1, cols: 8, accepts: 'minifigs', strategy: 'figures' });
  const { ids: fig } = await call('/storage/bulk', 'POST', { name: 'Fig parts', rows: 1, cols: 8, strategy: 'minifig_parts', rule: { group: 'Minifigs & Accessories' } });
  const head = await call('/items', 'POST', { item_no: '3626cpb1', name: 'Minifigure, Head Smile', color_id: 3, qty: 5 });
  assert.equal(head.item.location, 'Fig parts › Drawer 1');
  assert.equal(head.suggestion.key, 'Heads');
  const torso = await call('/items', 'POST', { item_no: '973pb1', name: 'Torso Space Logo', color_id: 11, qty: 4 });
  assert.equal(torso.item.location, 'Fig parts › Drawer 2', 'torsos get their own drawer');
  const head2 = await call('/items', 'POST', { item_no: '3626cpb2', name: 'Minifigure, Head Beard', color_id: 3 });
  assert.equal(head2.item.location, 'Fig parts › Drawer 1', 'another head joins the heads');
  const a = await call('/items', 'POST', { kind: 'minifig', item_no: 'sw0001', name: 'Luke' });
  const b = await call('/items', 'POST', { kind: 'minifig', item_no: 'sw0002', name: 'Leia' });
  assert.equal(a.item.location, 'Frame › Drawer 1');
  assert.equal(b.item.location, 'Frame › Drawer 2', 'each figure gets its own slot');
  for (let n = 3; n <= 30; n++) await call('/items', 'POST', { item_no: '973pb' + n, name: 'Torso ' + n, color_id: 11, qty: 3 });
  const adv = await call('/organize/advice');
  assert.ok(['minifig_parts', 'figures'].includes(adv.recommended), adv.recommended);
  assert.ok(adv.tips.some((t) => /collection is minifigs/i.test(t)));
  await call(`/storage/${ids[0]}`, 'DELETE');
  await call(`/storage/${fig[0]}`, 'DELETE');
});

async function clearAll() {
  for (const i of await call('/items')) await call(`/items/${i.id}`, 'DELETE');
  for (const u of (await call('/storage')).filter((x) => !x.parent_id)) await call(`/storage/${u.id}`, 'DELETE');
}

test('the built-in catalog names parts, sets and LEGO element ids offline', async () => {
  const brick = await call('/catalog/resolve?q=3001');
  assert.equal(brick.kind, 'part');
  assert.equal(brick.name, 'Brick 2 x 4');
  const set = await call('/catalog/resolve?q=75192');
  assert.equal(set.kind, 'set');
  assert.match(set.name, /Millennium Falcon/);
  const el = await call('/catalog/resolve?q=4211398');
  assert.equal(el.item_no, '3023');
  assert.equal(el.color_name, 'Light Bluish Gray');
  const found = await call('/search?q=' + encodeURIComponent('plate 1x2') + '&kind=part');
  assert.equal(found[0].item_no, '3023');
  const head = await call('/catalog/resolve?q=3626c&kind=part');
  assert.equal(head.category, 'Minifig Heads');
  const stats = await call('/catalog');
  assert.ok(stats.parts > 10000 && stats.sets > 10000 && stats.minifigs > 5000);
});

test('BrickLink catalog files can be added and take priority', async () => {
  const tab = 'Category ID\tCategory Name\tNumber\tName\tYear Released\n65\tStar Wars\tsw0001a\tBattle Droid Tan with Back Plate\t1999\n';
  const xml = '<CATALOG><ITEM><ITEMTYPE>P</ITEMTYPE><ITEMID>3626cpb0300</ITEMID><ITEMNAME>Minifigure, Head Glasses &amp; Smile</ITEMNAME><CATEGORY>238</CATEGORY></ITEM></CATALOG>';
  const cats = 'Category ID\tCategory Name\n238\tMinifigure, Head\n';
  const r = await call('/catalog/bricklink', 'POST', { files: [{ name: 'Minifigures.txt', text: tab }, { name: 'Parts.xml', text: xml }, { name: 'categories.txt', text: cats }] });
  assert.equal(r.added.minifig, 1);
  assert.equal(r.added.part, 1);
  const fig = await call('/catalog/resolve?q=sw0001a');
  assert.equal(fig.kind, 'minifig');
  assert.equal(fig.source, 'BrickLink');
  const head = await call('/catalog/resolve?q=3626cpb0300');
  assert.equal(head.name, 'Minifigure, Head Glasses & Smile');
  assert.equal(head.category, 'Minifig Heads');
  // Adding by number alone fills in the name.
  const added = await call('/items', 'POST', { item_no: '3626cpb0300', color_id: 3, place: false });
  assert.equal(added.item.name, 'Minifigure, Head Glasses & Smile');
  await call('/catalog/bricklink', 'DELETE');
  // Your files are gone; BrickLink's catalog built into the app answers again.
  const builtIn = await call('/catalog/resolve?q=sw0001a');
  assert.equal(builtIn.source, 'BrickLink');
  assert.equal(builtIn.name, 'Battle Droid - Tan, Angled Arms, 1 x 2 Plate on Back');
});

test('mixed bins: pieces pile up, then get taken out into their own drawer', async () => {
  await clearAll();
  await call('/settings', 'PUT', { org_strategy: 'pile', pile_threshold: 5 });
  await call('/storage/bulk', 'POST', { name: 'Pile', rows: 1, cols: 4 });
  const a = await call('/items', 'POST', { item_no: '3023', color_id: 11, qty: 3 });
  assert.equal(a.item.location, 'Pile › Drawer 1');
  assert.equal(a.suggestion.key, 'Mixed');
  const b = await call('/items', 'POST', { item_no: '3001', color_id: 5, qty: 2 });
  assert.equal(b.item.location, 'Pile › Drawer 1', 'different parts share the mixed bin');
  const c = await call('/items', 'POST', { item_no: '3710', color_id: 11, qty: 2 });
  assert.equal(c.suggestion.action, 'mixed');
  assert.match(c.suggestion.reason, /5 Plates/);
  const piles = await call('/organize/piles');
  assert.equal(piles.ready.length, 1);
  assert.equal(piles.ready[0].key, 'Plates');
  assert.equal(piles.ready[0].to.path, 'Pile › Drawer 2');
  const t = await call('/organize/piles/take-out', 'POST', { from_id: piles.ready[0].from.id, key: 'Plates' });
  assert.equal(t.moved, 5);
  const d = await call('/items', 'POST', { item_no: '3020', color_id: 11 });
  assert.equal(d.item.location, 'Pile › Drawer 2', 'new plates go straight to their drawer');
  const e = await call('/items', 'POST', { item_no: '3004', color_id: 5 });
  assert.equal(e.item.location, 'Pile › Drawer 1', 'bricks still go in the mixed bin');
  const plan = await call('/organize/plan?strategy=pile');
  assert.equal(plan.moves.length, 0, 'the plan keeps things where they are');
});

test('damaged pieces go to their own area, sorted inside it, and nowhere else', async () => {
  await clearAll();
  await call('/settings', 'PUT', { org_strategy: 'category' });
  const loose = await call('/items', 'POST', { item_no: '3023', color_id: 11, damaged: true });
  assert.equal(loose.item.location, null, 'no damaged area yet, so it waits unsorted');
  assert.match(loose.suggestion.reason, /damaged area/);
  await call('/storage/bulk', 'POST', { name: 'Good', rows: 1, cols: 3 });
  const area = await call('/storage/bulk', 'POST', { name: 'Damaged', rows: 1, cols: 3 });
  const root = (await call('/storage')).find((u) => u.name === 'Damaged' && !u.parent_id);
  await call(`/storage/${root.id}`, 'PUT', { is_damaged_bin: true });
  const p = await call('/items', 'POST', { item_no: '3020', color_id: 11, damaged: true });
  assert.equal(p.item.location, 'Damaged › Drawer 1');
  assert.equal(p.suggestion.key, 'Plates');
  const h2 = await call('/items', 'POST', { item_no: '3626c', color_id: 3, damaged: true });
  assert.equal(h2.item.location, 'Damaged › Drawer 2', 'damaged heads get their own drawer in the damaged area');
  const ok = await call('/items', 'POST', { item_no: '3022', color_id: 11 });
  assert.equal(ok.item.location, 'Good › Drawer 1', 'good plates never go into the damaged area');
  const p2 = await call('/items', 'POST', { item_no: '3710', color_id: 11, damaged: true });
  assert.equal(p2.item.location, 'Damaged › Drawer 1');
});

test('pieces in the same condition are grouped together', async () => {
  await clearAll();
  await call('/settings', 'PUT', { org_strategy: 'category', group_condition: true });
  await call('/storage/bulk', 'POST', { name: 'Cond', rows: 1, cols: 4 });
  const a = await call('/items', 'POST', { item_no: '3023', color_id: 11 });
  const b = await call('/items', 'POST', { item_no: '3020', color_id: 5, condition: 'good' });
  const c = await call('/items', 'POST', { item_no: '3710', color_id: 1, condition: 'good' });
  const d = await call('/items', 'POST', { item_no: '3023', color_id: 11, condition: 'good' });
  assert.equal(a.item.location, 'Cond › Drawer 1');
  assert.equal(b.suggestion.key, 'Plates, good condition');
  assert.equal(b.item.location, 'Cond › Drawer 2');
  assert.equal(c.item.location, 'Cond › Drawer 2', 'good plates go together');
  assert.equal(d.item.location, 'Cond › Drawer 2', 'a good copy does not merge into the used lot');
  await call('/settings', 'PUT', { group_condition: false });
  const e = await call('/suggest', 'POST', { item_no: '3022', color_id: 11, condition: 'good' });
  assert.equal(e.key, 'Plates');
  await call('/settings', 'PUT', { group_condition: true });
  const meta = await call('/meta');
  assert.ok(meta.colors.length > 100, 'BrickLink color list');
  assert.ok(meta.color_groups.some((g) => g.family === 'Transparent'));
});

test('orders: pick list, shipping takes stock out, tracking, labels and receiving', async () => {
  const stock = await call('/items', 'POST', { item_no: '3001', color_id: 5, qty: 10 });
  const sale = await call('/orders', 'POST', { direction: 'sale', platform: 'BrickLink', order_no: 'A-1', name: 'Pat Doe', address: 'Pat Doe\n1 Main St\nSpringfield', items: [{ item_id: stock.item.id, qty: 4, unit_price: 0.25 }] });
  assert.equal(sale.items[0].location, stock.item.location, 'the pick list says which drawer');
  assert.equal(sale.subtotal, 1);
  const t = await call(`/orders/${sale.id}`, 'PUT', { tracking_no: '1Z999AA10123456784' });
  assert.equal(t.tracking.carrier, 'UPS');
  assert.match(t.tracking.url, /ups\.com/);
  const shipped = await call(`/orders/${sale.id}/status`, 'POST', { status: 'shipped', push: false });
  assert.equal(shipped.order.status, 'shipped');
  assert.equal((await call(`/items/${stock.item.id}`)).qty, 6, 'shipping took 4 out of inventory');
  await call(`/orders/${sale.id}/status`, 'POST', { status: 'delivered', push: false });
  assert.equal((await call(`/items/${stock.item.id}`)).qty, 6, 'stock is only taken once');
  for (const doc of ['label.pdf?size=4x6', 'label.pdf?size=avery5163', 'slip.pdf']) {
    const r = await fetch(`${base}/orders/${sale.id}/${doc}`);
    assert.equal(r.headers.get('content-type'), 'application/pdf');
    assert.equal(Buffer.from(await r.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
  }
  const buy = await call('/orders', 'POST', { direction: 'purchase', order_no: 'B-7', name: 'A seller', items: [{ kind: 'part', item_no: '3626c', color_id: 3, qty: 5, unit_price: 0.1 }] });
  assert.equal(buy.status, 'ordered');
  const got = await call(`/orders/${buy.id}/status`, 'POST', { status: 'received' });
  assert.equal(got.putaway.length, 1);
  assert.ok(got.putaway[0].location, 'received pieces get a drawer');
  const open = await call('/orders?status=open');
  assert.ok(!open.some((o) => o.id === sale.id));
});

test('code 128 barcode has the right shape', async () => {
  const { code128 } = await import('../src/orders.js');
  const p = code128('1Z999');
  assert.ok(p.startsWith('211214'), 'start B');
  assert.ok(p.endsWith('2331112'), 'stop');
  assert.equal(p.length, 6 * 7 + 7);
});

test('BrickLink catalog built into the app finds BrickLink minifig numbers with theme and year', async () => {
  const { catalogFind, catalogStats } = await import('../src/partsdb.js');
  const f = catalogFind('minifig', 'cty0001');
  assert.equal(f.source, 'BrickLink');
  assert.equal(f.theme, 'Town');
  assert.equal(f.year, 2005);
  assert.ok(catalogStats().bricklink_builtin.minifigs > 15000);
});

test('old part numbers find the part BrickLink lists them under now', async () => {
  const r = await call('/catalog/resolve?q=3069b');
  assert.equal(r.item_no, '3069');
  assert.equal(r.source, 'BrickLink');
  const head = await call('/catalog/resolve?q=3626cpb0300');
  assert.equal(head.item_no, '3626pb0300');
  const added = await call('/items', 'POST', { item_no: '3069b', color_id: 11, place: false });
  assert.equal(added.item.name, 'Tile 1 x 2');
  assert.equal(added.item.item_no, '3069');
});

test('Claude designs a storage plan sized to the pieces you have', async () => {
  const plan = await call('/organize/design', 'POST', { goals: 'I sell on BrickLink' });
  assert.equal(plan.groups.length, 2);
  const plates = plan.preview.find((g) => g.name === 'Plates');
  const owned = (await call('/items')).filter((i) => i.kind === 'part' && /^Plate\b/.test(i.name || ''));
  assert.equal(plates.pieces, owned.reduce((n, i) => n + i.qty, 0), 'the preview counts the plates you own');
  assert.equal(plates.drawers, new Set(owned.map((i) => i.color_name)).size, 'one drawer per plate color');
  await call('/organize/custom', 'PUT', plan);
  const moves = await call('/organize/plan?strategy=custom');
  const keys = new Set([...moves.moves, ...moves.unplaced].map((m) => m.key));
  assert.ok([...keys].some((k) => k.startsWith('Plates, ')), 'plates are split by color');
  const saved = await call('/organize/custom');
  assert.equal(saved.summary, plan.summary);
});

test('you describe the storage you want, and saying yes to the plan adds the cabinets once', async () => {
  const roots = async () => (await call('/storage')).filter((u) => !u.parent_id).map((u) => u.name);
  const before = await roots();
  const plan = await call('/organize/design', 'POST', { goals: 'I have two cabinets. Keep minifig parts apart.' });
  assert.match(JSON.stringify(fakeRequests.at(-1).messages), /Keep minifig parts apart/);
  assert.equal(plan.asked, 'I have two cabinets. Keep minifig parts apart.');
  assert.equal(plan.cabinets[1].cols, 50, 'sizes stay within what a cabinet can be');
  assert.deepEqual(await roots(), before, 'nothing is added before you say yes');

  const changed = await call('/organize/design', 'POST', { goals: 'Put plates by size.', current: plan });
  const sent = JSON.stringify(fakeRequests.at(-1).messages);
  assert.match(sent, /The plan you made for them/);
  assert.match(sent, /Put plates by size/);
  assert.equal(changed.asked, `${plan.asked}\nPut plates by size.`);

  assert.equal((await call('/organize/custom', 'PUT', changed)).added, 2);
  assert.deepEqual((await roots()).sort(), [...before, 'Left cabinet', 'Repair box'].sort());
  const saved = await call('/organize/custom');
  assert.equal(saved.asked, changed.asked);
  await call('/organize/custom', 'PUT', saved);
  assert.equal((await roots()).length, before.length + 2, 'saving the plan again adds nothing');
});

test('fees: estimates per sale, what you type wins, and a real bill replaces the month it covers', async () => {
  const { bricklinkFee } = await import('../src/orders.js');
  assert.deepEqual([100, 500, 800, 1500].map(bricklinkFee), [3, 15, 21, 30], 'BrickLink fee table');
  const sale = (b) => call('/orders', 'POST', { direction: 'sale', platform: 'BrickLink', status: 'paid', ordered_at: '2019-03-10', total: 110, items: [{ item_no: '3001', qty: 10, unit_price: 10 }], ...b });
  const a = await sale({});
  assert.deepEqual([a.fees.platform, a.fees.payment, a.fees.kept], [3, 4.33, 102.67]);
  assert.equal((await sale({ payment_method: 'Cash', ordered_at: '2019-04-01' })).fees.payment, 0);
  assert.equal((await sale({ status: 'pending' })).fees, null, 'nothing before the buyer pays');
  await sale({ status: 'cancelled' });
  const typed = await call(`/orders/${a.id}`, 'PUT', { fee_payment: 4 });
  assert.equal(typed.fees.payment, 4);
  assert.equal(typed.fees.payment_estimated, false);

  let r = await call('/fees?year=2019');
  assert.equal(r.months[2].orders, 1);
  assert.equal(r.totals.total, 10);
  assert.equal(r.totals.estimated, true);
  await call('/fees', 'POST', { kind: 'bricklink', date: '2019-03', amount: 2.5 });
  const { id } = await call('/fees', 'POST', { kind: 'other', date: '2019-03-20', label: 'Mailers', amount: 8 });
  r = await call('/fees?year=2019');
  assert.equal(r.months[2].bricklink, 2.5, 'the bill replaces the estimate');
  assert.equal(r.totals.total, 17.5);
  assert.equal((await call('/export.json')).fees.length, 2, 'backups include fees');
  await call(`/fees/${id}`, 'DELETE');
  assert.equal((await call('/fees?year=2019')).totals.total, 9.5);
  assert.equal((await call('/fees/rates', 'PUT', { payment_pct: 2.99 })).payment_fixed, 0.49);
});
