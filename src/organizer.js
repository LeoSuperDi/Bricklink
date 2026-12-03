// The organization engine: decides where every item physically goes.
//
// A *strategy* turns an item into a "slot key" (e.g. "Plates", "Red", "Plates · Red").
// Storage units get claimed by slot keys as you add things, so the same kinds of
// pieces keep landing in the same drawer. Pinned rules on a unit always win.
import { db, hydrate, getSetting } from './db.js';
import { colorFamily, broadGroup, sizeClass, inferCategory, partCategory, minifigPartType } from './catalog.js';

export const STRATEGIES = {
  category: {
    label: 'By part category',
    description: 'One drawer per kind of part (plates, tiles, slopes, Technic pins). Colors mixed. The classic BrickLink-seller layout.',
    best_for: 'You have a mixed collection and build from instructions or your own designs.',
    pros: "Easy to learn: you think 'I need a plate' and know which drawer. Matches how BrickLink and instructions name parts.",
    cons: 'Finding one color means digging through a drawer of mixed colors.',
    storage: 'One drawer per category, about 15 to 40 drawers for most collections.',
    key: (i) => partCategory(i),
  },
  color: {
    label: 'By color',
    description: 'One bin per color, all shapes mixed. Great for MOC builders who think in color first.',
    best_for: 'You build your own creations and pick by color first, or have a small collection.',
    pros: 'Looks great and is fast to sort. Very few drawers needed.',
    cons: 'Small parts get lost under big ones in the same bin. Finding one exact part is slow.',
    storage: 'One big bin per color you own, usually 10 to 25.',
    key: (i) => i.color_name || 'Unknown color',
  },
  category_color: {
    label: 'Category, then color',
    description: 'Most precise: each drawer holds one category in one color (red plates). Needs lots of small drawers.',
    best_for: 'Large collections and serious builders who want to grab a part in seconds.',
    pros: 'The fastest lookup of any style. Every drawer is small and specific.',
    cons: 'Needs a lot of drawers, and sorting takes longer.',
    storage: 'Many small drawers, often 100 or more.',
    key: (i) => `${i.color_name || 'Mixed color'} ${(partCategory(i)).toLowerCase()}`,
  },
  color_family: {
    label: 'Rainbow (color families)',
    description: 'Groups similar colors together (blues, reds and pinks, grays, transparent). Fewer, bigger bins.',
    best_for: 'Small collections, kids, and anyone who wants color sorting with fewer bins.',
    pros: 'Only about 8 bins. Quick to sort.',
    cons: 'Similar shades end up mixed, like dark gray and light gray.',
    storage: 'About 8 large bins.',
    key: (i) => colorFamily(i.color_name),
  },
  part: {
    label: 'By exact part',
    description: 'Each part number gets its own compartment, all colors together. Easiest lookup for "where is my 3023?".',
    best_for: 'Big collections with many copies of the same parts, like a BrickLink store.',
    pros: "Answers 'where is my 3023?' instantly. Colors of one part stay together.",
    cons: 'Needs one compartment per part number, which adds up fast.',
    storage: 'One small drawer per part number you own.',
    key: (i) => `${i.item_no}${i.name ? ' ' + i.name : ''}`,
  },
  bulk: {
    label: 'Bulk sort (beginner)',
    description: 'About ten broad groups (bricks, plates, tiles, slopes, Technic, minifig parts). Fastest first pass on a big pile.',
    best_for: 'A first pass on a big unsorted pile, before sorting more finely.',
    pros: 'Very fast. Only about 10 groups to remember.',
    cons: 'Each group is big, so finding one piece still takes searching.',
    storage: 'About 10 large tubs.',
    key: (i) => broadGroup(partCategory(i)),
  },
  size: {
    label: 'By size',
    description: 'Tiny, small, medium, large and odd shapes. Good for kids or quick play bins.',
    best_for: 'Kids and play bins, where grabbing a similar-sized piece is enough.',
    pros: 'Simple for anyone. Tiny pieces stay out of the big bins.',
    cons: "Doesn't help find a specific part.",
    storage: '4 or 5 bins.',
    key: (i) => sizeClass(i.name),
  },
  set: {
    label: 'Keep sets together',
    description: 'Parts stay with the set they came from (one bag/box per set). Loose parts fall back to category.',
    best_for: 'Rebuilding sets later, or keeping retired sets complete for value.',
    pros: 'A set is always ready to rebuild. Missing pieces are easy to spot.',
    cons: "Duplicate parts are spread across many sets' bags.",
    storage: 'One bag or box per set.',
    key: (i) => (i.from_set ? `Set ${i.from_set}` : `Loose ${(partCategory(i)).toLowerCase()}`),
  },
  theme: {
    label: 'By theme',
    description: 'Sets and minifigs grouped by theme (Star Wars, City, Technic). Loose parts by category.',
    best_for: 'Collectors of whole sets and minifigs.',
    pros: 'Shelves and cases read like a collection display.',
    cons: 'Not much help for loose parts, which fall back to category.',
    storage: 'Shelves or cases per theme, plus parts drawers.',
    key: (i) => i.theme || (i.kind === 'part' ? (partCategory(i)) : 'Other themes'),
  },
  minifig_parts: {
    label: 'Minifig parts by type',
    description: 'Heads, torsos, legs, hair and headgear, weapons and tools, accessories, capes and armor each get their own drawers. Other parts by category.',
    best_for: 'Collections that are mostly minifigs and loose minifig parts, for building custom figures.',
    pros: 'Mixing and matching figures is quick: every head is in one place, every torso in another. Works well with small drawers.',
    cons: 'Torsos and heads add up fast, so those drawers fill first and spill into the next empty one.',
    storage: 'About 7 drawers for minifig parts, more for heads and torsos as you grow.',
    key: (i) => minifigPartType(i) || partCategory(i),
  },
  figures: {
    label: 'Complete minifigs, one slot each',
    description: 'Every complete minifig gets its own slot in a display frame, case or tackle box. Loose minifig parts are sorted by type.',
    best_for: 'Minifig collectors who keep figures assembled, display them, or track their value.',
    pros: 'Each figure is easy to find and stays complete. Duplicates of the same figure share a slot.',
    cons: 'Needs one slot per different figure, so a big collection needs big frames or many cases.',
    storage: 'A display frame or case with one compartment per figure, plus a few drawers for loose parts.',
    key: (i) => (i.kind === 'minifig' ? `${i.item_no}${i.name ? ' ' + i.name : ''}` : minifigPartType(i) || partCategory(i)),
  },
};

