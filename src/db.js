// SQLite via sql.js (WASM) — pure JS, so it runs unchanged inside Electron on macOS
// with no native module rebuilds. The DB lives in memory and is flushed to disk
// shortly after every write.
import initSqlJs from 'sql.js';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

import { seal, open, newKey, newRecoveryCode, cleanCode, makeHeader, keyFromKeychain, keyFromCode, isLockedFile, readHeader, readLocked, writeLocked, sealBlob, openBlob, isBlob } from './vault.js';

const require = createRequire(import.meta.url);

let SQL;
let raw;
let dbFile;
let saveTimer = null;
let vaultKey = null; // set while the data on disk is encrypted
let vaultHeader = null;
let pendingCode = null;
let secretCodec = null; // { encrypt(str)->str, decrypt(str)->str } from Electron safeStorage

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS storage_units (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'bin',
  parent_id INTEGER REFERENCES storage_units(id) ON DELETE CASCADE,
  capacity INTEGER NOT NULL DEFAULT 0,
  accepts TEXT NOT NULL DEFAULT 'parts',
  rule TEXT,
  slot_key TEXT,
  slot_strategy TEXT,
  strategy TEXT,
  is_damaged_bin INTEGER NOT NULL DEFAULT 0,
  color TEXT,
  notes TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL DEFAULT 'part',
  item_no TEXT NOT NULL,
  name TEXT,
  color_id INTEGER,
  color_name TEXT,
  category TEXT,
  theme TEXT,
  year INTEGER,
  image_url TEXT,
  qty INTEGER NOT NULL DEFAULT 1,
  condition TEXT NOT NULL DEFAULT 'used',
  sealed INTEGER NOT NULL DEFAULT 0,
  damaged INTEGER NOT NULL DEFAULT 0,
  damage_tags TEXT,
  damage_notes TEXT,
  damage_severity TEXT,
  storage_id INTEGER REFERENCES storage_units(id) ON DELETE SET NULL,
  from_set TEXT,
  purchase_price REAL,
  purchase_date TEXT,
  current_value REAL,
  value_source TEXT,
  value_updated_at TEXT,
  tags TEXT,
  notes TEXT,
  source TEXT,
  external TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_items_no ON items(kind, item_no, color_id);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  direction TEXT NOT NULL DEFAULT 'sale',
  platform TEXT,
  order_no TEXT,
  external_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  name TEXT,
  address TEXT,
  email TEXT,
  ordered_at TEXT,
  shipped_at TEXT,
  delivered_at TEXT,
  carrier TEXT,
  tracking_no TEXT,
  shipping_cost REAL,
  total REAL,
  notes TEXT,
  stock_done INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  item_id INTEGER REFERENCES items(id) ON DELETE SET NULL,
  kind TEXT NOT NULL DEFAULT 'part',
  item_no TEXT NOT NULL,
  name TEXT,
  color_id INTEGER,
  color_name TEXT,
  condition TEXT NOT NULL DEFAULT 'used',
  qty INTEGER NOT NULL DEFAULT 1,
  unit_price REAL,
  image_url TEXT,
  location TEXT,
  picked INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_items_storage ON items(storage_id);

-- Fees you typed in: a month's real bill from BrickLink or PayPal, or anything else you paid.
CREATE TABLE IF NOT EXISTS fees (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'other',
  label TEXT,
  amount REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS price_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  item_no TEXT NOT NULL,
  date TEXT NOT NULL DEFAULT (date('now')),
  value_new REAL,
  value_used REAL,
  source TEXT,
  color_id INTEGER
);
CREATE INDEX IF NOT EXISTS idx_ph ON price_history(kind, item_no, date);

-- Your BrickLink store: one listing per inventory lot you sell.
CREATE TABLE IF NOT EXISTS listings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL UNIQUE REFERENCES items(id) ON DELETE CASCADE,
  active INTEGER NOT NULL DEFAULT 1,
  keep_qty INTEGER NOT NULL DEFAULT 0,
  price_mode TEXT NOT NULL DEFAULT 'auto',
  manual_price REAL,
  price REAL,
  price_note TEXT,
  hold TEXT,
  flag TEXT,
  bl_inventory_id INTEGER,
  bl_qty INTEGER,
  bl_price REAL,
  bl_description TEXT,
  bl_remarks TEXT,
  bl_sale_rate INTEGER,
  bl_pulled_at TEXT,
  sync_state TEXT,
  sync_error TEXT,
  synced_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_listings_bl ON listings(bl_inventory_id);

-- BrickLink price guide snapshots, one per item, color and condition per day.
CREATE TABLE IF NOT EXISTS market_prices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  item_no TEXT NOT NULL,
  color_id INTEGER NOT NULL DEFAULT -1,
  cond TEXT NOT NULL,
  date TEXT NOT NULL DEFAULT (date('now')),
  status TEXT NOT NULL,
  avg REAL,
  bl_avg REAL,
  bl_qty_avg REAL,
  sales INTEGER,
  units INTEGER,
  ignored INTEGER,
  min REAL,
  max REAL,
  stock_min REAL,
  stock_avg REAL,
  stock_lots INTEGER,
  six_avg REAL,
  recent_avg REAL,
  recent_sales INTEGER,
  used_recent INTEGER,
  UNIQUE(kind, item_no, color_id, cond, date)
);

