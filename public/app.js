// BrickVault front end — vanilla JS, no build step.

// ---------------------------------------------------------------- helpers
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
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
const fail = (e) => toast(e.message || String(e), true);

let meta = { colors: [], strategies: [], currency: 'USD', keys: {} };
const money = (v, digits) => {
  if (v == null || Number.isNaN(Number(v))) return '—';
  const n = Number(v);
  const d = digits ?? (Math.abs(n) < 1 ? 3 : 2);
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: meta.currency || 'USD', minimumFractionDigits: Math.min(d, 2), maximumFractionDigits: d }).format(n);
};
const pct = (v) => (v == null ? '—' : `${v >= 0 ? '+' : ''}${Number(v).toFixed(1)}%`);
const colorHex = (id) => meta.colors.find((c) => c.id === Number(id))?.hex;
const swatch = (item) => (item.color_name ? h('span', { class: 'swatch', style: { background: '#' + (colorHex(item.color_id) || '666') }, title: item.color_name }) : null);
const kindLabel = { part: 'Part', set: 'Set', minifig: 'Minifig', other: 'Other' };

const DAMAGE_TAGS = ['Scratched', 'Cracked', 'Stress marks', 'Bite marks', 'Yellowed', 'Sun faded', 'Worn print', 'Sticker residue',
  'Broken clip/stud', 'Missing pieces', 'Box damage', 'Glued', 'Dirty', 'Marker/paint'];

function spinner(text) { return h('div', { class: 'row muted' }, h('span', { class: 'spinner' }), text || 'Loading…'); }

function img(src, cls = 'thumb') {
  const i = h('img', { class: cls, src: src || '', alt: '', loading: 'lazy' });
  i.onerror = () => { i.style.visibility = 'hidden'; };
  return i;
}

// Simple SVG line chart. series: [{name, color, points:[{x: 'YYYY-MM-DD', y}]}]
function lineChart(series, { height = 220 } = {}) {
  const ns = 'http://www.w3.org/2000/svg';
  const W = 800, H = height, P = { l: 56, r: 12, t: 12, b: 24 };
  const all = series.flatMap((s) => s.points).filter((p) => p.y != null);
  const wrap = h('div', { class: 'chart' });
  if (new Set(all.map((p) => p.x)).size < 2) { wrap.append(h('div', { class: 'empty small' }, 'Not enough history yet — values are recorded every time you refresh prices.')); return wrap; }
  const xs = all.map((p) => new Date(p.x).getTime());
  const x0 = Math.min(...xs), x1 = Math.max(...xs) || x0 + 1;
  let y0 = Math.min(...all.map((p) => p.y)), y1 = Math.max(...all.map((p) => p.y));
  if (y0 === y1) { y0 -= 1; y1 += 1; }
  const pad = (y1 - y0) * 0.1; y0 = Math.max(0, y0 - pad); y1 += pad;
  const sx = (x) => P.l + ((new Date(x).getTime() - x0) / (x1 - x0 || 1)) * (W - P.l - P.r);
  const sy = (y) => H - P.b - ((y - y0) / (y1 - y0)) * (H - P.t - P.b);
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('preserveAspectRatio', 'none');
  const el = (tag, attrs, text) => { const e = document.createElementNS(ns, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text) e.textContent = text; svg.append(e); return e; };
  for (let i = 0; i <= 4; i++) {
    const y = y0 + ((y1 - y0) * i) / 4;
    el('line', { x1: P.l, x2: W - P.r, y1: sy(y), y2: sy(y), class: 'axis', 'stroke-dasharray': '2 4' });
    el('text', { x: P.l - 6, y: sy(y) + 3, 'text-anchor': 'end', class: 'lbl' }, money(y, 0));
  }
  el('text', { x: P.l, y: H - 6, class: 'lbl' }, new Date(x0).toLocaleDateString());
  el('text', { x: W - P.r, y: H - 6, 'text-anchor': 'end', class: 'lbl' }, new Date(x1).toLocaleDateString());
  for (const s of series) {
    const pts = s.points.filter((p) => p.y != null).sort((a, b) => new Date(a.x) - new Date(b.x));
    if (!pts.length) continue;
    el('polyline', { points: pts.map((p) => `${sx(p.x)},${sy(p.y)}`).join(' '), fill: 'none', stroke: s.color, 'stroke-width': 2.5, 'vector-effect': 'non-scaling-stroke', 'stroke-linejoin': 'round' });
    for (const p of pts) el('circle', { cx: sx(p.x), cy: sy(p.y), r: 3, fill: s.color });
  }
  wrap.append(svg);
  wrap.append(h('div', { class: 'row small muted' }, series.map((s) => h('span', { class: 'row', style: { gap: '6px' } }, h('span', { class: 'swatch', style: { background: s.color } }), s.name))));
  return wrap;
}

function viewHead(title, sub, ...actions) {
  return h('div', { class: 'view-head' }, h('div', {}, h('h1', {}, title), sub ? h('p', {}, sub) : null), h('div', { class: 'row' }, actions));
}

// ---------------------------------------------------------------- side sheet
function openSheet(content) {
  const sheet = $('#sheet');
  sheet.replaceChildren(h('button', { class: 'btn ghost sm close', onclick: closeSheet }, '✕'), content);
  document.body.classList.add('sheet-open');
}
function closeSheet() { document.body.classList.remove('sheet-open'); }
$('#sheet-backdrop').addEventListener('click', closeSheet);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });

// ---------------------------------------------------------------- put-away callout
function putawayBox(s, { done = false } = {}) {
  if (!s) return h('div', { class: 'putaway none' }, h('div', { class: 'lbl' }, 'Where it goes'), h('div', { class: 'why' }, 'Fill in the item to see where it belongs.'));
  if (!s.unit) {
    return h('div', { class: 'putaway none' }, h('div', { class: 'lbl' }, 'No space for it'), h('div', { class: 'why' }, s.reason),
      h('div', { class: 'row', style: { marginTop: '10px' } }, h('a', { class: 'btn sm', href: '#/storage' }, 'Add storage')));
  }
  const isDmg = s.action === 'damaged';
  return h('div', { class: 'putaway' + (isDmg ? ' dmg' : '') + (done ? ' done' : '') },
    h('div', { class: 'lbl' }, done ? '✓ Put it in' : s.action === 'claim_new' ? 'Put it in (new label)' : 'Put it in'),
    h('div', { class: 'where' }, s.path),
    h('div', { class: 'why' }, s.reason),
    s.action === 'claim_new' ? h('div', { class: 'small', style: { marginTop: '6px' } }, '🏷  Label this ', s.unit.type, ': ', h('b', {}, s.key)) : null,
    s.alternatives?.length ? h('div', { class: 'small muted', style: { marginTop: '6px' } }, 'Also holds this: ', s.alternatives.map((a) => a.path).join(', ')) : null);
}

// ---------------------------------------------------------------- item form
// Used for scanning, manual add and editing. Calls onChange(item) on every edit.
function itemForm(item, { onChange, showStorage = false, storage = [] } = {}) {
  const st = { qty: 1, condition: 'used', kind: 'part', damage_tags: [], ...item };
  const emit = () => onChange?.({ ...st });
  const set = (k, v) => { st[k] = v; emit(); };
  const field = (label, input) => h('label', { class: 'field' }, h('span', {}, label), input);
  const input = (k, type = 'text', extra = {}) => h('input', { type, value: st[k] ?? '', ...extra, oninput: (e) => set(k, type === 'number' ? (e.target.value === '' ? null : Number(e.target.value)) : e.target.value) });

  const colorName = h('span', { class: 'small muted' }, st.color_name || 'No color selected');
  const colorGrid = h('div', { class: 'color-grid' }, meta.colors.map((c) => {
    const b = h('button', { type: 'button', title: c.name, style: { background: '#' + c.hex }, class: Number(st.color_id) === c.id ? 'on' : '' });
    b.onclick = () => {
      st.color_id = c.id; st.color_name = c.name; colorName.textContent = c.name;
      colorGrid.querySelectorAll('button').forEach((x) => x.classList.remove('on')); b.classList.add('on'); emit();
    };
    return b;
  }));

  const sevSel = h('select', { onchange: (e) => set('damage_severity', e.target.value) },
    ['minor', 'moderate', 'severe'].map((s) => h('option', { value: s, selected: (st.damage_severity || 'moderate') === s }, s)));
  const tagChips = h('div', { class: 'row', style: { gap: '6px' } }, DAMAGE_TAGS.map((t) => {
    const c = h('span', { class: 'chip toggle' + (st.damage_tags?.includes(t) ? ' on' : '') }, t);
    c.onclick = () => {
      const tags = new Set(st.damage_tags || []);
      tags.has(t) ? tags.delete(t) : tags.add(t);
      st.damage_tags = [...tags]; c.classList.toggle('on'); emit();
    };
    return c;
  }));
  const dmgBox = h('div', { class: 'col', style: { display: st.damaged ? 'flex' : 'none', padding: '12px', border: '1px solid rgba(229,72,63,.4)', borderRadius: '10px' } },
    h('div', { class: 'row' }, field('Severity', sevSel)), tagChips,
    field('Damage notes', h('textarea', { rows: 2, oninput: (e) => set('damage_notes', e.target.value) }, st.damage_notes || '')));
  if (st.damaged && !st.damage_severity) st.damage_severity = 'moderate';

  const kindSeg = h('div', { class: 'seg' }, ['part', 'set', 'minifig', 'other'].map((k) =>
    h('button', { type: 'button', class: st.kind === k ? 'on' : '', onclick: (e) => { set('kind', k); e.target.parentElement.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === e.target)); partOnly.style.display = k === 'part' ? '' : 'none'; } }, kindLabel[k])));
  const partOnly = h('div', { class: 'col', style: { display: st.kind === 'part' ? '' : 'none' } },
    h('div', { class: 'row', style: { justifyContent: 'space-between' } }, h('span', { class: 'small', style: { fontWeight: 600 } }, 'Color'), colorName), colorGrid);

  const form = h('div', { class: 'col' },
    kindSeg,
    h('div', { class: 'grid2' }, field('Number', input('item_no', 'text', { placeholder: 'e.g. 3001, 10305, sw0001' })), field('Name', input('name'))),
    partOnly,
    h('div', { class: 'grid3' },
      field('Quantity', input('qty', 'number', { min: 1 })),
      field('Condition', h('select', { onchange: (e) => set('condition', e.target.value) }, ['used', 'new'].map((c) => h('option', { value: c, selected: st.condition === c }, c === 'new' ? 'New' : 'Used')))),
      field('Paid (each)', input('purchase_price', 'number', { step: '0.01', min: 0, placeholder: '0.00' }))),
    h('div', { class: 'grid3' },
      field(st.kind === 'part' ? 'Category' : 'Theme', input(st.kind === 'part' ? 'category' : 'theme', 'text', { placeholder: st.kind === 'part' ? 'auto' : 'e.g. Star Wars' })),
      field('From set', input('from_set', 'text', { placeholder: 'optional' })),
      field('Tags', h('input', { type: 'text', value: (st.tags || []).join(', '), placeholder: 'comma separated', oninput: (e) => set('tags', e.target.value.split(',').map((x) => x.trim()).filter(Boolean)) }))),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: st.damaged, onchange: (e) => { set('damaged', e.target.checked); if (e.target.checked && !st.damage_severity) st.damage_severity = 'moderate'; dmgBox.style.display = e.target.checked ? 'flex' : 'none'; } }),
      h('span', {}, h('b', {}, 'Damaged'), h('span', { class: 'muted' }, ' — scratches, cracks, bite marks, yellowing…'))),
    dmgBox,
    showStorage ? field('Storage location', h('select', { onchange: (e) => set('storage_id', e.target.value ? Number(e.target.value) : null) },
      h('option', { value: '' }, 'Unsorted'), storage.filter((u) => !u.children).map((u) => h('option', { value: u.id, selected: st.storage_id === u.id }, u.path + (u.slot_key ? ` (${u.slot_key})` : ''))))) : null,
    field('Notes', h('textarea', { rows: 2, oninput: (e) => set('notes', e.target.value) }, st.notes || '')));
  form.getItem = () => ({ ...st });
  form.patch = (p) => { Object.assign(st, p); };
  return form;
}

