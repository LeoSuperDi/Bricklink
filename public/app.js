// BrickVault front end. Vanilla JS, no build step.

// ---------------------------------------------------------------- helpers
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') for (const [sk, sv] of Object.entries(v)) { if (sk.startsWith('--')) el.style.setProperty(sk, sv); else el.style[sk] = sv; }
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
const $ = (sel, root = document) => root.querySelector(sel);

async function api(path, opts = {}) {
  const init = { ...opts };
  if (opts.body && !(opts.body instanceof FormData)) {
    init.body = JSON.stringify(opts.body);
    init.headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  }
  const res = await fetch('/api' + path, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function toast(msg, err = false) {
  const t = h('div', { class: 'toast' + (err ? ' err' : '') }, msg);
  $('#toasts').append(t);
  setTimeout(() => t.remove(), err ? 7000 : 3500);
}
const fail = (e) => toast(e?.message || String(e), true);
// Any request that fails without its own handler still tells you, instead of failing silently.
window.addEventListener('unhandledrejection', (e) => { e.preventDefault(); fail(e.reason); });

let meta = { colors: [], strategies: [], currency: 'USD', keys: {} };
let storageCache = [];
const loadStorage = async () => { storageCache = await api('/storage'); return storageCache; };

const money = (v, digits) => {
  if (v == null || Number.isNaN(Number(v))) return '–';
  const n = Number(v);
  const d = digits ?? (Math.abs(n) < 1 && n !== 0 ? 3 : 2);
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: meta.currency || 'USD', minimumFractionDigits: Math.min(d, 2), maximumFractionDigits: d }).format(n);
};
const colorHex = (id) => meta.colors.find((c) => c.id === Number(id))?.hex;
const swatch = (item) => (item.color_name ? h('span', { class: 'swatch', style: { background: '#' + (colorHex(item.color_id) || 'ccc') }, title: item.color_name }) : null);
const kindLabel = { part: 'Part', set: 'Set', minifig: 'Minifig', other: 'Other' };
const num = (n) => Number(n || 0).toLocaleString();
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const DAMAGE_TAGS = ['Scratched', 'Cracked', 'Stress marks', 'Bite marks', 'Yellowed', 'Sun faded', 'Worn print', 'Sticker residue',
  'Broken clip or stud', 'Missing pieces', 'Box damage', 'Glued', 'Dirty', 'Marker or paint'];

function spinner(text) { return h('div', { class: 'row muted' }, h('span', { class: 'spinner' }), text || 'Loading'); }

// Catalog pictures go through the app's local cache, so they're fast and work offline once seen.
const imgSrc = (src) => (/^https?:\/\//.test(src || '') ? '/api/img?u=' + encodeURIComponent(src) : src || '');
const itemPic = (r) => (r?.photo ? `/api/items/${r.id}/photo?v=${encodeURIComponent(r.photo)}` : r?.image_url);
const condText = (c) => (meta.conditions || {})[c || 'used'] || 'Used';
// Catalog photos come on a solid white background. Cut it away from the edges in, trim what's left,
// and the piece sits on whatever is behind it instead of in a white box.
const cutouts = new Map(); // picture address -> ready-to-show address
const NO_PICTURE = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 36"><path fill="#a0a5a9" d="M8 6h10v5h12V6h10v5h4v20H4V11h4z"/></svg>');
async function cutout(src) {
  const pic = new Image();
  pic.src = src;
  await pic.decode();
  const k = Math.min(1, 420 / Math.max(pic.naturalWidth, pic.naturalHeight));
  const w = Math.max(1, Math.round(pic.naturalWidth * k)); const ht = Math.max(1, Math.round(pic.naturalHeight * k));
  const c = h('canvas', { width: w, height: ht });
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(pic, 0, 0, w, ht);
  const data = g.getImageData(0, 0, w, ht); const d = data.data;
  const low = (i) => Math.min(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]);
  const clear = (i) => d[i * 4 + 3] < 8 || low(i) >= 249;
  const gone = new Uint8Array(w * ht); const todo = [];
  const visit = (i) => { if (!gone[i] && clear(i)) { gone[i] = 1; todo.push(i); } };
  for (let x = 0; x < w; x++) { visit(x); visit((ht - 1) * w + x); }
  for (let y = 0; y < ht; y++) { visit(y * w); visit(y * w + w - 1); }
  if (!todo.length) return src; // a photo with its own backdrop: leave it as it is
  while (todo.length) {
    const i = todo.pop(); const x = i % w;
    if (x) visit(i - 1);
    if (x < w - 1) visit(i + 1);
    if (i >= w) visit(i - w);
    if (i < w * (ht - 1)) visit(i + w);
  }
  let x0 = w, y0 = ht, x1 = -1, y1 = -1;
  for (let i = 0; i < gone.length; i++) {
    const x = i % w; const y = (i - x) / w;
    if (gone[i]) { d[i * 4 + 3] = 0; continue; }
    // Soften the last bit of white along the edge.
    const edge = (x && gone[i - 1]) || (x < w - 1 && gone[i + 1]) || (y && gone[i - w]) || (y < ht - 1 && gone[i + w]);
    if (edge && low(i) > 215) d[i * 4 + 3] = Math.round(d[i * 4 + 3] * Math.max(0.12, (255 - low(i)) / 40));
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  if (x1 < 0) return src;
  g.putImageData(data, 0, 0);
  const out = h('canvas', { width: x1 - x0 + 1, height: y1 - y0 + 1 });
  out.getContext('2d').drawImage(c, -x0, -y0);
  const blob = await new Promise((done) => { out.toBlob(done); });
  return blob ? URL.createObjectURL(blob) : src;
}
async function showPicture(i, src) {
  if (!cutouts.has(src)) cutouts.set(src, cutout(src).catch(() => null).then((url) => { cutouts.set(src, url); return url; }));
  const url = await cutouts.get(src);
  i.src = url || NO_PICTURE;
  i.classList.toggle('none', !url);
  i.classList.remove('wait');
}
// Pictures load as they come near the screen.
const nearScreen = new IntersectionObserver((seen) => {
  for (const e of seen) if (e.isIntersecting) { nearScreen.unobserve(e.target); showPicture(e.target, e.target.dataset.src); }
}, { rootMargin: '400px' });
function img(src, cls = 'thumb') {
  const url = imgSrc(src);
  const i = h('img', { class: cls, alt: '' });
  if (!url) { i.src = NO_PICTURE; i.classList.add('none'); return i; }
  if (/^\/api\/items\//.test(url)) { i.src = url; i.classList.add('photo'); return i; } // your own photo, as you took it
  const ready = cutouts.get(url);
  if (typeof ready === 'string') { i.src = ready; return i; }
  i.classList.add('wait'); i.dataset.src = url; nearScreen.observe(i);
  return i;
}

const tape = (text, kind = '') => h('span', { class: 'tape ' + kind }, text);

// Line chart. series: [{name, color, points:[{x:'YYYY-MM-DD', y}]}]
function lineChart(series, { height = 220 } = {}) {
  const ns = 'http://www.w3.org/2000/svg';
  const W = 800, H = height, P = { l: 64, r: 8, t: 10, b: 26 };
  const all = series.flatMap((s) => s.points).filter((p) => p.y != null);
  const wrap = h('div', { class: 'chart' });
  if (new Set(all.map((p) => p.x)).size < 2) {
    wrap.append(h('p', { class: 'muted small' }, 'A line appears here once there are values from two different days.'));
    return wrap;
  }
  const xs = all.map((p) => new Date(p.x).getTime());
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  let y0 = Math.min(...all.map((p) => p.y)), y1 = Math.max(...all.map((p) => p.y));
  if (y0 === y1) { y0 -= 1; y1 += 1; }
  const pad = (y1 - y0) * 0.12; y0 = Math.max(0, y0 - pad); y1 += pad;
  const sx = (x) => P.l + ((new Date(x).getTime() - x0) / (x1 - x0 || 1)) * (W - P.l - P.r);
  const sy = (y) => H - P.b - ((y - y0) / (y1 - y0)) * (H - P.t - P.b);
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('preserveAspectRatio', 'none');
  const el = (tag, attrs, text) => { const e = document.createElementNS(ns, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text) e.textContent = text; svg.append(e); return e; };
  for (let i = 0; i <= 3; i++) {
    const y = y0 + ((y1 - y0) * i) / 3;
    el('line', { x1: P.l, x2: W - P.r, y1: sy(y), y2: sy(y), class: 'axis' });
    el('text', { x: P.l - 8, y: sy(y) + 4, 'text-anchor': 'end', class: 'lbl' }, money(y, 0));
  }
  el('text', { x: P.l, y: H - 6, class: 'lbl' }, new Date(x0).toLocaleDateString());
  el('text', { x: W - P.r, y: H - 6, 'text-anchor': 'end', class: 'lbl' }, new Date(x1).toLocaleDateString());
  for (const s of series) {
    const pts = s.points.filter((p) => p.y != null).sort((a, b) => new Date(a.x) - new Date(b.x));
    if (!pts.length) continue;
    el('polyline', { points: pts.map((p) => `${sx(p.x)},${sy(p.y)}`).join(' '), fill: 'none', stroke: s.color, 'stroke-width': 2.5, 'vector-effect': 'non-scaling-stroke', 'stroke-linejoin': 'round' });
  }
  wrap.append(svg, h('div', { class: 'legend' }, series.map((s) => h('span', {}, h('i', { style: { background: s.color } }), s.name))));
  return wrap;
}
const VALUE = '#0055bf', PAID = '#a0a5a9';

function viewHead(title, sub, ...actions) {
  return h('div', { class: 'view-head' }, h('div', {}, h('h1', {}, title), sub ? h('p', {}, sub) : null), actions.filter(Boolean).length ? h('div', { class: 'row' }, actions) : null);
}
function section(title, ...rest) {
  const acts = rest.length && rest[0] instanceof Node && rest[0].dataset?.actions ? rest.shift() : null;
  return h('section', { class: 'card' }, h('div', { class: 'section-title' }, h('h2', {}, title), acts), rest);
}
const actions = (...btns) => { const d = h('div', { class: 'row' }, btns); d.dataset.actions = '1'; return d; };
const fld = (label, el) => h('label', { class: 'field' }, label, el);

// ---------------------------------------------------------------- side sheet
let sheetWait = 0;
let sheetItem = null; // the piece whose sheet was asked for last
function openSheet(content) {
  clearTimeout(sheetWait);
  const show = () => {
    $('#sheet').replaceChildren(h('button', { class: 'btn ghost sm close', onclick: closeSheet }, 'Close'), content);
    $('#sheet').scrollTop = 0;
    document.body.classList.add('sheet-open');
  };
  // Most sheets are ready in a blink: only show "Loading" when one really takes a moment.
  if (content.querySelector?.(':scope > .spinner')) sheetWait = setTimeout(show, 200); else show();
}
function closeSheet() { clearTimeout(sheetWait); sheetItem = null; document.body.classList.remove('sheet-open'); $('tr.sel')?.classList.remove('sel'); }
// A sheet that couldn't load closes instead of spinning forever; the error still shows.
const sheetFailed = (e) => { closeSheet(); throw e; };
$('#sheet-backdrop').addEventListener('click', closeSheet);

// A long list draws the rows you can see and adds more as you scroll, so thousands of lots stay quick.
function rowsInto(body, rows, make) {
  let at = 0;
  const add = (n) => {
    body.append(...rows.slice(at, at + n).map(make));
    at += n;
    if (at < rows.length) more.observe(body.lastElementChild);
  };
  const more = new IntersectionObserver((seen) => { if (seen.some((e) => e.isIntersecting)) { more.disconnect(); add(80); } }, { root: $('#main'), rootMargin: '900px' });
  add(Math.max(80, Math.ceil((scrolls[currentView] || 0) / 50) + 40)); // enough to come back to where you were
  return body;
}

// ---------------------------------------------------------------- cabinet diagram
// Draws the cabinet the target lives in, with the destination drawer pulled out.
function cabinetDiagram(targetId) {
  const target = storageCache.find((u) => u.id === targetId);
  if (!target) return null;
  const siblings = target.parent_id ? storageCache.filter((u) => u.parent_id === target.parent_id && !u.children) : [target];
  const cls = (u) => 'd' + (u.id === targetId ? ' target' : '') + (u.is_damaged_bin ? ' dmgbin' : (u.pieces || u.slot_key) ? ' used' : '');
  if (siblings.length === 1) return h('div', { class: 'cab single' }, h('div', { class: cls(target), title: target.name }));
  const pos = siblings.map((u) => /([A-Z])(\d+)$/.exec(u.name));
  const cab = h('div', { class: 'cab', 'aria-hidden': 'true' });
  if (pos.every(Boolean)) {
    const cols = Math.max(...pos.map((m) => Number(m[2])));
    cab.style.gridTemplateColumns = `repeat(${cols}, auto)`;
    siblings.forEach((u, i) => cab.append(h('div', { class: cls(u), title: u.name, style: { gridRow: pos[i][1].charCodeAt(0) - 64, gridColumn: Number(pos[i][2]) } })));
  } else {
    cab.style.gridTemplateColumns = `repeat(${Math.min(8, siblings.length)}, auto)`;
    siblings.forEach((u) => cab.append(h('div', { class: cls(u), title: u.name })));
  }
  return cab;
}

function putawayBox(s, { done = false } = {}) {
  if (!s) return h('div', { class: 'putaway empty' }, h('div', { class: 'where' }, 'Add a piece to see where it goes.'));
  if (!s.unit) {
    return h('div', { class: 'putaway empty' }, h('div', { class: 'where' }, s.damaged_area ? 'No damaged area yet' : 'No room for it yet'), h('div', { class: 'why' }, s.reason),
      h('div', {}, h('a', { class: 'btn', href: '#/storage' }, 'Add storage')));
  }
  return h('div', { class: 'putaway' + (s.action === 'damaged' || s.damaged_area ? ' dmg' : '') },
    h('div', { class: 'where' }, done ? `Put it in ${s.path}` : s.path),
    cabinetDiagram(s.unit.id),
    h('div', { class: 'why' }, s.reason),
    s.action === 'claim_new' && s.key ? h('div', { class: 'newlabel row' }, `Label this ${s.unit.type}`, tape(s.key)) : null,
    s.alternatives?.length ? h('div', { class: 'small muted' }, `Some are also in ${s.alternatives.map((a) => a.path).join(' and ')}.`) : null);
}

// ---------------------------------------------------------------- color picker
// Colors grouped by family, light to dark. The colors this part actually comes in go first.
const partColorCache = new Map();
function colorPicker(st, onPick) {
  const byId = new Map(meta.colors.map((c) => [c.id, c]));
  let showAll = localStorage.getItem('allColors') === '1';
  let query = '';
  let comesIn = null;
  let usual = null; // the color most of them come in
  const box = h('div', { class: 'cpick' });
  const swatch = (c) => {
    const fam = /^trans/i.test(c.name) ? ' trans' : /pearl|chrome|metallic|silver|gold|copper|brass/i.test(c.name) ? ' metal' : '';
    const b = h('button', { type: 'button', role: 'radio', 'aria-checked': String(Number(st.color_id) === c.id), title: c.name, 'aria-label': c.name,
      class: 'sw' + fam + (Number(st.color_id) === c.id ? ' on' : ''), style: { '--c': '#' + c.hex } });
    b.onclick = () => { onPick(c); render(); };
    return b;
  };
  const search = h('input', { type: 'search', class: 'cpick-find', placeholder: 'Find a color', 'aria-label': 'Find a color', oninput: (e) => { query = e.target.value.trim().toLowerCase(); render(); } });
  const body = h('div', { class: 'cpick-body' });
  const toggle = h('button', { type: 'button', class: 'btn ghost sm', onclick: () => { showAll = !showAll; localStorage.setItem('allColors', showAll ? '1' : '0'); render(); } });
  function render() {
    const rows = [];
    if (query) {
      const hits = meta.colors.filter((c) => c.name.toLowerCase().includes(query));
      rows.push(hits.length ? h('div', { class: 'cpick-row' }, h('span', { class: 'fam' }, `${hits.length} found`), h('div', { class: 'sws' }, hits.map(swatch))) : h('p', { class: 'small muted', style: { margin: 0 } }, 'No color by that name.'));
    } else {
      // Sorted by color family. Without "show all", only the colors this part is made in
      // (or the everyday ones when that isn't known), plus the one already picked.
      const only = !showAll && comesIn?.length ? new Set(comesIn.filter((id) => byId.has(id))) : null;
      const keep = (c) => showAll || c.id === Number(st.color_id) || (only ? only.has(c.id) : c.common);
      if (only) rows.push(h('p', { class: 'small muted cpick-note' }, `The ${only.size} colors this part was made in.`));
      if (usual != null && byId.has(usual)) rows.push(h('div', { class: 'cpick-row usual' }, h('span', { class: 'fam' }, 'Most common'), h('div', { class: 'sws' }, swatch(byId.get(usual)), h('b', {}, byId.get(usual).name))));
      for (const g of meta.color_groups || []) {
        const cs = g.ids.map((id) => byId.get(id)).filter((c) => c && keep(c));
        if (cs.length) rows.push(h('div', { class: 'cpick-row' }, h('span', { class: 'fam' }, g.family), h('div', { class: 'sws' }, cs.map(swatch))));
      }
    }
    body.replaceChildren(...rows);
    toggle.textContent = showAll ? (comesIn?.length ? "Show this part's colors" : 'Show everyday colors only') : `Show all ${meta.colors.length} colors`;
  }
  // Which colors this part comes in, from BrickLink or the built-in catalog.
  const no = (st.kind || 'part') === 'part' ? String(st.item_no || '').trim() : '';
  if (no) {
    const hit = partColorCache.get(no);
    if (hit) { comesIn = hit.ids; usual = hit.common; }
    else api('/catalog/colors/' + encodeURIComponent(no)).then((r) => { partColorCache.set(no, r); comesIn = r.ids; usual = r.common; render(); }).catch(() => {});
  }
  render();
  box.append(h('div', { class: 'row', style: { gap: '8px', flexWrap: 'nowrap' } }, search, toggle), body);
  return box;
}

// ---------------------------------------------------------------- item form
function itemForm(item, { onChange, showStorage = false, storage = [] } = {}) {
  const st = { qty: 1, condition: 'used', kind: 'part', damage_tags: [], ...item };
  const emit = () => onChange?.({ ...st });
  const set = (k, v) => { st[k] = v; emit(); };
  const input = (k, type = 'text', extra = {}) => h('input', { type, value: st[k] ?? '', ...extra, oninput: (e) => set(k, type === 'number' ? (e.target.value === '' ? null : Number(e.target.value)) : e.target.value) });

  const colorName = h('span', { class: 'small muted' }, st.color_name || 'Pick a color');
  const colorGrid = colorPicker(st, (c) => { st.color_id = c.id; st.color_name = c.name; colorName.textContent = c.name; emit(); });

  const tagChips = h('div', { class: 'row', style: { gap: '6px' } }, DAMAGE_TAGS.map((t) => {
    const c = h('button', { type: 'button', class: 'chip toggle' + (st.damage_tags?.includes(t) ? ' on' : '') }, t);
    c.onclick = () => {
      const tags = new Set(st.damage_tags || []);
      tags.has(t) ? tags.delete(t) : tags.add(t);
      st.damage_tags = [...tags]; c.classList.toggle('on'); emit();
    };
    return c;
  }));
  if (st.damaged && !st.damage_severity) st.damage_severity = 'moderate';
  const dmgBox = h('div', { class: 'col', style: { display: st.damaged ? 'flex' : 'none', paddingLeft: '14px', borderLeft: '3px solid var(--red)' } },
    fld('How bad is it?', h('select', { style: { maxWidth: '280px' }, onchange: (e) => set('damage_severity', e.target.value) },
      [['minor', 'Minor: still fine for builds'], ['moderate', 'Moderate: shows on display'], ['severe', 'Severe: parts only or repair']].map(([v, l]) => h('option', { value: v, selected: (st.damage_severity || 'moderate') === v }, l)))),
    tagChips,
    fld('What happened', h('textarea', { rows: 2, placeholder: 'Optional', oninput: (e) => set('damage_notes', e.target.value) }, st.damage_notes || '')));

  const catField = h('div');
  const renderCat = () => catField.replaceChildren(st.kind === 'part'
    ? fld('Category', input('category', 'text', { placeholder: 'Worked out from the name' }))
    : fld('Theme', input('theme', 'text', { placeholder: 'Star Wars, City' })));
  renderCat();
  const partOnly = h('div', { class: 'col', style: { gap: '6px', display: st.kind === 'part' ? '' : 'none' } },
    h('div', { class: 'row', style: { justifyContent: 'space-between' } }, h('span', { class: 'small', style: { fontWeight: 600, color: 'var(--ink-2)' } }, 'Color'), colorName), colorGrid);
  const kindSeg = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Type' }, ['part', 'set', 'minifig', 'other'].map((k) =>
    h('button', { type: 'button', class: st.kind === k ? 'on' : '', onclick: (e) => {
      set('kind', k); e.currentTarget.parentElement.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === e.currentTarget));
      partOnly.style.display = k === 'part' ? '' : 'none'; renderCat();
    } }, kindLabel[k])));

  return h('div', { class: 'col' },
    st.image_url && !showStorage ? h('div', { class: 'row', style: { flexWrap: 'nowrap', justifyContent: 'space-between' } }, kindSeg, img(st.image_url, 'thumb lg')) : kindSeg,
    h('div', { class: 'grid3', style: { gridTemplateColumns: '1fr 2fr' } }, fld('Number', input('item_no', 'text', { placeholder: '3001, 10305, sw0002' })), fld('Name', input('name'))),
    partOnly,
    h('div', { class: 'grid3' },
      fld('How many', input('qty', 'number', { min: 1 })),
      fld('Condition', h('select', { onchange: (e) => set('condition', e.target.value) }, Object.entries(meta.conditions || { used: 'Used', new: 'New' }).map(([v, l]) => h('option', { value: v, selected: (st.condition || 'used') === v }, l)))),
      fld('Paid each', input('purchase_price', 'number', { step: '0.01', min: 0, placeholder: 'Optional' }))),
    h('div', { class: 'grid3' },
      catField,
      fld('From set', input('from_set', 'text', { placeholder: 'Optional' })),
      fld('Tags', h('input', { type: 'text', value: (st.tags || []).join(', '), placeholder: 'Separate with commas', oninput: (e) => set('tags', e.target.value.split(',').map((x) => x.trim()).filter(Boolean)) }))),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: st.damaged, onchange: (e) => { set('damaged', e.target.checked); if (e.target.checked && !st.damage_severity) st.damage_severity = 'moderate'; dmgBox.style.display = e.target.checked ? 'flex' : 'none'; } }),
      h('span', {}, h('b', {}, 'Damaged'), h('span', { class: 'muted' }, ', for example scratched, cracked, chewed or yellowed'))),
    dmgBox,
    showStorage ? fld('Stored in', h('select', { onchange: (e) => set('storage_id', e.target.value ? Number(e.target.value) : null) },
      h('option', { value: '' }, 'Unsorted'), storage.filter((u) => !u.children).map((u) => h('option', { value: u.id, selected: st.storage_id === u.id }, u.path + (u.slot_key ? ` (${u.slot_key})` : ''))))) : null,
    fld('Notes', h('textarea', { rows: 2, placeholder: 'Optional', oninput: (e) => set('notes', e.target.value) }, st.notes || '')));
}

// ================================================================ VIEWS
const views = {};

