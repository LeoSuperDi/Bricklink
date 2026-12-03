// Printable drawer stickers (PDF) sized for common label sheets.
import PDFDocument from 'pdfkit';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, hydrate } from './db.js';
import { colorById } from './catalog.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const FONT_DIR = path.join(here, '..', 'assets', 'fonts');
const IN = 72;
const MM = 72 / 25.4;
const LETTER = [8.5 * IN, 11 * IN];
const A4 = [210 * MM, 297 * MM];

// cols x rows of w x h labels, first label at (left, top), with gaps between labels.
export const SHEETS = {
  avery5160: { name: 'Avery 5160 / 8160, 1 x 2⅝ in, 30 per sheet', page: LETTER, cols: 3, rows: 10, w: 2.625 * IN, h: 1 * IN, left: 0.1875 * IN, top: 0.5 * IN, gapX: 0.125 * IN, gapY: 0 },
  avery5167: { name: 'Avery 5167 / 8167, ½ x 1¾ in, 80 per sheet (small drawers)', page: LETTER, cols: 4, rows: 20, w: 1.75 * IN, h: 0.5 * IN, left: 0.28125 * IN, top: 0.5 * IN, gapX: 0.3 * IN, gapY: 0 },
  avery5163: { name: 'Avery 5163 / 8163, 2 x 4 in, 10 per sheet (bins and tubs)', page: LETTER, cols: 2, rows: 5, w: 4 * IN, h: 2 * IN, left: 0.15625 * IN, top: 0.5 * IN, gapX: 0.1875 * IN, gapY: 0 },
  l7160: { name: 'Avery L7160, 63.5 x 38.1 mm, 21 per A4 sheet', page: A4, cols: 3, rows: 7, w: 63.5 * MM, h: 38.1 * MM, left: 7.2 * MM, top: 15.15 * MM, gapX: 2.5 * MM, gapY: 0 },
  l7651: { name: 'Avery L7651, 38.1 x 21.2 mm, 65 per A4 sheet (small drawers)', page: A4, cols: 5, rows: 13, w: 38.1 * MM, h: 21.2 * MM, left: 4.67 * MM, top: 10.7 * MM, gapX: 2.5 * MM, gapY: 0 },
  plain: { name: 'Plain paper with cut lines, 24 per Letter sheet', page: LETTER, cols: 3, rows: 8, w: 2.5 * IN, h: 1.25 * IN, left: 0.5 * IN, top: 0.5 * IN, gapX: 0, gapY: 0, cut: true },
  plain_a4: { name: 'Plain paper with cut lines, 24 per A4 sheet', page: A4, cols: 3, rows: 8, w: 63 * MM, h: 33 * MM, left: 10.5 * MM, top: 16.5 * MM, gapX: 0, gapY: 0, cut: true },
};

const ruleText = (r) => Object.entries(r || {}).filter(([, v]) => v).map(([k, v]) => (k === 'name_contains' ? `“${v}”` : String(v))).join(', ');

/**
 * Work out the stickers: which units, what number each gets, and what it says.
 * scope: 'all' | 'labeled' | 'cab:<id>'; numbering: 'name' | 'sequential' | 'cabinet'.
 */
export function stickerList({ scope = 'all', numbering = 'name' } = {}) {
  const all = db.all('SELECT * FROM storage_units ORDER BY sort_order, id').map(hydrate);
  const byId = new Map(all.map((u) => [u.id, u]));
  const hasKids = new Set(all.filter((u) => u.parent_id).map((u) => u.parent_id));
  const rootOf = (u) => { let r = u; let g = 0; while (r.parent_id && byId.get(r.parent_id) && g++ < 20) r = byId.get(r.parent_id); return r; };
  const roots = all.filter((u) => !u.parent_id);
  const rootIndex = new Map(roots.map((r, i) => [r.id, i + 1]));
  // Leaves in the same order as the storage page: cabinet by cabinet.
  const leaves = roots.flatMap((r) => (hasKids.has(r.id) ? all.filter((u) => !hasKids.has(u.id) && rootOf(u).id === r.id && u.id !== r.id) : [r]));
  let list = leaves;
  if (scope === 'labeled') list = leaves.filter((u) => u.slot_key || u.is_damaged_bin || (u.rule && Object.keys(u.rule).length));
  else if (String(scope).startsWith('cab:')) list = leaves.filter((u) => rootOf(u).id === Number(String(scope).slice(4)));

  const colorsOf = (id) => db.all('SELECT DISTINCT color_id FROM items WHERE storage_id = ? AND color_id IS NOT NULL LIMIT 10', id)
    .map((r) => colorById(r.color_id)?.hex).filter(Boolean);
  const perRoot = new Map();
  return list.map((u, i) => {
    const root = rootOf(u);
    let code;
    if (numbering === 'sequential') code = String(i + 1);
    else if (numbering === 'cabinet') {
      const n = (perRoot.get(root.id) || 0) + 1; perRoot.set(root.id, n);
      code = root.id === u.id ? `${rootIndex.get(root.id)}` : `${rootIndex.get(root.id)}-${String(n).padStart(2, '0')}`;
    } else code = (/([A-Z]?\d+)$/.exec(u.name) || [])[1] || u.name;
    const label = u.is_damaged_bin ? 'Repair bin' : u.rule && Object.keys(u.rule).length ? ruleText(u.rule) : u.slot_key || '';
    return { id: u.id, code, name: u.name, label, cabinet: root.id === u.id ? '' : root.name, damaged: !!u.is_damaged_bin || !!root.is_damaged_bin, colors: colorsOf(u.id) };
  });
}