// ================================================================ VIEWS
const views = {};

// ---------------------------------------------------------------- dashboard
views.dashboard = async (root) => {
  root.append(viewHead('Dashboard', 'Your collection at a glance.', h('a', { class: 'btn primary', href: '#/scan' }, '⌖  Scan a piece')));
  const [p, activity] = await Promise.all([api('/portfolio'), api('/activity')]);
  const s = p.summary;
  root.append(h('div', { class: 'stats' },
    stat('Collection value', money(s.value), s.cost ? h('span', { class: s.gain >= 0 ? 'pos' : 'neg' }, `${money(s.gain)} (${pct((s.gain / s.cost) * 100)})`) : 'add purchase prices to see gain'),
    stat('Paid', money(s.cost)),
    stat('Lots / pieces', `${s.lots} / ${s.pieces}`),
    stat('Damaged', p.damaged.lots, `${p.damaged.qty} pieces`),
    stat('Unsorted', s.unsorted, s.unsorted ? h('a', { href: '#/organize' }, 'put them away →') : 'everything has a home'),
  ));
  const grid = h('div', { class: 'grid2' });
  grid.append(h('div', { class: 'card' }, h('h2', {}, 'Value over time'), lineChart([
    { name: 'Value', color: '#f2cd37', points: p.snapshots.map((x) => ({ x: x.date, y: x.total_value })) },
    { name: 'Paid', color: '#4c8dff', points: p.snapshots.map((x) => ({ x: x.date, y: x.total_cost })) },
  ])));
  grid.append(h('div', { class: 'card' }, h('h2', {}, 'Recent activity'),
    activity.length ? h('div', { class: 'col', style: { gap: '6px', maxHeight: '260px', overflowY: 'auto' } }, activity.slice(0, 30).map((a) =>
      h('div', { class: 'row small', style: { justifyContent: 'space-between', flexWrap: 'nowrap' } }, h('span', {}, h('span', { class: 'chip' }, a.action), ' ', a.detail), h('span', { class: 'muted', style: { whiteSpace: 'nowrap' } }, new Date(a.at + 'Z').toLocaleString()))))
      : h('div', { class: 'empty' }, h('div', { class: 'big' }, '🧱'), 'Nothing yet. Set up your storage, then scan your first piece.')));
  root.append(grid);
  if (!meta.keys.anthropic || (!meta.keys.brickeconomy && !meta.keys.bricklink)) {
    root.append(h('div', { class: 'card', style: { marginTop: '16px' } }, h('h2', {}, 'Finish setup'),
      h('div', { class: 'col small' },
        !meta.keys.anthropic ? h('div', {}, '✦ Add an Anthropic key to use Ask Claude and photo damage checks.') : null,
        !meta.keys.brickeconomy ? h('div', {}, '↗ Add a BrickEconomy key for set & minifig values, growth and retirement data.') : null,
        !meta.keys.bricklink ? h('div', {}, '$ Add BrickLink API keys for part prices (price guide).') : null,
        !meta.keys.rebrickable ? h('div', {}, '⌕ Add a Rebrickable key for part categories, set part lists, part-outs and build checks.') : null,
        h('div', {}, h('a', { class: 'btn sm', href: '#/settings' }, 'Open Settings')))));
  }
};
function stat(label, value, sub) {
  return h('div', { class: 'stat' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), sub != null ? h('div', { class: 'sub muted' }, sub) : null);
}

// ---------------------------------------------------------------- scan & add
const scanState = { mode: 'all', file: null, previewUrl: null, result: null, chosen: null, analysis: null, lastAdded: null };
let cameraStream = null;
function stopCamera() { cameraStream?.getTracks().forEach((t) => t.stop()); cameraStream = null; }

