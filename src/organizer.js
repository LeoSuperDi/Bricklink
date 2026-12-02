// The organization engine: decides where every item physically goes.
//
// A *strategy* turns an item into a "slot key" (e.g. "Plates", "Red", "Plates · Red").
// Storage units get claimed by slot keys as you add things, so the same kinds of
// pieces keep landing in the same drawer. Pinned rules on a unit always win.
import { db, hydrate, getSetting } from './db.js';
import { colorFamily, broadGroup, sizeClass, inferCategory } from './catalog.js';

export const STRATEGIES = {
  category: {
    label: 'By part category',
    description: 'One drawer per kind of part (plates, tiles, slopes, Technic pins). Colors mixed. The classic BrickLink-seller layout.',
    key: (i) => i.category || inferCategory(i.name),
  },
  color: {
    label: 'By color',
    description: 'One bin per color, all shapes mixed. Great for MOC builders who think in color first.',
    key: (i) => i.color_name || 'Unknown color',
  },
  category_color: {
    label: 'Category, then color',
    description: 'Most precise: each drawer holds one category in one color (red plates). Needs lots of small drawers.',
    key: (i) => `${i.color_name || 'Mixed color'} ${(i.category || inferCategory(i.name)).toLowerCase()}`,
  },
  color_family: {
    label: 'Rainbow (color families)',
    description: 'Groups similar colors together (blues, reds and pinks, grays, transparent). Fewer, bigger bins.',
    key: (i) => colorFamily(i.color_name),
  },
  part: {
    label: 'By exact part',
    description: 'Each part number gets its own compartment, all colors together. Easiest lookup for "where is my 3023?".',
    key: (i) => `${i.item_no}${i.name ? ' ' + i.name : ''}`,
  },
  bulk: {
    label: 'Bulk sort (beginner)',
    description: 'About ten broad groups (bricks, plates, tiles, slopes, Technic, minifig parts). Fastest first pass on a big pile.',
    key: (i) => broadGroup(i.category || inferCategory(i.name)),
  },
  size: {
    label: 'By size',
    description: 'Tiny, small, medium, large and odd shapes. Good for kids or quick play bins.',
    key: (i) => sizeClass(i.name),
  },
  set: {
    label: 'Keep sets together',
    description: 'Parts stay with the set they came from (one bag/box per set). Loose parts fall back to category.',
    key: (i) => (i.from_set ? `Set ${i.from_set}` : `Loose ${(i.category || inferCategory(i.name)).toLowerCase()}`),
  },
  theme: {
    label: 'By theme',
    description: 'Sets and minifigs grouped by theme (Star Wars, City, Technic). Loose parts by category.',
    key: (i) => i.theme || (i.kind === 'part' ? (i.category || inferCategory(i.name)) : 'Other themes'),
  },
};

export function activeStrategy() {
  const s = getSetting('org_strategy', 'category');
  return STRATEGIES[s] ? s : 'category';
}

export function slotKey(item, strategy = activeStrategy()) {
  // Sets and minifigs are never mixed into part drawers; key them by theme unless a set/theme strategy is used.
  if (item.kind !== 'part' && !['set', 'theme'].includes(strategy)) {
    const what = item.kind === 'set' ? 'sets' : item.kind === 'minifig' ? 'minifigs' : 'other items';
    return item.theme ? `${item.theme} ${what}` : what[0].toUpperCase() + what.slice(1);
  }
  return STRATEGIES[strategy].key(item);
}

function kindFits(unit, item) {
  if (unit.accepts === 'any') return true;
  if (unit.accepts === 'parts') return item.kind === 'part' || item.kind === 'other';
  if (unit.accepts === 'sets') return item.kind === 'set';
  if (unit.accepts === 'minifigs') return item.kind === 'minifig';
  return true;
}

function ruleMatches(rule, item, key) {
  if (!rule || typeof rule !== 'object') return 0;
  const checks = {
    category: (v) => (item.category || inferCategory(item.name)).toLowerCase() === v.toLowerCase(),
    color: (v) => (item.color_name || '').toLowerCase() === v.toLowerCase(),
    color_family: (v) => colorFamily(item.color_name).toLowerCase() === v.toLowerCase(),
    item_no: (v) => item.item_no.toLowerCase() === v.toLowerCase(),
    theme: (v) => (item.theme || '').toLowerCase() === v.toLowerCase(),
    kind: (v) => item.kind === v,
    from_set: (v) => (item.from_set || '').toLowerCase() === v.toLowerCase(),
    condition: (v) => item.condition === v,
    name_contains: (v) => (item.name || '').toLowerCase().includes(v.toLowerCase()),
    slot_key: (v) => key.toLowerCase() === v.toLowerCase(),
  };
  let score = 0;
  for (const [field, val] of Object.entries(rule)) {
    if (val === '' || val == null) continue;
    const fn = checks[field];
    if (!fn || !fn(String(val))) return 0;
    score += 1;
  }
  return score;
}