// ---------------------------------------------------------------- overview
views.dashboard = async (root) => {
  const [sales, st, storage, activity] = await Promise.all([api('/sales?days=30'), api('/store').catch(() => null), loadStorage(), api('/activity')]);
  const days = sales.days;
  const sum = (list) => ({ sales: list.reduce((n, d) => n + d.sales, 0), orders: list.reduce((n, d) => n + d.orders, 0), items: list.reduce((n, d) => n + d.items, 0) });
  const sm = st?.summary;
  root.append(viewHead('Dashboard', null, h('a', { class: 'btn primary', href: '#/scan' }, 'Add pieces')));

  const line = (label, x) => h('tr', {}, h('th', { scope: 'row' }, label), h('td', {}, money(x.sales, 2)), h('td', {}, num(x.orders)), h('td', {}, num(x.items)));
  const sums = h('table', { class: 'sums' }, h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'Sales'), h('th', {}, 'Orders'), h('th', {}, 'Pieces'))),
    h('tbody', {}, line('Today', sum(days.slice(-1))), line('Yesterday', sum(days.slice(-2, -1))), line('Last 7 days', sum(days.slice(-7))), line('Last 30 days', sum(days))));

  const todo = [];
  const act = (text, href) => h('a', { class: 'btn sm', href }, text);
  if (sales.to_ship) todo.push([`${plural(sales.to_ship, 'order')} to pack and ship`, act('Open orders', '#/orders')]);
  if (sm?.alerts) todo.push([`${plural(sm.alerts, 'piece')} jumped in price`, act('Set prices', '#/store')]);
  if (sm?.changes && !sm.synced_once && sm.keys) todo.push([`${plural(sm.changes, 'change')} to check before the first BrickLink sync`, act('Check them', '#/store')]);
  if (sm?.unlisted) todo.push([`${plural(sm.unlisted, 'lot')} in stock but not for sale`, act('List them', '#/store')]);
  for (const u of storage.filter((x) => !x.children && x.capacity && x.pieces / x.capacity >= 0.85)) todo.push([`${u.path} is ${Math.round((u.pieces / u.capacity) * 100)}% full`, act('Show drawer', `#/storage?hl=${u.id}`)]);
  if (!meta.keys.bricklink) todo.push(['Connect BrickLink to sync your store, prices and orders', act('Connect', '#/settings')]);
  if (!meta.keys.anthropic) todo.push(['Connect Claude to ask questions and check photos for damage', act('Connect', '#/settings')]);

  // What runs out: today's BrickLink calls and drawer space.
  const leaves = storage.filter((u) => !u.children && u.capacity);
  const cap = leaves.reduce((n, u) => n + u.capacity, 0), used = leaves.reduce((n, u) => n + Math.min(u.pieces, u.capacity), 0);
  const limit = (label, x, max, unit) => (max ? h('div', { class: 'limit' }, h('div', {}, label, h('span', {}, `${num(x)} of ${num(max)}${unit}`)),
    h('div', { class: 'bar' + (x / max >= 0.85 ? ' full' : '') }, h('i', { style: { width: `${Math.min(100, (x / max) * 100)}%` } }))) : null);
  const limits = [limit('Drawer space', used, cap, ' pieces'), sm?.keys ? limit('BrickLink calls today', sm.calls_today, sm.calls_today + sm.calls_left, '') : null].filter(Boolean);

  root.append(h('div', { class: 'dash' },
    h('div', {},
      section('To do', todo.length ? h('ul', { class: 'todo' }, todo.map(([t, a]) => h('li', {}, h('span', {}, t), a))) : h('p', { class: 'muted' }, 'Nothing right now.')),
      section('Last 30 days', salesStacks(days))),
    h('div', {},
      section('Sales', sums),
      limits.length ? section('Room left', limits) : null,
      activity.length ? section('Recent changes', h('ul', { class: 'activity' }, activity.slice(0, 7).map((a) => h('li', {}, h('span', {}, a.detail), h('time', {}, new Date(a.at + 'Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric' })))))) : null)));
};

// One stack of bricks per day; every brick is worth the same round amount.
function salesStacks(days) {
  const top = Math.max(...days.map((d) => d.sales));
  if (!top) return h('p', { class: 'muted' }, 'Each day you sell something, a stack of bricks goes up here.');
  let brick = 0.1;
  for (let i = 0; top / brick > 11; i++) brick *= [2, 2.5, 2][i % 3];
  const date = (d, o) => new Date(d.date + 'T12:00').toLocaleDateString(undefined, o);
  const said = h('span', {}, `One brick is ${money(brick, brick < 1 ? 2 : 0)}`);
  const usual = said.textContent;
  const tell = (d) => `${date(d, { weekday: 'long', month: 'long', day: 'numeric' })}: ${money(d.sales, 2)}, ${plural(d.orders, 'order')}`;
  return h('div', {},
    h('div', { class: 'stacks', style: { height: `${Math.round(top / brick) * 14 + 16}px` }, role: 'img', 'aria-label': `Sales per day, ${money(top, 2)} on the best day`, onmouseleave: () => { said.textContent = usual; } },
      days.map((d, i) => h('div', { class: 'day' + (i === days.length - 1 ? ' now' : ''), onmouseenter: () => { said.textContent = tell(d); } },
        Array.from({ length: d.sales ? Math.max(1, Math.round(d.sales / brick)) : 0 }, () => h('i'))))),
    h('div', { class: 'stacks-foot' }, h('span', {}, date(days[0], { month: 'short', day: 'numeric' })), said, h('span', {}, 'Today')));
}

// ---------------------------------------------------------------- add pieces
// Photos, webcam shots and numbers all become lines in one tray. Fix what's wrong, then one button adds them all.
const scanState = { mode: localStorage.getItem('scanMode') || 'all', lookUp: null };
const tray = { rows: [], added: [], busy: null, paint: null }; // kept while you visit other pages
let cameraStream = null;
function stopCamera() { cameraStream?.getTracks().forEach((t) => t.stop()); cameraStream = null; }

const needsColor = (e) => !e.looking && !!e.item?.item_no && e.item.kind === 'part' && e.item.color_id == null && !e.noColor;
const isReady = (e) => !e.looking && !!e.item?.item_no && !needsColor(e);

function trayAdd(list) {
  const rows = list.map((x) => ({ item: null, matches: [], panel: null, looking: false, ...x, el: h('div', { class: 'tray-row' }) }));
  tray.rows.unshift(...rows);
  rows.forEach(drawRow);
  tray.paint?.();
  return rows;
}
function trayDrop(e) {
  tray.rows = tray.rows.filter((x) => x !== e);
  if (e.preview) URL.revokeObjectURL(e.preview);
  tray.paint?.();
}
function openPanel(e, name) {
  for (const x of tray.rows) if (x !== e && x.panel) { x.panel = null; drawRow(x); }
  e.panel = e.panel === name ? null : name;
  drawRow(e);
}
// Colors are the one thing a photo can't tell: go from one missing color to the next.
function nextColor() {
  if (tray.rows.some((x) => x.panel)) return;
  const e = tray.rows.find(needsColor);
  if (e) openPanel(e, 'color');
}

function setMatch(e, c) {
  const old = e.item || {};
  e.item = { qty: old.qty || 1, condition: c.condition || old.condition || localStorage.getItem('lastCondition') || 'used', purchase_price: old.purchase_price, tags: old.tags, notes: old.notes,
    color_id: old.color_id, color_name: old.color_name, source: e.file ? 'brickognize' : 'manual',
    kind: c.kind || 'part', item_no: c.item_no, name: c.name, image_url: c.image_url, category: (c.kind || 'part') === 'part' ? c.category : undefined, theme: c.theme };
  for (const k of ['color_id', 'color_name', 'damaged', 'damage_severity', 'damage_tags', 'damage_notes']) if ((c[k] ?? old[k]) !== undefined) e.item[k] = c[k] ?? old[k];
  if (e.item.kind !== 'part') { delete e.item.color_id; delete e.item.color_name; }
  e.error = null;
}
// BrickLink's picture in the color you picked; otherwise the one the match came with.
const inColor = (it) => {
  const folder = { part: 'PN', minifig: 'MN', set: 'SN' }[it.kind];
  if (!folder || !it.item_no || (it.image_url && (it.kind !== 'part' || it.color_id == null))) return it.image_url;
  const no = it.kind === 'set' && !/-\d+$/.test(it.item_no) ? `${it.item_no}-1` : it.item_no;
  return `https://img.bricklink.com/ItemImage/${folder}/${it.kind === 'part' ? it.color_id ?? 0 : 0}/${encodeURIComponent(no)}.png`;
};

function candCard(c, on, pick, usual) {
  return h('button', { type: 'button', class: 'cand' + (on ? ' on' : '') + (usual ? ' usual' : ''), onclick: pick }, usual ? h('span', { class: 'chip most' }, 'Most listed') : null, img(c.image_url, ''), h('div', { class: 'no' }, c.item_no), h('div', { class: 'nm' }, c.name),
    c.score != null ? h('div', { class: 'conf' }, h('b', {}, `${Math.round(c.score * 100)}%`), ' match', c.lots != null ? `, ${plural(c.lots, 'listing')}` : '') : null);
}
// Several versions of one minifig can look the same in a photo. The one most sellers list gets marked.
async function findUsual(e) {
  const best = e.matches[0];
  if (!meta.keys.bricklink || !best || !['minifig', 'set'].includes(best.kind)) return;
  const close = e.matches.filter((c) => c.kind === best.kind && c.score >= best.score - 0.25).slice(0, 5);
  if (close.length < 2) return;
  const lots = await api(`/catalog/listed?kind=${best.kind}&nos=${encodeURIComponent(close.map((c) => c.item_no).join(','))}`).catch(() => ({}));
  for (const c of close) c.lots = lots[c.item_no];
  const [a, b] = [...close].filter((c) => c.lots != null).sort((x, y) => y.lots - x.lots);
  if (!a || !(a.lots > (b?.lots ?? 0))) return;
  e.usual = a.item_no;
  if (tray.rows.includes(e) && e.panel !== 'more') drawRow(e);
}

function drawRow(e) {
  const head = h('div', { class: 'tray-head' });
  const drawHead = () => {
    const it = e.item;
    const qty = () => {
      const n = h('input', { type: 'number', min: 1, value: it.qty || 1, 'aria-label': 'How many', oninput: () => { it.qty = Math.max(1, parseInt(n.value, 10) || 1); } });
      const by = (d) => () => { it.qty = Math.max(1, (it.qty || 1) + d); n.value = it.qty; };
      return h('span', { class: 'tray-qty' }, h('button', { type: 'button', 'aria-label': 'One less', onclick: by(-1) }, '−'), n, h('button', { type: 'button', 'aria-label': 'One more', onclick: by(1) }, '+'));
    };
    const color = it?.color_id != null ? meta.colors.find((c) => c.id === Number(it.color_id)) : null;
    const byHand = h('input', { type: 'text', placeholder: 'Type its number', 'aria-label': 'Type its number', onkeydown: async (ev) => {
      if (ev.key !== 'Enter' || !byHand.value.trim()) return;
      const hit = await api(`/catalog/resolve?kind=any&q=${encodeURIComponent(byHand.value.trim())}`).catch(() => null);
      if (!hit) return toast('That number isn’t in the catalog.', true);
      setMatch(e, hit); drawRow(e); tray.paint?.(); nextColor();
    } });
    head.replaceChildren(
      h('div', { class: 'tray-pics' }, e.preview ? h('img', { class: 'shot', src: e.preview, alt: 'Your photo', onerror: (ev) => ev.target.remove() }) : null, it ? img(inColor(it), 'thumb') : null),
      h('div', { class: 'tray-name' },
        e.looking ? spinner(e.looking) : it ? [h('div', { class: 'itemno' }, it.name || it.item_no),
          h('div', { class: 'sub2' }, `${kindLabel[it.kind] || 'Other'} ${it.item_no}`, it.damaged ? [' ', h('span', { class: 'chip dmg' }, 'Damaged')] : null)]
          : [h('div', { class: 'itemno' }, 'No match'), h('div', { class: 'sub2' }, e.error || 'Try another photo, or type its number.')],
        it && !e.looking && e.usual && e.matches.some((c) => c.item_no === it.item_no) ? (it.item_no === e.usual ? h('span', { class: 'chip most' }, 'Most listed version')
          : h('button', { type: 'button', class: 'chip most', onclick: () => { if (e.panel !== 'match') openPanel(e, 'match'); } }, `Most sellers list ${e.usual} instead`)) : null,
        it && e.error ? h('div', { class: 'sub2', style: { color: 'var(--red)' } }, e.error) : null),
      h('div', { class: 'tray-fields' }, e.looking || (it && e.panel === 'more') ? null : it ? [
        it.kind === 'part' ? h('button', { type: 'button', class: 'btn sm color' + (needsColor(e) ? ' need' : ''), 'aria-expanded': String(e.panel === 'color'), onclick: () => openPanel(e, 'color') },
          color ? h('span', { class: 'swatch', style: { background: '#' + color.hex } }) : null, color?.name || it.color_name || (e.noColor ? 'No color' : 'Pick a color')) : null,
        qty(),
        h('select', { 'aria-label': 'Condition', onchange: (ev) => { it.condition = ev.target.value; localStorage.setItem('lastCondition', it.condition); } }, Object.entries(meta.conditions).map(([v, l]) => h('option', { value: v, selected: it.condition === v }, l)))]
        : [byHand, e.file && meta.keys.anthropic ? h('button', { type: 'button', class: 'btn sm', onclick: () => claudeCheck(e) }, 'Ask Claude') : null]),
      h('div', { class: 'tray-acts' },
        !e.looking && it && e.matches.length > 1 ? h('button', { type: 'button', class: 'btn ghost sm', onclick: () => openPanel(e, 'match') }, 'Not it?') : null,
        !e.looking && it ? h('button', { type: 'button', class: 'btn ghost sm', onclick: () => openPanel(e, 'more') }, 'More') : null,
        h('button', { type: 'button', class: 'btn ghost sm', 'aria-label': `Remove ${it?.name || 'this one'}`, onclick: () => { trayDrop(e); nextColor(); } }, 'Remove')));
  };
  drawHead();
  let panel = null;
  if (e.item && !e.looking && e.panel === 'color') {
    panel = h('div', { class: 'tray-panel' }, colorPicker(e.item, (c) => { Object.assign(e.item, { color_id: c.id, color_name: c.name }); e.panel = null; drawRow(e); tray.paint?.(); nextColor(); }),
      h('button', { type: 'button', class: 'btn ghost sm', onclick: () => { e.noColor = true; e.panel = null; delete e.item.color_id; delete e.item.color_name; drawRow(e); tray.paint?.(); nextColor(); } }, 'I don’t know the color'));
  } else if (e.item && !e.looking && e.panel === 'match') {
    panel = h('div', { class: 'tray-panel candidates' }, e.matches.slice(0, 8).map((c) => candCard(c, c.item_no === e.item.item_no && c.kind === e.item.kind, () => { setMatch(e, c); e.panel = null; drawRow(e); tray.paint?.(); nextColor(); }, c.item_no === e.usual)));
  } else if (e.item && !e.looking && e.panel === 'more') {
    panel = h('div', { class: 'tray-panel' }, itemForm({ ...e.item, image_url: null }, { onChange: (it) => { e.item = { ...it, image_url: e.item.image_url }; drawHead(); tray.paint?.(); } }));
  }
  e.el.replaceChildren(head, ...(panel ? [panel] : []));
}

// iPhone photos (HEIC) become JPEG, and big ones shrink, so any photo works and goes up fast.
async function readyPhoto(file) {
  if (/\.hei[cf]$/i.test(file.name) || /hei[cf]/.test(file.type)) {
    const fd = new FormData(); fd.append('image', file);
    const r = await fetch('/api/photo/jpeg', { method: 'POST', body: fd });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'That photo couldn’t be opened.');
    return new File([await r.blob()], 'photo.jpg', { type: 'image/jpeg' });
  }
  if (file.size < 3e6) return file;
  const pic = await createImageBitmap(file).catch(() => { throw new Error('That photo couldn’t be opened.'); });
  const k = Math.min(1, 2000 / Math.max(pic.width, pic.height));
  const c = h('canvas', { width: Math.round(pic.width * k), height: Math.round(pic.height * k) });
  c.getContext('2d').drawImage(pic, 0, 0, c.width, c.height);
  return new File([await new Promise((done) => { c.toBlob(done, 'image/jpeg', 0.9); })], 'photo.jpg', { type: 'image/jpeg' });
}

const photoQueue = [];
let looking = 0;
function addPhotos(files) {
  const pics = [...files].filter((f) => f.type.startsWith('image/') || /\.hei[cf]$/i.test(f.name));
  if (!pics.length) return toast('Those aren’t photos.', true);
  photoQueue.push(...trayAdd(pics.map((file) => ({ file, looking: 'Waiting', mode: scanState.mode }))));
  pump();
}
function pump() {
  while (looking < 2 && photoQueue.length) {
    const e = photoQueue.shift();
    if (!tray.rows.includes(e)) continue;
    looking++;
    identify(e).finally(() => { looking--; pump(); });
  }
}
async function identify(e) {
  e.looking = 'Looking it up'; drawRow(e);
  try {
    e.file = await readyPhoto(e.file);
    e.preview = URL.createObjectURL(e.file);
    drawRow(e);
    const fd = new FormData(); fd.append('image', e.file); fd.append('mode', e.mode);
    e.matches = (await api('/identify', { method: 'POST', body: fd })).items;
    if (e.matches[0]) setMatch(e, e.matches[0]);
    findUsual(e);
  } catch (er) { e.error = er.message; }
  e.looking = false;
  drawRow(e); tray.paint?.(); nextColor();
}

async function claudeCheck(e) {
  e.looking = 'Claude is looking'; drawRow(e);
  const fd = new FormData(); fd.append('image', e.file);
  if (e.item) fd.append('hint', `Identified as ${e.item.item_no} ${e.item.name || ''}`);
  try {
    const a = await api('/analyze', { method: 'POST', body: fd });
    const seen = {};
    const c = meta.colors.find((x) => x.name.toLowerCase() === (a.color_name || '').toLowerCase());
    if (c) Object.assign(seen, { color_id: c.id, color_name: c.name });
    if (a.damaged) Object.assign(seen, { damaged: true, damage_severity: a.severity === 'none' ? 'minor' : a.severity, damage_tags: a.damage_tags, damage_notes: a.damage_notes });
    if (a.condition_guess === 'new') seen.condition = 'new';
    if (e.item) setMatch(e, { ...e.item, ...seen });
    else if (a.item_no_guess) setMatch(e, { kind: a.kind_guess === 'unknown' ? 'part' : a.kind_guess, item_no: a.item_no_guess, name: a.identification, ...seen });
    else e.error = `Claude thinks it’s ${a.identification}, but doesn’t know its number.`;
    e.checked = true;
    if (!needsColor(e) && e.panel === 'color') e.panel = null;
  } catch (er) { e.error = er.message; }
  e.looking = false;
  drawRow(e); tray.paint?.(); nextColor();
}

async function addTray() {
  const rows = tray.rows.filter(isReady);
  if (tray.busy || !rows.length) return;
  const sell = localStorage.getItem('sellNew') === '1';
  const ids = [];
  for (const [i, e] of rows.entries()) {
    tray.busy = `Adding ${i + 1} of ${rows.length}`; tray.paint?.();
    try {
      const body = { ...e.item, image_url: inColor(e.item), qty: Math.max(1, Number(e.item.qty) || 1) };
      const r = await api('/items', { method: 'POST', body });
      ids.push(r.item.id);
      if (e.file && localStorage.getItem('keepScanPhoto') !== '0') {
        const fd = new FormData(); fd.append('image', e.file);
        await fetch(`/api/items/${r.item.id}/photo`, { method: 'POST', body: fd }).catch(() => {});
      }
      tray.added.unshift({ item: r.item, qty: body.qty, where: r.suggestion });
      trayDrop(e);
    } catch (er) { e.error = er.message; drawRow(e); }
  }
  let extra = '';
  if (sell && ids.length) {
    try {
      const { listed } = await api('/store/list', { method: 'POST', body: { item_ids: ids } });
      if (meta.keys.bricklink) api('/store/refresh', { method: 'POST', body: { item_ids: ids } }).catch(() => {});
      const st = await api('/sync');
      extra = !listed ? ' Damaged pieces aren’t put up for sale.' : st.keys && st.synced_once ? ' They go to BrickLink in a few minutes.' : ' Finish the steps on the Store page to send them to BrickLink.';
    } catch (er) { fail(er); }
  }
  await loadStorage().catch(() => {});
  tray.busy = null;
  if (tray.added[0] && ids.length) { tray.added.forEach((a) => { a.open = false; }); tray.added[0].open = ids.length === 1; }
  tray.paint?.();
  if (ids.length) toast(`Added ${ids.length === 1 ? 'it' : `all ${ids.length}`} to your inventory.${extra}`);
}

function putAwayList(repaint) {
  return tray.added.length ? section(`Put these away (${tray.added.length})`, actions(h('button', { class: 'btn', onclick: () => { tray.added = []; repaint(); } }, 'All put away')),
    h('div', { class: 'tray' }, tray.added.map((a) => h('div', { class: 'tray-row' },
      h('div', { class: 'tray-head put' }, h('div', { class: 'tray-pics' }, img(a.item.image_url, 'thumb')),
        h('div', { class: 'tray-name' }, h('div', { class: 'itemno' }, `${a.qty}x ${a.item.name || a.item.item_no}`), h('div', { class: 'sub2' }, [a.item.item_no, a.item.color_name].filter(Boolean).join(', '))),
        h('div', { class: 'tray-where' }, a.item.location || 'No place for it yet'),
        a.where ? h('button', { class: 'btn ghost sm', onclick: () => { a.open = !a.open; repaint(); } }, a.open ? 'Hide' : 'Show me') : h('span', {})),
      a.open && a.where ? h('div', { class: 'tray-panel' }, putawayBox(a.where, { done: true })) : null)))) : null;
}