views.scan = async (root) => {
  root.append(viewHead('Scan & Add', 'Snap or drop a photo — Brickognize identifies it, BrickVault tells you which drawer it goes in.'));
  const left = h('div', { class: 'col' });
  const right = h('div', { class: 'col' });
  root.append(h('div', { class: 'grid2', style: { alignItems: 'start' } }, left, right));

  // Capture panel
  const modeSeg = h('div', { class: 'seg' }, [['all', 'Anything'], ['parts', 'Parts'], ['sets', 'Sets'], ['minifigs', 'Minifigs']].map(([m, l]) =>
    h('button', { class: scanState.mode === m ? 'on' : '', onclick: (e) => { scanState.mode = m; e.target.parentElement.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === e.target)); } }, l)));
  const fileIn = h('input', { type: 'file', accept: 'image/*', style: { display: 'none' }, onchange: (e) => e.target.files[0] && identify(e.target.files[0]) });
  const drop = h('div', { class: 'drop', onclick: () => fileIn.click() },
    h('div', { class: 'big' }, '📷'), h('div', {}, h('b', {}, 'Drop a photo here'), ' or click to choose'),
    h('div', { class: 'small muted', style: { marginTop: '4px' } }, 'One item per photo works best, on a plain background. ⌘V pastes from clipboard.'));
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) identify(f); };
  const camBox = h('div');
  const camBtn = h('button', { class: 'btn', onclick: () => (cameraStream ? (stopCamera(), renderCam()) : startCam()) }, '🎥  Use webcam');
  left.append(h('div', { class: 'card col' }, h('div', { class: 'row', style: { justifyContent: 'space-between' } }, modeSeg, camBtn), camBox, drop, fileIn));

  async function startCam() {
    try {
      cameraStream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 960 } } });
      renderCam();
    } catch (e) { toast('Camera unavailable: ' + e.message, true); }
  }
  function renderCam() {
    camBtn.textContent = cameraStream ? '■  Stop webcam' : '🎥  Use webcam';
    if (!cameraStream) { camBox.replaceChildren(); return; }
    const video = h('video', { autoplay: true, playsinline: true, muted: true });
    video.srcObject = cameraStream;
    const shoot = h('button', { class: 'btn primary shutter', onclick: async () => {
      const c = h('canvas'); c.width = video.videoWidth; c.height = video.videoHeight;
      c.getContext('2d').drawImage(video, 0, 0);
      c.toBlob((b) => identify(new File([b], 'webcam.jpg', { type: 'image/jpeg' })), 'image/jpeg', 0.92);
    } }, '● Capture');
    camBox.replaceChildren(h('div', { class: 'camera' }, video, shoot));
  }
  renderCam();

  const results = h('div', { class: 'col' });
  left.append(results);

  // Manual entry
  const manual = h('div', { class: 'card col' }, h('h2', {}, 'Or add by number'),
    h('div', { class: 'row', style: { flexWrap: 'nowrap' } },
      h('input', { type: 'text', id: 'manualNo', placeholder: 'Part / set / minifig number, or search text', onkeydown: (e) => { if (e.key === 'Enter') manualAdd(); } }),
      h('button', { class: 'btn', onclick: manualAdd }, 'Use')),
    h('div', { id: 'manualResults' }));
  left.append(manual);

  async function manualAdd() {
    const q = $('#manualNo').value.trim();
    if (!q) return;
    const out = $('#manualResults');
    const looksLikeNumber = /^[a-z]{0,4}\d[\w-]*$/i.test(q);
    if (looksLikeNumber || !meta.keys.rebrickable) {
      const kind = /^\d{4,6}(-\d+)?$/.test(q) && q.length >= 5 ? 'set' : /^[a-z]{2,4}\d{3,4}/i.test(q) ? 'minifig' : 'part';
      choose({ kind, item_no: q, name: '' });
      out.replaceChildren(spinner('Looking it up…'));
      try {
        const r = await api(`/lookup/${kind}/${encodeURIComponent(q)}`);
        if (r.name) choose({ kind, item_no: q, name: r.name, image_url: r.image_url, category: r.category, theme: r.theme });
        out.replaceChildren(h('div', { class: 'small muted' }, r.name ? `Found: ${r.name}` : `Guessed "${kindLabel[kind]}" — type the name and change the type if that's wrong.`));
      } catch { out.replaceChildren(h('div', { class: 'small muted' }, `Guessed "${kindLabel[kind]}" — type the name and change the type if that's wrong.`)); }
      return;
    }
    out.replaceChildren(spinner('Searching Rebrickable…'));
    try {
      const found = await api(`/search?q=${encodeURIComponent(q)}&kind=part`);
      out.replaceChildren(found.length ? h('div', { class: 'candidates' }, found.map((f) => candCard(f))) : h('div', { class: 'muted small' }, 'No matches.'));
    } catch (e) { out.replaceChildren(h('div', { class: 'small', style: { color: 'var(--red)' } }, e.message)); }
  }

  function candCard(c, best) {
    const el = h('div', { class: 'cand' + (scanState.chosen?.item_no === c.item_no ? ' on' : '') },
      img(c.image_url, ''), h('div', { class: 'no' }, c.item_no), h('div', { class: 'nm' }, c.name),
      c.score != null ? h('div', { class: 'score' }, h('i', { style: { width: Math.round(c.score * 100) + '%' } })) : null,
      c.score != null ? h('div', { class: 'small muted' }, `${Math.round(c.score * 100)}% · ${kindLabel[c.kind]}`) : null);
    el.onclick = () => { document.querySelectorAll('.cand').forEach((x) => x.classList.remove('on')); el.classList.add('on'); choose(c); };
    if (best) el.classList.add('on');
    return el;
  }

  async function identify(file) {
    scanState.file = file;
    if (scanState.previewUrl) URL.revokeObjectURL(scanState.previewUrl);
    scanState.previewUrl = URL.createObjectURL(file);
    scanState.analysis = null;
    results.replaceChildren(h('div', { class: 'card col' }, h('img', { class: 'preview-img', src: scanState.previewUrl }), spinner('Identifying with Brickognize…')));
    const fd = new FormData(); fd.append('image', file); fd.append('mode', scanState.mode);
    try {
      scanState.result = await api('/identify', { method: 'POST', body: fd });
      renderResults();
      if (scanState.result.items[0]) choose(scanState.result.items[0]);
    } catch (e) {
      results.replaceChildren(h('div', { class: 'card col' }, h('img', { class: 'preview-img', src: scanState.previewUrl }),
        h('div', { style: { color: 'var(--red)' } }, e.message),
        meta.keys.anthropic ? h('button', { class: 'btn', onclick: () => claudeCheck(true) }, '✦ Try identifying with Claude instead') : null));
    }
  }

  function renderResults() {
    const r = scanState.result;
    results.replaceChildren(h('div', { class: 'card col' },
      h('div', { class: 'row', style: { alignItems: 'flex-start', flexWrap: 'nowrap' } },
        h('img', { class: 'preview-img', src: scanState.previewUrl, style: { maxWidth: '45%', margin: 0 } }),
        h('div', { class: 'col grow' }, h('h3', {}, r.items.length ? 'Best matches' : 'No match found'),
          h('div', { class: 'small muted' }, r.items.length ? 'Pick the right one. Brickognize can\'t see color reliably — set it in the form.' : 'Try another angle or add by number.'),
          meta.keys.anthropic ? h('button', { class: 'btn sm', onclick: () => claudeCheck(false) }, '✦ Check color & damage with Claude') : null,
          h('div', { id: 'claudeOut' }))),
      h('div', { class: 'candidates' }, r.items.slice(0, 8).map((c, i) => candCard(c, i === 0)))));
  }

  async function claudeCheck(identifyToo) {
    if (!scanState.file) return;
    const out = $('#claudeOut') || results;
    const holder = h('div'); out.append(holder);
    holder.replaceChildren(spinner('Claude is looking…'));
    const fd = new FormData(); fd.append('image', scanState.file);
    if (scanState.chosen) fd.append('hint', `Identified as ${scanState.chosen.item_no} ${scanState.chosen.name || ''}`);
    try {
      const a = await api('/analyze', { method: 'POST', body: fd });
      scanState.analysis = a;
      holder.replaceChildren(h('div', { class: 'col small', style: { gap: '4px' } },
        h('div', {}, h('b', {}, a.identification), ` (${a.confidence} confidence)`),
        a.color_name ? h('div', {}, 'Color: ', h('b', {}, a.color_name)) : null,
        a.damaged ? h('div', {}, h('span', { class: 'chip dmg' }, `Damage: ${a.severity}`), ' ', a.damage_tags.join(', '), a.damage_notes ? ` — ${a.damage_notes}` : '') : h('div', {}, h('span', { class: 'chip ok' }, 'No visible damage'))));
      const patch = {};
      const c = meta.colors.find((x) => x.name.toLowerCase() === (a.color_name || '').toLowerCase());
      if (c) { patch.color_id = c.id; patch.color_name = c.name; }
      if (a.damaged) Object.assign(patch, { damaged: true, damage_severity: a.severity === 'none' ? 'minor' : a.severity, damage_tags: a.damage_tags, damage_notes: a.damage_notes });
      if (a.condition_guess === 'new') patch.condition = 'new';
      if (identifyToo || !scanState.chosen) {
        choose({ kind: a.kind_guess === 'unknown' ? 'part' : a.kind_guess, item_no: a.item_no_guess || '', name: a.identification, ...patch });
      } else choose({ ...scanState.chosen, ...patch });
    } catch (e) { holder.replaceChildren(h('div', { class: 'small', style: { color: 'var(--red)' } }, e.message)); }
  }

  // Right side: the form + put-away callout
  let current = null;
  let suggestTimer = null;
  const putaway = h('div');
  const formHolder = h('div');
  const addBtn = h('button', { class: 'btn primary', onclick: addItem, disabled: true }, 'Add & put away');
  right.append(h('div', { class: 'card col' }, h('h2', {}, 'Item'), formHolder, h('hr'), putaway, h('div', { class: 'row' }, addBtn, h('button', { class: 'btn ghost', onclick: reset }, 'Clear'))));

  function choose(c) {
    scanState.chosen = c;
    const base = { kind: c.kind || 'part', item_no: c.item_no, name: c.name, image_url: c.image_url, category: c.kind === 'part' ? c.category : undefined, theme: c.theme, source: scanState.result ? 'brickognize' : 'manual' };
    for (const k of ['color_id', 'color_name', 'damaged', 'damage_severity', 'damage_tags', 'damage_notes', 'condition']) if (c[k] !== undefined) base[k] = c[k];
    // Keep what the user already typed for qty/price/condition.
    if (current) for (const k of ['qty', 'purchase_price', 'from_set', 'tags', 'notes', ...(c.color_id === undefined ? ['color_id', 'color_name'] : []), ...(c.condition === undefined ? ['condition'] : [])]) if (current[k] != null) base[k] = current[k];
    current = base;
    formHolder.replaceChildren(itemForm(base, { onChange: (it) => { current = it; refreshSuggestion(); } }));
    refreshSuggestion(true);
  }
  function refreshSuggestion(now) {
    clearTimeout(suggestTimer);
    addBtn.disabled = !current?.item_no;
    if (!current?.item_no) { putaway.replaceChildren(putawayBox(null)); return; }
    suggestTimer = setTimeout(async () => {
      try { putaway.replaceChildren(putawayBox(await api('/suggest', { method: 'POST', body: current }))); } catch (e) { fail(e); }
    }, now ? 0 : 250);
  }
  async function addItem() {
    if (!current?.item_no) return;
    addBtn.disabled = true;
    try {
      const r = await api('/items', { method: 'POST', body: current });
      putaway.replaceChildren(putawayBox(r.suggestion || { unit: r.item.storage_id ? { type: 'spot' } : null, path: r.item.location, reason: 'Saved.' }, { done: true }));
      scanState.lastAdded = r.item;
      toast(`${r.merged ? 'Added to existing lot' : 'Added'}: ${r.item.qty}× ${r.item.item_no} → ${r.item.location || 'Unsorted'}`);
      current = null; scanState.chosen = null;
      formHolder.replaceChildren(h('div', { class: 'col' },
        h('div', { class: 'row' }, img(r.item.image_url, 'thumb lg'), h('div', {}, h('b', {}, r.item.item_no), h('div', { class: 'muted' }, r.item.name), r.value?.unit_value != null ? h('div', { class: 'small' }, 'Value: ', money(r.value.unit_value), ' each') : null)),
        h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: () => { reset(); fileIn.click(); } }, 'Scan next'), h('button', { class: 'btn', onclick: () => openItem(r.item.id) }, 'Edit'))));
    } catch (e) { fail(e); addBtn.disabled = false; }
  }
  function reset() {
    current = null; scanState.chosen = null; scanState.result = null; scanState.file = null; scanState.analysis = null;
    results.replaceChildren(); putaway.replaceChildren(putawayBox(null)); addBtn.disabled = true;
    formHolder.replaceChildren(h('div', { class: 'muted small' }, 'Scan something or enter a number to start.'));
  }
  formHolder.append(h('div', { class: 'muted small' }, 'Scan something or enter a number to start.'));
  putaway.append(putawayBox(null));

  const onPaste = (e) => {
    if (location.hash !== '#/scan') return document.removeEventListener('paste', onPaste);
    const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith('image/'));
    if (f) identify(f);
  };
  document.addEventListener('paste', onPaste);
};

