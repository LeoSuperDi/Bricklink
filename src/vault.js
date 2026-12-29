// Encryption for everything BrickVault keeps on disk: AES-256-GCM with one random key per person.
// The key is never stored as is. It is locked twice inside the data file: with the macOS Keychain (so the
// app opens on its own) and with a recovery code (for a new Mac, or when the Keychain says no).
import crypto from 'node:crypto';

const FILE_MAGIC = Buffer.from('BRICKVAULT-ENC1\n');
const BLOB_MAGIC = Buffer.from('BVBLOB1\n');
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // no 0/O or 1/I to mix up
const SCRYPT = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };

export function seal(key, data, aad = Buffer.alloc(0)) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(aad);
  const body = Buffer.concat([c.update(data), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
}
export function open(key, box, aad = Buffer.alloc(0)) {
  const d = crypto.createDecipheriv('aes-256-gcm', key, box.subarray(0, 12), { authTagLength: 16 });
  d.setAAD(aad);
  d.setAuthTag(box.subarray(12, 28));
  return Buffer.concat([d.update(box.subarray(28)), d.final()]);
}
const fromPassword = (password, salt) => crypto.scryptSync(password, salt, 32, SCRYPT);

export const newKey = () => crypto.randomBytes(32);
export function newRecoveryCode() {
  const c = [...crypto.randomBytes(25)].map((b) => ALPHABET[b % 32]).join(''); // 125 bits
  return c.match(/.{5}/g).join('-');
}
export const cleanCode = (s) => String(s || '').toUpperCase().replace(/[^0-9A-Z]/g, '');

/** The part of the file that holds the locked copies of the key. */
export function makeHeader(key, code, codec) {
  const salt = crypto.randomBytes(16);
  return {
    recovery: { salt: salt.toString('base64'), key: seal(fromPassword(cleanCode(code), salt), key).toString('base64') },
    keychain: codec ? codec.encrypt(key.toString('base64')) : null,
  };
}
export function keyFromKeychain(header, codec) {
  try { const k = Buffer.from(codec.decrypt(header.keychain), 'base64'); return k.length === 32 ? k : null; } catch { return null; }
}
export function keyFromCode(header, code) {
  try { return open(fromPassword(cleanCode(code), Buffer.from(header.recovery.salt, 'base64')), Buffer.from(header.recovery.key, 'base64')); } catch { return null; }
}

export const isLockedFile = (buf) => buf.subarray(0, FILE_MAGIC.length).equals(FILE_MAGIC);
export function writeLocked(header, key, data) {
  const h = Buffer.from(JSON.stringify(header));
  const len = Buffer.alloc(4); len.writeUInt32BE(h.length);
  const top = Buffer.concat([FILE_MAGIC, len, h]);
  return Buffer.concat([top, seal(key, data, top)]); // the header is checked too, so nobody can swap it
}
function split(buf) {
  const at = FILE_MAGIC.length + 4;
  const end = at + buf.readUInt32BE(FILE_MAGIC.length);
  return { top: buf.subarray(0, end), header: JSON.parse(buf.subarray(at, end).toString()), box: buf.subarray(end) };
}
export const readHeader = (buf) => split(buf).header;
export function readLocked(buf, key) { const { top, box } = split(buf); return open(key, box, top); }

/** Photos: the same key, one file each. Files from before encryption are read as they are. */
export const sealBlob = (key, data) => Buffer.concat([BLOB_MAGIC, seal(key, data, BLOB_MAGIC)]);
export const isBlob = (buf) => buf.subarray(0, BLOB_MAGIC.length).equals(BLOB_MAGIC);
export const openBlob = (key, buf) => open(key, buf.subarray(BLOB_MAGIC.length), BLOB_MAGIC);

/** A backup only its password opens. */
export function lockBackup(json, password) {
  if (String(password || '').length < 8) throw Object.assign(new Error('Use a password of at least 8 characters.'), { status: 400 });
  const salt = crypto.randomBytes(16);
  return { brickvault_locked: 1, salt: salt.toString('base64'), data: seal(fromPassword(String(password), salt), Buffer.from(JSON.stringify(json))).toString('base64') };
}
export function openBackup(file, password) {
  try { return JSON.parse(open(fromPassword(String(password || ''), Buffer.from(file.salt, 'base64')), Buffer.from(file.data, 'base64')).toString()); } catch {
    throw Object.assign(new Error('That password doesn’t open this backup.'), { status: 400 });
  }
}