views.scan = async (root) => {
  await loadStorage();
  const kinds = h('select', { 'aria-label': 'What are you adding', onchange: (e) => { scanState.mode = e.target.value; localStorage.setItem('scanMode', scanState.mode); } },
    [['all', 'Anything'], ['parts', 'Parts'], ['sets', 'Sets'], ['minifigs', 'Minifigs']].map(([m, l]) => h('option', { value: m, selected: scanState.mode === m }, l)));
  const fileIn = h('input', { type: 'file', accept: 'image/*,.heic,.heif', multiple: true, style: { display: 'none' }, onchange: (e) => { if (e.target.files.length) addPhotos(e.target.files); e.target.value = ''; } });
  const camBox = h('div', { class: 'camera-box' });
  const camBtn = h('button', { class: 'btn', onclick: () => (cameraStream ? (stopCamera(), renderCam()) : startCam()) });
  const numberIn = h('input', { type: 'text', id: 'manualNo', placeholder: 'Or type a number or name, then press Return', 'aria-label': 'Number or name', onkeydown: (e) => { if (e.key === 'Enter') lookUp(); } });
  const found = h('div');
  const list = h('div', { class: 'tray' });
  const foot = h('div', { class: 'tray-foot' });
  const away = h('div');
  root.append(viewHead('Add pieces', 'Show it your pieces, check the list, then add them all at once.'),
    h('div', { class: 'drop' }, h('b', {}, 'Drop photos here'), h('p', { class: 'small muted', style: { margin: '4px 0 14px' } }, 'As many as you like, one piece in each photo.'),
      h('div', { class: 'row', style: { justifyContent: 'center' } }, h('button', { class: 'btn primary', onclick: () => fileIn.click() }, 'Choose photos'), camBtn), fileIn),
    camBox,
    h('div', { class: 'row number-row' }, numberIn, kinds), found, list, foot, away);

  async function startCam() {
    try { cameraStream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 960 } } }); renderCam(); }
    catch (e) { toast(`The webcam isn't available: ${e.message}`, true); }
  }
  function renderCam() {
    camBtn.textContent = cameraStream ? 'Turn off the webcam' : 'Use the webcam';
    if (!cameraStream) { camBox.replaceChildren(); return; }
    const video = h('video', { autoplay: true, playsinline: true, muted: true });
    video.srcObject = cameraStream;
    camBox.replaceChildren(h('div', { class: 'camera' }, video, h('button', { class: 'btn primary shutter', onclick: () => {
      const c = h('canvas', { width: video.videoWidth, height: video.videoHeight });
      c.getContext('2d').drawImage(video, 0, 0);
      c.toBlob((b) => b && addPhotos([new File([b], 'webcam.jpg', { type: 'image/jpeg' })]), 'image/jpeg', 0.92);
    } }, 'Take photo')));
  }
  renderCam();

  const note = (t, bad) => found.replaceChildren(h('p', { class: 'small' + (bad ? '' : ' muted'), style: { margin: '0 0 10px', ...(bad ? { color: 'var(--red)' } : {}) } }, t));
  function typed(c, matches = []) {
    const [e] = trayAdd([{ matches }]);
    setMatch(e, c); drawRow(e); paint();
    if (needsColor(e)) openPanel(e, 'color');
    numberIn.value = ''; found.replaceChildren(); numberIn.focus();
  }
  async function lookUp() {
    const q = numberIn.value.trim();
    if (!q) return;
    const kind = { parts: 'part', sets: 'set', minifigs: 'minifig' }[scanState.mode] || 'any';
    const looksLikeNumber = /^[a-z]{0,4}-?\d[\w-]*$/i.test(q);
    try {
      const hit = looksLikeNumber ? await api(`/catalog/resolve?q=${encodeURIComponent(q)}&kind=${kind}`) : null;
      if (hit) {
        const { others = [], ...c } = hit;
        if (c.kind === 'part' && !c.element_id && c.item_no.toLowerCase() !== q.toLowerCase() && /^\d+$/.test(q)) c.item_no = q;
        return typed(c, others.length ? [c, ...others] : []);
      }
      const hits = await api(`/search?q=${encodeURIComponent(q)}&kind=${kind}`);
      if (hits.length) return found.replaceChildren(h('div', { class: 'candidates', style: { marginBottom: '18px' } }, hits.slice(0, 12).map((c) => candCard(c, false, () => typed(c)))));
      if (!looksLikeNumber) return note('Nothing matched that. Try fewer words, or a part number.');
      typed({ kind: kind !== 'any' ? kind : /^\d{5,6}(-\d+)?$/.test(q) ? 'set' : /^[a-z]{2,4}\d{3,4}/i.test(q) ? 'minifig' : 'part', item_no: q, name: '' });
      note(`${q} isn’t in the catalog. Open More on its line to type its name.`);
    } catch (e) { note(e.message, true); }
  }

  let drawn = '';
  function paint() {
    if (tray.paint !== paint) return;
    root.classList.toggle('has-tray', tray.rows.length > 0);
    // Lines only move when one comes or goes, so what you're typing in keeps its place.
    if (list.children.length !== tray.rows.length || tray.rows.some((e, i) => list.children[i] !== e.el)) list.replaceChildren(...tray.rows.map((e) => e.el));
    const ready = tray.rows.filter(isReady).length;
    const missing = tray.rows.filter(needsColor).length;
    const state = JSON.stringify([ready, missing, tray.rows.length, tray.busy, tray.rows.filter((e) => e.file && !e.checked && e.item).length]);
    if (state !== drawn) {
      drawn = state;
      const unchecked = meta.keys.anthropic ? tray.rows.filter((e) => e.file && e.item && !e.checked && !e.looking) : [];
      foot.replaceChildren(...(tray.rows.length ? [
        h('button', { class: 'btn primary big', disabled: !ready || !!tray.busy, onclick: addTray }, tray.busy || (ready < tray.rows.length ? (ready === 1 ? 'Add the 1 that’s ready' : ready ? `Add the ${ready} that are ready` : 'Add') : ready === 1 ? 'Add it' : `Add all ${ready}`)),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: localStorage.getItem('sellNew') === '1', onchange: (e) => localStorage.setItem('sellNew', e.target.checked ? '1' : '0') }), 'Also sell these on BrickLink'),
        unchecked.length ? h('button', { class: 'btn ghost', onclick: async () => { for (const e of unchecked) if (tray.rows.includes(e)) await claudeCheck(e); } }, 'Let Claude fill in colors and damage') : null,
        missing ? h('span', { class: 'chip warn' }, `${missing} still ${missing === 1 ? 'needs' : 'need'} a color`) : null].filter(Boolean) : []));
    }
    const put = putAwayList(paint);
    away.replaceChildren(...(put ? [put] : []));
  }
  tray.paint = paint;
  paint();
  if (scanState.lookUp) { numberIn.value = scanState.lookUp; scanState.lookUp = null; lookUp(); }
  else onShown(root, () => numberIn.focus());
};
// Photos can be pasted, or dropped anywhere on the page.
document.addEventListener('paste', (e) => { const f = [...(e.clipboardData?.files || [])]; if (currentView === 'scan' && f.length) addPhotos(f); });
document.addEventListener('dragover', (e) => { if (!e.dataTransfer?.types.includes('Files')) return; e.preventDefault(); $('#view .drop')?.classList.add('over'); });
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('#view .drop')?.classList.remove('over'); });
document.addEventListener('drop', (e) => { if (!e.dataTransfer?.types.includes('Files')) return; e.preventDefault(); $('#view .drop')?.classList.remove('over'); if (currentView === 'scan') addPhotos(e.dataTransfer.files); });

// ---------------------------------------------------------------- inventory
const NO_FILTERS = { q: '', kind: '', damaged: '', condition: '', sale: '', unsorted: '' };
const invState = { ...NO_FILTERS, sort: 'recent' };
const filtered = () => Object.keys(NO_FILTERS).some((k) => invState[k]);
views.inventory = async (root, params) => {
  if (params.get('damaged')) Object.assign(invState, NO_FILTERS, { damaged: '1' });
  root.append(viewHead('Inventory', null,
    h('a', { class: 'btn', href: '/api/export.csv', download: true }, 'Export CSV'),
    h('a', { class: 'btn primary', href: '#/scan' }, 'Add pieces')));
  const list = h('div'); const bar = h('div', { class: 'filters' });
  let asked = 0;
  const set = (k, v) => { invState[k] = v; drawBar(); load().catch(fail); };
  const clear = () => { Object.assign(invState, NO_FILTERS); search.value = ''; drawBar(); load().catch(fail); };
  function drawBar() {
    const seg = (k, label, opts) => h('div', { class: 'seg', role: 'group', 'aria-label': label }, opts.map(([v, l]) => h('button', { class: invState[k] === v ? 'on' : '', 'aria-pressed': String(invState[k] === v), onclick: () => set(k, v) }, l)));
    const sel = (k, label, opts) => h('select', { 'aria-label': label, class: invState[k] && k !== 'sort' ? 'on' : '', onchange: (e) => set(k, e.target.value) }, opts.map(([v, l]) => h('option', { value: v, selected: invState[k] === v }, l)));
    bar.replaceChildren(...[
      seg('kind', 'Type', [['', 'All'], ['part', 'Parts'], ['set', 'Sets'], ['minifig', 'Minifigs'], ['other', 'Other']]),
      seg('damaged', 'Damage', [['', 'Any'], ['0', 'Not damaged'], ['1', 'Damaged']]),
      sel('condition', 'Condition', [['', 'Any condition'], ...Object.entries(meta.conditions)]),
      sel('sale', 'For sale', [['', 'For sale or not'], ['1', 'For sale'], ['0', 'Not for sale']]),
      sel('unsorted', 'Storage', [['', 'Any place'], ['1', 'No drawer yet']]),
      filtered() ? h('button', { class: 'btn ghost sm', onclick: clear }, 'Clear filters') : null].filter(Boolean));
  }
  const load = async () => {
    const mine = ++asked;
    const qs = new URLSearchParams(Object.entries(invState).filter(([, v]) => v));
    const rows = await api('/items?' + qs);
    if (mine !== asked) return; // a newer filter was picked meanwhile
    if (!rows.length) {
      list.replaceChildren(h('div', { class: 'empty' }, filtered()
        ? [h('p', {}, 'Nothing matches these filters.'), h('button', { class: 'btn', onclick: clear }, 'Show everything')]
        : [h('h2', {}, 'Your inventory is empty'), h('p', {}, 'Add photos of your pieces, or type their numbers.'), h('a', { class: 'btn primary', href: '#/scan' }, 'Add pieces')]));
      return;
    }
    const total = rows.reduce((a, r) => a + (r.current_value || 0) * r.qty, 0);
    list.replaceChildren(h('p', { class: 'small muted', style: { margin: '0 0 6px' } }, `${plural(rows.length, 'lot')}, ${plural(rows.reduce((a, r) => a + r.qty, 0), 'piece')}, worth ${money(total)}`),
      h('table', { class: 'list' },
        h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', { class: 'num' }, 'Qty'), h('th', {}, 'Item'), h('th', {}, 'Color'), h('th', {}, 'Condition'), h('th', {}, 'Stored in'), h('th', { class: 'num' }, 'Value'))),
        rowsInto(h('tbody'), rows, (r) => h('tr', { class: 'click' + (sheetItem === r.id && document.body.classList.contains('sheet-open') ? ' sel' : ''), tabindex: 0, onclick: () => openItem(r.id, load), onkeydown: (e) => { if (e.key === 'Enter' && e.target === e.currentTarget) openItem(r.id, load); } },
          h('td', {}, img(itemPic(r))),
          h('td', { class: 'num qty' }, qtyStepper(r)),
          h('td', {}, h('div', { class: 'itemno' }, r.name || r.item_no), h('div', { class: 'sub2' }, r.kind === 'part' ? r.item_no : `${kindLabel[r.kind]} ${r.item_no}`)),
          h('td', {}, h('span', { class: 'row', style: { gap: '7px', flexWrap: 'nowrap' } }, swatch(r), r.color_name || '')),
          h('td', {}, condText(r.condition), r.damaged ? [' ', h('span', { class: 'chip dmg', title: (r.damage_tags || []).join(', ') }, `${r.damage_severity || ''} damage`)] : null),
          h('td', {}, r.location || h('span', { class: 'chip warn' }, 'Unsorted')),
          h('td', { class: 'num' }, r.current_value != null ? money(r.current_value * r.qty) : '–')))));
  };
  let t;
  const search = h('input', { type: 'search', 'aria-label': 'Search', placeholder: 'Search by number, name, color or tag', value: invState.q, oninput: (e) => { invState.q = e.target.value; clearTimeout(t); t = setTimeout(() => { drawBar(); load().catch(fail); }, 200); } });
  drawBar();
  root.append(h('div', { class: 'row number-row', style: { marginTop: 0, marginBottom: '10px' } }, search,
    h('select', { 'aria-label': 'Sort', onchange: (e) => { invState.sort = e.target.value; load().catch(fail); } }, [['recent', 'Newest first'], ['name', 'By name'], ['number', 'By number'], ['value', 'Most valuable'], ['qty', 'Most pieces']].map(([v, l]) => h('option', { value: v, selected: invState.sort === v }, l)))), bar,
  list);
  await load();
};

// − and + right in the list. Saves half a second after the last click.
function qtyStepper(r) {
  const n = h('span', {}, num(r.qty));
  let t;
  const by = (d) => (e) => {
    e.stopPropagation();
    if (r.qty + d < 1) return toast('To remove a piece, open it and choose Remove.');
    r.qty += d; n.textContent = num(r.qty);
    clearTimeout(t);
    t = setTimeout(() => api('/items/' + r.id, { method: 'PUT', body: { qty: r.qty } }).catch(fail), 500);
  };
  return h('span', { class: 'step-qty' }, h('button', { type: 'button', tabindex: -1, 'aria-label': 'One less', onclick: by(-1) }, '−'), n, h('button', { type: 'button', tabindex: -1, 'aria-label': 'One more', onclick: by(1) }, '+'));
}

async function openItem(id, onChanged) {
  sheetItem = id;
  openSheet(spinner());
  const [item, storage] = await Promise.all([api('/items/' + id), loadStorage()]).catch(sheetFailed);
  if (sheetItem !== id) return; // you've already gone on to the next one
  let edited = { ...item };
  const putaway = h('div');
  const form = itemForm(item, { showStorage: true, storage, onChange: (it) => { edited = it; } });
  const valueBox = h('div');
  const renderValue = (it) => valueBox.replaceChildren(h('dl', { class: 'kv' },
    h('dt', {}, 'Worth each'), h('dd', {}, money(it.current_value)),
    h('dt', {}, 'Worth in total'), h('dd', {}, money(it.current_value != null ? it.current_value * it.qty : null)),
    h('dt', {}, 'Paid each'), h('dd', {}, money(it.purchase_price)),
    h('dt', {}, 'Price from'), h('dd', {}, it.value_source ? `${it.value_source}, ${new Date(it.value_updated_at + 'Z').toLocaleDateString()}` : 'Not checked yet'),
    it.damaged ? [h('dt', {}, 'Damage'), h('dd', {}, `${it.damage_severity}, value reduced to match`)] : null));
  renderValue(item);

  const blType = { part: 'P', set: 'S', minifig: 'M' }[item.kind] || 'P';
  const blNo = item.kind === 'set' && !/-\d+$/.test(item.item_no) ? item.item_no + '-1' : item.item_no;
  openSheet(h('div', { class: 'col', style: { gap: '18px' } },
    h('div', { class: 'row', style: { flexWrap: 'nowrap', alignItems: 'flex-start' } }, img(item.image_url, 'thumb lg'),
      item.photo ? img(itemPic(item), 'thumb lg photo') : null,
      h('div', {}, h('div', { class: 'qty', style: { fontSize: '22px' } }, `${item.qty}x`), h('h2', { style: { margin: '2px 0' } }, item.name || item.item_no),
        h('div', { class: 'muted small' }, item.item_no, item.color_name ? `, ${item.color_name}` : ''),
        h('div', { style: { marginTop: '6px' } }, item.location ? `In ${item.location}` : h('span', { class: 'chip warn' }, 'Unsorted')))),
    h('div', { class: 'row' },
      h('button', { class: 'btn', onclick: async () => { try { const r = await api(`/items/${id}/place`, { method: 'POST', body: {} }); await loadStorage(); putaway.replaceChildren(putawayBox(r.suggestion, { done: true })); onChanged?.(); } catch (e) { fail(e); } } }, 'Find its spot'),
      h('button', { class: 'btn', onclick: async (e) => { const b = e.currentTarget; b.disabled = true; try { const r = await api(`/items/${id}/value`, { method: 'POST' }); renderValue(r.item); toast(`Value updated from ${r.value.source}.`); onChanged?.(); } catch (er) { fail(er); } b.disabled = false; } }, 'Update value'),
      h('label', { class: 'btn' }, item.photo ? 'Replace my photo' : 'Add my photo', h('input', { type: 'file', accept: 'image/*', style: { display: 'none' }, onchange: async (e) => {
        const f = e.target.files[0]; if (!f) return;
        const fd = new FormData(); fd.append('image', f);
        try { const r = await fetch(`/api/items/${id}/photo`, { method: 'POST', body: fd }); if (!r.ok) throw new Error((await r.json()).error); toast('Photo saved.'); onChanged?.(); openItem(id, onChanged); } catch (er) { fail(er); }
      } })),
      item.photo ? h('button', { class: 'btn ghost', onclick: async () => { await api(`/items/${id}/photo`, { method: 'DELETE' }); toast('Photo removed.'); onChanged?.(); openItem(id, onChanged); } }, 'Remove my photo') : null,
      h('button', { class: 'btn', onclick: async () => {
        try {
          const st = await api('/store');
          const have = st.listings.find((x) => x.item.id === item.id);
          if (have && have.active) return listingSheet(have.id, onChanged);
          await api('/store/list', { method: 'POST', body: { item_ids: [item.id] } });
          const l = (await api('/store')).listings.find((x) => x.item.id === item.id);
          if (meta.keys.bricklink) await api('/store/refresh', { method: 'POST', body: { item_ids: [item.id] } }).catch(() => null);
          toast('It’s for sale. It goes to BrickLink at the next sync.');
          listingSheet(l.id, onChanged);
        } catch (e) { fail(e); }
      } }, 'Sell on BrickLink'),
      h('a', { class: 'btn ghost', href: `https://www.bricklink.com/v2/catalog/catalogitem.page?${blType}=${encodeURIComponent(blNo)}`, target: '_blank' }, 'Open on BrickLink')),
    putaway,
    valueBox,
    item.history?.length ? lineChart([{ name: 'New', color: VALUE, points: item.history.map((x) => ({ x: x.date, y: x.value_new })) }, { name: 'Used', color: PAID, points: item.history.map((x) => ({ x: x.date, y: x.value_used })) }], { height: 150 }) : null,
    h('hr', { style: { margin: 0 } }),
    form,
    h('div', { class: 'row' },
      h('button', { class: 'btn primary', onclick: async () => {
        try {
          const body = { ...edited }; delete body.history; delete body.location; delete body.id;
          const r = await api('/items/' + id, { method: 'PUT', body });
          toast('Changes saved.');
          if (r.suggestion) {
            await loadStorage();
            putaway.replaceChildren(h('div', { class: 'col' }, h('p', { style: { margin: 0 } }, 'Its damage changed, so it now belongs somewhere else:'), putawayBox(r.suggestion), h('div', { class: 'row' },
              h('button', { class: 'btn primary', onclick: async () => { const m = await api(`/items/${id}/place`, { method: 'POST', body: {} }); toast(`Moved to ${m.item.location}.`); putaway.replaceChildren(); onChanged?.(); } }, 'Move it'),
              h('button', { class: 'btn ghost', onclick: () => putaway.replaceChildren() }, 'Leave it where it is'))));
            $('#sheet').scrollTop = 0;
          }
          onChanged?.();
        } catch (e) { fail(e); }
      } }, 'Save changes'),
      h('button', { class: 'btn danger', onclick: async () => { if (!confirm('Remove this item from your inventory?')) return; await api('/items/' + id, { method: 'DELETE' }); closeSheet(); onChanged?.(); toast('Removed.'); } }, 'Remove'))));
}

// ---------------------------------------------------------------- storage
const ruleText = (r) => Object.entries(r || {}).filter(([, v]) => v).map(([k, v]) => (k === 'name_contains' ? `“${v}”` : v)).join(', ');

function drawerTile(u, highlight, done) {
  const colors = String(u.colors || '').split(',').filter((c) => c !== '');
  const label = u.is_damaged_bin ? tape('Damaged', 'dmg') : u.rule ? tape(ruleText(u.rule), 'pinned') : u.slot_key ? tape(u.slot_key) : null;
  return h('button', { type: 'button', class: 'drawer' + (u.id === highlight ? ' hl' : ''), title: u.rule ? 'Pinned' : u.name, onclick: () => unitSheet(u, done) },
    h('span', { class: 'dn' }, u.name), label,
    u.pics ? h('span', { class: 'pics' }, String(u.pics).split('|').map((p) => img(p, 'mini'))) : null,
    h('span', { class: 'contents' }, colors.map((c) => h('i', { style: { background: c === '-1' ? '#fff' : '#' + (colorHex(c) || 'ccc') } })),
      u.pieces ? h('span', {}, `${u.pieces}${u.capacity ? ` of ${u.capacity}` : ' pcs'}`) : null));
}

views.storage = async (root, params) => {
  root.append(viewHead('Storage', 'Drawers get labeled as you add pieces. Click one to see what’s inside or to pin what belongs there.',
    h('a', { class: 'btn', href: '#/stickers' }, 'Print stickers'),
    h('button', { class: 'btn', onclick: () => unitDialog({}, render) }, 'Add a bin or box'),
    h('button', { class: 'btn primary', onclick: () => cabinetDialog(render) }, 'Add a cabinet')));
  const body = h('div');
  root.append(body);
  const highlight = params.get('hl') ? Number(params.get('hl')) : null;
  async function render() {
    const units = await loadStorage();
    if (!units.length) {
      body.replaceChildren(h('div', { class: 'empty' }, h('h2', {}, 'Add the storage you own'),
        h('p', {}, 'Add your drawer cabinets, bins, boxes and shelves. BrickVault labels the empty ones as you add pieces.'),
        h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: () => cabinetDialog(render) }, 'Add a cabinet'),
          h('button', { class: 'btn', onclick: async () => { await quickStart(); render(); } }, 'Use a sample setup'),
          h('button', { class: 'btn', onclick: async () => { await quickStartMinifigs(); render(); } }, 'Sample setup for minifigs'))));
      return;
    }
    const roots = units.filter((u) => !u.parent_id);
    const kids = (id) => units.filter((u) => u.parent_id === id);
    const loose = roots.filter((r) => !kids(r.id).length);
    const containers = roots.filter((r) => kids(r.id).length);
    const piles = units.some((u) => u.slot_key === 'Mixed' && u.slot_strategy === 'pile') ? await api('/organize/piles') : null;
    const hasDamagedArea = units.some((u) => u.is_damaged_bin);
    body.replaceChildren(
      piles?.bins.length ? pilePanel(piles, render) : '',
      ...containers.map((c) => {
        const ks = kids(c.id);
        const pos = ks.map((k) => /([A-Z])(\d+)$/.exec(k.name));
        const grid = h('div', { class: 'drawers' }, ks.map((k) => (kids(k.id).length
          ? h('button', { type: 'button', class: 'drawer', onclick: () => unitDialog(k, render) }, h('span', { class: 'dn' }, k.name), tape(`${kids(k.id).length} inside`, 'blank'))
          : drawerTile(k, highlight, render))));
        if (pos.every(Boolean)) grid.style.gridTemplateColumns = `repeat(${Math.max(...pos.map((m) => Number(m[2])))}, minmax(112px, 1fr))`;
        return h('section', { class: 'cabinet' + (c.is_damaged_bin ? ' damaged' : '') },
          h('div', { class: 'cabinet-head' }, h('div', { class: 'row' }, h('h2', {}, c.name), c.is_damaged_bin ? tape('Damaged area', 'dmg') : null),
            h('div', { class: 'row' }, h('span', { class: 'small muted' }, plural(ks.length, c.type === 'case' ? 'slot' : 'drawer')), h('button', { class: 'btn sm', onclick: () => unitDialog(c, render) }, 'Edit'))),
          c.is_damaged_bin ? h('p', { class: 'small muted', style: { margin: '0 0 10px' } }, 'Only damaged pieces go here, sorted into these drawers the same way as everything else.') : null,
          h('div', { class: 'cabinet-frame', style: { overflowX: 'auto' } }, grid));
      }),
      loose.length ? h('section', { class: 'cabinet loose' }, h('div', { class: 'cabinet-head' }, h('h2', {}, 'Bins, boxes and shelves')),
        h('div', { class: 'cabinet-frame' }, h('div', { class: 'drawers' }, loose.map((u) => drawerTile(u, highlight, render))))) : '',
      hasDamagedArea ? '' : h('div', { class: 'callout col', style: { gap: '10px', marginTop: '8px' } },
        h('h3', { style: { margin: 0 } }, 'Keep damaged pieces apart'),
        h('p', { class: 'small', style: { margin: 0 } }, 'Damaged pieces don’t go in your regular drawers. Give them a single repair bin, or a small cabinet where they’re sorted like everything else.'),
        h('div', { class: 'row' },
          h('button', { class: 'btn sm', onclick: async () => { await api('/storage', { method: 'POST', body: { name: 'Repair bin', type: 'bin', accepts: 'any', is_damaged_bin: true } }); toast('Repair bin added. Damaged pieces go there now.'); render(); } }, 'Add a repair bin'),
          h('button', { class: 'btn sm', onclick: async () => { await api('/storage/bulk', { method: 'POST', body: { name: 'Damaged parts', rows: 2, cols: 4, child_label: 'Drawer', accepts: 'any', is_damaged_bin: true } }); toast('Damaged parts cabinet added. Damaged pieces are sorted into its drawers.'); render(); } }, 'Add a damaged-parts cabinet'))));
    if (highlight) onShown(root, () => $('.drawer.hl')?.scrollIntoView({ block: 'center' }));
  }
  await render();
};