// ---------------------------------------------------------------- inventory
const invState = { q: '', kind: '', damaged: false, unsorted: false, sort: 'recent' };
views.inventory = async (root) => {
  root.append(viewHead('Inventory', 'Everything you own, and where it lives.',
    h('a', { class: 'btn', href: '/api/export.csv', download: true }, 'Export CSV'),
    h('a', { class: 'btn primary', href: '#/scan' }, '+ Add')));
  const list = h('div');
  const load = async () => {
    const qs = new URLSearchParams({ q: invState.q, kind: invState.kind, sort: invState.sort, ...(invState.damaged ? { damaged: '1' } : {}), ...(invState.unsorted ? { unsorted: '1' } : {}) });
    const rows = await api('/items?' + qs);
    if (!rows.length) { list.replaceChildren(h('div', { class: 'empty' }, h('div', { class: 'big' }, '🔍'), 'No items match.')); return; }
    const total = rows.reduce((a, r) => a + (r.current_value || 0) * r.qty, 0);
    list.replaceChildren(h('div', { class: 'small muted', style: { margin: '0 0 8px' } }, `${rows.length} lots · ${rows.reduce((a, r) => a + r.qty, 0)} pieces · ${money(total)}`),
      h('table', { class: 'list' },
        h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'Item'), h('th', {}, 'Color'), h('th', { class: 'num' }, 'Qty'), h('th', {}, 'Condition'), h('th', {}, 'Location'), h('th', { class: 'num' }, 'Value'))),
        h('tbody', {}, rows.map((r) => h('tr', { class: 'click', onclick: () => openItem(r.id, load) },
          h('td', {}, img(r.image_url)),
          h('td', {}, h('b', {}, r.item_no), ' ', h('span', { class: 'muted small' }, kindLabel[r.kind]), h('div', { class: 'small muted' }, r.name || '')),
          h('td', {}, h('span', { class: 'row', style: { gap: '6px', flexWrap: 'nowrap' } }, swatch(r), r.color_name || '')),
          h('td', { class: 'num' }, r.qty),
          h('td', {}, h('span', { class: 'chip' }, r.condition), ' ', r.damaged ? h('span', { class: 'chip dmg', title: (r.damage_tags || []).join(', ') }, `damaged · ${r.damage_severity || ''}`) : null),
          h('td', {}, r.location || h('span', { class: 'chip warn' }, 'Unsorted')),
          h('td', { class: 'num' }, r.current_value != null ? money(r.current_value * r.qty) : '—'))))));
  };
  let t;
  root.append(h('div', { class: 'card' },
    h('div', { class: 'row', style: { marginBottom: '14px' } },
      h('input', { type: 'search', placeholder: 'Search number, name, color, category, tag…', value: invState.q, style: { maxWidth: '360px' }, oninput: (e) => { invState.q = e.target.value; clearTimeout(t); t = setTimeout(load, 200); } }),
      h('select', { style: { width: 'auto' }, onchange: (e) => { invState.kind = e.target.value; load(); } }, h('option', { value: '' }, 'All kinds'), ['part', 'set', 'minifig', 'other'].map((k) => h('option', { value: k, selected: invState.kind === k }, kindLabel[k] + 's'))),
      h('select', { style: { width: 'auto' }, onchange: (e) => { invState.sort = e.target.value; load(); } }, [['recent', 'Recently added'], ['name', 'Name'], ['number', 'Number'], ['value', 'Value'], ['qty', 'Quantity']].map(([v, l]) => h('option', { value: v, selected: invState.sort === v }, l))),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: invState.damaged, onchange: (e) => { invState.damaged = e.target.checked; load(); } }), 'Damaged only'),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: invState.unsorted, onchange: (e) => { invState.unsorted = e.target.checked; load(); } }), 'Unsorted only')),
    list));
  await load();
};

async function openItem(id, onChanged) {
  openSheet(spinner());
  const [item, storage] = await Promise.all([api('/items/' + id), api('/storage')]);
  let edited = { ...item };
  const putaway = h('div');
  const form = itemForm(item, { showStorage: true, storage, onChange: (it) => { edited = it; } });
  const valueBox = h('div');
  const renderValue = (it) => valueBox.replaceChildren(h('dl', { class: 'kv' },
    h('dt', {}, 'Value each'), h('dd', {}, money(it.current_value)),
    h('dt', {}, 'Total'), h('dd', {}, money(it.current_value != null ? it.current_value * it.qty : null)),
    h('dt', {}, 'Paid each'), h('dd', {}, money(it.purchase_price)),
    h('dt', {}, 'Source'), h('dd', {}, it.value_source ? `${it.value_source} · ${new Date(it.value_updated_at + 'Z').toLocaleDateString()}` : '—'),
    it.damaged ? h('dt', {}, 'Damage') : null, it.damaged ? h('dd', {}, `${it.damage_severity} — value discounted`) : null));
  renderValue(item);

  const save = async () => {
    try {
      const body = { ...edited }; delete body.history; delete body.location; delete body.id;
      const r = await api('/items/' + id, { method: 'PUT', body });
      toast('Saved');
      if (r.suggestion) {
        putaway.replaceChildren(putawayBox(r.suggestion), h('div', { class: 'row', style: { marginTop: '8px' } },
          h('button', { class: 'btn primary', onclick: async () => { const m = await api(`/items/${id}/place`, { method: 'POST', body: {} }); toast(`Moved → ${m.item.location}`); putaway.replaceChildren(); onChanged?.(); } }, 'Move it there'),
          h('button', { class: 'btn ghost', onclick: () => putaway.replaceChildren() }, 'Leave it')));
      }
      onChanged?.();
    } catch (e) { fail(e); }
  };
  const putAway = async () => {
    try { const r = await api(`/items/${id}/place`, { method: 'POST', body: {} }); putaway.replaceChildren(putawayBox(r.suggestion, { done: true })); onChanged?.(); } catch (e) { fail(e); }
  };
  const refresh = async (btn) => {
    btn.disabled = true;
    try { const r = await api(`/items/${id}/value`, { method: 'POST' }); renderValue(r.item); toast(`Value updated from ${r.value.source}`); onChanged?.(); } catch (e) { fail(e); }
    btn.disabled = false;
  };
  openSheet(h('div', { class: 'col' },
    h('div', { class: 'row', style: { flexWrap: 'nowrap' } }, img(item.image_url, 'thumb lg'),
      h('div', {}, h('h2', { style: { margin: 0 } }, item.item_no), h('div', { class: 'muted' }, item.name), h('div', { style: { marginTop: '6px' } }, item.location ? h('span', { class: 'chip' }, '📍 ', item.location) : h('span', { class: 'chip warn' }, 'Unsorted')))),
    putaway,
    h('div', { class: 'row' },
      h('button', { class: 'btn', onclick: putAway }, '📍 Where does this go?'),
      h('button', { class: 'btn', onclick: (e) => refresh(e.currentTarget) }, '↻ Update value'),
      h('a', { class: 'btn', href: `https://www.bricklink.com/v2/catalog/catalogitem.page?${{ part: 'P', set: 'S', minifig: 'M' }[item.kind] || 'P'}=${encodeURIComponent(item.kind === 'set' && !/-\d+$/.test(item.item_no) ? item.item_no + '-1' : item.item_no)}`, target: '_blank' }, 'BrickLink ↗')),
    h('div', { class: 'card' }, valueBox, item.history?.length ? lineChart([{ name: 'New', color: '#f2cd37', points: item.history.map((x) => ({ x: x.date, y: x.value_new })) }, { name: 'Used', color: '#4c8dff', points: item.history.map((x) => ({ x: x.date, y: x.value_used })) }], { height: 160 }) : null),
    form,
    h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: save }, 'Save changes'),
      h('button', { class: 'btn danger', onclick: async () => { if (!confirm('Remove this item from your inventory?')) return; await api('/items/' + id, { method: 'DELETE' }); closeSheet(); onChanged?.(); toast('Removed'); } }, 'Delete'))));
}

// ---------------------------------------------------------------- storage
views.storage = async (root, params) => {
  root.append(viewHead('Storage', 'Cabinets, drawers, bins and boxes. Click a drawer to see what\'s inside or pin what it should hold.',
    h('button', { class: 'btn', onclick: () => unitDialog({}, render) }, '+ Single bin / box'),
    h('button', { class: 'btn primary', onclick: () => cabinetDialog(render) }, '+ Cabinet with drawers'),
    h('button', { class: 'btn', onclick: () => printLabels() }, '🏷 Labels')));
  const body = h('div');
  root.append(body);
  const highlight = params.get('hl') ? Number(params.get('hl')) : null;
  async function render() {
    const units = await api('/storage');
    if (!units.length) {
      body.replaceChildren(h('div', { class: 'card empty' }, h('div', { class: 'big' }, '🗄'),
        h('div', {}, 'No storage yet. Add the drawers, bins and boxes you actually have — BrickVault fills them in as you add pieces.'),
        h('div', { class: 'row', style: { justifyContent: 'center', marginTop: '14px' } },
          h('button', { class: 'btn primary', onclick: () => cabinetDialog(render) }, 'Add a drawer cabinet'),
          h('button', { class: 'btn', onclick: async () => { await quickStart(); render(); } }, 'Quick start: sample setup'))));
      return;
    }
    const roots = units.filter((u) => !u.parent_id);
    const kids = (id) => units.filter((u) => u.parent_id === id);
    const drawerTile = (u) => {
      const ratio = u.capacity ? u.pieces / u.capacity : 0;
      return h('div', { class: 'drawer' + (u.is_damaged_bin ? ' dmgbin' : '') + (u.id === highlight ? ' hl' : ''), onclick: () => unitSheet(u, render) },
        u.rule ? h('span', { class: 'pin', title: 'Pinned rule' }, '📌') : u.is_damaged_bin ? h('span', { class: 'pin' }, '⚠') : null,
        h('div', { class: 'dn' }, u.name),
        h('div', { class: 'dk' + (u.slot_key || u.rule || u.is_damaged_bin ? '' : ' empty') }, u.is_damaged_bin ? 'Damaged / repair' : u.rule ? ruleText(u.rule) : u.slot_key || 'empty'),
        h('div', { class: 'small muted' }, `${u.pieces} pcs · ${u.lots} lots`),
        u.capacity ? h('div', { class: 'fill' }, h('i', { class: ratio >= 1 ? 'full' : ratio > 0.8 ? 'hi' : '', style: { width: Math.min(100, ratio * 100) + '%' } })) : null);
    };
    const loose = roots.filter((r) => !kids(r.id).length);
    const containers = roots.filter((r) => kids(r.id).length);
    body.replaceChildren(
      ...containers.map((c) => h('div', { class: 'cabinet' },
        h('div', { class: 'cabinet-head' }, h('div', {}, h('b', {}, c.name), ' ', h('span', { class: 'muted small' }, `${c.type} · ${kids(c.id).length} compartments`)),
          h('div', { class: 'row' }, h('button', { class: 'btn sm', onclick: () => unitDialog(c, render) }, 'Edit'))),
        h('div', { class: 'drawers' }, kids(c.id).map((k) => (kids(k.id).length ? h('div', { class: 'drawer', onclick: () => unitDialog(k, render) }, h('div', { class: 'dn' }, k.name), h('div', { class: 'small muted' }, `${kids(k.id).length} inside`)) : drawerTile(k)))))),
      loose.length ? h('div', { class: 'cabinet' }, h('div', { class: 'cabinet-head' }, h('b', {}, 'Bins, boxes & shelves')), h('div', { class: 'drawers' }, loose.map(drawerTile))) : null);
    if (highlight) setTimeout(() => $('.drawer.hl')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 50);
  }
  await render();
};

