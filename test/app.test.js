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

test('exports', async () => {
  const xml = await (await fetch(base + '/export/bricklink.xml')).text();
  assert.match(xml, /<ITEMID>10305-1<\/ITEMID>/);
  const csv = await (await fetch(base + '/export.csv')).text();
  assert.match(csv.split('\n')[0], /^kind,item_no/);
});

test('settings hide secrets', async () => {
  await call('/settings', 'PUT', { rebrickable_key: 'abcdef123456' });
  const s = await call('/settings');
  assert.equal(s.rebrickable_key, '••••3456');
  await call('/settings', 'PUT', { rebrickable_key: '••••3456' }); // unchanged mask is ignored
  const meta = await call('/meta');
  assert.equal(meta.keys.rebrickable, true);
  await call('/settings', 'PUT', { rebrickable_key: '' });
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
  assert.equal(a.ranked.length, meta.strategies.length);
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