// What's piling up in the mixed bins, and which kinds are ready for their own drawer.
function pilePanel(p, done) {
  const take = async (bin, g) => {
    try {
      const r = await api('/organize/piles/take-out', { method: 'POST', body: { from_id: bin.unit_id, key: g.key, to_id: g.to?.id } });
      toast(`Took ${plural(r.moved, 'piece')} of ${r.key} out into ${r.to}. New ones go straight there.`);
      done();
    } catch (e) { fail(e); }
  };
  return h('section', { class: 'piles' },
    h('div', { class: 'cabinet-head' }, h('h2', {}, p.ready.length ? 'Ready to take out' : 'Mixed bins'),
      h('a', { class: 'small', href: '#/organize' }, `Own drawer at ${p.threshold} pieces`)),
    p.ready.length ? h('p', { class: 'small', style: { margin: '0 0 12px' } }, `${p.ready.length === 1 ? 'One kind has' : `${p.ready.length} kinds have`} piled up enough to get a drawer of ${p.ready.length === 1 ? 'its' : 'their'} own. Take them out of the mixed bin, put them in the drawer shown, then press the button.`)
      : h('p', { class: 'small muted', style: { margin: '0 0 12px' } }, `Nothing has reached ${p.threshold} pieces yet. Keep throwing pieces in; this tells you when something is ready.`),
    p.bins.map((b) => {
      const shown = [...b.groups.filter((g) => g.ready), ...b.groups.filter((g) => !g.ready).slice(0, 6)];
      const rest = b.groups.length - shown.length;
      return h('div', { class: 'pile' },
        h('div', { class: 'row', style: { justifyContent: 'space-between' } }, h('b', {}, b.path), h('span', { class: 'small muted' }, `${b.pcs}${b.capacity ? ` of ${b.capacity}` : ''} pieces, ${plural(b.groups.length, 'kind')}`)),
        b.groups.length ? h('table', { class: 'list piles-table' }, h('tbody', {}, shown.map((g) => h('tr', { class: g.ready ? 'ready' : '' },
          h('td', {}, h('span', { class: 'row', style: { gap: '8px', flexWrap: 'nowrap' } }, img(g.image_url, 'thumb sm'), g.key)),
          h('td', { class: 'meter' }, h('div', { class: 'bar' }, h('i', { style: { width: `${Math.min(100, (g.pcs / p.threshold) * 100)}%` } }))),
          h('td', { class: 'num' }, g.ready ? `${g.pcs} pcs` : `${g.pcs} of ${p.threshold}`),
          h('td', { class: 'act' }, g.ready ? (g.to ? h('button', { class: 'btn primary sm', onclick: () => take(b, g) }, `Move to ${g.to.name}`) : h('span', { class: 'small muted' }, 'Add an empty drawer for these')) : null))))) : h('p', { class: 'small muted', style: { margin: '6px 0 0' } }, 'Empty.'),
        rest > 0 ? h('p', { class: 'small muted', style: { margin: '6px 0 0' } }, `And ${plural(rest, 'more kind')} with just a few pieces.`) : null);
    }));
}

async function quickStartMinifigs() {
  await api('/storage/bulk', { method: 'POST', body: { name: 'Minifig display frame', type: 'case', rows: 4, cols: 8, child_type: 'slot', child_label: 'Slot', accepts: 'minifigs', strategy: 'figures' } });
  await api('/storage/bulk', { method: 'POST', body: { name: 'Minifig parts cabinet', rows: 4, cols: 6, child_label: 'Drawer', accepts: 'parts', strategy: 'minifig_parts', rule: { group: 'Minifigs & Accessories' } } });
  await api('/storage/bulk', { method: 'POST', body: { name: 'Other parts case', type: 'case', rows: 3, cols: 5, child_type: 'bin', child_label: 'Slot' } });
  await api('/storage', { method: 'POST', body: { name: 'Repair bin', type: 'bin', accepts: 'any', is_damaged_bin: true } });
  toast('Minifig storage added: a display frame with one slot per figure, a cabinet for minifig parts by type, and a case for everything else.');
}

async function quickStart() {
  await api('/storage/bulk', { method: 'POST', body: { name: 'Parts cabinet', rows: 4, cols: 6, capacity: 400, child_label: 'Drawer' } });
  await api('/storage/bulk', { method: 'POST', body: { name: 'Small parts case', type: 'case', rows: 3, cols: 5, capacity: 150, child_type: 'bin', child_label: 'Slot' } });
  await api('/storage', { method: 'POST', body: { name: 'Repair bin', type: 'bin', accepts: 'any', is_damaged_bin: true } });
  await api('/storage', { method: 'POST', body: { name: 'Minifig case', type: 'case', accepts: 'minifigs' } });
  await api('/storage', { method: 'POST', body: { name: 'Set shelf 1', type: 'shelf', accepts: 'sets' } });
  await api('/storage', { method: 'POST', body: { name: 'Set shelf 2', type: 'shelf', accepts: 'sets' } });
  toast('Sample storage added. Rename anything to match what you own.');
}

function dialog(title, body, acts) {
  const d = h('dialog', {}, h('h2', {}, title), body);
  d.append(h('div', { class: 'row', style: { justifyContent: 'flex-end', marginTop: '22px' } }, h('button', { class: 'btn ghost', onclick: () => d.close() }, 'Cancel'), acts(d)));
  d.addEventListener('close', () => d.remove());
  document.body.append(d); d.showModal();
  return d;
}

function cabinetDialog(done) {
  const v = { name: 'Parts cabinet', type: 'cabinet', rows: 4, cols: 6, capacity: 0, child_type: 'drawer', child_label: 'Drawer', accepts: 'parts' };
  const inp = (k, type = 'text') => h('input', { type, value: v[k], oninput: (e) => { v[k] = type === 'number' ? Number(e.target.value) : e.target.value; } });
  dialog('Add a cabinet', h('div', { class: 'col' },
    h('div', { class: 'grid3', style: { gridTemplateColumns: '2fr 1fr' } }, fld('Name', inp('name')), fld('Kind', h('select', { onchange: (e) => { v.type = e.target.value; } }, ['cabinet', 'case', 'tackle box', 'shelf unit', 'tub stack'].map((t) => h('option', {}, t))))),
    h('div', { class: 'grid3' }, fld('Rows', inp('rows', 'number')), fld('Columns', inp('cols', 'number')), fld('Piece limit per drawer', inp('capacity', 'number'))),
    h('div', { class: 'grid3' }, fld('Call each one a', inp('child_label')), fld('Drawer kind', h('select', { onchange: (e) => { v.child_type = e.target.value; } }, ['drawer', 'bin', 'slot', 'bag', 'box'].map((t) => h('option', {}, t)))),
      fld('Holds', h('select', { onchange: (e) => { v.accepts = e.target.value; } }, [['parts', 'Parts'], ['minifigs', 'Minifigs'], ['sets', 'Sets'], ['any', 'Anything']].map(([a, l]) => h('option', { value: a }, l))))),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', onchange: (e) => { v.is_damaged_bin = e.target.checked; } }), 'This is the damaged area: only damaged pieces go here'),
    h('p', { class: 'small muted', style: { margin: 0 } }, 'Drawers are named by row and column, like Drawer A1. A piece limit of 0 means no limit.')),
  (d) => h('button', { class: 'btn primary', onclick: async () => { try { await api('/storage/bulk', { method: 'POST', body: v }); d.close(); done(); } catch (e) { fail(e); } } }, 'Add cabinet'));
}

async function unitDialog(u, done) {
  const units = await loadStorage();
  const v = { name: u.name || 'Bin', type: u.type || 'bin', parent_id: u.parent_id || null, capacity: u.capacity || 0, accepts: u.accepts || 'parts', is_damaged_bin: !!u.is_damaged_bin, notes: u.notes || '' };
  const inp = (k, type = 'text') => h('input', { type, value: v[k], oninput: (e) => { v[k] = type === 'number' ? Number(e.target.value) : e.target.value; } });
  dialog(u.id ? `Edit ${u.name}` : 'Add a bin or box', h('div', { class: 'col' },
    h('div', { class: 'grid3', style: { gridTemplateColumns: '2fr 1fr' } }, fld('Name', inp('name')), fld('Kind', h('select', { onchange: (e) => { v.type = e.target.value; } }, ['bin', 'drawer', 'box', 'bag', 'shelf', 'case', 'tub', 'cabinet'].map((t) => h('option', { selected: v.type === t }, t))))),
    h('div', { class: 'grid3', style: { gridTemplateColumns: '2fr 1fr' } }, fld('Inside', h('select', { onchange: (e) => { v.parent_id = e.target.value ? Number(e.target.value) : null; } }, h('option', { value: '' }, 'Nothing, it stands on its own'), units.filter((x) => x.id !== u.id).map((x) => h('option', { value: x.id, selected: v.parent_id === x.id }, x.path)))),
      fld('Piece limit', inp('capacity', 'number'))),
    fld('Holds', h('select', { onchange: (e) => { v.accepts = e.target.value; } }, [['parts', 'Parts'], ['minifigs', 'Minifigs'], ['sets', 'Sets'], ['any', 'Anything']].map(([a, l]) => h('option', { value: a, selected: v.accepts === a }, l)))),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: v.is_damaged_bin, onchange: (e) => { v.is_damaged_bin = e.target.checked; } }),
      u.children ? 'Make this the damaged area: only damaged pieces go here, sorted into its drawers' : 'Use as the repair bin: only damaged pieces go here'),
    fld('Notes', h('textarea', { rows: 2, oninput: (e) => { v.notes = e.target.value; } }, v.notes))),
  (d) => [u.id ? h('button', { class: 'btn danger', onclick: async () => { if (!confirm(`Delete ${u.name}${u.children ? ' and everything inside it' : ''}? Pieces stored there become unsorted.`)) return; await api('/storage/' + u.id, { method: 'DELETE' }); d.close(); done(); } }, 'Delete') : null,
    h('button', { class: 'btn primary', onclick: async () => { try { await api('/storage' + (u.id ? '/' + u.id : ''), { method: u.id ? 'PUT' : 'POST', body: v }); d.close(); done(); } catch (e) { fail(e); } } }, u.id ? 'Save changes' : 'Add')]);
}

async function unitSheet(u, done) {
  openSheet(spinner());
  const items = await api('/items?storage_id=' + u.id).catch(sheetFailed);
  const rule = { ...(u.rule || {}) };
  const rin = (k, ph) => h('input', { type: 'text', value: rule[k] || '', placeholder: ph, oninput: (e) => { rule[k] = e.target.value; } });
  openSheet(h('div', { class: 'col', style: { gap: '18px' } },
    h('div', {}, h('h2', { style: { margin: 0 } }, u.path),
      h('div', { class: 'row', style: { marginTop: '8px' } }, u.is_damaged_bin ? tape('Damaged', 'dmg') : u.slot_key ? tape(u.slot_key) : null,
        h('span', { class: 'muted small' }, `${u.pieces}${u.capacity ? ` of ${u.capacity}` : ''} pieces in ${plural(u.lots, 'lot')}`))),
    h('div', { class: 'row' }, h('button', { class: 'btn sm', onclick: () => { closeSheet(); unitDialog(u, done); } }, 'Edit'),
      u.slot_key ? h('button', { class: 'btn sm', onclick: async () => { await api('/storage/' + u.id, { method: 'PUT', body: { slot_key: null } }); toast('Label removed.'); closeSheet(); done(); } }, 'Remove label') : null),
    h('div', { class: 'callout col' }, h('h3', { style: { margin: 0 } }, 'Pin what belongs here'),
      h('p', { class: 'small muted', style: { margin: 0 } }, 'A pinned drawer always gets matching pieces, whatever sorting style you use. Fill in any of these.'),
      h('div', { class: 'grid2', style: { gap: '12px' } }, fld('Category', rin('category', 'Plates')), fld('Color', rin('color', 'Red'))),
      h('div', { class: 'grid2', style: { gap: '12px' } }, fld('Color family', rin('color_family', 'Blues')), fld('Part or set number', rin('item_no', '3023'))),
      h('div', { class: 'grid2', style: { gap: '12px' } }, fld('Theme', rin('theme', 'Star Wars')), fld('Name contains', rin('name_contains', 'Technic'))),
      h('div', { class: 'row' }, h('button', { class: 'btn primary sm', onclick: async () => { await api('/storage/' + u.id, { method: 'PUT', body: { rule } }); toast('Pinned.'); closeSheet(); done(); } }, 'Pin'),
        u.rule ? h('button', { class: 'btn sm', onclick: async () => { await api('/storage/' + u.id, { method: 'PUT', body: { rule: null } }); toast('Unpinned.'); closeSheet(); done(); } }, 'Unpin') : null)),
    h('h3', { style: { margin: 0 } }, 'What’s inside'),
    items.length ? h('table', { class: 'list' }, h('tbody', {}, items.map((r) => h('tr', { class: 'click', onclick: () => openItem(r.id, done) },
      h('td', {}, img(r.image_url)), h('td', { class: 'num qty' }, `${r.qty}x`), h('td', {}, h('div', { class: 'itemno' }, r.name || r.item_no), h('div', { class: 'sub2' }, r.item_no)),
      h('td', {}, h('span', { class: 'row', style: { gap: '6px', flexWrap: 'nowrap' } }, swatch(r), r.color_name || '')),
      h('td', {}, r.damaged ? h('span', { class: 'chip dmg' }, 'Damaged') : null))))) : h('p', { class: 'muted', style: { margin: 0 } }, 'Empty.')));
}

// ---------------------------------------------------------------- stickers
const stickerState = { sheet: 'avery5160', numbering: 'name', scope: 'all', label: true, colors: true, cabinet: true, start: 0, rename: false };
views.stickers = async (root) => {
  const units = await loadStorage();
  root.append(viewHead('Drawer stickers', 'Number your drawers and bins, then print the stickers on a label sheet or on plain paper.', h('a', { class: 'btn', href: '#/storage' }, 'Back to storage')));
  if (!units.length) {
    root.append(h('div', { class: 'empty' }, h('p', {}, 'Add your storage first, then come back to print stickers for it.'), h('a', { class: 'btn primary', href: '#/storage' }, 'Set up storage')));
    return;
  }
  const st = stickerState;
  const cabinets = units.filter((u) => !u.parent_id && u.children);
  const preview = h('div', { class: 'sheet-wrap' });
  const count = h('p', { class: 'small muted', style: { margin: '10px 0 0' } });
  const renameRow = h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: st.rename, onchange: (e) => { st.rename = e.target.checked; } }), 'Also rename the drawers in BrickVault to these numbers');
  const qs = () => new URLSearchParams({ sheet: st.sheet, numbering: st.numbering, scope: st.scope, start: st.start, label: st.label ? 1 : 0, colors: st.colors ? 1 : 0, cabinet: st.cabinet ? 1 : 0 });
  let data = await api('/stickers?' + qs());
  const seg = (key, opts) => h('div', { class: 'seg', role: 'radiogroup' }, opts.map(([v, l]) => h('button', { type: 'button', class: st[key] === v ? 'on' : '', onclick: (e) => {
    st[key] = v; e.currentTarget.parentElement.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === e.currentTarget)); refresh();
  } }, l)));
  const check = (key, label) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: st[key], onchange: (e) => { st[key] = e.target.checked; draw(); } }), label);

  const download = h('button', { class: 'btn primary', onclick: async () => {
    try {
      if (st.rename && st.numbering !== 'name') {
        const r = await api('/stickers/rename', { method: 'POST', body: { numbering: st.numbering, scope: st.scope } });
        await loadStorage(); toast(`Renamed ${plural(r.renamed, 'drawer')} to match.`);
        st.numbering = 'name'; st.rename = false;
      }
      const a = h('a', { href: '/api/stickers.pdf?' + qs(), download: 'brickvault-stickers.pdf' });
      document.body.append(a); a.click(); a.remove();
      if (!st.rename) go('stickers');
    } catch (e) { fail(e); }
  } }, 'Download PDF');

  root.append(h('div', { class: 'grid2', style: { alignItems: 'start', gridTemplateColumns: 'minmax(0, 5fr) minmax(0, 6fr)' } },
    h('div', { class: 'col', style: { gap: '18px' } },
      fld('Label sheet', h('select', { onchange: (e) => { st.sheet = e.target.value; draw(); } }, data.sheets.map((x) => h('option', { value: x.id, selected: st.sheet === x.id }, x.name)))),
      h('div', { class: 'col', style: { gap: '6px' } }, h('span', { class: 'small', style: { fontWeight: 600, color: 'var(--ink-2)' } }, 'Numbering'),
        seg('numbering', [['name', 'A1, A2'], ['sequential', '1, 2, 3'], ['cabinet', '1-01, 1-02']]),
        h('p', { class: 'small muted', style: { margin: 0 } }, 'A1 uses the drawer names. 1, 2, 3 counts every drawer. 1-01 is cabinet 1, drawer 01.'), renameRow),
      fld('Which drawers', h('select', { onchange: (e) => { st.scope = e.target.value; refresh(); } },
        h('option', { value: 'all', selected: st.scope === 'all' }, 'All drawers and bins'),
        h('option', { value: 'labeled', selected: st.scope === 'labeled' }, 'Only drawers that have a label'),
        cabinets.map((c) => h('option', { value: 'cab:' + c.id, selected: st.scope === 'cab:' + c.id }, `Only ${c.name}`)))),
      h('div', { class: 'col', style: { gap: '6px' } }, h('span', { class: 'small', style: { fontWeight: 600, color: 'var(--ink-2)' } }, 'On each sticker'),
        check('label', 'What goes in it'), check('cabinet', 'Which cabinet it’s in'), check('colors', 'Dots for the colors inside')),
      fld('Stickers already used on the first sheet', h('input', { type: 'number', min: 0, value: st.start, style: { maxWidth: '120px' }, oninput: (e) => { st.start = Math.max(0, Number(e.target.value) || 0); draw(); } })),
      h('div', { class: 'row' }, download),
      h('p', { class: 'small muted', style: { margin: 0 } }, 'Print at 100% scale (turn off “fit to page”) so the stickers line up with the sheet.')),
    h('div', {}, preview, count)));

  async function refresh() { data = await api('/stickers?' + qs()); draw(); }
  function draw() {
    renameRow.style.display = st.numbering === 'name' ? 'none' : '';
    const sh = data.sheets.find((x) => x.id === st.sheet) || data.sheets[0];
    const W = 460; const k = W / sh.page[0];
    const page = h('div', { class: 'sheet-page', style: { width: W + 'px', height: sh.page[1] * k + 'px' } });
    const per = sh.cols * sh.rows;
    const skip = Math.min(st.start, per - 1);
    for (let n = 0; n < per; n++) {
      const col = n % sh.cols; const row = Math.floor(n / sh.cols);
      const box = { left: (sh.left + col * (sh.w + sh.gapX)) * k + 'px', top: (sh.top + row * (sh.h + sh.gapY)) * k + 'px', width: sh.w * k + 'px', height: sh.h * k + 'px' };
      const s = n >= skip ? data.stickers[n - skip] : null;
      if (!s) { page.append(h('div', { class: 'stk ' + (n < skip ? 'used' : 'blank'), style: box })); continue; }
      const hh = sh.h * k; const small = sh.h < 45;
      page.append(h('div', { class: 'stk' + (s.damaged ? ' dmg' : '') + (small ? ' small' : ''), style: { ...box, '--h': hh + 'px' } },
        h('i', { class: 'stk-bar' }),
        h('div', { class: 'stk-body' }, h('b', {}, s.code),
          st.label && s.label ? h('span', { class: 'stk-lbl' }, s.label) : null,
          st.cabinet && s.cabinet && !small ? h('span', { class: 'stk-cab' }, s.cabinet) : null),
        st.colors && s.colors.length && sh.h >= 40 ? h('span', { class: 'dots' }, s.colors.slice(0, 8).map((c) => h('i', { style: { background: '#' + c } }))) : null));
    }
    preview.replaceChildren(page);
    const sheets = Math.ceil((data.stickers.length + skip) / per) || 1;
    count.textContent = `${plural(data.stickers.length, 'sticker')} on ${plural(sheets, 'sheet')}. This shows the first sheet.`;
  }
  draw();
};