function unitLoad(unitId, excludeItemId) {
  const r = db.get('SELECT COALESCE(SUM(qty),0) AS pcs, COUNT(*) AS lots FROM items WHERE storage_id = ? AND id IS NOT ?',
    unitId, excludeItemId ?? null);
  return r;
}

function hasRoom(unit, addQty, excludeItemId) {
  if (!unit.capacity) return true;
  return unitLoad(unit.id, excludeItemId).pcs + addQty <= unit.capacity;
}

export function unitPath(unitId) {
  const parts = [];
  let cur = unitId ? db.get('SELECT id, name, parent_id FROM storage_units WHERE id = ?', unitId) : null;
  let guard = 0;
  while (cur && guard++ < 20) {
    parts.unshift(cur.name);
    cur = cur.parent_id ? db.get('SELECT id, name, parent_id FROM storage_units WHERE id = ?', cur.parent_id) : null;
  }
  return parts.join(' › ');
}

// Leaf units are where items actually live (a cabinet holds drawers; items go in drawers).
function leafUnits() {
  return db.all(`SELECT * FROM storage_units u
    WHERE NOT EXISTS (SELECT 1 FROM storage_units c WHERE c.parent_id = u.id)
    ORDER BY COALESCE((SELECT p.sort_order FROM storage_units p WHERE p.id = u.parent_id), u.sort_order),
      COALESCE(u.parent_id, u.id), u.sort_order, u.id`).map(hydrate);
}

/**
 * Work out where an item should go.
 * @returns {{unit, path, key, reason, action: 'existing'|'merge'|'rule'|'claimed'|'claim_new'|'damaged'|'none', alternatives}}
 */
export function suggestLocation(item, { strategy = activeStrategy(), excludeItemId = null } = {}) {
  const key = slotKey(item, strategy);
  const qty = Number(item.qty) || 1;
  const units = leafUnits().filter((u) => kindFits(u, item));
  const out = (unit, action, reason) => ({
    unit, path: unit ? unitPath(unit.id) : null, key, action, reason, strategy,
    alternatives: units.filter((u) => u.id !== unit?.id && (u.slot_key === key || ruleMatches(u.rule, item, key)))
      .slice(0, 4).map((u) => ({ id: u.id, name: u.name, path: unitPath(u.id) })),
  });

  // 1. Damaged items go to the quarantine bin if the user wants that.
  if (item.damaged && getSetting('route_damaged', true)) {
    const bin = units.find((u) => u.is_damaged_bin && hasRoom(u, qty, excludeItemId));
    if (bin) return out(bin, 'damaged', 'Damaged pieces go to your repair bin so they stay out of builds.');
  }

  // 2. Same part + color already stored somewhere: keep the lot together.
  if (!item.damaged) {
    const twin = db.get(`SELECT i.storage_id FROM items i JOIN storage_units u ON u.id = i.storage_id
      WHERE i.kind = ? AND lower(i.item_no) = lower(?) AND COALESCE(i.color_id, -1) = COALESCE(?, -1)
        AND i.damaged = 0 AND u.is_damaged_bin = 0 AND i.id IS NOT ? LIMIT 1`,
    item.kind, item.item_no, item.color_id ?? null, excludeItemId);
    if (twin) {
      const unit = units.find((u) => u.id === twin.storage_id);
      if (unit && hasRoom(unit, qty, excludeItemId)) {
        return out(unit, 'merge', 'You already keep this piece in this color here.');
      }
    }
  }

  // 3. Pinned rules on units (most specific rule wins).
  const ruled = units
    .filter((u) => !u.is_damaged_bin)
    .map((u) => ({ u, score: ruleMatches(u.rule, item, key) }))
    .filter((x) => x.score > 0 && hasRoom(x.u, qty, excludeItemId))
    .sort((a, b) => b.score - a.score);
  if (ruled.length) return out(ruled[0].u, 'rule', `It matches the rule you pinned to this ${ruled[0].u.type}.`);

  // 4. A unit already claimed for this slot key with room left.
  const claimed = units.find((u) => !u.is_damaged_bin && u.slot_key === key && u.slot_strategy === strategy && hasRoom(u, qty, excludeItemId));
  if (claimed) return out(claimed, 'claimed', `This ${claimed.type} is labeled ${key}.`);

  // 5. Claim the first empty, unassigned unit.
  const full = units.some((u) => u.slot_key === key && u.slot_strategy === strategy);
  const empty = units.find((u) => !u.is_damaged_bin && !(u.rule && Object.keys(u.rule).length)
    && !(u.slot_key && u.slot_strategy === strategy) && unitLoad(u.id, excludeItemId).lots === 0 && hasRoom(u, qty, excludeItemId));
  if (empty) {
    return out(empty, 'claim_new', full
      ? `Your ${key} ${empty.type} is full, so this empty one takes the overflow.`
      : `Nothing is labeled ${key} yet, so this empty ${empty.type} gets that label.`);
  }

  return out(null, 'none', `There's no free space for ${key}. Add a drawer or bin in Storage, or raise a drawer's piece limit.`);
}

