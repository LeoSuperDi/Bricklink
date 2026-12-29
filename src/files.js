// What BrickVault keeps on this Mac: how much room it takes, clearing what isn't needed, and backups to go back to.
import fs from 'node:fs';
import path from 'node:path';
import { db, dataFile, vaultStatus, saveSnapshot, restoreSnapshot, setSetting, logActivity } from './db.js';

const root = () => path.dirname(dataFile());
const BACKUP = /^\d{4}-\d{2}-\d{2}-\d{6}-(auto|manual|before)(-\d+)?\.sqlite$/;
const KEEP = { auto: 14, before: 3 }; // the ones you make yourself stay until you delete them
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

const list = (dir) => {
  const d = path.join(root(), dir);
  return !fs.existsSync(d) ? [] : fs.readdirSync(d, { withFileTypes: true }).filter((f) => f.isFile()).map((f) => { const p = path.join(d, f.name); const s = fs.statSync(p); return { name: f.name, path: p, bytes: s.size, at: s.mtime.toISOString() }; });
};
const size = (files) => files.reduce((a, f) => a + f.bytes, 0);
function leftovers() {
  const used = new Set(db.all('SELECT photo FROM items WHERE photo IS NOT NULL').map((r) => r.photo));
  return list('photos').filter((f) => /^\d+-\d+\.\w+$/.test(f.name) && !used.has(f.name));
}
const turn = (f) => Number(/-(\d+)\.sqlite$/.exec(f.name)?.[1] || 1); // made in the same second
const backups = () => list('backups').filter((f) => BACKUP.test(f.name)).sort((a, b) => b.name.slice(0, 17).localeCompare(a.name.slice(0, 17)) || Date.parse(b.at) - Date.parse(a.at) || turn(b) - turn(a));
const kindOf = (name) => BACKUP.exec(name)[1];

export function filesReport() {
  const photos = list('photos'); const pictures = list('image-cache'); const saved = backups(); const extra = leftovers();
  const one = fs.existsSync(dataFile()) ? fs.statSync(dataFile()).size : 0;
  const parts = [
    { id: 'data', label: 'Your inventory, orders and settings', bytes: one, count: 1 },
    { id: 'photos', label: 'Photos you took', bytes: size(photos), count: photos.length },
    { id: 'pictures', label: 'Catalog pictures (downloaded again when needed)', bytes: size(pictures), count: pictures.filter((f) => !f.name.endsWith('.miss')).length },
    { id: 'backups', label: 'Backups', bytes: size(saved), count: saved.length },
  ];
  return {
    folder: root(), encrypted: vaultStatus().encrypted, total: parts.reduce((a, p) => a + p.bytes, 0), parts,
    leftover: { count: extra.length, bytes: size(extra) },
    backups: saved.map(({ name, bytes, at }) => ({ name, bytes, at, kind: kindOf(name) })),
  };
}

export function clearPictures() {
  const all = list('image-cache'); for (const f of all) fs.rmSync(f.path, { force: true });
  return { removed: all.length, bytes: size(all) };
}
export function clearLeftovers() {
  const all = leftovers(); for (const f of all) fs.rmSync(f.path, { force: true });
  return { removed: all.length, bytes: size(all) };
}

export function backupNow(kind = 'manual') {
  const dir = path.join(root(), 'backups');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const d = new Date(); const two = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}-${kind}`;
  let name = `${stamp}.sqlite`;
  for (let i = 2; fs.existsSync(path.join(dir, name)); i++) name = `${stamp}-${i}.sqlite`;
  saveSnapshot(path.join(dir, name));
  if (KEEP[kind]) for (const old of backups().filter((f) => kindOf(f.name) === kind).slice(KEEP[kind])) fs.rmSync(old.path, { force: true });
  return { name };
}
/** One a day while the app is open. */
export function dailyBackup() {
  const last = backups().find((f) => kindOf(f.name) === 'auto');
  if (!last || Date.now() - Date.parse(last.at) > 20 * 3600 * 1000) backupNow('auto');
}
const find = (name) => backups().find((f) => f.name === name) || (() => { throw bad('That backup isn’t there anymore.', 404); })();
export function deleteBackup(name) { fs.rmSync(find(name).path, { force: true }); }
/** Go back to a backup. Today's data is backed up first, and nothing goes to BrickLink until you've checked it. */
export function restoreBackup(name) {
  const f = find(name);
  restoreSnapshot(f.path, () => backupNow('before'));
  setSetting('store_synced_once', false);
  logActivity('import', `Went back to the backup from ${name.slice(0, 10)}`);
}