// ---------------------------------------------------------------- sorting style
const RULE_KINDS = [['', 'Anything'], ['minifig', 'A kind of minifig part'], ['condition', 'A condition'], ['size', 'Pieces of a size'], ['group', 'A kind of part'], ['color_family', 'A color family'], ['category', 'One category'], ['theme', 'One theme']];
views.organize = async (root) => {
  root.append(viewHead('Sorting style', 'How your drawers are organized. New pieces follow it, and changing it gives you a list of what to move.'));
  const [settings, unsorted, advice, units] = await Promise.all([api('/settings'), api('/items?unsorted=1'), api('/organize/advice'), loadStorage()]);
  const current = settings.org_strategy || 'category';
  const rank = Object.fromEntries(advice.ranked.map((r) => [r.id, r]));
  let selected = current;
  const labelOf = (id) => meta.strategies.find((x) => x.id === id)?.label || id;

  // Claude designs a plan from what you own, how many of each, and your drawers.
  const designBox = h('div', { style: { marginBottom: '36px' } });
  root.append(designBox);
  const saved = await api('/organize/custom');
  const SPLIT_TEXT = { none: 'one drawer', color: 'a drawer per color', color_family: 'a drawer per color family', category: 'a drawer per category', part: 'a drawer per part', size: 'a drawer per size', minifig: 'a drawer per minifig part' };
  const FIELD_TEXT = { kind: '', group: '', category: '', color_family: '', color: '', size: '', minifig: '', theme: 'theme ', condition: 'condition ', name_contains: 'name has ' };
  const takes = (m) => { const bits = Object.entries(m || {}).filter(([, v]) => v).map(([k, v]) => `${FIELD_TEXT[k] ?? ''}${v}`); return bits.length ? bits.join(', ') : 'Everything else'; };
  function showPlan(plan, fresh) {
    const byName = Object.fromEntries((plan.preview || []).map((g) => [g.name, g]));
    const total = (plan.preview || []).reduce((n, g) => n + g.drawers, 0);
    const goals = h('textarea', { rows: 2, placeholder: 'Optional: anything Claude should know, like "mostly minifig parts" or "I have two 44-drawer cabinets"' });
    designBox.replaceChildren(section(fresh ? 'Claude’s plan for your storage' : 'Your plan from Claude',
      actions(
        h('button', { class: 'btn', onclick: () => design(goals.value) }, fresh ? 'Try again' : 'Redesign'),
        fresh ? h('button', { class: 'btn primary', onclick: async () => {
          try { await api('/organize/custom', { method: 'PUT', body: plan }); await loadMeta(); toast('Saved. Here are the moves to switch to it.'); go('organize'); setTimeout(() => document.querySelector('.strategy[data-id="custom"]')?.click(), 400); } catch (e) { fail(e); }
        } }, 'Use this plan') : (current !== 'custom' ? h('button', { class: 'btn primary', onclick: () => pick('custom', true) }, 'See the moves') : h('span', { class: 'chip ok' }, 'In use'))),
      h('p', { style: { margin: '0 0 6px', fontSize: '16px', maxWidth: '75ch' } }, plan.summary),
      h('p', { class: 'muted', style: { margin: '0 0 14px' } }, `${plural(plan.groups.length, 'group')}${total ? `, ${plural(total, 'drawer')} for what you have now` : ''}. ${plan.storage}`),
      h('table', { class: 'list' }, h('thead', {}, h('tr', {}, h('th', {}, 'Group'), h('th', {}, 'Takes'), h('th', {}, 'Split into'), h('th', { class: 'num' }, 'Pieces'), h('th', { class: 'num' }, 'Drawers'))),
        h('tbody', {}, plan.groups.map((g) => h('tr', { title: g.why }, h('td', {}, h('b', {}, g.name), h('div', { class: 'sub2' }, g.why)), h('td', {}, takes(g.match)), h('td', {}, SPLIT_TEXT[g.split] || g.split),
          h('td', { class: 'num' }, num(byName[g.name]?.pieces)), h('td', { class: 'num' }, num(byName[g.name]?.drawers)))))),
      plan.tips?.length ? h('ul', { class: 'tips' }, plan.tips.map((t) => h('li', {}, t))) : null,
      h('div', { style: { marginTop: '14px' } }, fld('Ask for changes', goals))));
  }
  function designIntro() {
    const goals = h('textarea', { rows: 2, placeholder: 'Optional: anything Claude should know, like "mostly minifig parts" or "I have two 44-drawer cabinets"' });
    designBox.replaceChildren(section('Have Claude design your storage',
      h('p', { class: 'muted', style: { margin: '0 0 14px', maxWidth: '70ch' } }, 'Instead of a standard style, Claude looks at what you own, how many of each piece, and your drawers, then makes groups sized to fit: big groups split across drawers, small ones share.'),
      h('div', { class: 'col', style: { maxWidth: '640px' } }, goals,
        h('div', { class: 'row' }, meta.keys.anthropic ? h('button', { class: 'btn primary', onclick: () => design(goals.value) }, 'Design my storage') : h('a', { class: 'btn primary', href: '#/settings' }, 'Connect Claude first')))));
  }
  async function design(goals) {
    designBox.replaceChildren(section('Have Claude design your storage', spinner('Claude is looking at your pieces and drawers. This takes about a minute.')));
    try { showPlan(await api('/organize/design', { method: 'POST', body: { goals } }), true); } catch (e) { fail(e); saved ? showPlan(saved, false) : designIntro(); }
  }
  if (saved) showPlan(saved, false); else designIntro();

  // What's best for this collection
  root.append(h('section', { class: 'card' },
    h('div', { class: 'section-title' }, h('h2', {}, 'What works best for you')),
    h('p', { class: 'lede', style: { margin: '0 0 14px' } }, advice.summary),
    h('div', { class: 'row' },
      advice.recommended !== current ? h('button', { class: 'btn primary', onclick: () => pick(advice.recommended, true) }, `Look at ${labelOf(advice.recommended).toLowerCase().replace('claude', 'Claude')}`) : h('span', { class: 'chip ok' }, 'That’s the style you use'),
      meta.keys.anthropic ? h('button', { class: 'btn ghost', onclick: () => { chatState.pending = `Explain which sorting style is best for my collection and storage, and why. The app recommends ${labelOf(advice.recommended)}. Should I use different styles for different cabinets?`; go('claude'); } }, 'Ask Claude to explain') : null),
    advice.tips.length ? h('ul', { class: 'tips' }, advice.tips.map((t) => h('li', {}, t))) : null));

  // The styles
  const detail = h('div');
  const list = h('div', { class: 'strategies', role: 'radiogroup', 'aria-label': 'Sorting style' }, meta.strategies.filter((st) => st.id !== 'custom' || saved).map((st) => {
    const r = rank[st.id];
    const fitText = !r || !advice.stats.pieces ? null : !advice.stats.drawers ? `${plural(r.groups, 'group')}` : r.fits ? `${plural(r.groups, 'group')}, fits your drawers` : `${plural(r.groups, 'group')}, needs ${plural(r.groups - advice.stats.drawers, 'more drawer')}`;
    const c = h('button', { type: 'button', role: 'radio', 'aria-checked': String(st.id === selected), class: 'strategy' + (st.id === selected ? ' on' : ''), 'data-id': st.id },
      h('span', { class: 'radio' }),
      h('h3', {}, st.label, st.id === current ? h('small', {}, 'In use') : null, st.id === advice.recommended ? h('small', { class: 'rec' }, 'Best fit') : null),
      h('p', {}, st.description),
      fitText ? h('p', { class: 'fit' + (r.fits ? '' : ' bad') }, fitText) : null);
    c.onclick = () => pick(st.id);
    return c;
  }));
  root.append(list, detail);

  if (unsorted.length) {
    root.append(h('div', { class: 'callout row', style: { justifyContent: 'space-between', margin: '28px 0' } },
      h('span', {}, h('b', {}, `${plural(unsorted.length, 'item')} ${unsorted.length === 1 ? 'has' : 'have'} no place yet.`), ' Give them one using the styles in use.'),
      h('button', { class: 'btn primary', onclick: async () => { const r = await api('/organize/place-unsorted', { method: 'POST' }); toast(`Placed ${r.placed.length}.${r.remaining ? ` ${r.remaining} still need storage.` : ''}`); go('organize'); } }, 'Put them away')));
  }
  const planBox = h('div');
  root.append(planBox);

  // Different styles for different cabinets
  const roots = units.filter((u) => !u.parent_id && (!u.is_damaged_bin || u.children));
  const zoneBox = h('div');
  root.append(section('Different styles for different cabinets',
    h('p', { class: 'muted', style: { margin: '0 0 14px', maxWidth: '68ch' } }, 'Each cabinet can sort its own way and take only certain pieces. For example, a small-parts case that takes tiny pieces sorted by exact part, next to a big cabinet sorted by category. Pieces go to the most specific cabinet that takes them.'),
    zoneBox));
  const zoneRows = () => zoneBox.replaceChildren(roots.length ? h('table', { class: 'list zones' },
    h('thead', {}, h('tr', {}, h('th', {}, 'Cabinet or bin'), h('th', {}, 'Sorting style'), h('th', {}, 'Takes'))),
    h('tbody', {}, roots.map(zoneRow))) : h('p', { class: 'muted' }, 'Add storage to set styles per cabinet.'));
  function zoneRow(u) {
    const rule = u.rule || {};
    let kind = RULE_KINDS.map(([k]) => k).find((k) => k && rule[k]) || '';
    let value = kind ? rule[kind] : '';
    const valueBox = h('span');
    const save = async (patch) => {
      try { await api('/storage/' + u.id, { method: 'PUT', body: patch }); Object.assign(u, patch); toast(`Saved ${u.name}.`); preview(); } catch (e) { fail(e); }
    };
    const saveRule = () => save({ rule: kind && value ? { [kind]: value } : null });
    const renderValue = () => {
      const opts = { condition: Object.values(meta.conditions || {}), minifig: meta.zones.minifig, size: meta.zones.size, group: meta.zones.group, color_family: meta.zones.color_family }[kind];
      valueBox.replaceChildren(!kind ? '' : opts
        ? h('select', { 'aria-label': 'Which', onchange: (e) => { value = e.target.value; saveRule(); } }, h('option', { value: '' }, 'Choose'), opts.map((o) => h('option', { selected: value === o }, o)))
        : h('input', { type: 'text', 'aria-label': 'Which', value, placeholder: kind === 'theme' ? 'Star Wars' : 'Plates', onchange: (e) => { value = e.target.value.trim(); saveRule(); } }));
    };
    renderValue();
    return h('tr', {},
      h('td', {}, h('b', {}, u.name), h('div', { class: 'sub2' }, (u.children ? plural(u.children, u.type === 'case' ? 'slot' : 'drawer') : u.type) + (u.is_damaged_bin ? ', damaged pieces only' : ''))),
      h('td', {}, h('select', { 'aria-label': `Sorting style for ${u.name}`, onchange: (e) => save({ strategy: e.target.value || null }) },
        h('option', { value: '' }, `Default: ${labelOf(current).toLowerCase().replace('claude', 'Claude')}`),
        meta.strategies.filter((x) => x.id !== 'custom' || saved).map((x) => h('option', { value: x.id, selected: u.strategy === x.id }, x.label)))),
      h('td', {}, h('div', { class: 'row', style: { flexWrap: 'nowrap', gap: '8px' } },
        h('select', { 'aria-label': `What ${u.name} takes`, onchange: (e) => { kind = e.target.value; value = ''; renderValue(); if (!kind) saveRule(); } }, RULE_KINDS.map(([k, l]) => h('option', { value: k, selected: kind === k }, l))),
        valueBox)));
  }
  zoneRows();

  function pick(id, scroll) {
    selected = id;
    list.querySelectorAll('.strategy').forEach((x) => { const on = x.dataset.id === id; x.classList.toggle('on', on); x.setAttribute('aria-checked', String(on)); });
    explain(); preview();
    if (scroll) detail.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function explain() {
    const st = meta.strategies.find((x) => x.id === selected);
    const r = rank[selected];
    detail.replaceChildren(h('div', { class: 'callout explain' },
      h('h2', { style: { margin: '0 0 12px' } }, st.label),
      h('dl', { class: 'kv' },
        h('dt', {}, 'Best for'), h('dd', {}, st.best_for),
        h('dt', {}, 'Good'), h('dd', {}, st.pros),
        h('dt', {}, 'Watch out'), h('dd', {}, st.cons),
        h('dt', {}, 'Storage it needs'), h('dd', {}, st.storage),
        r?.reasons.length ? [h('dt', {}, 'For your collection'), h('dd', {}, r.reasons.join(' '))] : null),
      selected === 'pile' ? pileSettings() : null));
  }
  function pileSettings() {
    const p = { ...meta.pile };
    const save = async (patch) => {
      Object.assign(p, patch);
      try { await api('/settings', { method: 'PUT', body: { pile_threshold: p.threshold, pile_by: p.by } }); await loadMeta(); toast('Saved.'); preview(); } catch (e) { fail(e); }
    };
    return h('div', { class: 'pile-settings' },
      h('h3', {}, 'How the mixed bins work'),
      h('div', { class: 'grid2', style: { gap: '14px', maxWidth: '640px' } },
        fld('Give a kind its own drawer at', h('div', { class: 'row', style: { flexWrap: 'nowrap', gap: '8px' } },
          h('input', { type: 'number', min: 2, max: 500, value: p.threshold, style: { width: '90px' }, onchange: (e) => save({ threshold: Math.max(2, Number(e.target.value) || 20) }) }), h('span', {}, 'pieces'))),
        fld('What counts as one kind', h('select', { onchange: (e) => save({ by: e.target.value }) },
          Object.entries(p.options).map(([k, l]) => h('option', { value: k, selected: p.by === k }, l))))),
      h('p', { class: 'small', style: { margin: '10px 0 0', maxWidth: '68ch' } }, 'When a kind reaches that count, the Storage page lists it under Ready to take out, with the empty drawer to move it into. You can use this style for just one cabinet below, and keep a sorted cabinet next to it.'));
  }
  async function preview() {
    planBox.replaceChildren(spinner('Working out the moves'));
    const plan = await api('/organize/plan?strategy=' + selected);
    const isCurrent = selected === current;
    planBox.replaceChildren(section(isCurrent ? 'Tidy up' : `Switch to ${labelOf(selected).toLowerCase().replace('claude', 'Claude')}`,
      actions(plan.moves.length ? h('button', { class: 'btn', onclick: () => window.print() }, 'Print the list') : null,
        h('button', { class: 'btn primary', disabled: !plan.moves.length && isCurrent, onclick: async () => {
          if (plan.moves.length && !confirm(`Record ${plural(plan.moves.length, 'move')}? Then move the pieces by hand using the list.`)) return;
          const r = await api('/organize/apply', { method: 'POST', body: { strategy: selected } });
          toast(isCurrent ? `${plural(r.moves, 'move')} recorded.` : `Switched. ${plural(r.moves, 'move')} recorded.`); await loadMeta(); go('organize');
        } }, isCurrent ? 'Record these moves' : 'Switch to this style')),
      h('p', { class: 'muted', style: { margin: '0 0 14px' } }, plan.moves.length
        ? `${plural(plan.moves.length, 'lot')} to move. Each group stays in the drawer that already holds most of it.${isCurrent ? '' : ' Cabinets with their own style keep it.'}`
        : 'Everything is already where it belongs.',
      plan.unplaced.length ? ` ${plural(plan.unplaced.length, 'item')} won’t fit; add ${plural(plan.units_needed, 'more drawer')}.` : ''),
      plan.moves.length ? h('table', { class: 'list' }, h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', { class: 'num' }, 'Qty'), h('th', {}, 'Piece'), h('th', {}, 'Take from'), h('th', {}, 'Put in'), h('th', {}, 'Label'))),
        h('tbody', {}, plan.moves.map((m) => h('tr', {}, h('td', {}, img(m.image_url)), h('td', { class: 'num qty' }, `${m.qty}x`), h('td', {}, h('div', { class: 'itemno' }, [m.color_name, m.name || m.item_no].filter(Boolean).join(' ')), h('div', { class: 'sub2' }, m.item_no)),
          h('td', { class: 'muted' }, m.from || 'Unsorted'), h('td', {}, h('b', {}, m.to)), h('td', {}, tape(m.key, m.key === 'Damaged' ? 'dmg' : m.key === 'Pinned' ? 'pinned' : '')))))) : null,
      plan.unplaced.length ? h('p', { style: { color: 'var(--red)' } }, 'Needs space: ', [...new Set(plan.unplaced.map((u) => u.key))].join(', ')) : null));
  }
  explain();
  preview();
};

function stat(label, value, sub) {
  return h('div', { class: 'stat' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), sub != null ? h('div', { class: 'sub' }, sub) : null);
}
// ---------------------------------------------------------------- set lookup
views.lookup = async (root, params) => {
  root.append(viewHead('Price check', 'What a set, minifig or part sells for on BrickLink, and how many you have.'));
  const kindSel = h('select', { style: { width: 'auto' }, 'aria-label': 'Type' }, h('option', { value: 'set' }, 'Set'), h('option', { value: 'minifig' }, 'Minifig'), h('option', { value: 'part' }, 'Part'));
  const q = h('input', { type: 'text', 'aria-label': 'Number', placeholder: '10305, 75192, sw0002', value: params.get('no') || '', style: { maxWidth: '320px' }, onkeydown: (e) => { if (e.key === 'Enter') run(); } });
  const out = h('div', { style: { marginTop: '28px' } });
  root.append(h('div', { class: 'row', style: { flexWrap: 'nowrap' } }, kindSel, q, h('button', { class: 'btn primary', onclick: run }, 'Look up')), out);
  if (params.get('kind')) kindSel.value = params.get('kind');
  async function run() {
    const no = q.value.trim(); if (!no) return;
    out.replaceChildren(spinner('Looking it up'));
    try {
      const r = await api(`/lookup/${kindSel.value}/${encodeURIComponent(no)}`);
      const pg = r.sources.price_guide;
      const valueNew = pg?.value_new; const valueUsed = pg?.value_used;
      out.replaceChildren(h('div', { class: 'grid2', style: { alignItems: 'start' } },
        h('div', { class: 'col', style: { gap: '22px' } },
          h('div', { class: 'callout row', style: { flexWrap: 'nowrap', alignItems: 'flex-start' } }, img(r.image_url, 'thumb lg'),
            h('div', {}, h('h2', { style: { margin: 0 } }, r.name || no), h('div', { class: 'muted' }, [no, r.theme, r.year].filter(Boolean).join(', ')))),
          h('div', { class: 'stats', style: { margin: 0 } },
            stat('New', money(valueNew)), stat('Used', money(valueUsed))),
          pg ? h('p', { class: 'small muted', style: { margin: 0 } }, `Sold on BrickLink in the last 6 months: new ${money(pg.new?.min)} to ${money(pg.new?.max)}, used ${money(pg.used?.min)} to ${money(pg.used?.max)}.`) : null,
          r.errors.length ? h('p', { class: 'small', style: { color: 'var(--red)', margin: 0 } }, r.errors.join(' ')) : null,
          !r.sources.bricklink && !pg && !r.errors.length ? h('p', { class: 'small muted', style: { margin: 0 } }, 'Connect BrickLink in Settings to see prices here.') : null,
          h('div', { class: 'row' },
            h('button', { class: 'btn primary', onclick: () => { scanState.lookUp = no; go('scan'); } }, 'Add to inventory'),
            kindSel.value === 'set' ? h('button', { class: 'btn', onclick: async (e) => {
              if (!confirm(`Add every part and minifig from set ${no} to your inventory? Each one is filed in a drawer.`)) return;
              const b = e.currentTarget; b.disabled = true;
              try { const p = await api(`/sets/${encodeURIComponent(no)}/partout`, { method: 'POST', body: { condition: 'used' } }); toast(`Added ${plural(p.lots, 'lot')}, ${p.placed} filed in drawers.`); } catch (er) { fail(er); }
              b.disabled = false;
            } }, 'Part it out') : null)),
        h('div', { class: 'col', style: { gap: '28px' } },
          section('Price history', lineChart([{ name: 'New', color: VALUE, points: r.history.map((x) => ({ x: x.date, y: x.value_new })) }, { name: 'Used', color: PAID, points: r.history.map((x) => ({ x: x.date, y: x.value_used })) }])),
          section('In your inventory', r.owned.length ? h('ul', { class: 'todo' }, r.owned.map((o) => h('li', {},
            h('span', {}, h('span', { class: 'qty' }, `${o.qty}x `), condText(o.condition).toLowerCase(), o.damaged ? ', damaged' : '', o.color_name ? `, ${o.color_name}` : ''), h('span', { class: 'muted' }, o.location || 'Unsorted'))))
            : h('p', { class: 'muted' }, 'You don’t own this yet.')))));
    } catch (e) { out.replaceChildren(h('p', { style: { color: 'var(--red)' } }, e.message)); }
  }
  if (q.value) run();
};

// ---------------------------------------------------------------- orders
const PLATFORMS = ['BrickLink', 'BrickOwl', 'eBay', 'In person', 'Other'];
const orderState = { direction: 'sale', open: true };
let orderMeta = null;
const statusChip = (o) => h('span', { class: 'chip status-' + o.status }, orderMeta?.status?.[o.status] || o.status);

views.orders = async (root) => {
  orderMeta ||= await api('/orders/meta');
  const st = orderState;
  root.append(viewHead('Orders', 'What you sell and what you buy: which drawer to pick each piece from, shipping, tracking and labels.',
    meta.keys.bricklink ? h('button', { class: 'btn', onclick: async (e) => {
      const b = e.currentTarget; b.disabled = true; b.textContent = 'Getting orders';
      try { const r = await api('/orders/sync/bricklink', { method: 'POST' }); toast(`BrickLink: ${plural(r.added, 'new order')}, ${r.updated} checked.`); render(); } catch (er) { fail(er); }
      b.disabled = false; b.textContent = 'Get BrickLink orders';
    } }, 'Get BrickLink orders') : null,
    h('button', { class: 'btn', onclick: () => orderDialog('purchase', render) }, 'Add a purchase'),
    h('button', { class: 'btn primary', onclick: () => orderDialog('sale', render) }, 'Add a sale')));
  const seg = (items, cur, onPick) => h('div', { class: 'seg', role: 'radiogroup' }, items.map(([v, l]) =>
    h('button', { class: cur === v ? 'on' : '', onclick: () => onPick(v) }, l)));
  const bar = h('div', { class: 'row', style: { marginBottom: '18px' } });
  const list = h('div');
  root.append(bar, list);
  async function render() {
    bar.replaceChildren(seg([['sale', 'Sales'], ['purchase', 'Purchases']], st.direction, (v) => { st.direction = v; render(); }),
      seg([[true, 'Open'], [false, 'All']], st.open, (v) => { st.open = v; render(); }));
    const rows = await api(`/orders?direction=${st.direction}${st.open ? '&status=open' : ''}`);
    if (!rows.length) {
      list.replaceChildren(h('div', { class: 'empty' },
        h('h2', {}, st.direction === 'sale' ? 'No sales yet' : 'No purchases yet'),
        h('p', {}, st.direction === 'sale'
          ? 'Add a sale, or get your orders from BrickLink. Each order lists the drawer to pick every piece from, takes the pieces out of your inventory when it ships, and prints the address label and packing slip.'
          : 'Add something you bought. When it arrives, press Received and every piece is added to your inventory with the drawer to put it in.'),
        h('button', { class: 'btn primary', onclick: () => orderDialog(st.direction, render) }, st.direction === 'sale' ? 'Add a sale' : 'Add a purchase')));
      return;
    }
    list.replaceChildren(h('table', { class: 'list orders' },
      h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'Order'), h('th', {}, st.direction === 'sale' ? 'Buyer' : 'Seller'), h('th', {}, 'Date'), h('th', { class: 'num' }, 'Pieces'), h('th', {}, 'Status'), h('th', {}, 'Tracking'), h('th', { class: 'num' }, 'Total'))),
      h('tbody', {}, rows.map((o) => h('tr', { class: 'click', tabindex: 0, onclick: () => orderSheet(o.id, render), onkeydown: (e) => { if (e.key === 'Enter') orderSheet(o.id, render); } },
        h('td', {}, img(o.image_url)),
        h('td', {}, h('div', { class: 'itemno' }, o.order_no || `#${o.id}`), h('div', { class: 'sub2' }, o.platform || '')),
        h('td', {}, o.name || '–'),
        h('td', {}, o.ordered_at || ''),
        h('td', { class: 'num' }, `${o.pieces}`),
        h('td', {}, statusChip(o)),
        h('td', {}, o.tracking ? h('a', { href: o.tracking.url, target: '_blank', onclick: (e) => e.stopPropagation() }, `${o.tracking.carrier} ${o.tracking.number.slice(-6)}`) : h('span', { class: 'muted' }, '–')),
        h('td', { class: 'num' }, money(o.total ?? (o.subtotal + (o.shipping_cost || 0)))))))));
  }
  await render();
};

function orderDialog(direction, done) {
  const v = { direction, platform: 'BrickLink', order_no: '', name: '', address: '', email: '', shipping_cost: '', total: '', notes: '' };
  const inp = (k, type = 'text', extra = {}) => h('input', { type, value: v[k], ...extra, oninput: (e) => { v[k] = e.target.value; } });
  dialog(direction === 'sale' ? 'Add a sale' : 'Add a purchase', h('div', { class: 'col' },
    h('div', { class: 'grid2', style: { gap: '12px' } },
      fld('Sold on', h('select', { onchange: (e) => { v.platform = e.target.value; } }, PLATFORMS.map((p) => h('option', {}, p)))),
      fld('Order number', inp('order_no', 'text', { placeholder: 'Optional' }))),
    fld(direction === 'sale' ? 'Buyer' : 'Seller', inp('name')),
    direction === 'sale' ? fld('Ship to', h('textarea', { rows: 4, placeholder: 'Name\nStreet\nCity, State ZIP\nCountry', oninput: (e) => { v.address = e.target.value; } })) : null,
    h('div', { class: 'grid2', style: { gap: '12px' } }, fld('Shipping cost', inp('shipping_cost', 'number', { step: '0.01', min: 0, placeholder: 'Optional' })), fld('Order total', inp('total', 'number', { step: '0.01', min: 0, placeholder: 'Optional' })))),
  (d) => h('button', { class: 'btn primary', onclick: async () => {
    try { const o = await api('/orders', { method: 'POST', body: v }); d.close(); done(); orderSheet(o.id, done); } catch (e) { fail(e); }
  } }, 'Add, then add the pieces'));
}