const ruleText = (r) => Object.entries(r || {}).filter(([, v]) => v).map(([k, v]) => (k === 'name_contains' ? `"${v}"` : v)).join(' · ');

async function quickStart() {
  await api('/storage/bulk', { method: 'POST', body: { name: 'Parts Cabinet A', rows: 4, cols: 6, capacity: 400, child_label: 'Drawer' } });
  await api('/storage/bulk', { method: 'POST', body: { name: 'Small Parts Organizer', type: 'case', rows: 3, cols: 5, capacity: 150, child_type: 'bin', child_label: 'Slot' } });
  await api('/storage', { method: 'POST', body: { name: 'Damaged / Repair Bin', type: 'bin', accepts: 'any', is_damaged_bin: true } });
  await api('/storage', { method: 'POST', body: { name: 'Minifig Case', type: 'case', accepts: 'minifigs' } });
  await api('/storage', { method: 'POST', body: { name: 'Set Shelf 1', type: 'shelf', accepts: 'sets' } });
  await api('/storage', { method: 'POST', body: { name: 'Set Shelf 2', type: 'shelf', accepts: 'sets' } });
  toast('Sample storage created — rename anything to match your real setup.');
}

function dialog(title, body, actions) {
  const d = h('dialog', {}, h('h2', {}, title), body, h('div', { class: 'row', style: { justifyContent: 'flex-end', marginTop: '18px' } }, h('button', { class: 'btn ghost', onclick: () => d.close() }, 'Cancel'), actions(d)));
  d.addEventListener('close', () => d.remove());
  document.body.append(d); d.showModal();
  return d;
}
const fld = (label, el) => h('label', { class: 'field' }, h('span', {}, label), el);

function cabinetDialog(done) {
  const v = { name: 'Cabinet A', type: 'cabinet', rows: 4, cols: 6, capacity: 0, child_type: 'drawer', child_label: 'Drawer', accepts: 'parts' };
  const inp = (k, type = 'text') => h('input', { type, value: v[k], oninput: (e) => { v[k] = type === 'number' ? Number(e.target.value) : e.target.value; } });
  dialog('New cabinet', h('div', { class: 'col' },
    h('div', { class: 'grid2' }, fld('Name', inp('name')), fld('Type', h('select', { onchange: (e) => { v.type = e.target.value; } }, ['cabinet', 'case', 'tackle box', 'shelf unit', 'tub stack'].map((t) => h('option', {}, t))))),
    h('div', { class: 'grid3' }, fld('Rows (A, B, C…)', inp('rows', 'number')), fld('Columns', inp('cols', 'number')), fld('Max pieces each (0 = no limit)', inp('capacity', 'number'))),
    h('div', { class: 'grid3' }, fld('Compartment word', inp('child_label')), fld('Compartment type', h('select', { onchange: (e) => { v.child_type = e.target.value; } }, ['drawer', 'bin', 'slot', 'bag', 'box'].map((t) => h('option', {}, t)))),
      fld('Holds', h('select', { onchange: (e) => { v.accepts = e.target.value; } }, [['parts', 'Parts'], ['minifigs', 'Minifigs'], ['sets', 'Sets'], ['any', 'Anything']].map(([a, l]) => h('option', { value: a }, l))))),
    h('div', { class: 'small muted' }, 'Compartments are named like "Drawer A1, A2…". Leave them empty — BrickVault assigns them as you add pieces.')),
  (d) => h('button', { class: 'btn primary', onclick: async () => { try { await api('/storage/bulk', { method: 'POST', body: v }); d.close(); done(); } catch (e) { fail(e); } } }, 'Create'));
}

async function unitDialog(u, done) {
  const units = await api('/storage');
  const v = { name: u.name || 'Bin 1', type: u.type || 'bin', parent_id: u.parent_id || null, capacity: u.capacity || 0, accepts: u.accepts || 'parts', is_damaged_bin: !!u.is_damaged_bin, notes: u.notes || '' };
  const inp = (k, type = 'text') => h('input', { type, value: v[k], oninput: (e) => { v[k] = type === 'number' ? Number(e.target.value) : e.target.value; } });
  dialog(u.id ? `Edit ${u.name}` : 'New storage', h('div', { class: 'col' },
    h('div', { class: 'grid2' }, fld('Name', inp('name')), fld('Type', h('select', { onchange: (e) => { v.type = e.target.value; } }, ['bin', 'drawer', 'box', 'bag', 'shelf', 'case', 'tub', 'cabinet'].map((t) => h('option', { selected: v.type === t }, t))))),
    h('div', { class: 'grid2' }, fld('Inside', h('select', { onchange: (e) => { v.parent_id = e.target.value ? Number(e.target.value) : null; } }, h('option', { value: '' }, '— top level —'), units.filter((x) => x.id !== u.id).map((x) => h('option', { value: x.id, selected: v.parent_id === x.id }, x.path)))),
      fld('Max pieces (0 = no limit)', inp('capacity', 'number'))),
    fld('Holds', h('select', { onchange: (e) => { v.accepts = e.target.value; } }, [['parts', 'Parts'], ['minifigs', 'Minifigs'], ['sets', 'Sets'], ['any', 'Anything']].map(([a, l]) => h('option', { value: a, selected: v.accepts === a }, l)))),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: v.is_damaged_bin, onchange: (e) => { v.is_damaged_bin = e.target.checked; } }), 'This is a damaged / repair bin (damaged pieces get routed here)'),
    fld('Notes', h('textarea', { rows: 2, oninput: (e) => { v.notes = e.target.value; } }, v.notes))),
  (d) => [u.id ? h('button', { class: 'btn danger', onclick: async () => { if (!confirm(`Delete ${u.name}${u.children ? ' and everything inside it' : ''}? Items inside become Unsorted.`)) return; await api('/storage/' + u.id, { method: 'DELETE' }); d.close(); done(); } }, 'Delete') : null,
    h('button', { class: 'btn primary', onclick: async () => { try { await api('/storage' + (u.id ? '/' + u.id : ''), { method: u.id ? 'PUT' : 'POST', body: v }); d.close(); done(); } catch (e) { fail(e); } } }, 'Save')]);
}

async function unitSheet(u, done) {
  openSheet(spinner());
  const items = await api('/items?storage_id=' + u.id);
  const rule = { ...(u.rule || {}) };
  const rin = (k, ph) => h('input', { type: 'text', value: rule[k] || '', placeholder: ph, oninput: (e) => { rule[k] = e.target.value; } });
  openSheet(h('div', { class: 'col' },
    h('h2', { style: { margin: 0 } }, u.path),
    h('div', { class: 'row' }, h('span', { class: 'chip' }, u.type), u.slot_key ? h('span', { class: 'chip' }, '🏷 ', u.slot_key) : null, u.is_damaged_bin ? h('span', { class: 'chip dmg' }, 'damaged bin') : null,
      h('span', { class: 'chip' }, `${u.pieces}${u.capacity ? ' / ' + u.capacity : ''} pcs`)),
    h('div', { class: 'row' }, h('button', { class: 'btn sm', onclick: () => { closeSheet(); unitDialog(u, done); } }, 'Edit'),
      u.slot_key ? h('button', { class: 'btn sm', onclick: async () => { await api('/storage/' + u.id, { method: 'PUT', body: { slot_key: null } }); toast('Label cleared'); closeSheet(); done(); } }, 'Clear auto label') : null),
    h('div', { class: 'card col' }, h('h3', {}, '📌 Pin what belongs here'),
      h('div', { class: 'small muted' }, 'Pinned rules always win over the organization style. Fill any combination.'),
      h('div', { class: 'grid2' }, fld('Category', rin('category', 'e.g. Plates')), fld('Color', rin('color', 'e.g. Red'))),
      h('div', { class: 'grid2' }, fld('Color family', rin('color_family', 'e.g. Blues')), fld('Part / set number', rin('item_no', 'e.g. 3023'))),
      h('div', { class: 'grid2' }, fld('Theme', rin('theme', 'e.g. Star Wars')), fld('Name contains', rin('name_contains', 'e.g. Technic'))),
      h('div', { class: 'row' }, h('button', { class: 'btn primary sm', onclick: async () => { await api('/storage/' + u.id, { method: 'PUT', body: { rule } }); toast('Rule saved'); closeSheet(); done(); } }, 'Save rule'),
        u.rule ? h('button', { class: 'btn sm', onclick: async () => { await api('/storage/' + u.id, { method: 'PUT', body: { rule: null } }); toast('Rule removed'); closeSheet(); done(); } }, 'Remove rule') : null)),
    h('h3', {}, `Inside (${items.length})`),
    items.length ? h('table', { class: 'list' }, h('tbody', {}, items.map((r) => h('tr', { class: 'click', onclick: () => openItem(r.id, done) },
      h('td', {}, img(r.image_url)), h('td', {}, h('b', {}, r.item_no), h('div', { class: 'small muted' }, r.name)), h('td', {}, swatch(r), ' ', r.color_name || ''), h('td', { class: 'num' }, '×', r.qty),
      h('td', {}, r.damaged ? h('span', { class: 'chip dmg' }, 'damaged') : null))))) : h('div', { class: 'muted small' }, 'Empty.')));
}

async function printLabels() {
  const units = (await api('/storage')).filter((u) => !u.children);
  const root = $('#view');
  root.replaceChildren(viewHead('Drawer labels', 'Print and stick these on your drawers.', h('button', { class: 'btn', onclick: () => go('storage') }, '← Back'), h('button', { class: 'btn primary', onclick: () => window.print() }, 'Print')),
    h('div', { class: 'labels' }, units.map((u) => h('div', { class: 'label-card' }, h('div', { class: 'ln' }, u.name), h('div', { class: 'lk' }, u.is_damaged_bin ? 'DAMAGED / REPAIR' : u.rule ? ruleText(u.rule) : u.slot_key || '—'), h('div', { class: 'lp' }, u.path)))));
}

