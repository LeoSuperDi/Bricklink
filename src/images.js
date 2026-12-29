// Pictures: a local cache for catalog images (BrickLink, and Rebrickable for the built-in catalog) so they load fast and keep
// working offline, and your own photos of each piece.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { dataFile, db, protect, unprotect } from './db.js';

const HOSTS = new Set(['img.bricklink.com', 'cdn.rebrickable.com', 'storage.googleapis.com', 'images.brickset.com']);
const MISS_TTL = 3 * 24 * 3600 * 1000; // try a missing image again after 3 days
const inflight = new Map();

const dir = (name) => {
  const d = path.join(path.dirname(dataFile()), name);
  fs.mkdirSync(d, { recursive: true });
  return d;
};

// Other places the same picture may be, tried in order when the first is missing.
function candidates(url) {
  const out = [url];
  const pn = /^https:\/\/img\.bricklink\.com\/ItemImage\/PN\/(\d+)\/(.+)\.png$/.exec(url);
  // Only colorless fallbacks for parts: BrickLink's large photo can show the part in another color.
  if (pn) out.push(...(pn[1] === '0' ? [`https://img.bricklink.com/ItemImage/PL/${pn[2]}.png`] : []), `https://img.bricklink.com/ItemImage/PN/0/${pn[2]}.png`);
  const mn = /^https:\/\/img\.bricklink\.com\/ItemImage\/MN\/0\/(.+)\.png$/.exec(url);
  if (mn) out.push(`https://img.bricklink.com/ItemImage/ML/${mn[1]}.png`, `https://cdn.rebrickable.com/media/sets/${mn[1]}.jpg`);
  const sn = /^https:\/\/img\.bricklink\.com\/ItemImage\/SN\/0\/(.+)\.png$/.exec(url);
  if (sn) out.push(`https://img.bricklink.com/ItemImage/SL/${sn[1]}.png`, `https://cdn.rebrickable.com/media/sets/${sn[1]}.jpg`);
  return out;
}

const TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

/** Returns { file, type } for a cached copy of the image, downloading it the first time, or null. */
export async function cachedImage(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'https:' || !HOSTS.has(u.hostname)) return null;
  const key = crypto.createHash('sha1').update(url).digest('hex');
  const base = path.join(dir('image-cache'), key);
  for (const ext of Object.keys(TYPES)) if (fs.existsSync(`${base}.${ext}`)) return { file: `${base}.${ext}`, type: TYPES[ext] };
  if (fs.existsSync(`${base}.miss`) && Date.now() - fs.statSync(`${base}.miss`).mtimeMs < MISS_TTL) return null;
  if (inflight.has(key)) return inflight.get(key);
  const job = (async () => {
    let offline = false;
    for (const c of candidates(url)) {
      try {
        const res = await fetch(c, { headers: { 'User-Agent': 'BrickVault/1.0' }, signal: AbortSignal.timeout(15000) });
        const type = (res.headers.get('content-type') || '').split(';')[0];
        if (!res.ok || !type.startsWith('image/')) continue;
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length < 100) continue; // BrickLink sends a tiny placeholder for some missing images
        const ext = Object.entries(TYPES).find(([, t]) => t === type)?.[0] || 'png';
        fs.writeFileSync(`${base}.${ext}`, buf);
        return { file: `${base}.${ext}`, type };
      } catch { offline = true; /* no connection: try the next one, but don't remember it as missing */ }
    }
    if (!offline) fs.writeFileSync(`${base}.miss`, '');
    return null;
  })().finally(() => inflight.delete(key));
  inflight.set(key, job);
  return job;
}

// ---------------------------------------------------------------- your own photos
const PHOTO_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/gif': 'gif' };

export function savePhoto(itemId, buffer, mimetype) {
  const ext = PHOTO_EXT[mimetype] || 'jpg';
  // The id comes from the URL: keep only its number so the file name stays inside the photos folder.
  const name = `${parseInt(itemId, 10) || 0}-${Date.now()}.${ext}`;
  removePhoto(itemId);
  fs.writeFileSync(path.join(dir('photos'), name), protect(buffer), { mode: 0o600 });
  db.run("UPDATE items SET photo = ?, updated_at = datetime('now') WHERE id = ?", name, itemId);
  return name;
}

export function photoFile(itemId) {
  const r = db.get('SELECT photo FROM items WHERE id = ?', itemId);
  if (!r?.photo) return null;
  const f = path.join(dir('photos'), path.basename(r.photo));
  return fs.existsSync(f) ? f : null;
}

export const readPhoto = (file) => unprotect(fs.readFileSync(file));

export function removePhoto(itemId) {
  const f = photoFile(itemId);
  if (f) fs.rmSync(f, { force: true });
  db.run('UPDATE items SET photo = NULL WHERE id = ?', itemId);
}