/** Rename units so their names match the sticker numbers, e.g. "Drawer 1-07". */
export function renameToNumbers(opts) {
  const list = stickerList(opts);
  db.transaction(() => {
    for (const s of list) {
      const base = s.name.replace(/\s*[A-Z]?\d+(-\d+)?$/, '').trim() || 'Drawer';
      db.run('UPDATE storage_units SET name = ? WHERE id = ?', `${base} ${s.code}`, s.id);
    }
  });
  return list.length;
}

// Shrink the font until the text fits on one line.
function fit(doc, text, font, size, maxW, min = 5) {
  doc.font(font);
  let s = size;
  while (s > min && doc.fontSize(s).widthOfString(text) > maxW) s -= 0.5;
  return s;
}

function drawSticker(doc, s, x, y, w, h, show) {
  const pad = Math.max(4, h * 0.1);
  const bar = Math.max(3, h * 0.07);
  doc.save().rect(x + pad * 0.6, y + pad, bar, h - pad * 2).fill(s.damaged ? '#C91A09' : '#1B2A3A').restore();
  const tx = x + pad * 0.6 + bar + pad * 0.8;
  const tw = w - (tx - x) - pad;
  const small = h < 45;
  const hasLabel = show.label && s.label;
  const hasCab = show.cabinet && s.cabinet && !small;
  const hasDots = show.colors && s.colors.length && h >= 40;

  // The number: as big as the space allows.
  const codeMax = h * (hasLabel || hasCab ? (small ? 0.5 : 0.48) : 0.66);
  const codeSize = fit(doc, s.code, 'Heavy', codeMax, hasLabel && small ? tw * 0.42 : tw);
  doc.fillColor('#1B2A3A').font('Heavy').fontSize(codeSize);
  if (small && hasLabel) {
    // Tiny labels: number on the left, label on the right.
    const cw = doc.widthOfString(s.code);
    const cy = y + (h - codeSize * 0.75) / 2 - codeSize * 0.12;
    doc.text(s.code, tx, cy, { lineBreak: false });
    const lx = tx + cw + pad;
    const ls = fit(doc, s.label, 'Text', Math.min(9, h * 0.3), w - (lx - x) - pad, 4);
    doc.font('Text').fontSize(ls).fillColor('#1B2A3A').text(s.label, lx, y + (h - ls) / 2, { width: w - (lx - x) - pad, lineBreak: false, ellipsis: true });
    return;
  }
  let cy = hasLabel || hasCab ? y + pad * 0.7 : y + (h - codeSize * 0.78) / 2 - codeSize * 0.12;
  doc.text(s.code, tx, cy, { lineBreak: false });
  cy += codeSize * 0.98;
  if (hasLabel) {
    const ls = Math.min(fit(doc, s.label, 'Text', h * 0.17, tw, 6), h * 0.17);
    doc.font('Text').fontSize(ls).fillColor('#1B2A3A').text(s.label, tx, cy, { width: tw, height: ls * 1.25, lineBreak: false, ellipsis: true });
    cy += ls * 1.25;
  }
  if (hasCab) {
    const cs = Math.min(h * 0.11, 9);
    doc.font('Text').fontSize(cs).fillColor('#6C6E68').text(s.cabinet, tx, cy, { width: tw * (hasDots ? 0.55 : 1), lineBreak: false, ellipsis: true });
  }
  if (hasDots) {
    const r = Math.max(2.2, h * 0.045);
    let dx = x + w - pad - r;
    const dy = y + h - pad - r;
    for (const hex of s.colors.slice(0, 8)) {
      doc.save().circle(dx, dy, r).lineWidth(0.4).fillAndStroke('#' + hex, '#A0A5A9').restore();
      dx -= r * 2.6;
    }
  }
}

/** Build the PDF and pipe it into `out` (an HTTP response or file stream). */
export function stickersPdf(out, { sheet = 'avery5160', start = 0, show = { label: true, colors: true, cabinet: true }, ...opts } = {}) {
  const spec = SHEETS[sheet] || SHEETS.avery5160;
  const list = stickerList(opts);
  const doc = new PDFDocument({ size: spec.page, margin: 0, autoFirstPage: false, info: { Title: 'BrickVault drawer stickers', Creator: 'BrickVault' } });
  doc.registerFont('Heavy', path.join(FONT_DIR, 'archivo-latin-800-normal.woff'));
  doc.registerFont('Text', path.join(FONT_DIR, 'archivo-latin-500-normal.woff'));
  doc.pipe(out);
  const perPage = spec.cols * spec.rows;
  const skip = Math.max(0, Math.min(Number(start) || 0, perPage - 1));
  const slots = list.length + skip;
  for (let n = 0; n < Math.max(slots, 1); n++) {
    const pos = n % perPage;
    if (pos === 0) {
      doc.addPage();
      if (spec.cut) {
        doc.save().lineWidth(0.5).dash(3, { space: 3 }).strokeColor('#A0A5A9');
        for (let c = 0; c <= spec.cols; c++) doc.moveTo(spec.left + c * spec.w, spec.top).lineTo(spec.left + c * spec.w, spec.top + spec.rows * spec.h).stroke();
        for (let r = 0; r <= spec.rows; r++) doc.moveTo(spec.left, spec.top + r * spec.h).lineTo(spec.left + spec.cols * spec.w, spec.top + r * spec.h).stroke();
        doc.restore();
      }
    }
    if (n < skip) continue;
    const s = list[n - skip];
    if (!s) break;
    const col = pos % spec.cols;
    const row = Math.floor(pos / spec.cols);
    drawSticker(doc, s, spec.left + col * (spec.w + spec.gapX), spec.top + row * (spec.h + spec.gapY), spec.w, spec.h, show);
  }
  doc.end();
  return list.length;
}