// ---------------------------------------------------------------- organize
views.organize = async (root) => {
  root.append(viewHead('Organize', 'Pick how you want your collection sorted. New pieces follow it automatically; switch any time and get a move list.'));
  const [settings, unsorted] = await Promise.all([api('/settings'), api('/items?unsorted=1')]);
  let selected = settings.org_strategy || 'category';
  const planBox = h('div');
  const cards = h('div', { class: 'strategies' }, meta.strategies.map((s) => {
    const c = h('div', { class: 'strategy' + (s.id === selected ? ' on' : '') + (s.id === settings.org_strategy ? ' current' : '') }, h('h3', {}, s.label), h('p', {}, s.description));
    c.onclick = () => { selected = s.id; cards.querySelectorAll('.strategy').forEach((x) => x.classList.toggle('on', x === c)); preview(); };
    return c;
  }));
  root.append(cards);
  if (unsorted.length) {
    root.append(h('div', { class: 'card row', style: { marginTop: '16px', justifyContent: 'space-between' } },
      h('div', {}, h('b', {}, `${unsorted.length} unsorted item${unsorted.length > 1 ? 's' : ''}`), h('div', { class: 'small muted' }, 'Give everything without a location a home using the active style.')),
      h('button', { class: 'btn primary', onclick: async () => { const r = await api('/organize/place-unsorted', { method: 'POST' }); toast(`Placed ${r.placed.length}${r.remaining ? `, ${r.remaining} still need space` : ''}`); go('organize'); } }, 'Put them away')));
  }
  root.append(h('div', { style: { marginTop: '16px' } }, planBox));
  async function preview() {
    planBox.replaceChildren(spinner('Planning…'));
    const plan = await api('/organize/plan?strategy=' + selected);
    const isCurrent = selected === settings.org_strategy;
    planBox.replaceChildren(h('div', { class: 'card' },
      h('div', { class: 'row', style: { justifyContent: 'space-between', marginBottom: '12px' } },
        h('div', {}, h('h2', { style: { margin: 0 } }, isCurrent ? 'Tidy-up plan for your current style' : `Switching to "${meta.strategies.find((s) => s.id === selected).label}"`),
          h('div', { class: 'small muted' }, `${plan.moves.length} moves · ${plan.labels.length} compartments labeled`, plan.unplaced.length ? ` · ${plan.unplaced.length} items need more storage (${plan.units_needed} more compartments)` : '')),
        h('div', { class: 'row' },
          h('button', { class: 'btn', onclick: () => window.print() }, 'Print move list'),
          h('button', { class: 'btn primary', disabled: !plan.moves.length && isCurrent, onclick: async () => {
            if (!confirm(`Apply this plan? ${plan.moves.length} items will be re-assigned. Then physically move them using the list.`)) return;
            const r = await api('/organize/apply', { method: 'POST', body: { strategy: selected } });
            toast(`Done — ${r.moves} moves recorded`); await loadMeta(); go('organize');
          } }, isCurrent ? 'Apply tidy-up' : 'Switch & apply'))),
      plan.moves.length ? h('table', { class: 'list' }, h('thead', {}, h('tr', {}, h('th', {}, 'Item'), h('th', {}, 'Color'), h('th', { class: 'num' }, 'Qty'), h('th', {}, 'From'), h('th', {}, ''), h('th', {}, 'To'), h('th', {}, 'Because'))),
        h('tbody', {}, plan.moves.map((m) => h('tr', {}, h('td', {}, h('b', {}, m.item_no), ' ', h('span', { class: 'small muted' }, m.name || '')), h('td', {}, m.color_name || ''), h('td', { class: 'num' }, m.qty), h('td', { class: 'muted' }, m.from), h('td', {}, '→'), h('td', {}, h('b', {}, m.to)), h('td', { class: 'small muted' }, m.key)))))
        : h('div', { class: 'empty' }, '✓ Everything is already where this style wants it.'),
      plan.unplaced.length ? h('div', { class: 'small', style: { marginTop: '12px', color: 'var(--orange)' } }, 'Needs a home: ', [...new Set(plan.unplaced.map((u) => u.key))].join(', ')) : null));
  }
  preview();
};

// ---------------------------------------------------------------- portfolio
views.portfolio = async (root) => {
  root.append(viewHead('Value & Portfolio', 'Track what your sets and minifigs are worth, what you paid and how they\'re trending.',
    h('button', { class: 'btn', onclick: (e) => refresh(e.currentTarget, true) }, '↻ Refresh incl. parts'),
    h('button', { class: 'btn primary', onclick: (e) => refresh(e.currentTarget, false) }, '↻ Refresh values')));
  async function refresh(btn, parts) {
    btn.disabled = true; const t = btn.textContent; btn.textContent = 'Refreshing…';
    try { const r = await api('/portfolio/refresh', { method: 'POST', body: { include_parts: parts } }); toast(`Updated ${r.updated}${r.failed ? `, ${r.failed} failed: ${r.errors[0]}` : ''}`, r.failed && !r.updated); go('portfolio'); } catch (e) { fail(e); }
    btn.disabled = false; btn.textContent = t;
  }
  const p = await api('/portfolio');
  const s = p.summary;
  root.append(h('div', { class: 'stats' },
    stat('Total value', money(s.value)), stat('Paid', money(s.cost)),
    stat('Gain / loss', h('span', { class: s.gain >= 0 ? 'pos' : 'neg' }, money(s.gain)), s.cost ? pct((s.gain / s.cost) * 100) : null),
    ...p.summary.by_kind.map((k) => stat(kindLabel[k.kind] + 's', money(k.value), `${k.qty} owned`))));
  root.append(h('div', { class: 'grid2' },
    h('div', { class: 'card' }, h('h2', {}, 'Portfolio over time'), lineChart([
      { name: 'Value', color: '#f2cd37', points: p.snapshots.map((x) => ({ x: x.date, y: x.total_value })) },
      { name: 'Paid', color: '#4c8dff', points: p.snapshots.map((x) => ({ x: x.date, y: x.total_cost })) }])),
    h('div', { class: 'card' }, h('h2', {}, 'By theme'), p.by_theme.length ? h('div', { class: 'col', style: { gap: '8px' } }, p.by_theme.slice(0, 10).map((t) => {
      const max = p.by_theme[0].value || 1;
      return h('div', {}, h('div', { class: 'row small', style: { justifyContent: 'space-between' } }, h('span', {}, t.theme, h('span', { class: 'muted' }, ` · ${t.qty}`)), h('b', {}, money(t.value))), h('div', { class: 'bar' }, h('i', { style: { width: (t.value / max) * 100 + '%' } })));
    })) : h('div', { class: 'empty small' }, 'No items yet.'))));
  root.append(h('div', { class: 'card', style: { marginTop: '16px' } }, h('h2', {}, 'Sets & minifigs'),
    p.holdings.length ? h('table', { class: 'list' }, h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'Item'), h('th', {}, 'Theme'), h('th', {}, 'Condition'), h('th', { class: 'num' }, 'Qty'), h('th', { class: 'num' }, 'Paid'), h('th', { class: 'num' }, 'Value'), h('th', { class: 'num' }, 'Gain'))),
      h('tbody', {}, p.holdings.map((r) => h('tr', { class: 'click', onclick: () => openItem(r.id, () => go('portfolio')) },
        h('td', {}, img(r.image_url)), h('td', {}, h('b', {}, r.item_no), h('div', { class: 'small muted' }, r.name)), h('td', {}, r.theme || '—'),
        h('td', {}, r.sealed ? h('span', { class: 'chip ok' }, 'sealed') : h('span', { class: 'chip' }, r.condition), ' ', r.damaged ? h('span', { class: 'chip dmg' }, 'damaged') : null),
        h('td', { class: 'num' }, r.qty), h('td', { class: 'num' }, money(r.purchase_price)), h('td', { class: 'num' }, money(r.total_value)),
        h('td', { class: 'num ' + (r.gain >= 0 ? 'pos' : 'neg') }, r.gain != null ? `${money(r.gain)} (${pct(r.gain_pct)})` : '—')))))
      : h('div', { class: 'empty' }, 'Add some sets or minifigs to track their value.')));
};