export function activeStrategy() {
  const s = getSetting('org_strategy', 'category');
  return STRATEGIES[s] ? s : 'category';
}

export function slotKey(item, strategy = activeStrategy()) {
  // Sets and minifigs are never mixed into part drawers; key them by theme unless a set/theme strategy is used.
  if (item.kind !== 'part' && !['set', 'theme'].includes(strategy) && !(strategy === 'figures' && item.kind === 'minifig')) {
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
    category: (v) => (partCategory(item)).toLowerCase() === v.toLowerCase(),
    color: (v) => (item.color_name || '').toLowerCase() === v.toLowerCase(),
    color_family: (v) => colorFamily(item.color_name).toLowerCase() === v.toLowerCase(),
    item_no: (v) => item.item_no.toLowerCase() === v.toLowerCase(),
    theme: (v) => (item.theme || '').toLowerCase() === v.toLowerCase(),
    kind: (v) => item.kind === v,
    from_set: (v) => (item.from_set || '').toLowerCase() === v.toLowerCase(),
    condition: (v) => item.condition === v,
    name_contains: (v) => (item.name || '').toLowerCase().includes(v.toLowerCase()),
    slot_key: (v) => key.toLowerCase() === v.toLowerCase(),
    size: (v) => sizeClass(item.name).toLowerCase().startsWith(v.toLowerCase()),
    minifig: (v) => (minifigPartType(item) || '').toLowerCase() === v.toLowerCase(),
    group: (v) => broadGroup(partCategory(item)).toLowerCase() === v.toLowerCase(),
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
const unitMap = () => new Map(db.all('SELECT * FROM storage_units').map(hydrate).map((u) => [u.id, u]));
const hasRule = (u) => !!(u.rule && Object.keys(u.rule).some((k) => u.rule[k] !== '' && u.rule[k] != null));

function ancestors(u, byId) {
  const out = [];
  let p = u.parent_id ? byId.get(u.parent_id) : null;
  let guard = 0;
  while (p && guard++ < 20) { out.push(p); p = p.parent_id ? byId.get(p.parent_id) : null; }
  return out;
}

// A cabinet (or any unit) can have its own sorting style; drawers inherit it. Otherwise the global style applies.
export function unitStrategy(u, byId, fallback = activeStrategy()) {
  for (const a of [u, ...ancestors(u, byId)]) if (a.strategy && STRATEGIES[a.strategy]) return a.strategy;
  return fallback;
}

// A rule on a cabinet says what belongs in that cabinet. -1: not allowed here; higher: more specific match.
function zoneScore(u, byId, item) {
  let score = 0;
  for (const a of ancestors(u, byId)) {
    if (!hasRule(a)) continue;
    const m = ruleMatches(a.rule, item, '');
    if (!m) return -1;
    score += m;
  }
  return score;
}

// Units this item may go in, most specific cabinet first, each with the key it would use there.
function placementUnits(item, fallback, leaves = leafUnits(), byId = unitMap()) {
  return leaves.filter((u) => kindFits(u, item))
    .map((u) => {
      const strategy = unitStrategy(u, byId, fallback);
      return { ...u, _zone: zoneScore(u, byId, item), _strategy: strategy, _key: slotKey(item, strategy) };
    })
    .filter((u) => u._zone >= 0)
    .sort((a, b) => b._zone - a._zone);
}
const tiers = (units) => [...new Set(units.map((u) => u._zone))].map((z) => units.filter((u) => u._zone === z));

/**
 * Work out where an item should go.
 * @returns {{unit, path, key, reason, action: 'existing'|'merge'|'rule'|'claimed'|'claim_new'|'damaged'|'none', alternatives}}
 */
export function suggestLocation(item, { strategy = activeStrategy(), excludeItemId = null } = {}) {
  const qty = Number(item.qty) || 1;
  const units = placementUnits(item, strategy);
  const out = (unit, action, reason) => ({
    unit, path: unit ? unitPath(unit.id) : null, key: unit ? unit._key : slotKey(item, strategy), action, reason,
    strategy: unit ? unit._strategy : strategy,
    alternatives: units.filter((u) => u.id !== unit?.id && (u.slot_key === u._key || ruleMatches(u.rule, item, u._key)))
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

  // 3. Pinned rules on drawers (most specific rule wins).
  const ruled = units
    .filter((u) => !u.is_damaged_bin)
    .map((u) => ({ u, score: ruleMatches(u.rule, item, u._key) + u._zone }))
    .filter((x) => ruleMatches(x.u.rule, item, x.u._key) > 0 && hasRoom(x.u, qty, excludeItemId))
    .sort((a, b) => b.score - a.score);
  if (ruled.length) return out(ruled[0].u, 'rule', `It matches the rule you pinned to this ${ruled[0].u.type}.`);

  // 4 and 5, cabinet by cabinet (most specific first): a drawer already labeled for it, else an empty one.
  const byId = unitMap();
  for (const tier of tiers(units.filter((u) => !u.is_damaged_bin))) {
    const claimed = tier.find((u) => u.slot_key === u._key && u.slot_strategy === u._strategy && hasRoom(u, qty, excludeItemId));
    if (claimed) return out(claimed, 'claimed', `This ${claimed.type} is labeled ${claimed._key}.`);
    const full = tier.some((u) => u.slot_key === u._key && u.slot_strategy === u._strategy);
    const empty = tier.find((u) => !hasRule(u) && !(u.slot_key && u.slot_strategy === u._strategy)
      && unitLoad(u.id, excludeItemId).lots === 0 && hasRoom(u, qty, excludeItemId));
    if (empty) {
      const zone = empty._zone > 0 ? ancestors(empty, byId).find(hasRule) : null;
      const lead = zone ? `${zone.name} is where these go, and nothing there` : 'Nothing';
      return out(empty, 'claim_new', full
        ? `Your ${empty._key} ${empty.type} is full, so this empty one takes the overflow.`
        : `${lead} is labeled ${empty._key} yet, so this empty ${empty.type} gets that label.`);
    }
  }

  return out(null, 'none', `There's no free space for ${slotKey(item, strategy)}. Add a drawer or bin in Storage, or raise a drawer's piece limit.`);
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
 * Plan a full reorganization without touching anything. `strategy` is the default style;
 * cabinets with their own style keep it. Each group stays where most of it already is.
 */
export function planReorganize(strategy) {
  const items = db.all('SELECT * FROM items ORDER BY kind, category, color_name, item_no').map(hydrate);
  const leaves = leafUnits();
  const byId = unitMap();
  const claims = new Map(); // unitId -> key
  const load = new Map(); // unitId -> pcs
  const leafById = new Map(leaves.map((u) => [u.id, u]));
  const holding = new Map(); // `${unitId}|${key}` -> pcs
  for (const item of items) {
    const u = leafById.get(item.storage_id);
    if (!u || item.damaged || u.is_damaged_bin || hasRule(u) || !kindFits(u, item) || zoneScore(u, byId, item) < 0) continue;
    const k = `${u.id}|${slotKey(item, unitStrategy(u, byId, strategy))}`;
    holding.set(k, (holding.get(k) || 0) + (item.qty || 1));
  }
  const claimedKeys = new Set(); // `${zoneRootId}|${key}`: one first-choice drawer per key per cabinet
  const rootOf = (u) => (ancestors(u, byId).at(-1) || u).id;
  for (const [k, pcs] of [...holding.entries()].sort((a, b) => b[1] - a[1])) {
    const [uid, ...rest] = k.split('|');
    const key = rest.join('|');
    const u = leafById.get(Number(uid));
    const ck = `${rootOf(u)}|${key}`;
    if (claims.has(u.id) || claimedKeys.has(ck) || pcs <= 0) continue;
    claims.set(u.id, key); claimedKeys.add(ck);
  }
  const moves = [];
  const unplaced = [];
  for (const item of items) {
    const qty = item.qty || 1;
    const fits = placementUnits(item, strategy, leaves, byId);
    const room = (u) => !u.capacity || (load.get(u.id) || 0) + qty <= u.capacity;
    let target = null; let why = '';
    if (item.damaged && getSetting('route_damaged', true)) {
      target = fits.find((u) => u.is_damaged_bin && room(u)); why = 'Damaged';
    }
    if (!target) {
      const ruled = fits.filter((u) => !u.is_damaged_bin && ruleMatches(u.rule, item, u._key) > 0 && room(u))
        .sort((a, b) => ruleMatches(b.rule, item, b._key) - ruleMatches(a.rule, item, a._key));
      if (ruled.length) { target = ruled[0]; why = 'Pinned'; }
    }
    if (!target) {
      for (const tier of tiers(fits.filter((u) => !u.is_damaged_bin && !hasRule(u)))) {
        target = tier.find((u) => claims.get(u.id) === u._key && room(u))
          || tier.find((u) => !claims.has(u.id) && room(u));
        if (target) { claims.set(target.id, target._key); why = target._key; break; }
      }
    }
    if (!target) { unplaced.push({ item_id: item.id, name: item.name, item_no: item.item_no, key: slotKey(item, strategy) }); continue; }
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
    labels: [...claims.entries()].map(([id, key]) => ({ unit_id: id, path: unitPath(id), key, strategy: unitStrategy(leafById.get(id), byId, strategy) })),
    units_needed: unplaced.length ? new Set(unplaced.map((u) => u.key)).size : 0,
  };
}

export function applyReorganize(plan) {
  db.transaction(() => {
    db.run("UPDATE storage_units SET slot_key = NULL, slot_strategy = NULL WHERE rule IS NULL OR rule = 'null' OR rule = '{}'");
    for (const l of plan.labels) {
      db.run('UPDATE storage_units SET slot_key = ?, slot_strategy = ? WHERE id = ?', l.key, l.strategy || plan.strategy, l.unit_id);
    }
    for (const m of plan.moves) {
      db.run("UPDATE items SET storage_id = ?, updated_at = datetime('now') WHERE id = ?", m.to_id, m.item_id);
    }
  });
}

// ---------------------------------------------------------------- advice
// How specific each style's drawers are (1 = a big mixed tub, 5 = one exact thing per drawer).
const PRECISION = { minifig_parts: 4, figures: 5, bulk: 1, size: 1, color_family: 2, theme: 2, color: 3, set: 3, category: 4, category_color: 5, part: 5 };

/** Score every style against the actual collection and storage, with reasons in plain sentences. */
export function adviseStrategies() {
  const items = db.all('SELECT * FROM items').map(hydrate);
  const parts = items.filter((i) => i.kind === 'part' || i.kind === 'other');
  const pieces = parts.reduce((a, i) => a + (i.qty || 1), 0);
  const drawers = leafUnits().filter((u) => !u.is_damaged_bin && u.accepts !== 'sets' && u.accepts !== 'minifigs').length;
  const share = (fn) => (parts.length ? parts.filter(fn).reduce((a, i) => a + (i.qty || 1), 0) / Math.max(pieces, 1) : 0);
  const setShare = share((i) => i.from_set);
  const tinyShare = share((i) => sizeClass(i.name).startsWith('Tiny'));
  const technicShare = share((i) => broadGroup(partCategory(i)) === 'Technic');
  const displayItems = items.filter((i) => i.kind === 'set' || i.kind === 'minifig').length;
  const figPartShare = share((i) => minifigPartType(i));
  const figs = items.filter((i) => i.kind === 'minifig');
  const figCount = new Set(figs.map((i) => i.item_no.toLowerCase())).size;
  const figQty = figs.reduce((a, i) => a + (i.qty || 1), 0);
  const figShare = figQty / Math.max(1, figQty + pieces + items.filter((i) => i.kind === 'set').length);
  const figSlots = leafUnits().filter((u) => !u.is_damaged_bin && (u.accepts === 'minifigs' || u.accepts === 'any')).length;
  const figHeavy = figPartShare > 0.4 || (figCount >= 5 && figShare > 0.3);
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const stats = {
    pieces, lots: parts.length, drawers, sets: items.filter((i) => i.kind === 'set').length, minifigs: items.filter((i) => i.kind === 'minifig').length,
    part_numbers: new Set(parts.map((i) => i.item_no.toLowerCase())).size, colors: new Set(parts.map((i) => i.color_name || '?')).size,
  };

  // The more pieces you own, the more a specific style pays off.
  const target = pieces === 0 ? (drawers < 12 ? 2 : drawers < 40 ? 4 : 5) : pieces < 300 ? 2 : pieces < 1500 ? 3 : pieces < 6000 ? 4 : 5;
  const ranked = Object.entries(STRATEGIES).map(([id, st]) => {
    const groups = new Set(parts.map((i) => st.key(i))).size;
    const reasons = [];
    let score = 45 - 11 * Math.abs(PRECISION[id] - target);
    if (pieces && drawers) {
      if (groups <= drawers) {
        score += 30;
        reasons.push(`It makes ${groups} groups from your pieces, and you have ${drawers} drawers for parts, so everything fits.`);
      } else {
        score += Math.max(-25, 30 - 45 * (groups / drawers - 1));
        reasons.push(`It makes ${groups} groups but you have ${drawers} drawers for parts, so you'd need ${groups - drawers} more.`);
      }
    } else if (pieces && !drawers) {
      reasons.push(`It makes ${groups} groups from your pieces. Add your storage to see if they fit.`);
    }
    if (PRECISION[id] < target - 1) reasons.push('For a collection this size, its bins get big and slow to search.');
    if (PRECISION[id] > target + 1) reasons.push(pieces ? 'It is more detailed than a collection this size needs yet.' : 'It needs a lot of small drawers.');
    if (Math.abs(PRECISION[id] - target) <= 0.5) reasons.push(pieces ? 'It matches the size of your collection well.' : 'It suits the amount of storage you have.');
    if (id === 'set') {
      if (setShare > 0.5) { score += 25; reasons.push(`${Math.round(setShare * 100)}% of your parts are marked as coming from a set, so keeping sets together makes sense.`); } else score -= 15;
    }
    if (id === 'theme') {
      if (displayItems > parts.length) { score += 15; reasons.push('Most of what you own is whole sets and minifigs.'); } else score -= 20;
    }
    if (id === 'minifig_parts') {
      if (figPartShare > 0.4) { score += 30; reasons.push(`${Math.round(figPartShare * 100)}% of your loose pieces are minifig parts, and this gives heads, torsos, legs and hair their own drawers.`); } else score -= 15;
    }
    if (id === 'figures') {
      if (figCount >= 5 && (figShare > 0.3 || figCount > stats.sets)) {
        score += 26;
        reasons.push(`You have ${plural(figCount, 'different complete minifig')}, and this gives each one its own slot.`);
        if (figSlots < figCount) reasons.push(`You have ${plural(figSlots, 'slot')} for minifigs, so you'd need ${figCount - figSlots} more. Add a display frame or case in Storage.`);
        else reasons.push(`Your ${plural(figSlots, 'minifig slot')} hold them all.`);
      } else score -= 20;
    }
    if (figHeavy && ['color', 'color_family', 'size', 'bulk'].includes(id)) { score -= 12; reasons.push('Minifig parts get mixed together here, so finding a particular head or torso takes digging.'); }
    if (id === 'part' && stats.part_numbers && stats.lots / stats.part_numbers > 2.5) { score += 8; reasons.push('You own many colors of the same parts, which this style keeps together.'); }
    if (id === 'color' && stats.colors && stats.colors <= 12 && pieces > 0) { score += 6; reasons.push(`You only have ${stats.colors} colors, so color bins stay few.`); }
    return { id, label: st.label, score: Math.round(Math.max(0, Math.min(100, score))), groups, fits: !drawers || groups <= drawers, reasons };
  }).sort((a, b) => b.score - a.score);

  const tips = [];
  if (figHeavy) tips.push('Most of your collection is minifigs. A good setup: complete figures in a display frame or case sorted as complete minifigs, one slot each, and loose parts in a drawer cabinet sorted by minifig part type. Set this up below under Different styles for different cabinets. If you haven\'t added storage yet, the Storage page has a sample setup for minifigs.');
  if (tinyShare > 0.3 && drawers) tips.push(`${Math.round(tinyShare * 100)}% of your pieces are tiny (1 or 2 studs). Give them their own small-parts case: in Sorting style, set that case to take Size: Tiny and sort it by exact part.`);
  if (technicShare > 0.15) tips.push(`${Math.round(technicShare * 100)}% of your pieces are Technic. A separate cabinet for Technic, sorted by exact part, keeps pins and axles easy to find.`);
  if (items.some((i) => i.damaged) && !db.get('SELECT 1 FROM storage_units WHERE is_damaged_bin = 1')) tips.push('You have damaged pieces but no repair bin. Add a bin and mark it as the repair bin so damaged pieces stay out of builds.');
  if (displayItems && !db.get("SELECT 1 FROM storage_units WHERE accepts IN ('sets','minifigs','any')")) tips.push('Add a shelf for sets or a case for minifigs, so they are not filed with loose parts.');

  const best = ranked[0];
  const summary = pieces
    ? `For your ${pieces} loose pieces and ${drawers} drawers, ${best.label.toLowerCase()} works best.`
    : drawers ? `You haven't added pieces yet. For ${drawers} drawers, ${best.label.toLowerCase()} is a good start; this updates as you add pieces.`
      : 'Add your storage and some pieces, and this will recommend a style for your collection.';
  return { stats, summary, recommended: best.id, ranked, tips };
}