-- Colors BrickLink knows a part in, so prices for a color it was never made in are ignored.
CREATE TABLE IF NOT EXISTS known_colors (item_no TEXT PRIMARY KEY, colors TEXT NOT NULL, fetched_at TEXT NOT NULL DEFAULT (datetime('now')));

CREATE TABLE IF NOT EXISTS portfolio_snapshots (
  date TEXT PRIMARY KEY, total_value REAL, total_cost REAL, item_count INTEGER
);

CREATE TABLE IF NOT EXISTS wishlist (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL DEFAULT 'set',
  item_no TEXT NOT NULL,
  name TEXT,
  image_url TEXT,
  target_price REAL,
  current_price REAL,
  retail_price REAL,
  retiring TEXT,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  action TEXT NOT NULL,
  detail TEXT
);

-- BrickLink lots whose piece was deleted or sold out here: the next sync takes them down.
CREATE TABLE IF NOT EXISTS orphan_lots (bl_inventory_id INTEGER PRIMARY KEY, bl_qty INTEGER, bl_price REAL, item TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS keep_orphan_lot BEFORE DELETE ON items
WHEN EXISTS (SELECT 1 FROM listings WHERE item_id = OLD.id AND bl_inventory_id IS NOT NULL)
BEGIN
  INSERT OR REPLACE INTO orphan_lots(bl_inventory_id, bl_qty, bl_price, item)
  SELECT bl_inventory_id, bl_qty, bl_price, json_object('kind', OLD.kind, 'item_no', OLD.item_no, 'name', OLD.name, 'color_id', OLD.color_id,
    'color_name', OLD.color_name, 'condition', OLD.condition, 'image_url', OLD.image_url) FROM listings WHERE item_id = OLD.id;
END;
`;

export async function initDb({ dataDir, codec, recoveryCode } = {}) {
  const dir = dataDir || process.env.BRICKVAULT_DATA || path.resolve('data');
  fs.mkdirSync(dir, { recursive: true });
  dbFile = path.join(dir, 'brickvault.sqlite');
  secretCodec = codec || null;
  const wasmPath = require.resolve('sql.js/dist/sql-wasm.wasm');
  SQL = await initSqlJs({ wasmBinary: fs.readFileSync(wasmPath) });
  let bytes = fs.existsSync(dbFile) ? fs.readFileSync(dbFile) : null;
  vaultKey = null; vaultHeader = null; pendingCode = null;
  if (bytes && isLockedFile(bytes)) {
    vaultHeader = readHeader(bytes);
    vaultKey = codec && vaultHeader.keychain ? keyFromKeychain(vaultHeader, codec) : null;
    if (!vaultKey && recoveryCode) {
      vaultKey = keyFromCode(vaultHeader, recoveryCode);
      // Opened with the code: let this Mac's Keychain open it next time.
      if (vaultKey && codec) try { vaultHeader = { ...vaultHeader, keychain: codec.encrypt(vaultKey.toString('base64')) }; } catch { /* asks for the code again next time */ }
    }
    // Nothing is written until the data has been opened, so a wrong code can never harm it.
    if (!vaultKey) throw Object.assign(new Error('BrickVault’s data is locked. It needs your recovery code.'), { locked: true });
    bytes = readLocked(bytes, vaultKey);
  }
  finishPhotos(dir);
  raw = openRaw(bytes);
  lockSnapshots();
  flush();
  return dbFile;
}

/** A database with today's tables, whatever version of BrickVault made it. */
function openRaw(bytes) {
  const raw = bytes ? new SQL.Database(bytes) : new SQL.Database();
  raw.run('PRAGMA foreign_keys = ON;');
  raw.exec(SCHEMA);
  // Migrations for databases made by older versions.
  const cols = (t) => (raw.exec(`PRAGMA table_info(${t})`)[0]?.values || []).map((r) => r[1]);
  if (!cols('storage_units').includes('strategy')) raw.run('ALTER TABLE storage_units ADD COLUMN strategy TEXT');
  if (!cols('items').includes('photo')) raw.run('ALTER TABLE items ADD COLUMN photo TEXT');
  if (!cols('price_history').includes('color_id')) {
    // Older prices didn't say which color they were for. Where you only have the part in one color, it was that one.
    raw.run('ALTER TABLE price_history ADD COLUMN color_id INTEGER');
    raw.run("UPDATE price_history SET color_id = (SELECT MIN(color_id) FROM items i WHERE i.kind = 'part' AND i.item_no = price_history.item_no) WHERE kind = 'part' AND (SELECT COUNT(DISTINCT color_id) FROM items i WHERE i.kind = 'part' AND i.item_no = price_history.item_no) = 1");
  }
  for (const [c, t] of [['six_avg', 'REAL'], ['recent_avg', 'REAL'], ['recent_sales', 'INTEGER'], ['used_recent', 'INTEGER']]) {
    if (!cols('market_prices').includes(c)) raw.run(`ALTER TABLE market_prices ADD COLUMN ${c} ${t}`);
  }
  for (const [c, t] of [['fee_platform', 'REAL'], ['fee_payment', 'REAL'], ['payment_method', 'TEXT'], ['payment_ref', 'TEXT']]) {
    if (!cols('orders').includes(c)) raw.run(`ALTER TABLE orders ADD COLUMN ${c} ${t}`);
  }
  return raw;
}

export function dataFile() { return dbFile; }

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; flush(); }, 250);
}

export function flush() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  if (!raw || !dbFile) return;
  const data = Buffer.from(raw.export());
  writeSafely(dbFile, vaultKey ? writeLocked(vaultHeader, vaultKey, data) : data);
  // export() resets this pragma in sql.js
  raw.run('PRAGMA foreign_keys = ON;');
}

// Written next to the old file and swapped in only once it is really on the disk. Only your Mac user can read it.
function writeSafely(file, data) {
  const tmp = file + '.tmp';
  const fd = fs.openSync(tmp, 'w', 0o600);
  try { fs.fchmodSync(fd, 0o600); fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

// ---------------------------------------------------------------- encryption
export const vaultStatus = () => ({ available: !!secretCodec, encrypted: !!vaultKey });
/** Step 1: a recovery code to write down. Nothing is encrypted yet. */
export function vaultStart() {
  if (vaultKey) throw Object.assign(new Error('Your data is already encrypted.'), { status: 400 });
  if (!secretCodec) throw Object.assign(new Error('Encryption needs the BrickVault Mac app.'), { status: 400 });
  pendingCode = newRecoveryCode();
  return { code: pendingCode };
}
/** Step 2: they typed the code back, so they have it. Encrypts everything, and checks it opens both ways before the old file goes. */
export function vaultConfirm(code) {
  if (vaultKey || !pendingCode) throw Object.assign(new Error('Start again to get a recovery code.'), { status: 400 });
  if (cleanCode(code) !== cleanCode(pendingCode)) throw Object.assign(new Error('That isn’t the code shown. Check it and type it again.'), { status: 400 });
  useKey(newKey(), pendingCode);
  pendingCode = null;
  logActivity('security', 'Turned on encryption');
  flush();
  return vaultStatus();
}
/** A new code, for when the old one is lost or someone saw it. The old one stops working once this is confirmed. */
export function vaultNewCode(code) {
  if (!vaultKey) throw Object.assign(new Error('Turn on encryption first.'), { status: 400 });
  if (!code) { pendingCode = newRecoveryCode(); return { code: pendingCode }; }
  if (!pendingCode || cleanCode(code) !== cleanCode(pendingCode)) throw Object.assign(new Error('That isn’t the code shown. Check it and type it again.'), { status: 400 });
  useKey(newKey(), pendingCode); // a new key too, so the old code opens nothing written from now on
  pendingCode = null;
  logActivity('security', 'Changed the recovery code');
  flush();
  return vaultStatus();
}
/** Quit half way through encrypting the photos: keep the copy this key opens. */
function finishPhotos(dir) {
  const d = path.join(dir, 'photos');
  if (!fs.existsSync(d)) return;
  for (const f of fs.readdirSync(d).filter((x) => x.endsWith('.new'))) {
    const p = path.join(d, f);
    try { if (!vaultKey) throw new Error('not encrypted'); openBlob(vaultKey, fs.readFileSync(p)); fs.renameSync(p, p.slice(0, -4)); } catch { fs.rmSync(p, { force: true }); }
  }
}
function useKey(key, code) {
  const header = makeHeader(key, code, secretCodec);
  const data = Buffer.from(raw.export());
  raw.run('PRAGMA foreign_keys = ON;');
  const file = writeLocked(header, key, data);
  const byChain = keyFromKeychain(header, secretCodec); const byCode = keyFromCode(header, code);
  if (!byChain || !byCode || !readLocked(file, byChain).equals(data) || !readLocked(file, byCode).equals(data)) {
    throw Object.assign(new Error('Encryption didn’t pass its own check, so nothing was changed.'), { status: 500 });
  }
  const oldKey = vaultKey;
  const secrets = Object.fromEntries([...SECRET_KEYS].map((k) => [k, getSetting(k)]));
  // Photos first, each one under both keys' reach until the data file holds the new key.
  const dir = path.join(path.dirname(dbFile), 'photos');
  const photos = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^\d+-\d+\.\w+$/.test(f)).map((f) => path.join(dir, f)) : [];
  const next = photos.map((f) => { const b = fs.readFileSync(f); return [f, sealBlob(key, isBlob(b) ? openBlob(oldKey, b) : b)]; });
  for (const [f, b] of next) writeSafely(`${f}.new`, b);
  vaultKey = key; vaultHeader = header;
  for (const [k, v] of Object.entries(secrets)) if (v) setSetting(k, v);
  flush();
  for (const [f] of next) fs.renameSync(`${f}.new`, f);
  lockSnapshots();
}

// ---------------------------------------------------------------- backups on this Mac (see files.js)
export function saveSnapshot(file) { flush(); writeSafely(file, fs.readFileSync(dbFile)); }
function readSnapshot(file) {
  const b = fs.readFileSync(file);
  if (!isLockedFile(b)) return b;
  if (vaultKey) try { return readLocked(b, vaultKey); } catch { /* made with an earlier key */ }
  const old = secretCodec && keyFromKeychain(readHeader(b), secretCodec);
  if (!old) throw Object.assign(new Error('This backup can’t be opened with your key.'), { status: 400 });
  return readLocked(b, old);
}
/** With encryption on, every backup is encrypted with the current key too. */
function lockSnapshots() {
  const dir = path.join(path.dirname(dbFile), 'backups');
  if (!vaultKey || !fs.existsSync(dir)) return;
  const top = JSON.stringify(vaultHeader.recovery);
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sqlite')).map((x) => path.join(dir, x))) {
    try {
      const b = fs.readFileSync(f);
      if (isLockedFile(b) && JSON.stringify(readHeader(b).recovery) === top) continue;
      writeSafely(f, writeLocked(vaultHeader, vaultKey, readSnapshot(f)));
    } catch { /* one that can't be opened stays as it is */ }
  }
}
/** Swap in a backup. Your keys and connections stay as they are now. */
export function restoreSnapshot(file, before) {
  const next = openRaw(readSnapshot(file));
  if (next.exec('PRAGMA integrity_check')[0]?.values[0][0] !== 'ok') throw Object.assign(new Error('This backup is damaged, so nothing was changed.'), { status: 400 });
  before();
  const secrets = Object.fromEntries([...SECRET_KEYS].map((k) => [k, getSetting(k)]));
  const old = raw; raw = next; old.close();
  for (const [k, v] of Object.entries(secrets)) setSetting(k, v);
  flush();
}
export const protect = (buf) => (vaultKey ? sealBlob(vaultKey, buf) : buf);
export const unprotect = (buf) => (isBlob(buf) ? openBlob(vaultKey, buf) : buf);

const clean = (params) => params.map((p) => (p === undefined ? null : typeof p === 'boolean' ? (p ? 1 : 0) : p));

// Minimal better-sqlite3-style API on top of sql.js.
export const db = {
  get(sql, ...params) {
    const st = raw.prepare(sql);
    try {
      st.bind(clean(params));
      return st.step() ? st.getAsObject() : undefined;
    } finally { st.free(); }
  },
  all(sql, ...params) {
    const st = raw.prepare(sql);
    const rows = [];
    try {
      st.bind(clean(params));
      while (st.step()) rows.push(st.getAsObject());
    } finally { st.free(); }
    return rows;
  },
  run(sql, ...params) {
    raw.run(sql, clean(params));
    const id = raw.exec('SELECT last_insert_rowid() AS id')[0]?.values[0][0];
    const changes = raw.getRowsModified();
    scheduleSave();
    return { lastInsertRowid: id, changes };
  },
  transaction(fn) {
    raw.run('BEGIN');
    try { const r = fn(); raw.run('COMMIT'); scheduleSave(); return r; }
    catch (e) { try { raw.run('ROLLBACK'); } catch { /* SQLite already rolled back */ } throw e; }
  },
};

const SECRET_KEYS = new Set(['anthropic_key', 'paypal_client_id', 'paypal_secret',
  'bricklink_consumer_key', 'bricklink_consumer_secret', 'bricklink_token', 'bricklink_token_secret']);

export function getSetting(key, fallback = null) {
  const row = db.get('SELECT value FROM settings WHERE key = ?', key);
  if (!row) return fallback;
  let v;
  try { v = JSON.parse(row.value); } catch { return fallback; }
  if (SECRET_KEYS.has(key) && v && typeof v === 'object' && v.box) {
    try { v = open(vaultKey, Buffer.from(v.box, 'base64'), Buffer.from(key)).toString(); } catch { v = null; }
  } else if (SECRET_KEYS.has(key) && v && typeof v === 'object' && v.enc) {
    try { v = secretCodec ? secretCodec.decrypt(v.enc) : null; } catch { v = null; }
  }
  return v ?? fallback;
}

export function setSetting(key, value) {
  let v = value;
  if (SECRET_KEYS.has(key) && value && vaultKey) v = { box: seal(vaultKey, Buffer.from(String(value)), Buffer.from(key)).toString('base64') };
  else if (SECRET_KEYS.has(key) && value && secretCodec) v = { enc: secretCodec.encrypt(String(value)) };
  db.run('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    key, JSON.stringify(v));
}

export function isSecretKey(key) { return SECRET_KEYS.has(key); }

export function logActivity(action, detail) {
  db.run('INSERT INTO activity(action, detail) VALUES(?, ?)', action, detail ?? null);
}

const JSON_FIELDS = ['damage_tags', 'tags', 'external', 'rule'];
export function hydrate(row) {
  if (!row) return row;
  const out = { ...row };
  for (const f of JSON_FIELDS) {
    if (f in out) {
      try { out[f] = out[f] ? JSON.parse(out[f]) : (f === 'rule' || f === 'external' ? null : []); }
      catch { out[f] = null; }
    }
  }
  for (const b of ['damaged', 'sealed', 'is_damaged_bin']) if (b in out) out[b] = !!out[b];
  return out;
}