// Place an item: store it and claim the unit for the slot key if needed.
export function applyPlacement(itemId, suggestion) {
  if (!suggestion.unit) return;
  db.run("UPDATE items SET storage_id = ?, updated_at = datetime('now') WHERE id = ?", suggestion.unit.id, itemId);
  if (suggestion.action === 'claim_new') {
    db.run('UPDATE storage_units SET slot_key = ?, slot_strategy = ? WHERE id = ?', suggestion.key, suggestion.strategy, suggestion.unit.id);
  }
}

/**
 * Plan a full reorganization under a strategy without touching anything.
 * Simulates placement in a scratch copy so claims made by earlier items are respected.
 */
export function planReorganize(strategy) {
  const items = db.all('SELECT * FROM items ORDER BY kind, category, color_name, item_no').map(hydrate);
  const units = leafUnits();
  // Scratch state
  const claims = new Map(); // unitId -> key
  const load = new Map(); // unitId -> pcs
  // Minimize physical moves: give each key the unit that already holds the most of it.
  const holding = new Map(); // `${unitId}|${key}` -> pcs
  for (const item of items) {
    if (!item.storage_id || item.damaged) continue;
    const k = `${item.storage_id}|${slotKey(item, strategy)}`;
    holding.set(k, (holding.get(k) || 0) + (item.qty || 1));
  }
  const freeUnit = new Map(units.filter((u) => !u.is_damaged_bin && !(u.rule && Object.keys(u.rule).length)).map((u) => [u.id, u]));
  const claimedKeys = new Set();
  for (const [k, pcs] of [...holding.entries()].sort((a, b) => b[1] - a[1])) {
    const [uid, ...rest] = k.split('|');
    const key = rest.join('|');
    const u = freeUnit.get(Number(uid));
    if (!u || claims.has(u.id) || claimedKeys.has(key) || pcs <= 0) continue;
    claims.set(u.id, key); claimedKeys.add(key);
  }
  const moves = [];
  const unplaced = [];
  // Items are sorted so each slot key's pieces land together.
  for (const item of items) {
    const key = slotKey(item, strategy);
    const qty = item.qty || 1;
    const fits = units.filter((u) => kindFits(u, item));
    const room = (u) => !u.capacity || (load.get(u.id) || 0) + qty <= u.capacity;
    let target = null; let why = '';
    if (item.damaged && getSetting('route_damaged', true)) {
      target = fits.find((u) => u.is_damaged_bin && room(u)); why = 'damaged bin';
    }
    if (!target) {
      const ruled = fits.filter((u) => !u.is_damaged_bin).map((u) => ({ u, s: ruleMatches(u.rule, item, key) }))
        .filter((x) => x.s > 0 && room(x.u)).sort((a, b) => b.s - a.s);
      if (ruled.length) { target = ruled[0].u; why = 'pinned rule'; }
    }
    if (!target) { target = fits.find((u) => claims.get(u.id) === key && room(u)); if (target) why = key; }
    if (!target) {
      target = fits.find((u) => !u.is_damaged_bin && !claims.has(u.id) && !(u.rule && Object.keys(u.rule).length) && room(u));
      if (target) { claims.set(target.id, key); why = key; }
    }
    if (!target) { unplaced.push({ item_id: item.id, name: item.name, item_no: item.item_no, key }); continue; }
    load.set(target.id, (load.get(target.id) || 0) + qty);
    if (target.id !== item.storage_id) {
      moves.push({
        item_id: item.id, item_no: item.item_no, name: item.name, color_name: item.color_name, qty,
        from_id: item.storage_id, from: item.storage_id ? unitPath(item.storage_id) : 'Unsorted',
        to_id: target.id, to: unitPath(target.id), key: why,
      });
    }
  }
  return {
    strategy,
    moves,
    unplaced,
    labels: [...claims.entries()].map(([id, key]) => ({ unit_id: id, path: unitPath(id), key })),
    units_needed: unplaced.length ? new Set(unplaced.map((u) => u.key)).size : 0,
  };
}

export function applyReorganize(plan) {
  db.transaction(() => {
    db.run("UPDATE storage_units SET slot_key = NULL, slot_strategy = NULL WHERE rule IS NULL OR rule = 'null' OR rule = '{}'");
    for (const l of plan.labels) {
      db.run('UPDATE storage_units SET slot_key = ?, slot_strategy = ? WHERE id = ?', l.key, plan.strategy, l.unit_id);
    }
    for (const m of plan.moves) {
      db.run("UPDATE items SET storage_id = ?, updated_at = datetime('now') WHERE id = ?", m.to_id, m.item_id);
    }
  });
}