async function orderSheet(id, done) {
  openSheet(spinner());
  orderMeta ||= await api('/orders/meta').catch(sheetFailed);
  const o = await api('/orders/' + id).catch(sheetFailed);
  const isSale = o.direction === 'sale';
  const reopen = () => { done?.(); orderSheet(id, done); };
  const out = h('div');
  const next = o.steps[o.steps.indexOf(o.status) + 1];
  const stepLabel = { paid: 'Mark as paid', packed: 'Mark as packed', shipped: 'Mark as shipped', delivered: 'Mark as delivered', received: 'Received: add to my inventory' };
  const setStatus = async (status) => {
    if (status === 'shipped' && isSale && !confirm(`Mark as shipped? ${plural(o.pieces, 'piece')} come out of your inventory.`)) return;
    try {
      const r = await api(`/orders/${id}/status`, { method: 'POST', body: { status } });
      toast(`${orderMeta.status[status]}.${r.bricklink ? ` BrickLink ${r.bricklink}.` : ''}`);
      done?.();
      if (r.putaway?.length) {
        await orderSheet(id, done);
        $('#sheet').prepend(h('div', { class: 'callout col', style: { gap: '10px', marginBottom: '18px' } }, h('h3', { style: { margin: 0 } }, 'Put them away'),
          h('table', { class: 'list' }, h('tbody', {}, r.putaway.map((p) => h('tr', {}, h('td', {}, img(p.image_url)), h('td', { class: 'num qty' }, `${p.qty}x`),
            h('td', {}, h('div', { class: 'itemno' }, [p.color_name, p.name].filter(Boolean).join(' ')), h('div', { class: 'sub2' }, p.item_no)),
            h('td', {}, h('b', {}, p.location || 'No room yet'))))))));
      } else orderSheet(id, done);
    } catch (e) { fail(e); }
  };

  // Shipping and tracking
  const ship = { carrier: o.carrier || '', tracking_no: o.tracking_no || '', name: o.name || '', address: o.address || '' };
  let size = localStorage.getItem('labelSize') || '4x6';
  const shipBox = h('div', { class: 'col', style: { gap: '12px' } },
    isSale ? fld('Ship to', h('textarea', { rows: 4, oninput: (e) => { ship.address = e.target.value; } }, ship.address)) : null,
    h('div', { class: 'grid2', style: { gap: '12px', gridTemplateColumns: '1fr 2fr' } },
      fld('Carrier', h('select', { onchange: (e) => { ship.carrier = e.target.value; } }, h('option', { value: '' }, 'Work it out from the number'), orderMeta.carriers.map((c) => h('option', { selected: c === o.carrier }, c)))),
      fld('Tracking number', h('input', { type: 'text', value: ship.tracking_no, placeholder: 'Paste it from the carrier’s label', oninput: (e) => { ship.tracking_no = e.target.value.trim(); } }))),
    h('div', { class: 'row' },
      h('button', { class: 'btn sm', onclick: async () => { try { await api('/orders/' + id, { method: 'PUT', body: ship }); toast('Saved.'); reopen(); } catch (e) { fail(e); } } }, 'Save'),
      o.tracking ? h('a', { class: 'btn ghost sm', href: o.tracking.url, target: '_blank' }, `Track on ${o.tracking.carrier === 'Other' ? '17TRACK' : o.tracking.carrier}`) : null));
  const printBox = h('div', { class: 'row' },
    h('select', { style: { width: 'auto' }, 'aria-label': 'Label size', onchange: (e) => { size = e.target.value; localStorage.setItem('labelSize', size); } },
      Object.entries(orderMeta.labels).map(([k, l]) => h('option', { value: k, selected: size === k }, l.name))),
    h('button', { class: 'btn', onclick: () => window.open(`/api/orders/${id}/label.pdf?size=${size}`, '_blank') }, 'Print address label'),
    h('button', { class: 'btn', onclick: () => window.open(`/api/orders/${id}/slip.pdf`, '_blank') }, isSale ? 'Print packing slip' : 'Print list'));

  // Lines
  const lineRow = (l) => h('tr', { class: l.picked ? 'picked' : '' },
    isSale ? h('td', {}, h('input', { type: 'checkbox', checked: l.picked, 'aria-label': 'Picked', onchange: async (e) => { await api(`/orders/${id}/items/${l.id}`, { method: 'PUT', body: { picked: e.target.checked } }); e.target.closest('tr').classList.toggle('picked', e.target.checked); } })) : null,
    h('td', {}, img(l.image_url)),
    h('td', {},
      h('div', { class: 'itemno' }, h('b', {}, `${l.qty}x `), l.name || l.item_no),
      h('div', { class: 'sub2 row', style: { gap: '7px' } }, `${l.kind === 'part' ? '' : kindLabel[l.kind] + ' '}${l.item_no}`,
        l.color_name ? h('span', { class: 'row', style: { gap: '5px', flexWrap: 'nowrap' } }, swatch(l), l.color_name) : null,
        l.condition ? h('span', {}, condText(l.condition)) : null)),
    h('td', { class: 'where' },
      isSale ? (l.location ? h('b', {}, l.location) : h('span', { class: 'chip warn' }, l.item_id ? 'Unsorted' : 'Not in inventory')) : null,
      isSale && l.in_stock != null && l.in_stock < l.qty && !o.stock_done ? h('div', { class: 'sub2', style: { color: 'var(--red)' } }, `Only ${l.in_stock} in stock`) : null,
      h('div', { class: 'sub2' }, l.unit_price != null ? `${money(l.unit_price)} each` : '')),
    o.stock_done ? null : h('td', {}, h('button', { class: 'btn ghost sm', 'aria-label': 'Remove', onclick: async () => { await api(`/orders/${id}/items/${l.id}`, { method: 'DELETE' }); reopen(); } }, 'Remove')));

  // Adding pieces: from your inventory for a sale, by number for a purchase.
  const addBox = h('div', { class: 'col', style: { gap: '8px' } });
  if (!o.stock_done) {
    const found = h('div');
    const q = h('input', { type: 'search', placeholder: isSale ? 'Find in your inventory: number, name or color' : 'Number or name, like 3001 or minifig head', 'aria-label': 'Find a piece' });
    let t;
    q.oninput = () => { clearTimeout(t); t = setTimeout(search, 250); };
    async function search() {
      const term = q.value.trim();
      if (!term) { found.replaceChildren(); return; }
      const rows = isSale ? await api('/items?q=' + encodeURIComponent(term)) : await api(`/search?q=${encodeURIComponent(term)}&limit=8`);
      found.replaceChildren(h('table', { class: 'list' }, h('tbody', {}, rows.slice(0, 8).map((r) => {
        const line = { qty: isSale ? 1 : 1, unit_price: '' };
        let colorId = r.color_id ?? '';
        return h('tr', {}, h('td', {}, img(isSale ? itemPic(r) : r.image_url)),
          h('td', {}, h('div', { class: 'itemno' }, [isSale ? r.color_name : null, r.name || r.item_no].filter(Boolean).join(' ')), h('div', { class: 'sub2' }, isSale ? `${r.qty} in ${r.location || 'Unsorted'}` : `${kindLabel[r.kind]} ${r.item_no}`)),
          !isSale && r.kind === 'part' ? h('td', {}, h('select', { 'aria-label': 'Color', onchange: (e) => { colorId = e.target.value; } }, h('option', { value: '' }, 'Color'), meta.colors.map((c) => h('option', { value: c.id }, c.name)))) : h('td', {}),
          h('td', {}, h('input', { type: 'number', min: 1, max: isSale ? r.qty : undefined, value: 1, style: { width: '70px' }, 'aria-label': 'How many', oninput: (e) => { line.qty = Number(e.target.value) || 1; } })),
          h('td', {}, h('input', { type: 'number', step: '0.01', min: 0, placeholder: 'Price each', style: { width: '100px' }, 'aria-label': 'Price each', oninput: (e) => { line.unit_price = e.target.value; } })),
          h('td', {}, h('button', { class: 'btn primary sm', onclick: async () => {
            const body = isSale ? { item_id: r.id, ...line } : { kind: r.kind, item_no: r.item_no, name: r.name, image_url: r.image_url, color_id: colorId === '' ? null : Number(colorId), ...line };
            try { await api(`/orders/${id}/items`, { method: 'POST', body }); reopen(); } catch (e) { fail(e); }
          } }, 'Add')));
      }))));
    }
    addBox.append(h('h3', { style: { margin: 0 } }, 'Add pieces'), q, found);
  }

  openSheet(h('div', { class: 'col', style: { gap: '18px' } }, out,
    h('div', {}, h('div', { class: 'row' }, h('h2', { style: { margin: 0 } }, `${isSale ? 'Sale' : 'Purchase'} ${o.order_no || '#' + o.id}`), statusChip(o)),
      h('div', { class: 'muted small', style: { marginTop: '4px' } }, [o.platform, o.name, o.ordered_at].filter(Boolean).join(', '))),
    h('ol', { class: 'order-steps' }, o.steps.map((s, i) => h('li', { class: i <= o.steps.indexOf(o.status) ? 'done' : '' }, orderMeta.status[s]))),
    o.status === 'cancelled' ? h('p', { class: 'chip dmg' }, 'Cancelled') : h('div', { class: 'row' },
      next ? h('button', { class: 'btn primary', disabled: !o.items.length, onclick: () => setStatus(next) }, stepLabel[next]) : h('span', { class: 'chip ok' }, 'Done'),
      h('button', { class: 'btn ghost', onclick: () => { if (confirm('Cancel this order?' + (isSale && o.stock_done ? ' Its pieces go back into your inventory.' : ''))) setStatus('cancelled'); } }, 'Cancel order')),
    isSale && !o.stock_done && o.items.length ? h('p', { class: 'small muted', style: { margin: 0 } }, `Pick list: ${o.picked} of ${o.items.length} lots picked. Tick each one as you take it out of its drawer.`) : null,
    o.items.length ? h('table', { class: 'list order-lines' }, h('tbody', {}, o.items.map(lineRow))) : h('p', { class: 'muted', style: { margin: 0 } }, 'No pieces yet.'),
    h('p', { class: 'small', style: { margin: 0 } }, `${plural(o.pieces, 'piece')} in ${plural(o.items.length, 'lot')}${o.subtotal ? `, ${money(o.subtotal)}` : ''}${o.shipping_cost ? ` plus ${money(o.shipping_cost)} shipping` : ''}.`),
    addBox,
    h('hr', { style: { margin: 0 } }),
    h('h3', { style: { margin: 0 } }, 'Shipping'), shipBox,
    h('h3', { style: { margin: 0 } }, 'Print'), printBox,
    h('p', { class: 'small muted', style: { margin: 0 } }, 'The address label has your return address (Settings › Shipping), the address and a scannable tracking barcode. Buy postage from your carrier as usual.'),
    h('div', {}, h('button', { class: 'btn danger sm', onclick: async () => { if (!confirm('Delete this order? Your inventory is not changed.')) return; await api('/orders/' + id, { method: 'DELETE' }); closeSheet(); done?.(); } }, 'Delete order'))));
}

// ---------------------------------------------------------------- store
const storeState = { filter: 'all' };
const marketText = (l) => {
  const m = l.market;
  if (l.price_mode === 'manual' && !m) return h('span', { class: 'muted' }, '–');
  if (!m) return h('span', { class: 'muted' }, 'Not checked yet');
  if (m.status === 'wrong_color') return h('span', { class: 'chip warn', title: 'BrickLink doesn’t list this part in this color, so its prices are ignored.' }, 'Not made in this color?');
  if (m.status === 'no_sales') return h('span', { class: 'chip', title: 'Nothing sold in this color and condition in the last 6 months, so there’s no average to use.' }, 'No sales in this color');
  if (m.used_recent) return h('div', { title: `6-month average ${money(m.six_avg)}. The last weeks' sales are higher, so they're used.` }, money(m.avg), h('div', { class: 'sub2', style: { color: 'var(--green)' } }, `recent sales, +${Math.round((m.recent_avg / m.six_avg - 1) * 100)}%`));
  return h('div', {}, money(m.avg), h('div', { class: 'sub2' }, `${plural(m.sales, 'sale')}${m.ignored ? `, ${m.ignored} left out` : ''}`));
};
function storeStatus(l) {
  if (l.sync_error) return h('span', { class: 'chip dmg', title: l.sync_error }, 'Didn’t go through');
  if (l.hold?.reason === 'jump') return h('span', { class: 'chip flag' }, 'Price jumped');
  if (l.hold?.reason === 'drop') return h('span', { class: 'chip warn' }, 'Big drop: confirm');
  if (!l.active) return h('span', { class: 'chip' }, l.bl_inventory_id ? 'Will be removed' : 'Not for sale');
  const op = l.change?.op;
  if (op === 'create') return h('span', { class: 'chip status-paid' }, 'Will be added');
  if (op === 'update') return h('span', { class: 'chip status-paid', title: l.change.why }, 'Will update');
  if (op === 'delete') return h('span', { class: 'chip warn', title: l.change.why }, 'Will be removed');
  if (op === 'skip') return h('span', { class: 'chip warn' }, 'Needs a price');
  return l.bl_inventory_id ? h('span', { class: 'chip ok' }, 'In step') : h('span', { class: 'chip' }, '–');
}

views.store = async (root) => {
  const st = storeState;
  const head = h('div'); const statsEl = h('div'); const alertsEl = h('div'); const bar = h('div', { class: 'row', style: { margin: '6px 0 16px', justifyContent: 'space-between' } }); const list = h('div');
  root.append(head, statsEl, alertsEl, bar, list);
  async function render() {
    const d = await api('/store' + (st.filter !== 'all' ? `?filter=${st.filter}` : ''));
    const s = d.summary;
    // Until your first send, the page is just the steps to get there.
    if (!s.keys || !s.synced_once) { for (const el of [statsEl, alertsEl, bar]) el.replaceChildren(); head.replaceChildren(viewHead('Store', 'Three steps to sell your pieces on BrickLink. You only do this once.')); await storeGuide(list, s, render); return; }
    const sync = await api('/sync');
    const review = !!sync.review || ((!d.settings.auto_sync || !d.settings.auto_push) && s.changes > 0);
    const line = sync.review || (sync.error ? `BrickLink didn’t sync: ${sync.error}`
      : review ? `${plural(s.changes, 'change')} ready to send.`
      : s.changes ? `${plural(s.changes, 'change')} going to BrickLink in the next few minutes. You don’t have to do anything.`
      : `BrickLink is up to date.${sync.last_sync ? ` Synced ${ago(sync.last_sync)}.` : ''}`);
    head.replaceChildren(viewHead('Store', line,
      h('button', { class: 'btn', onclick: () => storeSettingsSheet(render) }, 'Prices and settings'),
      h('button', { class: 'btn', onclick: () => messagesSheet(render) }, 'Messages to buyers'),
      s.unlisted ? h('button', { class: 'btn', onclick: () => listDialog(s.unlisted, render) }, 'Sell more pieces') : null,
      review ? h('button', { class: 'btn primary', onclick: () => syncSheet(render) }, 'Check and send')
        : h('button', { class: 'btn primary', onclick: async (e) => { const b = e.currentTarget; b.disabled = true; b.textContent = 'Syncing'; await syncNow(); render().catch(fail); } }, 'Sync now')));
    statsEl.replaceChildren(h('div', { class: 'stats' },
      stat('For sale', plural(s.listed, 'lot'), `${s.pieces.toLocaleString()} pieces`),
      stat('Store value', money(s.value, 2), 'at your prices'),
      stat('On BrickLink', `${s.on_bricklink}`, s.last_push ? `last sent ${ago(s.last_push)}` : 'nothing sent yet'),
      s.attention ? stat('Need a look', `${s.attention}`, 'see the list below') : null),
    s.only_on_bricklink ? h('div', { class: 'callout row', style: { marginBottom: '24px', justifyContent: 'space-between' } }, h('span', {}, `${plural(s.only_on_bricklink, 'lot')} on BrickLink ${s.only_on_bricklink === 1 ? 'isn’t' : 'aren’t'} in BrickVault yet.`), h('button', { class: 'btn sm', onclick: () => syncSheet(render) }, 'Bring in')) : '');
    const alerts = await api('/store/alerts');
    alertsEl.replaceChildren(alerts.length ? section(`Price jumps (${alerts.length})`, h('p', { class: 'small muted', style: { marginTop: 0 } }, 'These went up a lot. Listed ones keep their old price until you choose, so they don’t sell cheap.'),
      h('table', { class: 'list' }, h('tbody', {}, alerts.map((a) => h('tr', {},
        h('td', {}, img(itemPic(a.item))),
        h('td', {}, h('div', { class: 'itemno' }, a.item.name || a.item.item_no), h('div', { class: 'sub2' }, a.item.item_no)),
        h('td', {}, h('div', {}, a.from != null ? `${money(a.from)} → ${money(a.to)}` : money(a.to), a.pct != null ? h('b', { style: { color: 'var(--green)', marginLeft: '6px' } }, `+${a.pct}%`) : null),
          h('div', { class: 'sub2' }, a.cheapest_for_sale ? `Cheapest for sale now ${money(a.cheapest_for_sale)} (${plural(a.for_sale || 0, 'lot')})` : '6-month sold average')),
        h('td', {}, a.listing_id ? h('div', { class: 'row', style: { gap: '6px', justifyContent: 'flex-end' } },
          h('button', { class: 'btn sm primary', onclick: async () => { await api(`/store/listings/${a.listing_id}/hold`, { method: 'POST', body: { action: 'accept' } }); toast(`Priced at ${money(a.suggested)}.`); render(); } }, `Price at ${money(a.suggested)}`),
          h('button', { class: 'btn sm ghost', onclick: async () => { await api(`/store/listings/${a.listing_id}/hold`, { method: 'POST', body: { action: 'keep' } }); render(); } }, `Keep ${money(a.price)}`))
          : h('div', { class: 'row', style: { gap: '6px', justifyContent: 'flex-end' } },
            h('button', { class: 'btn sm', onclick: async () => { await api('/store/list', { method: 'POST', body: { item_ids: [a.item.id], price_mode: 'manual', manual_price: a.suggested } }); await api(`/store/alerts/${a.item.id}`, { method: 'DELETE' }); toast(`Listed at ${money(a.suggested)}.`); render(); } }, `Sell at ${money(a.suggested)}`),
            h('button', { class: 'btn sm ghost', onclick: async () => { await api(`/store/alerts/${a.item.id}`, { method: 'DELETE' }); render(); } }, 'Dismiss')))))))) : '');
    const seg = (items, cur, onPick) => h('div', { class: 'seg', role: 'radiogroup' }, items.map(([v, l]) => h('button', { class: cur === v ? 'on' : '', onclick: () => onPick(v) }, l)));
    bar.replaceChildren(...[seg([['all', 'All'], ['rising', `Rising${s.rising ? ` (${s.rising})` : ''}`], ['attention', 'Needs a look'], ['changes', 'Waiting to send'], ['off', 'Not for sale']], st.filter, (v) => { st.filter = v; render(); })].filter(Boolean));
    if (!d.listings.length) {
      list.replaceChildren(h('div', { class: 'empty' }, st.filter === 'all'
        ? [h('h2', {}, 'Nothing for sale yet'), h('p', {}, 'Choose pieces from your inventory. Each gets the 6-month sold average for its exact color and condition, with your discounts.'),
          s.unlisted ? h('button', { class: 'btn primary', onclick: () => listDialog(s.unlisted, render) }, 'Sell pieces') : h('a', { class: 'btn primary', href: '#/scan' }, 'Add pieces first')]
        : st.filter === 'rising' ? [h('h2', {}, 'Nothing rising right now'), h('p', {}, 'When a piece’s recent sales are clearly above its 6-month average, it’s priced from the recent ones and shows here.')]
        : [h('h2', {}, 'Nothing here'), h('p', {}, 'Every lot is priced and in step with BrickLink.')]));
      return;
    }
    list.replaceChildren(h('table', { class: 'list store' },
      h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'Piece'), h('th', { class: 'num' }, 'For sale'), h('th', {}, '6-month average'), h('th', { class: 'num' }, 'Your price'), h('th', {}, 'On BrickLink'), h('th', {}, ''))),
      rowsInto(h('tbody'), d.listings, (l) => h('tr', { class: 'click' + (l.active ? '' : ' off') + (l.market?.used_recent && l.price_mode === 'auto' ? ' rising' : ''), tabindex: 0, onclick: () => listingSheet(l.id, render), onkeydown: (e) => { if (e.key === 'Enter') listingSheet(l.id, render); } },
        h('td', {}, img(itemPic(l.item))),
        h('td', {}, h('div', { class: 'itemno' }, l.item.name || l.item.item_no),
          h('div', { class: 'sub2 row', style: { gap: '7px' } }, `${l.item.kind === 'part' ? '' : kindLabel[l.item.kind] + ' '}${l.item.item_no}`, l.item.color_name ? h('span', { class: 'row', style: { gap: '5px', flexWrap: 'nowrap' } }, swatch(l.item), l.item.color_name) : null, h('span', {}, condText(l.item.condition)), l.item.damaged ? h('span', { class: 'chip dmg' }, 'Damaged') : null)),
        h('td', { class: 'num' }, `${l.want.qty}`, l.keep_qty ? h('div', { class: 'sub2' }, `${l.keep_qty} kept`) : null),
        h('td', {}, marketText(l)),
        h('td', { class: 'num' }, l.price != null ? h('b', {}, money(l.price)) : h('span', { class: 'muted' }, '–'), h('div', { class: 'sub2' }, l.price_mode === 'manual' ? 'your price' : (l.price_note?.steps?.filter((x) => !/^Recent sales/.test(x[0])).length > 1 ? l.price_note.steps.slice(1).filter((x) => !/^Recent sales/.test(x[0])).map((x) => x[0].replace(/ \(.*\)/, '')).join(', ') : ''))),
        h('td', {}, l.bl_inventory_id ? h('div', {}, `${l.bl_qty} at ${money(l.bl_price)}`) : h('span', { class: 'muted' }, 'Not yet')),
        h('td', {}, h('div', { class: 'col', style: { gap: '4px', alignItems: 'flex-start' } }, l.market?.used_recent && l.price_mode === 'auto' ? h('span', { class: 'chip rising', title: `Recent sales are ${Math.round((l.market.recent_avg / l.market.six_avg - 1) * 100)}% above the 6-month average` }, 'Rising') : null, storeStatus(l)))))));
  }
  await render();
};

function listDialog(unlisted, done) {
  const v = { kinds: ['part', 'minifig', 'set'], price_mode: 'auto' };
  const box = (k, label) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: true, onchange: (e) => { v.kinds = e.target.checked ? [...v.kinds, k] : v.kinds.filter((x) => x !== k); } }), label);
  dialog('Sell more pieces', h('div', { class: 'col' },
    h('p', { style: { margin: 0 } }, `${unlisted.toLocaleString()} lots in your inventory aren’t for sale yet. Put them all up, or open a piece in Inventory to sell just that one.`),
    h('div', { class: 'row' }, box('part', 'Parts'), box('minifig', 'Minifigs'), box('set', 'Sets')),
    fld('Price', h('select', { onchange: (e) => { v.price_mode = e.target.value; } }, h('option', { value: 'auto' }, '6-month sold average, with my discounts'), h('option', { value: 'manual' }, 'I’ll set each price'))),
    h('p', { class: 'small muted', style: { margin: 0 } }, 'BrickVault looks up their prices, then they go to BrickLink on their own.')),
  (d) => h('button', { class: 'btn primary', onclick: async () => {
    try { const r = await api('/store/list', { method: 'POST', body: { all_unlisted: true, kinds: v.kinds, price_mode: v.price_mode } }); d.close(); done(); toast(`${plural(r.listed, 'lot')} up for sale. Looking up prices.`); if (v.price_mode === 'auto' && r.item_ids.length) { const p = await api('/store/refresh', { method: 'POST', body: { item_ids: r.item_ids } }); toast(p.stopped || `Checked ${plural(p.checked, 'price')}.`, !!p.stopped); if (currentView === 'store') done(); } } catch (e) { fail(e); }
  } }, 'Sell them'));
}