// ---------------------------------------------------------------- set lookup (BrickEconomy-style)
views.lookup = async (root, params) => {
  root.append(viewHead('Set Lookup', 'Values, growth, retirement and forecasts for any set or minifig.'));
  const kindSel = h('select', { style: { width: 'auto' } }, h('option', { value: 'set' }, 'Set'), h('option', { value: 'minifig' }, 'Minifig'), h('option', { value: 'part' }, 'Part'));
  const q = h('input', { type: 'text', placeholder: 'e.g. 10305, 75192, sw0001', value: params.get('no') || '', onkeydown: (e) => { if (e.key === 'Enter') run(); } });
  const out = h('div');
  root.append(h('div', { class: 'card row', style: { flexWrap: 'nowrap' } }, kindSel, q, h('button', { class: 'btn primary', onclick: run }, 'Look up')), h('div', { style: { marginTop: '16px' } }, out));
  if (params.get('kind')) kindSel.value = params.get('kind');
  async function run() {
    const no = q.value.trim(); if (!no) return;
    out.replaceChildren(spinner('Looking up…'));
    try {
      const r = await api(`/lookup/${kindSel.value}/${encodeURIComponent(no)}`);
      const be = r.sources.brickeconomy; const pg = r.sources.price_guide;
      const valueNew = be?.value_new ?? pg?.value_new; const valueUsed = be?.value_used ?? pg?.value_used;
      out.replaceChildren(h('div', { class: 'grid2', style: { alignItems: 'start' } },
        h('div', { class: 'card col' },
          h('div', { class: 'row', style: { flexWrap: 'nowrap', alignItems: 'flex-start' } }, img(r.image_url, 'thumb lg'),
            h('div', {}, h('h2', { style: { margin: 0 } }, r.name || no), h('div', { class: 'muted' }, [no, r.theme, be?.subtheme, r.year].filter(Boolean).join(' · ')),
              be ? h('div', { style: { marginTop: '6px' } }, be.retired ? h('span', { class: 'chip warn' }, `Retired ${be.retired_date || ''}`) : h('span', { class: 'chip ok' }, 'Available at retail')) : null)),
          h('div', { class: 'stats', style: { margin: 0 } },
            stat('New / sealed', money(valueNew)), stat('Used', money(valueUsed)),
            be?.retail != null ? stat('Retail', money(be.retail), valueNew && be.retail ? h('span', { class: valueNew >= be.retail ? 'pos' : 'neg' }, pct(((valueNew - be.retail) / be.retail) * 100) + ' vs retail') : null) : null),
          be ? h('dl', { class: 'kv' },
            h('dt', {}, 'Pieces'), h('dd', {}, be.pieces ?? '—'), h('dt', {}, 'Minifigs'), h('dd', {}, be.minifigs ?? '—'),
            h('dt', {}, 'Growth (12 mo)'), h('dd', { class: be.growth_12m >= 0 ? 'pos' : 'neg' }, pct(be.growth_12m)),
            h('dt', {}, 'Growth (last yr)'), h('dd', {}, pct(be.growth_last_year)),
            h('dt', {}, 'Released'), h('dd', {}, be.released_date || '—'),
            h('dt', {}, 'Forecast 2 yr'), h('dd', {}, money(be.forecast_2y)), h('dt', {}, 'Forecast 5 yr'), h('dd', {}, money(be.forecast_5y))) : null,
          pg ? h('div', { class: 'small muted' }, `BrickLink sold (6 mo): new ${money(pg.new?.min)}–${money(pg.new?.max)}, used ${money(pg.used?.min)}–${money(pg.used?.max)}`) : null,
          r.errors.length ? h('div', { class: 'small', style: { color: 'var(--orange)' } }, r.errors.join(' · ')) : null,
          !Object.keys(r.sources).length && !r.errors.length ? h('div', { class: 'small muted' }, 'Add BrickEconomy / BrickLink / Rebrickable keys in Settings to see live data.') : null,
          h('div', { class: 'row' },
            h('button', { class: 'btn primary', onclick: () => { go('scan'); setTimeout(() => { $('#manualNo').value = no; $('#manualNo').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); }, 50); } }, '+ Add to collection'),
            h('button', { class: 'btn', onclick: async () => { await api('/wishlist', { method: 'POST', body: { kind: kindSel.value, item_no: no, name: r.name, image_url: r.image_url } }); toast('Added to wishlist'); } }, '♡ Wishlist'),
            kindSel.value === 'set' ? h('a', { class: 'btn', href: `#/build?no=${encodeURIComponent(no)}` }, 'Build check') : null)),
        h('div', { class: 'col' },
          h('div', { class: 'card' }, h('h2', {}, 'Price history'), lineChart(be?.history?.length
            ? [{ name: 'New (BrickEconomy)', color: '#f2cd37', points: be.history.map((x) => ({ x: x.date, y: x.value })) }]
            : [{ name: 'New', color: '#f2cd37', points: r.history.map((x) => ({ x: x.date, y: x.value_new })) }, { name: 'Used', color: '#4c8dff', points: r.history.map((x) => ({ x: x.date, y: x.value_used })) }])),
          h('div', { class: 'card' }, h('h2', {}, 'You own'), r.owned.length ? h('div', { class: 'col small' }, r.owned.map((o) => h('div', { class: 'row', style: { justifyContent: 'space-between' } },
            h('span', {}, `${o.qty}× ${o.condition}${o.damaged ? ' (damaged)' : ''}${o.color_name ? ' · ' + o.color_name : ''}`), h('span', { class: 'chip' }, '📍 ', o.location || 'Unsorted')))) : h('div', { class: 'muted small' }, 'Not in your collection.')))));
    } catch (e) { out.replaceChildren(h('div', { class: 'card', style: { color: 'var(--red)' } }, e.message)); }
  }
  if (q.value) run();
};

// ---------------------------------------------------------------- build check
views.build = async (root, params) => {
  root.append(viewHead('Build Check', 'Can you build a set from your loose parts? Shows what\'s missing and which drawers to pull from. Needs a Rebrickable key.'));
  const q = h('input', { type: 'text', placeholder: 'Set number, e.g. 31120', value: params.get('no') || '', onkeydown: (e) => { if (e.key === 'Enter') run(); } });
  const out = h('div');
  root.append(h('div', { class: 'card row', style: { flexWrap: 'nowrap' } }, q, h('button', { class: 'btn primary', onclick: run }, 'Check'),
    h('button', { class: 'btn', onclick: partout, title: 'Add every part from this set into your inventory, placed automatically' }, 'Part out into inventory')), h('div', { style: { marginTop: '16px' } }, out));
  async function partout() {
    const no = q.value.trim(); if (!no) return;
    if (!confirm(`Add all parts of set ${no} to your inventory (as loose parts, placed automatically)?`)) return;
    try { const r = await api(`/sets/${encodeURIComponent(no)}/partout`, { method: 'POST', body: { condition: 'used' } }); toast(`Added ${r.lots} lots, ${r.placed} placed`); } catch (e) { fail(e); }
  }
  async function run() {
    const no = q.value.trim(); if (!no) return;
    out.replaceChildren(spinner('Checking parts…'));
    try {
      const r = await api(`/sets/${encodeURIComponent(no)}/buildcheck`);
      const lines = [...r.lines].sort((a, b) => b.missing - a.missing);
      out.replaceChildren(h('div', { class: 'card' },
        h('div', { class: 'row', style: { justifyContent: 'space-between' } }, h('h2', { style: { margin: 0 } }, `${r.set}: ${r.percent}% buildable`), h('span', { class: 'muted' }, `${r.have} of ${r.need} pieces · ${r.missing} missing`)),
        h('div', { class: 'bar', style: { margin: '12px 0 16px' } }, h('i', { style: { width: r.percent + '%' } })),
        h('table', { class: 'list' }, h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'Part'), h('th', {}, 'Color'), h('th', { class: 'num' }, 'Need'), h('th', { class: 'num' }, 'Have'), h('th', {}, 'Pull from'))),
          h('tbody', {}, lines.map((l) => h('tr', {}, h('td', {}, img(l.image_url)), h('td', {}, h('b', {}, l.item_no), h('div', { class: 'small muted' }, l.name)), h('td', {}, l.color_name || ''),
            h('td', { class: 'num' }, l.need), h('td', { class: 'num ' + (l.missing ? 'neg' : 'pos') }, l.have), h('td', { class: 'small' }, l.where.join(', ') || (l.missing ? h('span', { class: 'chip dmg' }, `missing ${l.missing}`) : ''))))))));
    } catch (e) { out.replaceChildren(h('div', { class: 'card', style: { color: 'var(--red)' } }, e.message)); }
  }
  if (q.value) run();
};

// ---------------------------------------------------------------- wishlist
views.wishlist = async (root) => {
  root.append(viewHead('Wishlist', 'Sets you want, with target prices. Highlights anything at or below your target.',
    h('button', { class: 'btn', onclick: async (e) => { e.currentTarget.disabled = true; try { const r = await api('/wishlist/refresh', { method: 'POST' }); if (r.errors.length) toast(r.errors[0], true); go('wishlist'); } catch (er) { fail(er); } } }, '↻ Refresh prices')));
  const v = { kind: 'set', item_no: '', target_price: '' };
  root.append(h('div', { class: 'card row', style: { flexWrap: 'nowrap' } },
    h('select', { style: { width: 'auto' }, onchange: (e) => { v.kind = e.target.value; } }, h('option', { value: 'set' }, 'Set'), h('option', { value: 'minifig' }, 'Minifig'), h('option', { value: 'part' }, 'Part')),
    h('input', { type: 'text', placeholder: 'Number', oninput: (e) => { v.item_no = e.target.value.trim(); } }),
    h('input', { type: 'number', placeholder: 'Target price', step: '0.01', style: { maxWidth: '160px' }, oninput: (e) => { v.target_price = e.target.value; } }),
    h('button', { class: 'btn primary', onclick: async () => { if (!v.item_no) return; try { await api('/wishlist', { method: 'POST', body: v }); go('wishlist'); } catch (e) { fail(e); } } }, 'Add')));
  const rows = await api('/wishlist');
  root.append(h('div', { class: 'card', style: { marginTop: '16px' } }, rows.length ? h('table', { class: 'list' },
    h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'Item'), h('th', {}, 'Status'), h('th', { class: 'num' }, 'Retail'), h('th', { class: 'num' }, 'Market'), h('th', { class: 'num' }, 'Target'), h('th', {}, ''))),
    h('tbody', {}, rows.map((w) => {
      const deal = w.target_price && w.current_price && w.current_price <= w.target_price;
      return h('tr', {}, h('td', {}, img(w.image_url)), h('td', {}, h('a', { href: `#/lookup?kind=${w.kind}&no=${encodeURIComponent(w.item_no)}` }, h('b', {}, w.item_no)), h('div', { class: 'small muted' }, w.name || '')),
        h('td', {}, w.retiring ? h('span', { class: 'chip' + (/retired/i.test(w.retiring) ? ' warn' : '') }, w.retiring) : '—', deal ? h('span', { class: 'chip ok' }, ' at target!') : null),
        h('td', { class: 'num' }, money(w.retail_price)), h('td', { class: 'num' }, money(w.current_price)), h('td', { class: 'num' }, money(w.target_price)),
        h('td', {}, h('button', { class: 'btn sm ghost', onclick: async () => { await api('/wishlist/' + w.id, { method: 'DELETE' }); go('wishlist'); } }, '✕')));
    }))) : h('div', { class: 'empty' }, h('div', { class: 'big' }, '♡'), 'Nothing on your wishlist yet.')));
};

