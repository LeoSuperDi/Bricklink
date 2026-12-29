// Encryption on disk, the recovery code, who may talk to the app, and the look-only PayPal link.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brickvault-security-'));
const file = path.join(dataDir, 'brickvault.sqlite');
// Stands in for the macOS Keychain; `denied` is someone pressing Deny.
let denied = false;
const codec = {
  encrypt: (s) => { if (denied) throw new Error('denied'); return Buffer.from(s).reverse().toString('base64'); },
  decrypt: (s) => { if (denied) throw new Error('denied'); return Buffer.from(s, 'base64').reverse().toString(); },
};
const token = 'window-token';
let app; let startServer; let paypal; let code;
const paypalCalls = []; let scope = 'https://uri.paypal.com/services/reporting/search/read'; let transactions = [];

const start = async (extra = {}) => { app = await startServer({ port: 0, dataDir, codec, token, scheduler: false, ...extra }); };
const raw = (p, { method = 'GET', body, headers = {} } = {}) => fetch(app.url + p, { method, headers: { 'x-brickvault': token, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
const call = async (p, method, body) => { const r = await raw('/api' + p, { method, body }); const j = await r.json(); if (!r.ok) throw new Error(j.error); return j; };
const onDisk = () => fs.readFileSync(file).toString('latin1');

before(async () => {
  paypal = http.createServer((req, res) => {
    paypalCalls.push(`${req.method} ${req.url}`);
    const send = (s, j) => res.writeHead(s, { 'Content-Type': 'application/json' }).end(JSON.stringify(j));
    if (req.url === '/v1/oauth2/token') {
      const ok = req.headers.authorization === `Basic ${Buffer.from('test-id:test-secret').toString('base64')}`;
      return send(ok ? 200 : 401, ok ? { access_token: 't', scope } : { error: 'invalid_client' });
    }
    const q = new URL(req.url, 'http://x').searchParams;
    assert.ok(Date.parse(q.get('end_date')) - Date.parse(q.get('start_date')) <= 31 * 864e5, 'PayPal allows 31 days at most');
    const inside = transactions.filter((t) => Date.parse(t.transaction_initiation_date) >= Date.parse(q.get('start_date')) && Date.parse(t.transaction_initiation_date) < Date.parse(q.get('end_date')));
    return send(200, { transaction_details: inside.map((t) => ({ transaction_info: t })), total_pages: 1 });
  }).listen(0, '127.0.0.1');
  await new Promise((r) => paypal.once('listening', r));
  process.env.PAYPAL_API_BASE = `http://127.0.0.1:${paypal.address().port}`;
  ({ startServer } = await import('../src/server.js'));
  await start();
});
after(() => { app?.close(); paypal?.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

test('only the app’s own window can talk to it', async () => {
  assert.equal((await raw('/api/items')).status, 200);
  assert.equal((await fetch(app.url + '/api/items')).status, 403, 'another program, without the token');
  assert.equal((await raw('/api/items', { headers: { Origin: 'https://evil.example' } })).status, 403, 'another web page');
  assert.equal((await raw('/api/items', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  const rebound = await new Promise((r) => http.get({ port: app.port, host: '127.0.0.1', path: '/api/items', headers: { Host: 'evil.example', 'x-brickvault': token } }, (x) => r(x.statusCode)));
  assert.equal(rebound, 403, 'a web address pointed at this Mac');
});

test('nothing is encrypted until the recovery code is typed back, then nothing is readable', async () => {
  await call('/orders', 'POST', { direction: 'sale', name: 'Buyer Testperson', address: '1 Plastic Way', items: [{ item_no: '3001', qty: 1 }] });
  const { item } = await call('/items', 'POST', { kind: 'part', item_no: '3001', color_id: 5, qty: 3 });
  const fd = new FormData(); fd.append('image', new Blob([Buffer.from('PHOTO-BYTES-BEFORE')], { type: 'image/png' }), 'a.png');
  assert.ok((await fetch(`${app.url}/api/items/${item.id}/photo`, { method: 'POST', body: fd, headers: { 'x-brickvault': token } })).ok);
  await call('/settings', 'PUT', { bricklink_token: 'super-secret-token' });

  ({ code } = await call('/vault/start', 'POST'));
  assert.match(code, /^([2-9A-HJ-NP-Z]{5}-){4}[2-9A-HJ-NP-Z]{5}$/);
  await assert.rejects(call('/vault/confirm', 'POST', { code: 'WRONG' }), /isn’t the code/);
  assert.equal((await call('/vault')).encrypted, false);
  assert.equal((await call('/vault/confirm', 'POST', { code: code.toLowerCase().replace(/-/g, ' ') })).encrypted, true);

  for (const s of ['Buyer Testperson', 'Plastic Way', 'SQLite format', 'super-secret-token', code]) assert.ok(!onDisk().includes(s), `${s} is not on the disk`);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const photos = fs.readdirSync(path.join(dataDir, 'photos'));
  assert.equal(photos.length, 1);
  assert.ok(!fs.readFileSync(path.join(dataDir, 'photos', photos[0])).includes('PHOTO-BYTES'));
  assert.equal(await (await raw(`/api/items/${item.id}/photo`)).text(), 'PHOTO-BYTES-BEFORE');
});

test('opens by itself with the Keychain, and with the code when the Keychain says no', async () => {
  const has = async () => (await call('/orders')).some((o) => o.name === 'Buyer Testperson');
  app.close(); await start();
  assert.ok(await has());
  app.close();

  denied = true;
  const before = fs.readFileSync(file);
  await assert.rejects(start(), (e) => e.locked);
  await assert.rejects(start({ recoveryCode: 'AAAAA-AAAAA-AAAAA-AAAAA-AAAAA' }), (e) => e.locked);
  assert.deepEqual(fs.readFileSync(file), before, 'a wrong code changes nothing');
  await start({ recoveryCode: code });
  assert.ok(await has());
  const { getSetting } = await import('../src/db.js');
  assert.equal(getSetting('bricklink_token'), 'super-secret-token', 'keys survive too');
  app.close(); denied = false;
  await start({ recoveryCode: code }); app.close();
  await start(); assert.ok(await has(), 'and the Keychain works again');
});

test('a changed file is refused, a new code replaces the old one, a half-finished photo is cleaned up', async () => {
  app.close();
  const good = fs.readFileSync(file);
  const bad = Buffer.from(good); bad[bad.length - 5] ^= 1;
  fs.writeFileSync(file, bad);
  await assert.rejects(start());
  assert.deepEqual(fs.readFileSync(file), bad, 'it is not written over');
  fs.writeFileSync(file, good);
  fs.writeFileSync(path.join(dataDir, 'photos', '9-9.png.new'), 'junk');
  await start();
  assert.ok(!fs.existsSync(path.join(dataDir, 'photos', '9-9.png.new')));

  const old = code;
  ({ code } = await call('/vault/new-code', 'POST', {}));
  await call('/vault/new-code', 'POST', { code });
  const { readHeader, keyFromCode } = await import('../src/vault.js');
  const header = readHeader(fs.readFileSync(file));
  assert.equal(keyFromCode(header, old), null);
  assert.ok(keyFromCode(header, code));
  const [item] = await call('/items');
  assert.equal(await (await raw(`/api/items/${item.id}/photo`)).text(), 'PHOTO-BYTES-BEFORE', 'photos moved to the new key');
});

test('a backup with a password opens only with that password', async () => {
  await assert.rejects(call('/export/locked', 'POST', { password: 'short' }), /8 characters/);
  const backup = await call('/export/locked', 'POST', { password: 'correct horse' });
  assert.ok(!JSON.stringify(backup).includes('Testperson'));
  await assert.rejects(call('/import', 'POST', { ...backup, password: 'wrong horse' }), /doesn’t open/);
  assert.ok((await call('/import', 'POST', { ...backup, password: 'correct horse', replace: true })).ok);
  assert.ok((await call('/orders')).some((o) => o.name === 'Buyer Testperson'));
  assert.ok((await call('/files')).backups.some((b) => b.name.includes('-before')), 'what you had is backed up first');
});

test('the unlock page lets in only the right code', async () => {
  const { askForCode } = await import('../src/unlock.js');
  const ask = await askForCode(async (c) => c === 'RIGHT');
  const post = (c) => fetch(ask.url, { method: 'POST', body: new URLSearchParams({ code: c }) }).then((r) => r.text());
  assert.match(await post('NOPE'), /doesn’t open this data/);
  await post('RIGHT');
  assert.equal(await ask.unlocked, 'RIGHT');
  assert.equal((await fetch(new URL('/', ask.url))).status, 404);
  ask.close();
});

test('PayPal: look only, checks the codes first, fills in real fees without touching what you typed', async () => {
  await assert.rejects(call('/paypal/connect', 'POST', { client_id: 'test-id', secret: 'nope' }), /didn’t accept/);
  const full = scope; scope = 'openid';
  await assert.rejects(call('/paypal/connect', 'POST', { client_id: 'test-id', secret: 'test-secret' }), /Transaction Search is off/);
  scope = full;
  assert.equal((await call('/paypal')).connected, false, 'codes that don’t work are not kept');
  await call('/paypal/connect', 'POST', { client_id: 'test-id', secret: 'test-secret' });

  const day = new Date(Date.now() - 5 * 864e5).toISOString();
  const sale = (b) => call('/orders', 'POST', { direction: 'sale', platform: 'BrickLink', status: 'paid', ordered_at: day.slice(0, 10), items: [{ item_no: '3001', qty: 1, unit_price: 5 }], ...b });
  const byNo = await sale({ order_no: '28112345', total: 20 });
  const byAmount = await sale({ order_no: '28112346', total: 33.33 });
  const typed = await sale({ order_no: '28112347', total: 44, fee_payment: 1 });
  const twinA = await sale({ order_no: '28112348', total: 12 });
  const twinB = await sale({ order_no: '28112349', total: 12 });
  const t = (id, value, fee, more = {}) => ({ transaction_id: id, transaction_amount: { currency_code: 'USD', value }, fee_amount: { currency_code: 'USD', value: fee }, transaction_initiation_date: day, ...more });
  transactions = [t('A', '20.00', '-1.19', { transaction_subject: 'BrickLink Order #28112345' }), t('B', '33.33', '-1.65'), t('C', '44.00', '-2.03'), t('D', '12.00', '-0.91'), t('E', '-50.00', '-1.00'), t('F', '33.33', '-1.65', { transaction_amount: { currency_code: 'EUR', value: '33.33' } })];
  const r = await call('/paypal/sync', 'POST');
  assert.equal(r.matched, 2);
  const fee = async (o) => (await call(`/orders/${o.id}`)).fee_payment;
  assert.deepEqual([await fee(byNo), await fee(byAmount), await fee(typed), await fee(twinA), await fee(twinB)], [1.19, 1.65, 1, null, null], 'two sales for the same amount are left alone');
  assert.equal((await call('/paypal/sync', 'POST')).matched, 0, 'checking again changes nothing');
  assert.deepEqual([...new Set(paypalCalls.map((c) => c.split('?')[0]))].sort(), ['GET /v1/reporting/transactions', 'POST /v1/oauth2/token'], 'it only ever signs in and reads');
  assert.equal((await call('/paypal', 'DELETE')).connected, false);
});

test('files: sizes, clearing leftovers, and going back to a backup', async () => {
  const dir = (d) => path.join(dataDir, d);
  fs.writeFileSync(path.join(dir('photos'), '999-1.png'), 'left behind');
  fs.mkdirSync(dir('image-cache'), { recursive: true }); fs.writeFileSync(path.join(dir('image-cache'), 'a.png'), 'cached');
  let r = await call('/files');
  assert.equal(r.leftover.count, 1);
  assert.equal(r.total, r.parts.reduce((a, p) => a + p.bytes, 0));
  await call('/files/leftovers', 'DELETE'); await call('/files/pictures', 'DELETE');
  r = await call('/files');
  assert.deepEqual([r.leftover.count, r.parts.find((p) => p.id === 'pictures').count, r.parts.find((p) => p.id === 'photos').count], [0, 0, 1], 'the photo in use stays');

  const { setSetting, getSetting } = await import('../src/db.js');
  setSetting('store_synced_once', true);
  const { name } = await call('/files/backups', 'POST');
  assert.ok(!fs.readFileSync(path.join(dir('backups'), name)).includes('SQLite format'), 'backups are encrypted too');
  const orders = (await call('/orders')).length;
  await call('/orders', 'POST', { direction: 'sale', name: 'After the backup', items: [{ item_no: '3001', qty: 1 }] });
  await call('/settings', 'PUT', { bricklink_token: 'newer-token' });
  // Backups follow a new recovery code.
  const { code: c } = await call('/vault/new-code', 'POST', {}); await call('/vault/new-code', 'POST', { code: c }); code = c;
  await call(`/files/backups/${name}/restore`, 'POST');
  assert.equal((await call('/orders')).length, orders);
  assert.equal(getSetting('bricklink_token'), 'newer-token', 'connections stay as they are now');
  assert.equal(getSetting('store_synced_once'), false, 'nothing goes to BrickLink before you check it');
  const undo = (await call('/files')).backups.find((b) => b.kind === 'before');
  await call(`/files/backups/${undo.name}/restore`, 'POST');
  assert.equal((await call('/orders')).length, orders + 1, 'and you can undo it');
  await assert.rejects(call(`/files/backups/${encodeURIComponent('../brickvault.sqlite')}`, 'DELETE'), /isn’t there/);
  assert.ok(fs.existsSync(file));
  await call(`/files/backups/${name}`, 'DELETE');
  app.close(); await start();
  assert.equal((await call('/orders')).length, orders + 1, 'still there after a restart');
  const { dailyBackup, backupNow, filesReport } = await import('../src/files.js');
  dailyBackup(); dailyBackup();
  assert.equal(filesReport().backups.filter((b) => b.kind === 'auto').length, 1, 'one a day');
  for (let i = 0; i < 16; i++) backupNow('auto');
  assert.equal(filesReport().backups.filter((b) => b.kind === 'auto').length, 14);
});