async function listingSheet(id, done) {
  const asked = sheetItem = `listing ${id}`;
  openSheet(spinner());
  const l = await api(`/store/listings/${id}`).catch(sheetFailed);
  const reopen = () => { done?.(); listingSheet(id, done); };
  const put = async (body) => { try { await api(`/store/listings/${id}`, { method: 'PUT', body }); reopen(); } catch (e) { fail(e); } };
  const history = await api(`/store/market/${l.item.id}`).catch(() => []);
  if (sheetItem !== asked) return;
  const ok = history.filter((m) => m.status === 'ok' && m.avg);
  let manual = l.manual_price ?? l.price ?? '';
  const note = l.price_note || {};
  openSheet(h('div', { class: 'col', style: { gap: '18px' } },
    h('div', { class: 'row', style: { gap: '16px', flexWrap: 'nowrap', alignItems: 'flex-start' } }, img(itemPic(l.item), 'thumb photo'),
      h('div', {}, h('h2', { style: { margin: 0 } }, l.item.name || l.item.item_no),
        h('div', { class: 'muted small' }, [l.item.item_no, l.item.color_name, condText(l.item.condition), l.location].filter(Boolean).join(', ')),
        h('div', { style: { marginTop: '8px' } }, storeStatus(l)))),
    l.hold ? h('div', { class: 'callout col', style: { gap: '8px' } },
      h('b', {}, l.hold.reason === 'jump' ? 'This one’s price jumped' : 'The new price is a lot lower'),
      h('p', { style: { margin: 0 } }, l.hold.reason === 'jump' ? `${l.flag?.why || ''}. It stays at ${money(l.price)} until you choose.` : `The 6-month average would take it from ${money(l.hold.from)} to ${money(l.hold.to)}. It stays at ${money(l.price)} until you choose.`),
      h('div', { class: 'row' },
        h('button', { class: 'btn sm primary', onclick: async () => { await api(`/store/listings/${id}/hold`, { method: 'POST', body: { action: 'accept' } }); reopen(); } }, l.hold.reason === 'jump' ? `Price at ${money(l.flag?.suggested)}` : `Lower to ${money(l.hold.to)}`),
        h('button', { class: 'btn sm ghost', onclick: async () => { await api(`/store/listings/${id}/hold`, { method: 'POST', body: { action: 'keep' } }); reopen(); } }, `Keep ${money(l.price)}`))) : null,
    l.sync_error ? h('div', { class: 'callout' }, h('b', {}, 'BrickLink didn’t take the last change'), h('p', { style: { margin: '6px 0 0' } }, l.sync_error)) : null,
    h('div', {},
      h('h3', {}, 'Price'),
      h('div', { class: 'seg', role: 'radiogroup', style: { marginBottom: '12px' } },
        h('button', { class: l.price_mode === 'auto' ? 'on' : '', onclick: () => put({ price_mode: 'auto' }) }, '6-month average'),
        h('button', { class: l.price_mode === 'manual' ? 'on' : '', onclick: () => put({ manual_price: manual || l.price || 0 }) }, 'My price')),
      l.price_mode === 'manual' ? h('div', { class: 'row' }, h('input', { type: 'number', step: '0.001', min: 0, value: manual, style: { maxWidth: '140px' }, 'aria-label': 'Your price', oninput: (e) => { manual = e.target.value; } }),
        h('button', { class: 'btn sm', onclick: () => put({ manual_price: manual }) }, 'Save price')) : null,
      note.note ? h('p', { class: 'small', style: { color: 'var(--red)' } }, note.note) : null,
      note.steps?.length ? h('table', { class: 'list steps' }, h('tbody', {}, note.steps.map(([label, v], i) => h('tr', {}, h('td', {}, label), h('td', { class: 'num' }, i === note.steps.length - 1 ? h('b', {}, money(v)) : money(v)))))) : null,
      note.computed != null && note.computed !== l.price ? h('p', { class: 'small muted' }, `Worked out: ${money(note.computed)}. Listed at ${money(l.price)} while it waits for you.`) : null),
    ok.length > 1 ? h('div', {}, h('h3', {}, '6-month average over time'), lineChart([{ name: '6-month sold average', color: VALUE, points: ok.map((m) => ({ x: m.date, y: m.avg })) }, ...(ok.some((m) => m.stock_min) ? [{ name: 'Cheapest for sale', color: PAID, points: ok.filter((m) => m.stock_min).map((m) => ({ x: m.date, y: m.stock_min })) }] : [])], { height: 180 })) : null,
    h('div', {},
      h('h3', {}, 'Quantity'),
      h('p', { class: 'small muted', style: { marginTop: 0 } }, `You have ${l.item.qty}. ${l.want.qty} for sale${l.keep_qty ? `, ${l.keep_qty} kept for yourself` : ''}. Pieces in sales that haven’t shipped are taken off BrickLink.`),
      h('div', { class: 'row' }, fld('Keep for myself', h('input', { type: 'number', min: 0, value: l.keep_qty || 0, style: { maxWidth: '100px' }, onchange: (e) => put({ keep_qty: e.target.value }) })))),
    h('div', {},
      h('h3', {}, 'On BrickLink'),
      l.bl_inventory_id ? h('p', { style: { margin: 0 } }, `Lot ${l.bl_inventory_id}: ${l.bl_qty} at ${money(l.bl_price)}.`) : h('p', { class: 'muted', style: { margin: 0 } }, 'Not on BrickLink yet.'),
      l.change && l.change.op !== 'skip' ? h('p', { class: 'small' }, `Next sync: ${l.change.why}.`) : null,
      h('p', { class: 'small muted' }, `${l.want.description ? `Buyers see: “${l.want.description}”.` : 'No description for buyers.'} Your private note on BrickLink: “${l.want.remarks}”. The BV# number keeps the lot linked to this piece.`)),
    h('div', { class: 'row' },
      l.active ? h('button', { class: 'btn ghost', style: { color: 'var(--red)' }, onclick: () => put({ active: false }) }, l.bl_inventory_id ? 'Stop selling (removes it from BrickLink at the next sync)' : 'Stop selling')
        : h('button', { class: 'btn primary', onclick: () => put({ active: true }) }, 'Sell it again'),
      h('button', { class: 'btn ghost', onclick: () => openItem(l.item.id, done) }, 'Open the piece'))));
}

async function syncSheet(done) {
  openSheet(spinner('Reading your BrickLink store'));
  let pull = null;
  try { pull = await api('/store/pull', { method: 'POST' }); } catch (e) { openSheet(h('div', { class: 'col' }, h('h2', {}, 'Couldn’t read your BrickLink store'), h('p', {}, e.message))); return; }
  const pv = await api('/store/preview').catch(sheetFailed);
  done?.();
  openSheet(h('div', { class: 'col', style: { gap: '18px' } }, h('h2', { style: { margin: 0 } }, 'Send changes to BrickLink'), syncPlan(pull, pv, () => { done?.(); syncSheet(done); })));
}

// Everything a sync would do, and the button that does it. Used in the side sheet and in the last setup step.
function syncPlan(pull, pv, again, { first = false } = {}) {
  const group = (op, title) => {
    const ops = pv.ops.filter((o) => o.op === op);
    return ops.length ? h('div', {}, title ? h('h3', {}, `${title} (${ops.length})`) : null, h('table', { class: 'list' }, h('tbody', {}, ops.slice(0, 200).map((o) => h('tr', o.lot_id ? {} : { class: 'click', tabindex: 0, onclick: () => listingSheet(o.listing_id, first ? again : undefined), onkeydown: (e) => { if (e.key === 'Enter') listingSheet(o.listing_id, first ? again : undefined); } },
      h('td', {}, img(itemPic(o.item))), h('td', {}, h('div', { class: 'itemno' }, o.item.name || o.item.item_no), h('div', { class: 'sub2' }, [o.item.item_no, o.item.color_name, condText(o.item.condition)].filter(Boolean).join(', '))),
      h('td', { class: 'small', style: { maxWidth: '220px' } }, o.op === 'create' ? `${o.want.qty} at ${money(o.want.price)}` : o.op === 'update' ? o.why.replace(/price ([\d.–]+) → ([\d.]+)/, (_, a, b) => `price ${a === '–' ? '–' : money(Number(a))} → ${money(Number(b))}`) : o.why))))), ops.length > 200 ? h('p', { class: 'small muted' }, `And ${ops.length - 200} more.`) : null) : null;
  };
  const sendable = pv.create + pv.update + pv.delete;
  const label = sendable ? `Send ${plural(sendable, 'change')} to BrickLink` : 'Finish';
  const only = first ? [] : pv.only_on_bricklink || [];
  return h('div', { class: 'col', style: { gap: '18px' } },
    h('p', { class: 'muted', style: { margin: 0 } }, `${sendable ? 'Nothing is sent until you press the button.' : 'Your store and BrickVault match.'} Your BrickLink store has ${plural(pull.lots, 'lot')} now.${sendable > pv.calls_left ? ` BrickLink takes about ${pv.calls_left.toLocaleString()} more changes today. The rest go tomorrow.` : ''}`),
    sendable || first ? h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: async (e) => {
      const b = e.currentTarget; b.disabled = true; b.textContent = 'Sending';
      try {
        const r = await api('/store/push', { method: 'POST', body: {} });
        toast(first && !r.failed.length && !sendable ? 'All set. BrickLink stays in step from here.' : `BrickLink: ${r.created} added, ${r.updated} updated, ${r.deleted} removed${r.failed.length ? `, ${r.failed.length} didn’t go through` : ''}.`, r.failed.length > 0);
        if (r.stopped) toast(r.stopped, true);
        again(); checkSync();
      } catch (er) { fail(er); b.disabled = false; b.textContent = label; }
    } }, label)) : null,
    group('create', 'Add to BrickLink'), group('update', 'Update'), group('delete', 'Remove from BrickLink'),
    pv.skip ? h('div', {}, h('h3', {}, `Not sent: no price (${pv.skip})`), h('p', { class: 'small muted', style: { marginTop: 0 } }, 'No sales in that color, or a color the part was never made in. Set a price on each to sell it.'), group('skip', null)) : null,
    only.length ? h('div', {}, h('h3', {}, `Only on BrickLink (${only.length})`),
      h('p', { class: 'small muted', style: { marginTop: 0 } }, 'Lots in your store that aren’t in BrickVault. Bring them in to keep them in step; each gets a drawer like anything you add. Duplicates are a second lot for a piece that already has one: remove those on BrickLink.'),
      h('table', { class: 'list' }, h('tbody', {}, only.slice(0, 200).map((o) => h('tr', {},
        h('td', {}, img(`https://img.bricklink.com/ItemImage/${{ PART: 'PN', MINIFIG: 'MN', SET: 'SN' }[o.type] || 'PN'}/${o.type === 'PART' ? o.color_id : 0}/${o.no}.png`)),
        h('td', {}, h('div', { class: 'itemno' }, o.name || o.no), h('div', { class: 'sub2' }, [o.no, o.color_name, o.new_or_used === 'N' ? 'New' : 'Used'].filter(Boolean).join(', '))),
        h('td', { class: 'num' }, `${o.qty} at ${money(o.price)}`),
        h('td', {}, o.duplicate ? h('span', { class: 'chip warn' }, 'Duplicate') : null))))),
      only.some((o) => !o.duplicate) ? h('button', { class: 'btn', style: { marginTop: '10px' }, onclick: async (e) => {
        const b = e.currentTarget; b.disabled = true;
        try { const r = await api('/store/import', { method: 'POST', body: { inventory_ids: only.filter((o) => !o.duplicate).map((o) => o.inventory_id) } }); await loadStorage(); toast(`Brought in ${plural(r.added.length, 'lot')}.`); again(); } catch (er) { fail(er); b.disabled = false; }
      } }, `Bring in ${plural(only.filter((o) => !o.duplicate).length, 'lot')}`) : null) : null);
}

// The first time: connect, choose, send. One step open at a time.
async function storeGuide(box, s, render) {
  const chosen = localStorage.getItem('storeChosen') === '1';
  const now = !s.keys ? 1 : s.synced_once ? 4 : chosen ? 3 : 2;
  const body = h('div', { class: 'col' });
  const step = (n, title, done) => h('div', { class: 'step guide' + (n === now ? ' now' : '') }, h('div', { class: 'step-n' + (n > now ? ' dim' : '') }, n),
    h('div', { class: 'step-body' }, h('h2', { class: n > now ? 'muted' : '' }, title, n < now ? h('span', { class: 'chip ok' }, 'Done') : null, n < now ? done : null), n === now ? body : null));
  box.replaceChildren(h('div', { class: 'guide-steps' },
    step(1, 'Connect your BrickLink account', h('a', { class: 'btn ghost sm', href: '#/settings' }, 'Change')),
    step(2, 'Choose what to sell', h('button', { class: 'btn ghost sm', onclick: () => { localStorage.removeItem('storeChosen'); render(); } }, 'Change')),
    step(3, 'Check it and send')));
  const problem = (e, retry) => body.replaceChildren(h('p', { style: { margin: 0, color: 'var(--red)' } }, e.message), h('div', { class: 'row' }, h('button', { class: 'btn', onclick: retry }, 'Try again'), h('a', { class: 'btn ghost', href: '#/settings' }, 'Check my keys')));

  if (now === 1) {
    const v = {};
    const key = (k, label) => fld(label, h('input', { type: 'password', autocomplete: 'off', oninput: (e) => { v[k] = e.target.value.trim(); } }));
    const names = ['bricklink_consumer_key', 'bricklink_consumer_secret', 'bricklink_token', 'bricklink_token_secret'];
    const err = h('p', { class: 'small', style: { margin: 0, color: 'var(--red)' }, role: 'alert' });
    body.append(h('ol', { class: 'how' },
      h('li', {}, 'Open ', h('a', { href: 'https://www.bricklink.com/v2/api/register_consumer.page', target: '_blank' }, 'BrickLink’s API page'), ' and sign in to your seller account.'),
      h('li', {}, 'Register, then add an access token. If it asks for an IP address or a mask, type 0.0.0.0 for each.'),
      h('li', {}, 'BrickLink shows four codes. Copy each one here. They stay on this Mac.')),
    h('div', { class: 'grid2', style: { gap: '12px', maxWidth: '620px' } }, key(names[0], 'Consumer key'), key(names[1], 'Consumer secret'), key(names[2], 'Token'), key(names[3], 'Token secret')),
    err, h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: async (e) => {
      const b = e.currentTarget;
      if (names.some((k) => !v[k])) { err.textContent = 'Fill in all four codes.'; return; }
      b.disabled = true; b.textContent = 'Connecting'; err.textContent = '';
      try {
        await api('/settings', { method: 'PUT', body: v });
        await api('/settings/test/bricklink', { method: 'POST' });
        await loadMeta(); toast('Connected to BrickLink.'); checkSync(); await render();
      } catch (er) {
        // Codes that don't work aren't kept, so you stay on this step with what you typed.
        await api('/settings', { method: 'PUT', body: Object.fromEntries(names.map((k) => [k, ''])) }).catch(() => {});
        err.textContent = `BrickLink didn’t accept those codes: ${er.message}`; b.disabled = false; b.textContent = 'Connect';
      }
    } }, 'Connect')));
    return;
  }

  body.append(spinner('Reading your BrickLink store'));
  let pull;
  try {
    // Sending reads the store again anyway, so going back and forth here doesn't have to.
    const kept = now === 3 && storeState.pull && Date.now() - storeState.pull.at < 300000;
    pull = kept ? storeState.pull.data : await api('/store/pull', { method: 'POST' });
    storeState.pull = { at: kept ? storeState.pull.at : Date.now(), data: pull };
  } catch (e) { return problem(e, render); }

  if (now === 2) {
    const items = await api('/items');
    const listed = new Set((await api('/store')).listings.map((l) => l.item.id));
    const missing = pull.only_on_bricklink.filter((o) => !o.duplicate);
    const pick = { bring: missing.length > 0, kinds: ['part', 'minifig', 'set'] };
    const left = (k) => items.filter((i) => i.kind === k && !listed.has(i.id)).length;
    const box2 = (on, label, set) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: on, onchange: (e) => set(e.target.checked) }), label);
    const kinds = [['part', 'Parts'], ['minifig', 'Minifigs'], ['set', 'Sets']].filter(([k]) => left(k));
    body.replaceChildren(...[
      h('p', { style: { margin: 0 } }, pull.lots ? `Your BrickLink store has ${plural(pull.lots, 'lot')}. ${pull.matched} ${pull.matched === 1 ? 'matches' : 'match'} pieces you have here.` : 'Your BrickLink store is empty, so everything you choose here is new.'),
      missing.length ? box2(true, `Bring ${plural(missing.length, 'lot')} from BrickLink into BrickVault`, (on) => { pick.bring = on; }) : null,
      kinds.length ? h('div', { class: 'col', style: { gap: '8px' } }, h('b', {}, 'Put up for sale from your inventory'), kinds.map(([k, l]) => box2(true, `${l} (${left(k)})`, (on) => { pick.kinds = on ? [...pick.kinds, k] : pick.kinds.filter((x) => x !== k); })))
        : !items.length && !missing.length ? h('p', { class: 'muted', style: { margin: 0 } }, 'You have no pieces in BrickVault yet. Add some first.') : null,
      h('p', { class: 'small muted', style: { margin: 0 } }, 'Prices come from the last 6 months of BrickLink sales. You can change any of them in the next step. Nothing is sent yet.'),
      !items.length && !missing.length ? h('div', { class: 'row' }, h('a', { class: 'btn primary', href: '#/scan' }, 'Add pieces'))
        : h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: async () => {
          const wait = h('span', {}, 'Getting your pieces ready');
          body.replaceChildren(h('div', { class: 'row muted' }, h('span', { class: 'spinner' }), wait));
          const watch = setInterval(async () => { const p = await api('/store/progress').catch(() => null); if (p?.total) wait.textContent = `Looking up prices: ${p.done} of ${p.total}`; }, 1000);
          try {
            if (pick.bring && missing.length) await api('/store/import', { method: 'POST', body: { inventory_ids: missing.map((o) => o.inventory_id) } });
            if (pick.kinds.length) await api('/store/list', { method: 'POST', body: { all_unlisted: true, kinds: pick.kinds } });
            const r = await api('/store/refresh', { method: 'POST', body: {} });
            if (r.stopped) toast(r.stopped, true);
            await loadStorage();
            localStorage.setItem('storeChosen', '1');
            if (box.isConnected) await render();
          } catch (e) { problem(e, render); }
          clearInterval(watch);
        } }, 'Continue'))].filter(Boolean));
    return;
  }
  try { body.replaceChildren(syncPlan(pull, await api('/store/preview'), render, { first: true })); } catch (e) { problem(e, render); }
}

// What buyers read on each lot, by condition. BrickLink shows it as the lot's description.
async function messagesSheet(done) {
  openSheet(spinner());
  const { settings } = await api('/store').catch(sheetFailed);
  const m = { ...settings.messages };
  const usual = { new: 'Nothing extra', used: 'Nothing extra' };
  const box = (k, label, placeholder) => fld(label, h('textarea', { rows: 2, maxlength: 200, placeholder, oninput: (e) => { m[k] = e.target.value; } }, m[k] || ''));
  openSheet(h('div', { class: 'col', style: { gap: '18px' } },
    h('h2', { style: { margin: 0 } }, 'Messages to buyers'),
    h('p', { class: 'muted', style: { margin: 0 } }, 'Write a message once and it’s added to every piece in that condition. Buyers see it on the piece in your BrickLink store. Leave one empty to show what’s in gray.'),
    Object.entries(meta.conditions).map(([k, l]) => box(k, l, usual[k] || `${l} condition`)),
    box('damaged', 'Damaged (added after the message above)', 'Damaged, with what’s wrong with it'),
    h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: async () => {
      try { await api('/store/settings', { method: 'PUT', body: { messages: m } }); toast('Messages saved. Your listings get them at the next sync.'); closeSheet(); done?.(); } catch (e) { fail(e); }
    } }, 'Save messages'))));
}

function storeSettingsSheet(done) {
  openSheet(spinner());
  api('/store').then(({ settings: s0 }) => {
    const s = structuredClone(s0);
    const num = (k, extra = {}) => h('input', { type: 'number', value: s[k] ?? '', style: { maxWidth: '110px' }, ...extra, oninput: (e) => { s[k] = e.target.value; } });
    const chk = (k, label) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!s[k], onchange: (e) => { s[k] = e.target.checked; } }), label);
    const kinds = (k) => h('div', { class: 'row' }, [['part', 'Parts'], ['minifig', 'Minifigs'], ['set', 'Sets']].map(([v, label]) => h('label', { class: 'check' },
      h('input', { type: 'checkbox', checked: s[k].includes(v), onchange: (e) => { s[k] = e.target.checked ? [...s[k], v] : s[k].filter((x) => x !== v); } }), label)));
    const conds = Object.entries(meta.conditions || {}).map(([c, label]) => fld(label, h('input', { type: 'number', min: 0, max: 95, value: s.condition_discounts[c] || 0, oninput: (e) => { s.condition_discounts[c] = Number(e.target.value) || 0; } })));
    openSheet(h('div', { class: 'col', style: { gap: '22px' } },
      h('h2', { style: { margin: 0 } }, 'Prices and settings'),
      h('div', { class: 'row' }, h('button', { class: 'btn', onclick: async (e) => { const b = e.currentTarget; b.disabled = true; b.textContent = 'Checking prices'; try { const r = await api('/store/refresh', { method: 'POST', body: {} }); toast(r.stopped || `Checked ${plural(r.checked, 'price')}: ${r.repriced} changed${r.flagged.length ? `, ${plural(r.flagged.length, 'price jump')}` : ''}.`); done?.(); } catch (er) { fail(er); } b.disabled = false; b.textContent = 'Check all prices now'; } }, 'Check all prices now')),
      h('p', { class: 'muted', style: { margin: 0 } }, 'Every discount is worked out here and sent to BrickLink as the lot’s price. BrickLink’s own store sale stays at 0, so what buyers see always matches.'),
      h('div', { class: 'col' }, h('h3', { style: { margin: 0 } }, '6-month sold average'),
        fld('Count each sale', h('select', { onchange: (e) => { s.basis = e.target.value; } }, h('option', { value: 'avg', selected: s.basis === 'avg' }, 'Once, whatever its size'), h('option', { value: 'qty_avg', selected: s.basis === 'qty_avg' }, 'By how many pieces it had'))),
        chk('ignore_outliers', 'Leave out sales far from the rest (one odd sale can skew the average)'),
        chk('use_recent', 'When recent sales are clearly higher than the 6-month average, price from the recent ones'),
        h('div', { class: 'row' }, fld('Recent means the last (days)', num('recent_days', { min: 7, max: 150 })), fld('Clearly higher means by (%)', num('recent_rise_pct', { min: 1, max: 500 })), fld('With at least (sales)', num('recent_min_sales', { min: 1, max: 50 }))),
        h('div', { class: 'row' }, fld('Raise or lower every auto price by (%)', num('adjust_pct', { step: 1, min: -90, max: 500 }))),
        h('p', { class: 'small muted', style: { margin: 0 } }, 'Colors with no sales in 6 months, and colors a part was never made in, are ignored: those lots keep their price and show under Needs a look.')),
      h('div', { class: 'col' }, h('h3', { style: { margin: 0 } }, 'Condition discounts (%)'), h('div', { class: 'grid3' }, conds),
        chk('damaged_discount', 'Take off the damage discount for damaged pieces (set in Settings)'), chk('list_damaged', 'List damaged pieces when listing everything')),
      h('div', { class: 'col' }, h('h3', { style: { margin: 0 } }, 'Store sale'),
        h('div', { class: 'row' }, fld('Discount (%)', num('sale_pct', { min: 0, max: 95, step: 1 })), fld('Ends', h('input', { type: 'date', value: s.sale_ends || '', oninput: (e) => { s.sale_ends = e.target.value || null; } }))),
        h('div', {}, h('div', { class: 'small', style: { marginBottom: '6px' } }, 'On'), kinds('sale_kinds')),
        h('div', { class: 'row' }, fld('Lowest price', num('min_price', { step: 0.001, min: 0 })))),
      h('div', { class: 'col' }, h('h3', { style: { margin: 0 } }, 'Price jumps'),
        h('div', { class: 'row' }, fld('Flag when the price rises by (%)', num('jump_pct', { min: 5, max: 500 }))),
        h('div', {}, h('div', { class: 'small', style: { marginBottom: '6px' } }, 'Watch'), kinds('jump_kinds')),
        h('div', { class: 'row' }, fld('Ask me before a price drops by more than (%)', num('max_drop_pct', { min: 5, max: 95 })))),
      h('div', { class: 'col' }, h('h3', { style: { margin: 0 } }, 'Automatic'),
        chk('auto_sync', 'Keep BrickLink in step every 10 minutes while the app is open'),
        chk('auto_refresh', 'Check prices once a day while the app is open'),
        chk('auto_push', 'Send my changes to BrickLink without asking (starts after your first sync)'),
        h('div', { class: 'row' }, fld('BrickLink API calls a day, at most', num('daily_budget', { min: 100, max: 5000, step: 100 })))),
      h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: async () => {
        try { await api('/store/settings', { method: 'PUT', body: s }); toast('Saved. Prices are worked out again.'); closeSheet(); done?.(); } catch (e) { fail(e); }
      } }, 'Save'))));
  }).catch((e) => { closeSheet(); fail(e); });
}