// ---------------------------------------------------------------- Claude
const chatState = { id: null, log: [] };
views.claude = async (root) => {
  root.append(viewHead('Ask Claude', 'Ask about your collection, where things are, what to sort next, or what something is worth. Claude can tag damage and move items for you.',
    h('button', { class: 'btn', onclick: async () => { if (chatState.id) await api('/chat/' + chatState.id, { method: 'DELETE' }); chatState.id = null; chatState.log = []; go('claude'); } }, 'New chat')));
  if (!meta.keys.anthropic) {
    root.append(h('div', { class: 'card empty' }, h('div', { class: 'big' }, '✦'), 'Add your Anthropic API key in Settings to chat with Claude.', h('div', { style: { marginTop: '12px' } }, h('a', { class: 'btn primary', href: '#/settings' }, 'Open Settings'))));
    return;
  }
  const log = h('div', { class: 'chat-log' });
  const box = h('textarea', { placeholder: 'e.g. Where are my red 1x2 plates?', rows: 1, onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } } });
  const sendBtn = h('button', { class: 'btn primary', onclick: send }, 'Send');
  root.append(h('div', { class: 'chat' }, log, h('div', { class: 'chat-input' }, box, sendBtn)));
  const render = () => {
    log.replaceChildren(...(chatState.log.length ? chatState.log.map((m) => h('div', { class: 'msg ' + m.role }, m.text)) : [h('div', { class: 'col', style: { margin: 'auto', alignItems: 'center' } },
      h('div', { class: 'muted' }, 'Try one of these:'),
      h('div', { class: 'suggestions' }, ['Where are my red 1x2 plates?', 'What are my 5 most valuable items?', 'Which drawers are almost full?', 'Which organization style fits my collection best?', 'List everything I\'ve tagged as damaged', 'Where should a Technic pin go?'].map((s) => h('button', { onclick: () => { box.value = s; send(); } }, s))))]));
    log.scrollTop = log.scrollHeight;
  };
  async function send() {
    const text = box.value.trim(); if (!text) return;
    box.value = ''; chatState.log.push({ role: 'user', text }); render();
    const thinking = h('div', { class: 'msg bot' }, spinner('Thinking…')); log.append(thinking); log.scrollTop = log.scrollHeight;
    sendBtn.disabled = true;
    try {
      const r = await api('/chat', { method: 'POST', body: { conversation_id: chatState.id, message: text } });
      chatState.id = r.conversation_id;
      chatState.log.push({ role: 'bot', text: r.text });
      for (const a of r.actions || []) chatState.log.push({ role: 'sys', text: a.tool === 'move_item' ? `Moved item #${a.input.item_id} → ${a.result.location || a.result.error}` : `Item #${a.input.item_id}: ${a.input.damaged ? 'tagged damaged' : 'damage cleared'}${a.result.moved_to ? ` · moved to ${a.result.moved_to}` : ''}` });
    } catch (e) { chatState.log.push({ role: 'sys', text: '⚠ ' + e.message }); }
    sendBtn.disabled = false; render(); box.focus();
  }
  render();
  box.focus();
};

// ---------------------------------------------------------------- settings
views.settings = async (root) => {
  root.append(viewHead('Settings', 'API keys are stored on this Mac only (encrypted with your Keychain in the desktop app).'));
  const s = await api('/settings');
  const v = { ...s };
  const key = (k, label, help, link) => fld(label, h('div', { class: 'col', style: { gap: '4px' } },
    h('input', { type: 'password', value: s[k] || '', placeholder: 'not set', autocomplete: 'off', oninput: (e) => { v[k] = e.target.value; } }),
    h('span', { class: 'small muted', style: { textTransform: 'none', letterSpacing: 0 } }, help, link ? [' ', h('a', { href: link, target: '_blank' }, 'Get one ↗')] : null)));
  const test = (svc) => h('button', { class: 'btn sm', onclick: async (e) => {
    const b = e.currentTarget; b.disabled = true; b.textContent = 'Testing…';
    try { await save(true); await api('/settings/test/' + svc, { method: 'POST' }); toast(`${svc}: connected ✓`); } catch (er) { fail(er); }
    b.disabled = false; b.textContent = 'Test';
  } }, 'Test');
  async function save(quiet) { await api('/settings', { method: 'PUT', body: v }); await loadMeta(); if (!quiet) toast('Settings saved'); }

  root.append(h('div', { class: 'grid2', style: { alignItems: 'start' } },
    h('div', { class: 'col' },
      h('div', { class: 'card col' }, h('div', { class: 'row', style: { justifyContent: 'space-between' } }, h('h2', { style: { margin: 0 } }, '✦ Claude (Anthropic)'), test('anthropic')),
        key('anthropic_key', 'API key', 'Powers Ask Claude and photo color/damage checks.', 'https://console.anthropic.com/'),
        h('div', { class: 'grid2' },
          fld('Model', h('input', { type: 'text', value: s.claude_model, oninput: (e) => { v.claude_model = e.target.value.trim(); } })),
          fld('Effort', h('select', { onchange: (e) => { v.claude_effort = e.target.value; } }, ['low', 'medium', 'high'].map((x) => h('option', { selected: s.claude_effort === x }, x)))))),
      h('div', { class: 'card col' }, h('div', { class: 'row', style: { justifyContent: 'space-between' } }, h('h2', { style: { margin: 0 } }, '⌖ Brickognize'), test('brickognize')),
        h('div', { class: 'small muted' }, 'Free image recognition — no key needed.')),
      h('div', { class: 'card col' }, h('div', { class: 'row', style: { justifyContent: 'space-between' } }, h('h2', { style: { margin: 0 } }, '⌕ Rebrickable'), test('rebrickable')),
        key('rebrickable_key', 'API key', 'Part categories, set part lists, part-outs and build checks. Free.', 'https://rebrickable.com/api/'))),
    h('div', { class: 'col' },
      h('div', { class: 'card col' }, h('div', { class: 'row', style: { justifyContent: 'space-between' } }, h('h2', { style: { margin: 0 } }, '↗ BrickEconomy'), test('brickeconomy')),
        key('brickeconomy_key', 'API key', 'Set & minifig values, growth, retirement, forecasts. Requires BrickEconomy Premium.', 'https://www.brickeconomy.com/')),
      h('div', { class: 'card col' }, h('div', { class: 'row', style: { justifyContent: 'space-between' } }, h('h2', { style: { margin: 0 } }, '$ BrickLink'), test('bricklink')),
        h('div', { class: 'small muted' }, 'Price guide for parts, sets and minifigs. Register a consumer, then create an access token for IP 0.0.0.0.'),
        h('div', { class: 'grid2' }, key('bricklink_consumer_key', 'Consumer key', ''), key('bricklink_consumer_secret', 'Consumer secret', '')),
        h('div', { class: 'grid2' }, key('bricklink_token', 'Token value', ''), key('bricklink_token_secret', 'Token secret', '')),
        h('a', { class: 'small', href: 'https://www.bricklink.com/v2/api/register_consumer.page', target: '_blank' }, 'BrickLink API registration ↗')),
      h('div', { class: 'card col' }, h('h2', { style: { margin: 0 } }, 'Preferences'),
        h('div', { class: 'grid2' },
          fld('Currency', h('select', { onchange: (e) => { v.currency = e.target.value; } }, ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'MXN', 'JPY', 'CHF', 'SEK', 'DKK', 'NOK', 'PLN', 'NZD'].map((c) => h('option', { selected: s.currency === c }, c)))),
          fld('Damaged value discount', h('div', { class: 'row', style: { flexWrap: 'nowrap', gap: '6px' } }, ['minor', 'moderate', 'severe'].map((sev) =>
            h('input', { type: 'number', min: 0, max: 100, title: sev, value: Math.round((s.damage_discounts[sev] ?? 0) * 100), oninput: (e) => { v.damage_discounts = { ...v.damage_discounts, [sev]: Number(e.target.value) / 100 }; } }))))),
        h('div', { class: 'small muted' }, 'Discount % for minor / moderate / severe damage.'),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: s.route_damaged, onchange: (e) => { v.route_damaged = e.target.checked; } }), 'Route damaged pieces to the damaged/repair bin'),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: s.auto_value, onchange: (e) => { v.auto_value = e.target.checked; } }), 'Look up value automatically when adding items')),
      h('div', { class: 'card col' }, h('h2', { style: { margin: 0 } }, 'Backup'),
        h('div', { class: 'row' }, h('a', { class: 'btn', href: '/api/export.json', download: true }, 'Export everything (JSON)'), h('a', { class: 'btn', href: '/api/export/bricklink.xml', download: true }, 'BrickLink XML'), h('a', { class: 'btn', href: '/api/export.csv', download: true }, 'CSV')),
        h('label', { class: 'btn', style: { alignSelf: 'flex-start' } }, 'Import JSON backup…', h('input', { type: 'file', accept: 'application/json', style: { display: 'none' }, onchange: async (e) => {
          const f = e.target.files[0]; if (!f) return;
          try {
            const data = JSON.parse(await f.text());
            data.replace = confirm('Replace your current collection with this backup? (Cancel = merge into it)');
            const r = await api('/import', { method: 'POST', body: data }); toast(`Imported ${r.items} items`);
          } catch (er) { fail(er); }
        } })))),
  ));
  root.append(h('div', { class: 'row', style: { marginTop: '16px' } }, h('button', { class: 'btn primary', onclick: () => save() }, 'Save settings')));
};

// ================================================================ router
async function loadMeta() {
  meta = await api('/meta');
  $('#keystatus').replaceChildren(...[['anthropic', 'Claude'], ['rebrickable', 'Rebrickable'], ['brickeconomy', 'BrickEconomy'], ['bricklink', 'BrickLink']].map(([k, l]) =>
    h('div', {}, h('span', { class: 'keydot' + (meta.keys[k] ? ' on' : '') }), l)));
}

function go(view, query = '') { location.hash = `#/${view}${query}`; if (location.hash === `#/${view}${query}`) route(); }

let routing = 0;
async function route() {
  const token = ++routing;
  const [path, qs] = location.hash.replace(/^#\/?/, '').split('?');
  const name = views[path] ? path : 'dashboard';
  if (name !== 'scan') stopCamera();
  closeSheet();
  document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.view === name));
  const root = $('#view');
  const fresh = h('div');
  root.replaceChildren(fresh);
  try { await views[name](fresh, new URLSearchParams(qs || '')); } catch (e) { if (token === routing) fresh.append(h('div', { class: 'card', style: { color: 'var(--red)' } }, e.message)); }
  $('#main').scrollTop = 0;
}

window.addEventListener('hashchange', route);
loadMeta().then(route).catch(fail);