// ---------------------------------------------------------------- Claude
const chatState = { id: null, log: [] };
views.claude = async (root) => {
  root.append(viewHead('Ask Claude', 'Claude can look through your inventory and storage, check values, mark damage and move pieces.',
    chatState.log.length ? h('button', { class: 'btn', onclick: async () => { if (chatState.id) await api('/chat/' + chatState.id, { method: 'DELETE' }); chatState.id = null; chatState.log = []; go('claude'); } }, 'New conversation') : null));
  if (!meta.keys.anthropic) {
    root.append(h('div', { class: 'empty' }, h('p', {}, 'Add your Anthropic API key in Settings to use Claude.'), h('a', { class: 'btn primary', href: '#/settings' }, 'Open Settings')));
    return;
  }
  const log = h('div', { class: 'chat-log', 'aria-live': 'polite' });
  const box = h('textarea', { 'aria-label': 'Message', placeholder: 'Ask about your collection', rows: 1, onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } } });
  const sendBtn = h('button', { class: 'btn primary', onclick: () => send() }, 'Send');
  root.append(h('div', { class: 'chat' }, log, h('div', { class: 'chat-input' }, box, sendBtn)));
  const render = () => {
    log.replaceChildren(...(chatState.log.length ? chatState.log.map((m) => h('div', { class: 'msg ' + m.role }, m.text)) : [h('div', { class: 'col', style: { gap: '6px' } },
      h('h3', { style: { margin: 0 } }, 'Try asking'),
      h('div', { class: 'suggestions' }, ['Where are my red 1x2 plates?', 'What are my five most valuable sets?', 'Which drawers are almost full?', 'Which sorting style suits my collection?', 'Show everything I’ve marked as damaged', 'Where should a Technic pin go?'].map((s) => h('button', { onclick: () => { box.value = s; send(); } }, s))))]));
    log.scrollTop = log.scrollHeight;
  };
  async function send() {
    const text = box.value.trim(); if (!text) return;
    box.value = ''; chatState.log.push({ role: 'user', text }); render();
    const thinking = h('div', { class: 'msg bot' }, spinner('Thinking')); log.append(thinking); log.scrollTop = log.scrollHeight;
    sendBtn.disabled = true;
    try {
      const r = await api('/chat', { method: 'POST', body: { conversation_id: chatState.id, message: text } });
      chatState.id = r.conversation_id;
      for (const a of r.actions || []) chatState.log.push({ role: 'sys', text: a.tool === 'move_item' ? (a.result.location ? `Moved item ${a.input.item_id} to ${a.result.location}` : a.result.error) : `${a.input.damaged ? 'Marked' : 'Cleared damage on'} item ${a.input.item_id}${a.result.moved_to ? ` and moved it to ${a.result.moved_to}` : ''}` });
      chatState.log.push({ role: 'bot', text: r.text });
    } catch (e) { chatState.log.push({ role: 'sys err', text: e.message }); }
    sendBtn.disabled = false; render(); box.focus();
  }
  render();
  onShown(root, () => { log.scrollTop = log.scrollHeight; box.focus(); });
  if (chatState.pending) { box.value = chatState.pending; chatState.pending = null; send(); }
};

// ---------------------------------------------------------------- settings
views.settings = async (root) => {
  root.append(viewHead('Settings', 'Keys stay on this Mac. The desktop app encrypts them with your Keychain.'));
  const s = await api('/settings');
  const v = { ...s };
  const key = (k, label, help) => fld(label, h('div', { class: 'col', style: { gap: '4px' } },
    h('input', { type: 'password', value: s[k] || '', placeholder: 'Not set', autocomplete: 'off', oninput: (e) => { v[k] = e.target.value; } }),
    help ? h('span', { class: 'small muted', style: { fontWeight: 400 } }, help) : null));
  const test = (svc) => h('button', { class: 'btn sm', onclick: async (e) => {
    const b = e.currentTarget; b.disabled = true; b.textContent = 'Testing';
    try { await save(true); await api('/settings/test/' + svc, { method: 'POST' }); toast('Connected.'); } catch (er) { fail(er); }
    b.disabled = false; b.textContent = 'Test connection';
  } }, 'Test connection');
  async function save(quiet) { await api('/settings', { method: 'PUT', body: v }); await loadMeta(); if (!quiet) toast('Settings saved.'); }
  const link = (href, text) => h('a', { href, target: '_blank' }, text);
  const note = (...kids) => h('p', { class: 'muted', style: { margin: 0 } }, kids);

  const num = (n) => Number(n || 0).toLocaleString();
  const catBox = h('div', { class: 'col' });
  async function renderCatalog() {
    const c = await api('/catalog');
    const fileIn = h('input', { type: 'file', multiple: true, accept: '.txt,.tab,.tsv,.xml,text/plain,text/xml', style: { display: 'none' }, onchange: async (e) => {
      const files = await Promise.all([...e.target.files].map(async (f) => ({ name: f.name, text: await f.text() })));
      if (!files.length) return;
      try {
        const r = await api('/catalog/bricklink', { method: 'POST', body: { files } });
        toast(`Added from BrickLink: ${Object.entries(r.added).map(([k, n]) => `${num(n)} ${k === 'part' ? 'parts' : k === 'minifig' ? 'minifigs' : k === 'set' ? 'sets' : k}`).join(', ')}.`);
        renderCatalog();
      } catch (er) { fail(er); }
    } });
    const bl = c.bricklink;
    catBox.replaceChildren(
      note(`Built into the app: ${num(c.parts)} parts, ${num(c.minifigs)} minifigs, ${num(c.sets)} sets and ${num(c.elements)} LEGO element ids. Typing a number or a name on the Add pieces page looks it up here, with no key and no internet.`),
      h('p', { class: 'small muted', style: { margin: 0 } }, c.bricklink_builtin
        ? `From BrickLink’s catalog (${c.bricklink_builtin.built}): ${[['parts', 'parts'], ['minifigs', 'minifigs'], ['sets', 'sets']].filter(([k]) => c.bricklink_builtin[k]).map(([k, w]) => `${num(c.bricklink_builtin[k])} ${w}`).join(', ')}, with BrickLink’s exact numbers. The rest, and the element ids, come from Rebrickable${c.built ? ` (${c.built})` : ''}.`
        : `Catalog from ${c.source || 'Rebrickable'}${c.built ? `, ${c.built}` : ''}. It uses BrickLink’s numbers for most parts. Each new version of the app brings the latest one.`),
      h('div', { class: 'callout col', style: { gap: '8px' } },
        h('b', {}, bl ? `Your BrickLink files are added (${bl.imported})` : c.bricklink_builtin ? 'Use a newer BrickLink catalog' : 'Add BrickLink’s own catalog'),
        bl ? note(`${num(bl.parts)} parts, ${num(bl.minifigs)} minifigs and ${num(bl.sets)} sets from your files. These come first in lookups. Anything you look up through the BrickLink API is added here too.`)
          : note(c.bricklink_builtin ? 'BrickLink adds new items every week. For the latest: sign in on bricklink.com, open ' : 'For BrickLink’s exact numbers, like sw0001a for minifigs and 3626cpb0300 for printed heads: sign in on bricklink.com, open ',
            link('https://www.bricklink.com/catalogDownload.asp', 'Catalog Download'), ', and download Parts, Minifigures and Sets as a Tab-Delimited File with Include Year ticked. Then add the files here.'),
        h('div', { class: 'row' },
          h('label', { class: 'btn sm' }, bl ? 'Add newer files' : 'Add BrickLink files', fileIn),
          bl ? h('button', { class: 'btn ghost sm', onclick: async () => { await api('/catalog/bricklink', { method: 'DELETE' }); toast('BrickLink’s catalog removed. The built-in catalog is still there.'); renderCatalog(); } }, 'Remove') : null)),
      h('div', { class: 'row', style: { justifyContent: 'space-between' } },
        note(`${num(meta.colors.length)} BrickLink colors.${meta.keys.bricklink ? '' : ' With your BrickLink keys (below), get BrickLink’s full, current list.'}`),
        meta.keys.bricklink ? h('button', { class: 'btn sm', onclick: async (e) => { const b = e.currentTarget; b.disabled = true; try { const r = await api('/catalog/bricklink/sync', { method: 'POST' }); await loadMeta(); toast(`Got ${r.colors} colors and ${r.categories} categories from BrickLink.`); renderCatalog(); } catch (er) { fail(er); } b.disabled = false; } }, 'Get colors from BrickLink') : null));
  }
  renderCatalog();

  root.append(h('div', { class: 'grid2', style: { alignItems: 'start' } },
    h('div', {},
      section('Parts catalog', catBox),
      section('Claude', actions(test('anthropic')),
        h('div', { class: 'col' }, note('Answers questions about your collection and checks photos for color and damage. ', link('https://console.anthropic.com/', 'Get a key')),
          key('anthropic_key', 'API key'),
          h('div', { class: 'grid2', style: { gap: '12px' } },
            fld('Model', h('input', { type: 'text', value: s.claude_model, oninput: (e) => { v.claude_model = e.target.value.trim(); } })),
            fld('Effort', h('select', { onchange: (e) => { v.claude_effort = e.target.value; } }, [['low', 'Low, fastest'], ['medium', 'Medium'], ['high', 'High, most careful']].map(([x, l]) => h('option', { value: x, selected: s.claude_effort === x }, l))))))),
      section('Brickognize', actions(test('brickognize')), note('Identifies pieces from photos. Free, no key needed.'))),
    h('div', {},
      section('BrickLink', actions(test('bricklink')),
        h('div', { class: 'col' }, note('Your store, orders, set contents and recent sale prices. ', link('https://www.bricklink.com/v2/api/register_consumer.page', 'Register'), ', then create an access token for IP address 0.0.0.0.'),
          h('div', { class: 'grid2', style: { gap: '12px' } }, key('bricklink_consumer_key', 'Consumer key'), key('bricklink_consumer_secret', 'Consumer secret')),
          h('div', { class: 'grid2', style: { gap: '12px' } }, key('bricklink_token', 'Token'), key('bricklink_token_secret', 'Token secret')))),
      section('Messages to buyers', h('div', { class: 'col' }, note('A message for each condition, like Good or Damaged, added to your BrickLink listings on its own.'), h('div', {}, h('button', { class: 'btn', onclick: () => messagesSheet() }, 'Write messages')))),
      section('Shipping',
        h('div', { class: 'col' }, note('Your return address, printed on address labels and packing slips.'),
          fld('Your name or store name', h('input', { type: 'text', value: s.sender_name || '', oninput: (e) => { v.sender_name = e.target.value; } })),
          fld('Return address', h('textarea', { rows: 3, placeholder: 'Street\nCity, State ZIP\nCountry', oninput: (e) => { v.sender_address = e.target.value; } }, s.sender_address || '')))),
      section('Preferences',
        h('div', { class: 'col' },
          fld('Currency', h('select', { style: { maxWidth: '160px' }, onchange: (e) => { v.currency = e.target.value; } }, ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'MXN', 'JPY', 'CHF', 'SEK', 'DKK', 'NOK', 'PLN', 'NZD'].map((c) => h('option', { selected: s.currency === c }, c)))),
          h('p', { class: 'small', style: { margin: '4px 0 -6px', fontWeight: 600, color: 'var(--ink-2)' } }, 'Lower the value of damaged pieces by'),
          h('div', { class: 'grid3' }, ['minor', 'moderate', 'severe'].map((sev) => fld(`${sev[0].toUpperCase() + sev.slice(1)} damage, %`,
            h('input', { type: 'number', min: 0, max: 100, value: Math.round((s.damage_discounts?.[sev] ?? 0) * 100), oninput: (e) => { v.damage_discounts = { ...v.damage_discounts, [sev]: Number(e.target.value) / 100 }; } })))),
          h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: s.route_damaged, onchange: (e) => { v.route_damaged = e.target.checked; } }), 'Keep damaged pieces in the damaged area, apart from everything else'),
          h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: s.group_condition !== false, onchange: (e) => { v.group_condition = e.target.checked; } }), 'Keep pieces in the same condition together (good with good, new with new)'),
          h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: localStorage.getItem('keepScanPhoto') !== '0', onchange: (e) => { localStorage.setItem('keepScanPhoto', e.target.checked ? '1' : '0'); } }), 'Keep the photo I scan with each piece'),
          h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: s.auto_value, onchange: (e) => { v.auto_value = e.target.checked; } }), 'Look up the value when adding a piece'))),
      section('Backup',
        h('div', { class: 'col' },
          h('div', { class: 'row' }, h('a', { class: 'btn', href: '/api/export.json', download: true }, 'Back up everything'), h('a', { class: 'btn', href: '/api/export/bricklink.xml', download: true }, 'BrickLink XML'), h('a', { class: 'btn', href: '/api/export.csv', download: true }, 'CSV')),
          h('label', { class: 'btn', style: { alignSelf: 'flex-start' } }, 'Restore a backup', h('input', { type: 'file', accept: 'application/json', style: { display: 'none' }, onchange: async (e) => {
            const f = e.target.files[0]; if (!f) return;
            try {
              const data = JSON.parse(await f.text());
              data.replace = confirm('Replace your collection with this backup? Choose Cancel to merge it into your collection instead.');
              const r = await api('/import', { method: 'POST', body: data }); toast(`Restored ${plural(r.items, 'item')}.`);
            } catch (er) { fail(er); }
          } })))))));
  root.append(h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: () => save() }, 'Save settings')));
};

// ================================================================ router
async function loadMeta() {
  meta = await api('/meta');
}

function go(view, query = '') {
  const target = `#/${view}${query}`;
  if (location.hash === target) route(); else location.hash = target;
}

let routing = 0;
let currentView = null;
const scrolls = {}; // where you were on each page
const shownHooks = new WeakMap();
// Runs once the page is on screen (it's built out of sight first).
function onShown(root, fn) { if (root.isConnected) fn(); else shownHooks.set(root, [...(shownHooks.get(root) || []), fn]); }

// The page you're leaving stays up until the next one is ready, so nothing flashes.
async function route({ quiet = false } = {}) {
  const token = ++routing;
  const [path, qs] = location.hash.replace(/^#\/?/, '').split('?');
  const name = views[path] ? path : 'dashboard';
  const main = $('#main');
  if (currentView) scrolls[currentView] = main.scrollTop;
  currentView = name;
  const back = scrolls[name] || 0;
  if (name !== 'scan') stopCamera();
  if (!quiet) closeSheet();
  document.querySelectorAll('#nav a').forEach((a) => { const on = a.dataset.view === (name === 'stickers' ? 'storage' : name); a.classList.toggle('active', on); if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  const fresh = h('div');
  const show = () => {
    if (fresh.isConnected || token !== routing) return;
    $('#view').replaceChildren(fresh);
    main.scrollTop = back;
    for (const fn of shownHooks.get(fresh) || []) fn();
  };
  const slow = quiet ? 0 : setTimeout(show, 250);
  try { await views[name](fresh, new URLSearchParams(qs || '')); } catch (e) { fresh.append(h('p', { style: { color: 'var(--red)' } }, e.message)); }
  clearTimeout(slow);
  const early = fresh.isConnected;
  show();
  // Shown before its list was there: go back to your spot now, unless you've already moved.
  if (early && token === routing && !main.scrollTop) main.scrollTop = back;
}

// ================================================================ find anything (⌘K)
function openFind() {
  const box = $('#find');
  if (box.open) return box.close();
  let hits = []; let at = 0; let asked = 0; let t;
  const pages = [...document.querySelectorAll('#nav a')].map((a) => ({ name: a.firstChild.textContent, note: 'Page', go: () => { location.hash = a.getAttribute('href'); } }));
  const list = h('ul', { role: 'listbox' });
  const none = h('p', { class: 'muted small' });
  const pick = (i) => { const x = hits[i]; if (x) { box.close(); x.go(); } };
  const draw = () => {
    list.replaceChildren(...hits.map((x, i) => h('li', { role: 'option', 'aria-selected': String(i === at), onclick: () => pick(i), onmousemove: () => { if (at !== i) { at = i; mark(); } } },
      x.picture !== undefined ? img(x.picture) : h('span'), h('span', {}, h('b', {}, x.name), x.sub ? h('small', {}, x.sub) : null), h('em', {}, x.note))));
  };
  const mark = () => [...list.children].forEach((li, i) => { li.setAttribute('aria-selected', String(i === at)); if (i === at) li.scrollIntoView({ block: 'nearest' }); });
  // Pages and drawers show as you type, then your pieces, then the whole catalog.
  async function look() {
    const q = input.value.trim(); const mine = ++asked; const low = q.toLowerCase();
    const has = (x) => String(x || '').toLowerCase().includes(low);
    let mineItems = []; let catalog = [];
    const here = pages.filter((p) => !q || has(p.name));
    const drawers = q ? storageCache.filter((u) => !u.children && (has(u.name) || has(u.slot_key))).slice(0, 4).map((u) => ({ name: u.path, sub: u.slot_key, note: 'Drawer', go: () => go('storage', `?hl=${u.id}`) })) : [];
    const update = (done) => { const was = hits[at]?.name; hits = [...here, ...mineItems, ...drawers, ...catalog]; at = done ? Math.max(0, hits.findIndex((x) => x.name === was)) : 0; none.textContent = done && !hits.length ? `Nothing called “${q}”.` : ''; draw(); };
    if (!q) return update(true);
    if (here.length || drawers.length) update();
    const items = await api('/items?q=' + encodeURIComponent(q));
    if (mine !== asked) return;
    mineItems = items.slice(0, 8).map((r) => ({ name: r.name || r.item_no, sub: [r.item_no, r.color_name, `${num(r.qty)} in stock`].filter(Boolean).join(', '), picture: itemPic(r), note: r.location || 'Unsorted', go: () => openItem(r.id, () => route({ quiet: true })) }));
    if (mineItems.length) update();
    const more = q.length > 1 ? await api('/search?limit=6&q=' + encodeURIComponent(q)).catch(() => []) : [];
    if (mine !== asked) return;
    catalog = more.map((r) => ({ name: r.name, sub: `${kindLabel[r.kind]} ${r.item_no}`, picture: r.image_url, note: 'Add this', go: () => { scanState.lookUp = r.item_no; if (location.hash === '#/scan') route(); else go('scan'); } }));
    update(true);
  }
  const input = h('input', { type: 'text', placeholder: 'A piece, drawer or page', 'aria-label': 'Find anything', autocomplete: 'off', spellcheck: 'false',
    oninput: () => { clearTimeout(t); t = setTimeout(() => look().catch(fail), 90); },
    onkeydown: (e) => {
      const d = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (d && hits.length) { e.preventDefault(); at = (at + d + hits.length) % hits.length; mark(); }
      if (e.key === 'Enter') { e.preventDefault(); pick(at); }
    } });
  box.replaceChildren(input, list, none);
  box.showModal(); input.focus();
  loadStorage().catch(() => {}); look();
}
$('#findBtn').addEventListener('click', openFind);
$('#find').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });

// ================================================================ keyboard and lists
const typing = (el) => !!el?.closest?.('input:not([type=checkbox]), textarea, select, [contenteditable]');
document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey) {
    if (e.key === 'k') { e.preventDefault(); openFind(); }
    else if (e.key === ',') { e.preventDefault(); go('settings'); }
    else if (e.key === 'f') { const f = $('#view input[type=search]'); if (f) { e.preventDefault(); f.focus(); f.select(); } }
    else if (/^\d$/.test(e.key) && !e.shiftKey && !e.altKey) { const a = document.querySelectorAll('#nav a')[(Number(e.key) + 9) % 10]; if (a) { e.preventDefault(); location.hash = a.getAttribute('href'); } }
    return;
  }
  if ($('dialog[open]')) return;
  if (e.key === 'Escape') return closeSheet();
  if (e.key === '/' && !typing(e.target)) { const f = $('#view input[type=search]'); if (f) { e.preventDefault(); f.focus(); } return; }
  // Up and down walk the list. With a piece open beside it, the sheet follows.
  if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !(typing(e.target) && e.target.type !== 'search') && !e.target.closest?.('#sheet')) {
    const on = document.activeElement?.closest?.('#view tr.click') || $('#view tr.sel');
    const next = on ? (e.key === 'ArrowDown' ? on.nextElementSibling : on.previousElementSibling) : $('#view tr.click');
    if (!next?.matches('tr.click')) return;
    e.preventDefault(); next.focus({ preventScroll: true }); next.scrollIntoView({ block: 'nearest' });
    if (document.body.classList.contains('sheet-open')) { clearTimeout(follow); follow = setTimeout(() => next.click(), 110); }
  }
});
let follow = 0;
$('#main').addEventListener('click', (e) => {
  const row = e.target.closest('tr.click');
  $('tr.sel')?.classList.remove('sel');
  if (row) row.classList.add('sel');
  else if (document.body.classList.contains('sheet-open') && !e.target.closest('a, button, input, select, textarea, label')) closeSheet();
}, true);

// ================================================================ BrickLink, kept in step
let syncRev = null;
const ago = (iso) => { const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(iso).toLocaleDateString(); };
async function showSync(st) {
  const [title, sub, warn, act] = !st.keys ? ['Connect BrickLink', 'To sync your store', false, () => go('store')]
    : st.running ? ['Syncing BrickLink', 'Orders, stock and prices', false, null]
    : st.review ? ['Check BrickLink changes', st.review, true, () => go('store')]
    : st.error ? ['BrickLink didn’t sync', st.error, true, syncNow]
    : ['BrickLink', st.last_sync ? `Synced ${ago(st.last_sync)}${st.waiting ? `, ${st.waiting} waiting` : ''}` : 'Not synced yet', false, syncNow];
  const b = $('#sync');
  b.hidden = false; b.className = warn ? 'warn' : ''; b.onclick = act; b.title = st.keys && !st.review ? 'Sync now' : '';
  b.replaceChildren(h('b', {}, title), h('span', {}, sub));
  const badge = $('#nav a[data-view=orders] .n'); badge.hidden = !st.to_ship; badge.textContent = st.to_ship || ''; badge.title = `${plural(st.to_ship || 0, 'order')} to ship`;
  // Something came in: update the page you're on, unless you're in the middle of something.
  const news = syncRev !== null && st.rev !== syncRev; syncRev = st.rev;
  if (news && ['dashboard', 'inventory', 'orders', 'store', 'storage'].includes(currentView) && !document.body.classList.contains('sheet-open') && !$('dialog[open]') && !typing(document.activeElement)) route({ quiet: true });
}
const checkSync = () => api('/sync').then(showSync).catch(() => {});
async function syncNow() {
  setTimeout(checkSync, 60);
  try { const st = await api('/sync', { method: 'POST' }); showSync(st); if (!st.review) toast('BrickLink is in step.'); } catch (e) { fail(e); checkSync(); }
}
setInterval(() => { if (!document.hidden) checkSync(); }, 15000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkSync(); });

window.addEventListener('hashchange', () => route());
loadMeta().then(() => { route(); checkSync(); }).catch(fail);
