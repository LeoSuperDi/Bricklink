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

// ---------------------------------------------------------------- mixed bins
// "Throw it in and sort later": everything goes into a mixed bin, and once one kind of piece
// piles up there, it gets taken out into its own drawer. New pieces of that kind then go straight there.
export const MIXED = 'Mixed';
export const PILE_BY = {
  category: 'Kind of part (plates, heads, torsos...)',
  part: 'Exact part number',
  minifig: 'Minifig part type, other parts by category',
};
export function pileSettings() {
  const by = getSetting('pile_by', 'category');
  return { by: PILE_BY[by] ? by : 'category', threshold: Math.max(2, Number(getSetting('pile_threshold', 20)) || 20) };
}
function pileKey(i) {
  const { by } = pileSettings();
  if (by === 'part') return `${i.item_no}${i.name ? ' ' + i.name : ''}`;
  if (by === 'minifig') return minifigPartType(i) || partCategory(i);
  return partCategory(i);
}
STRATEGIES.pile = {
  label: 'Mixed bins, sort as they pile up',
  description: 'Throw everything into a mixed bin. When one kind of piece piles up, BrickVault tells you to take it out into its own drawer, and new ones go straight there.',
  best_for: 'Growing collections, and anyone who would rather sort a little at a time than all at once.',
  pros: 'Adding pieces is as fast as it gets. Drawers only get used for things you have plenty of, so none sit half empty.',
  cons: 'Rare pieces stay in the mixed bin, so finding one of those means digging.',
  storage: 'One or two big mixed bins, plus empty drawers to take groups out into.',
  key: (i) => pileKey(i),
};

// ---------------------------------------------------------------- designed by Claude
// Claude looks at what you own and how many of each, and designs groups for your drawers.
// The plan is a list of groups, checked in order; each matches pieces by the same fields as cabinet rules
// and can split further (by color, exact part...) when it holds more than one drawer's worth.
export const SPLITS = {
  none: () => '',
  color: (i) => i.color_name || 'Unknown color',
  color_family: (i) => colorFamily(i.color_name),
  category: (i) => partCategory(i),
  part: (i) => `${i.item_no}${i.name ? ' ' + i.name : ''}`,
  size: (i) => sizeClass(i.name),
  minifig: (i) => minifigPartType(i) || partCategory(i),
};
export const customPlan = () => getSetting('custom_plan', null);
const emptyMatch = (m) => !m || !Object.values(m).some((v) => v !== '' && v != null);
export function customKey(i, plan = customPlan()) {
  for (const g of Array.isArray(plan?.groups) ? plan.groups : []) {
    if (!g || typeof g !== 'object') continue;
    if (!emptyMatch(g.match) && !ruleMatches(g.match, i, '')) continue;
    const name = g.name || 'Other pieces';
    const sub = (SPLITS[g.split] || SPLITS.none)(i);
    return sub ? `${name}, ${sub}` : name;
  }
  return partCategory(i);
}
STRATEGIES.custom = {
  get label() { return customPlan() ? 'Designed by Claude' : 'Designed by Claude (not made yet)'; },
  get description() { return customPlan()?.summary || 'Claude looks at what you own, how many of each, and your drawers, and designs a sorting plan just for you.'; },
  best_for: 'Anyone who wants a plan that fits their own collection and storage rather than a standard one.',
  pros: 'Groups are sized to how many pieces you have: big groups get split across drawers, small ones share.',
  cons: 'Needs a Claude key. Redesign it when your collection changes a lot.',
  get storage() { return customPlan()?.storage || 'Uses the drawers you have.'; },
  key: (i) => customKey(i),
};

/** What you own and where it can go, for Claude to design a plan from. */
export function inventoryProfile() {
  const items = db.all('SELECT * FROM items').map(hydrate);
  const parts = items.filter((i) => i.kind === 'part' || i.kind === 'other');
  const tally = (list, fn, top = 60) => {
    const m = new Map();
    for (const i of list) { const k = fn(i) || 'Unknown'; const e = m.get(k) || { pieces: 0, lots: 0 }; e.pieces += i.qty || 1; e.lots += 1; m.set(k, e); }
    return [...m.entries()].sort((a, b) => b[1].pieces - a[1].pieces).slice(0, top).map(([name, e]) => ({ name, ...e }));
  };
  const leaves = leafUnits();
  const byId = unitMap();
  const rootId = (u) => (ancestors(u, byId).at(-1) || u).id;
  const caps = leaves.filter((u) => u.capacity).map((u) => u.capacity).sort((a, b) => a - b);
  return {
    loose_pieces: parts.reduce((n, i) => n + (i.qty || 1), 0), lots: parts.length,
    different_parts: new Set(parts.map((i) => i.item_no.toLowerCase())).size,
    complete_minifigs: items.filter((i) => i.kind === 'minifig').reduce((n, i) => n + (i.qty || 1), 0),
    sets: items.filter((i) => i.kind === 'set').reduce((n, i) => n + (i.qty || 1), 0),
    by_category: tally(parts, partCategory), by_group: tally(parts, (i) => broadGroup(partCategory(i))),
    by_color_family: tally(parts, (i) => colorFamily(i.color_name)), by_color: tally(parts, (i) => i.color_name, 25),
    by_size: tally(parts, (i) => sizeClass(i.name)), by_minifig_part: tally(parts.filter((i) => minifigPartType(i)), minifigPartType),
    by_condition: tally(items, (i) => conditionLabel(i.condition)), damaged_lots: items.filter((i) => i.damaged).length,
    storage: {
      drawers_for_parts: leaves.filter((u) => !u.is_damaged_bin && u.accepts !== 'sets' && u.accepts !== 'minifigs').length,
      typical_drawer_capacity: caps.length ? caps[Math.floor(caps.length / 2)] : null,
      cabinets: db.all('SELECT id, name, type FROM storage_units WHERE parent_id IS NULL').map((u) => ({ name: u.name, type: u.type, slots: leaves.filter((l) => rootId(l) === u.id).length })),
    },
  };
}

export function activeStrategy() {
  const s = getSetting('org_strategy', 'category');
  return STRATEGIES[s] ? s : 'category';
}

// Conditions. Plain "used" is the everyday case; any other condition can get drawers of its own.
export const CONDITIONS = { new: 'New', like_new: 'Like new', good: 'Good', fair: 'Fair', poor: 'Poor', used: 'Used' };
export const groupByCondition = () => getSetting('group_condition', true) !== false;
export function conditionLabel(c) { return CONDITIONS[c] || 'Used'; }
function conditionSuffix(item) {
  const c = item.condition || 'used';
  if (c === 'used' || !CONDITIONS[c] || item.kind === 'set' || !groupByCondition()) return '';
  return c === 'new' ? ', new' : `, ${CONDITIONS[c].toLowerCase()} condition`;
}

export function slotKey(item, strategy = activeStrategy()) {
  return baseSlotKey(item, strategy) + conditionSuffix(item);
}
function baseSlotKey(item, strategy) {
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
    item_no: (v) => String(item.item_no || '').toLowerCase() === v.toLowerCase(),
    theme: (v) => (item.theme || '').toLowerCase() === v.toLowerCase(),
    kind: (v) => item.kind === v,
    from_set: (v) => (item.from_set || '').toLowerCase() === v.toLowerCase(),
    condition: (v) => [item.condition || 'used', conditionLabel(item.condition)].some((x) => x.toLowerCase() === v.toLowerCase()),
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
// A unit marked as the damaged area can be a single repair bin or a whole cabinet; everything inside a damaged
// cabinet is part of the damaged area too. Leaves get `is_damaged_bin` set if they are anywhere in it, and
// `damaged_cabinet` if the area is a cabinet whose drawers are sorted like any other.
function leafUnits() {
  const byId = unitMap();
  return db.all(`SELECT * FROM storage_units u
    WHERE NOT EXISTS (SELECT 1 FROM storage_units c WHERE c.parent_id = u.id)
    ORDER BY COALESCE((SELECT p.sort_order FROM storage_units p WHERE p.id = u.parent_id), u.sort_order),
      COALESCE(u.parent_id, u.id), u.sort_order, u.id`).map(hydrate).map((u) => {
    const area = ancestors(u, byId).find((a) => a.is_damaged_bin);
    return area ? { ...u, is_damaged_bin: true, damaged_cabinet: area.id } : u;
  });
}
const unitMap = () => new Map(db.all('SELECT * FROM storage_units').map(hydrate).map((u) => [u.id, u]));
export function damagedAreaExists() { return !!db.get('SELECT 1 FROM storage_units WHERE is_damaged_bin = 1'); }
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
  const keys = new Map(); // one slot key per style, not per drawer
  const keyFor = (strategy) => { if (!keys.has(strategy)) keys.set(strategy, slotKey(item, strategy)); return keys.get(strategy); };
  return leaves.filter((u) => kindFits(u, item))
    .map((u) => {
      const strategy = unitStrategy(u, byId, fallback);
      return { ...u, _zone: zoneScore(u, byId, item), _strategy: strategy, _key: keyFor(strategy) };
    })
    .filter((u) => u._zone >= 0)
    .sort((a, b) => b._zone - a._zone);
}
const tiers = (units) => [...new Set(units.map((u) => u._zone))].map((z) => units.filter((u) => u._zone === z));

/**
 * Work out where an item should go.
 * @returns {{unit, path, key, reason, action: 'existing'|'merge'|'rule'|'claimed'|'claim_new'|'mixed'|'damaged'|'none', alternatives}}
 */
export function suggestLocation(item, { strategy = activeStrategy(), excludeItemId = null } = {}) {
  if (!item.kind) item = { ...item, kind: 'part' }; // the items table's default
  const qty = Number(item.qty) || 1;
  const all = placementUnits(item, strategy);
  // Damaged pieces only ever go to the damaged area, and nothing else goes there.
  const toDamaged = !!item.damaged && getSetting('route_damaged', true);
  const units = all.filter((u) => !!u.is_damaged_bin === toDamaged);
  const lead = toDamaged ? 'Damaged pieces have their own area. ' : '';
  const out = (unit, action, reason, key) => ({
    unit, path: unit ? unitPath(unit.id) : null, key: key || (unit ? unit._key : slotKey(item, strategy)), action, reason: reason && lead + reason,
    strategy: unit ? unit._strategy : strategy, damaged_area: toDamaged,
    alternatives: units.filter((u) => u.id !== unit?.id && (u.slot_key === u._key || ruleMatches(u.rule, item, u._key)))
      .slice(0, 4).map((u) => ({ id: u.id, name: u.name, path: unitPath(u.id) })),
  });

  if (toDamaged) {
    if (!units.length) {
      return { ...out(null, 'none', ''), reason: "Damaged pieces are kept apart from the rest, and you don't have a damaged area yet. In Storage, add a repair bin or mark a cabinet as the damaged area." };
    }
    // A single repair bin (not a cabinet of drawers): everything damaged goes in it.
    const bin = units.find((u) => !u.damaged_cabinet && hasRoom(u, qty, excludeItemId));
    if (bin && !units.some((u) => u.damaged_cabinet)) return { ...out(bin, 'damaged', 'They stay out of builds until you fix or replace them.'), key: null };
  }

  // 2. Same part + color already stored in this area: keep the lot together.
  const twins = db.all(`SELECT DISTINCT i.storage_id FROM items i
    WHERE i.kind = ? AND lower(i.item_no) = lower(?) AND COALESCE(i.color_id, -1) = COALESCE(?, -1)
      AND i.damaged = ? AND i.storage_id IS NOT NULL AND i.id IS NOT ?
      AND (? = 0 OR COALESCE(i.condition, 'used') = ?)`,
  item.kind, item.item_no, item.color_id ?? null, item.damaged ? 1 : 0, excludeItemId, groupByCondition() ? 1 : 0, item.condition || 'used');
  for (const t of twins) {
    const unit = units.find((u) => u.id === t.storage_id);
    if (unit && hasRoom(unit, qty, excludeItemId)) {
      if (unit._strategy === 'pile' && unit.slot_key === MIXED && unit.slot_strategy === 'pile') return out(unit, 'mixed', pileReason(item, unit, qty, excludeItemId), MIXED);
      return out(unit, 'merge', groupByCondition() && (item.condition || 'used') !== 'used'
        ? `You already keep this piece in this color and condition here.` : 'You already keep this piece in this color here.');
    }
  }

  // 3. Pinned rules on drawers (most specific rule wins).
  const ruled = units
    .map((u) => ({ u, score: ruleMatches(u.rule, item, u._key) + u._zone }))
    .filter((x) => ruleMatches(x.u.rule, item, x.u._key) > 0 && hasRoom(x.u, qty, excludeItemId))
    .sort((a, b) => b.score - a.score);
  if (ruled.length) return out(ruled[0].u, 'rule', `It matches the rule you pinned to this ${ruled[0].u.type}.`);

  // 4 and 5, cabinet by cabinet (most specific first): a drawer already labeled for it, else an empty one.
  const byId = unitMap();
  for (const tier of tiers(units)) {
    const claimed = tier.find((u) => u.slot_key === u._key && u.slot_strategy === u._strategy && hasRoom(u, qty, excludeItemId));
    if (claimed) {
      return out(claimed, 'claimed', claimed._strategy === 'pile'
        ? `You took ${claimed._key} out of the mixed bin into this ${claimed.type}, so new ones go straight here.`
        : `This ${claimed.type} is labeled ${claimed._key}.`);
    }
    // Mixed-bin style: into the mixed bin unless this kind already has its own drawer.
    const mixed = tier.find((u) => u._strategy === 'pile' && u.slot_key === MIXED && u.slot_strategy === 'pile' && hasRoom(u, qty, excludeItemId));
    if (mixed) return out(mixed, 'mixed', pileReason(item, mixed, qty, excludeItemId), MIXED);
    const full = tier.some((u) => u.slot_key === u._key && u.slot_strategy === u._strategy);
    const empty = tier.find((u) => !hasRule(u) && !(u.slot_key && u.slot_strategy === u._strategy)
      && unitLoad(u.id, excludeItemId).lots === 0 && hasRoom(u, qty, excludeItemId));
    if (empty) {
      if (empty._strategy === 'pile') {
        const anyMixed = tier.some((u) => u._strategy === 'pile' && u.slot_key === MIXED && u.slot_strategy === 'pile');
        return out(empty, 'claim_new', anyMixed
          ? `Your mixed bin is full, so this empty ${empty.type} becomes another mixed bin.`
          : `This empty ${empty.type} becomes your mixed bin. Throw everything in; BrickVault tells you when something has piled up enough to get its own drawer.`, MIXED);
      }
      const zone = empty._zone > 0 ? ancestors(empty, byId).find(hasRule) : null;
      const where = zone ? `${zone.name} is where these go, and nothing there` : toDamaged ? 'Nothing in the damaged area' : 'Nothing';
      return out(empty, 'claim_new', full
        ? `Your ${empty._key} ${empty.type} is full, so this empty one takes the overflow.`
        : `${where} is labeled ${empty._key} yet, so this empty ${empty.type} gets that label.`);
    }
  }

  if (toDamaged) return { ...out(null, 'none', ''), reason: 'Your damaged area is full. Add another repair bin, give it more drawers, or raise its piece limit.' };
  return out(null, 'none', `There's no free space for ${slotKey(item, strategy)}. Add a drawer or bin in Storage, or raise a drawer's piece limit.`);
}

// How many of this kind are in a mixed bin (after adding qty), and whether it's time to take them out.
function pileCount(unitId, key, excludeItemId) {
  return db.all('SELECT * FROM items WHERE storage_id = ? AND id IS NOT ?', unitId, excludeItemId ?? null).map(hydrate)
    .filter((i) => slotKey(i, 'pile') === key).reduce((a, i) => a + (i.qty || 1), 0);
}
function pileReason(item, unit, qty, excludeItemId) {
  const key = slotKey(item, 'pile');
  const { threshold } = pileSettings();
  const n = pileCount(unit.id, key, excludeItemId) + qty;
  if (n >= threshold) return `That makes ${n} ${key} in the mixed bin, enough to give them their own drawer. See "Ready to take out" on the Storage page.`;
  return `Into the mixed bin with everything else. ${key} get their own drawer once you have ${threshold} (${n} so far).`;
}

/**
 * What's piling up in the mixed bins: each kind of piece with its count, and which ones are ready
 * to be taken out into their own drawer (with the drawer to use).
 */
export function pileReport() {
  const { threshold, by } = pileSettings();
  const leaves = leafUnits();
  const byId = unitMap();
  const bins = leaves.filter((u) => u.slot_key === MIXED && u.slot_strategy === 'pile');
  const rootOf = (u) => (ancestors(u, byId).at(-1) || u).id;
  const used = new Set();
  const out = bins.map((b) => {
    const groups = new Map();
    for (const i of db.all('SELECT * FROM items WHERE storage_id = ?', b.id).map(hydrate)) {
      const k = slotKey(i, 'pile');
      const g = groups.get(k) || { key: k, pcs: 0, lots: 0, image_url: i.image_url };
      g.pcs += i.qty || 1; g.lots += 1; groups.set(k, g);
    }
    const list = [...groups.values()].sort((a, c) => c.pcs - a.pcs).map((g) => {
      const ready = g.pcs >= threshold;
      let to = null;
      if (ready) {
        // A drawer already labeled for it, else an empty one: same cabinet first, then any mixed-bin cabinet.
        const cands = leaves.filter((u) => u.id !== b.id && !used.has(u.id) && !hasRule(u) && !!u.is_damaged_bin === !!b.is_damaged_bin)
          .map((u) => ({ ...u, _strategy: unitStrategy(u, byId) }));
        to = cands.find((u) => u.slot_key === g.key && u.slot_strategy === 'pile')
          || cands.find((u) => rootOf(u) === rootOf(b) && !u.slot_key && unitLoad(u.id).lots === 0)
          || cands.find((u) => u._strategy === 'pile' && !u.slot_key && unitLoad(u.id).lots === 0) || null;
        if (to) used.add(to.id);
      }
      return { ...g, ready, to: to ? { id: to.id, path: unitPath(to.id), name: to.name } : null };
    });
    return { unit_id: b.id, path: unitPath(b.id), name: b.name, damaged: !!b.is_damaged_bin, pcs: list.reduce((a, g) => a + g.pcs, 0), capacity: b.capacity || 0, groups: list };
  });
  return { threshold, by, by_label: PILE_BY[by], bins: out, ready: out.flatMap((b) => b.groups.filter((g) => g.ready).map((g) => ({ ...g, from: { id: b.unit_id, path: b.path } }))) };
}

/** Take one kind of piece out of a mixed bin into its own drawer. */
export function takeOut(fromId, key, toId = null) {
  const rep = pileReport();
  const bin = rep.bins.find((b) => b.unit_id === Number(fromId));
  if (!bin) throw Object.assign(new Error('That is not a mixed bin.'), { status: 400 });
  const g = bin.groups.find((x) => x.key === key);
  if (!g) throw Object.assign(new Error(`There are no ${key} in ${bin.path}.`), { status: 400 });
  if (toId) {
    const unit = leafUnits().find((u) => u.id === Number(toId));
    if (!unit || unit.id === bin.unit_id) throw Object.assign(new Error('Pick a different drawer to take them out into.'), { status: 400 });
  }
  const to = toId ? { id: Number(toId) } : g.to || (() => {
    const leaves = leafUnits().filter((u) => u.id !== bin.unit_id && !hasRule(u) && !u.slot_key && !!u.is_damaged_bin === bin.damaged && unitLoad(u.id).lots === 0);
    return leaves[0] || null;
  })();
  if (!to) throw Object.assign(new Error(`There's no empty drawer to take the ${key} out into. Add a drawer in Storage.`), { status: 400 });
  const items = db.all('SELECT * FROM items WHERE storage_id = ?', bin.unit_id).map(hydrate).filter((i) => slotKey(i, 'pile') === key);
  db.transaction(() => {
    db.run("UPDATE storage_units SET slot_key = ?, slot_strategy = 'pile' WHERE id = ?", key, to.id);
    for (const i of items) db.run("UPDATE items SET storage_id = ?, updated_at = datetime('now') WHERE id = ?", to.id, i.id);
  });
  return { key, moved: items.reduce((a, i) => a + (i.qty || 1), 0), lots: items.length, from: bin.path, to: unitPath(to.id), to_id: to.id };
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
  const routeDamaged = getSetting('route_damaged', true);
  const inArea = (item) => !!item.damaged && routeDamaged;
  // Mixed-bin style: kinds with enough pieces (or a drawer already) get their own drawer, the rest go to the mixed bin.
  const { threshold } = pileSettings();
  const pileTotals = new Map();
  for (const i of items) if (i.kind === 'part' || i.kind === 'other') { const k = `${inArea(i)}|${slotKey(i, 'pile')}`; pileTotals.set(k, (pileTotals.get(k) || 0) + (i.qty || 1)); }
  const takenOut = new Set(leaves.filter((u) => u.slot_strategy === 'pile' && u.slot_key && u.slot_key !== MIXED).map((u) => `${!!u.is_damaged_bin}|${u.slot_key}`));
  const planKey = (item, u, key) => {
    if (u._strategy !== 'pile' || (item.kind !== 'part' && item.kind !== 'other')) return key;
    const k = `${inArea(item)}|${key}`;
    return (pileTotals.get(k) || 0) >= threshold || takenOut.has(k) ? key : MIXED;
  };
  const claims = new Map(); // unitId -> key
  const load = new Map(); // unitId -> pcs
  const leafById = new Map(leaves.map((u) => [u.id, u]));
  const holding = new Map(); // `${unitId}|${key}` -> pcs
  for (const item of items) {
    const u = leafById.get(item.storage_id);
    if (!u || inArea(item) !== !!u.is_damaged_bin || (u.is_damaged_bin && !u.damaged_cabinet) || hasRule(u) || !kindFits(u, item) || zoneScore(u, byId, item) < 0) continue;
    const st = unitStrategy(u, byId, strategy);
    const k = `${u.id}|${planKey(item, { _strategy: st }, slotKey(item, st))}`;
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
    const fits = placementUnits(item, strategy, leaves, byId)
      .filter((u) => !!u.is_damaged_bin === inArea(item))
      .map((u) => ({ ...u, _key: planKey(item, u, u._key) }));
    const room = (u) => !u.capacity || (load.get(u.id) || 0) + qty <= u.capacity;
    let target = null; let why = '';
    if (inArea(item) && !fits.some((u) => u.damaged_cabinet)) {
      target = fits.find((u) => room(u)); why = 'Damaged';
    }
    if (!target) {
      const ruled = fits.filter((u) => ruleMatches(u.rule, item, u._key) > 0 && room(u))
        .sort((a, b) => ruleMatches(b.rule, item, b._key) - ruleMatches(a.rule, item, a._key));
      if (ruled.length) { target = ruled[0]; why = 'Pinned'; }
    }
    if (!target && !(inArea(item) && !fits.some((u) => u.damaged_cabinet))) {
      for (const tier of tiers(fits.filter((u) => !hasRule(u)))) {
        target = tier.find((u) => claims.get(u.id) === u._key && room(u))
          || tier.find((u) => !claims.has(u.id) && room(u));
        if (target) { claims.set(target.id, target._key); why = target._key; break; }
      }
    }
    if (!target) { unplaced.push({ item_id: item.id, name: item.name, item_no: item.item_no, key: slotKey(item, strategy) }); continue; }
    load.set(target.id, (load.get(target.id) || 0) + qty);
    if (target.id !== item.storage_id) {
      moves.push({
        item_id: item.id, item_no: item.item_no, name: item.name, color_name: item.color_name, qty, image_url: item.image_url,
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
const PRECISION = { custom: 4, pile: 3, minifig_parts: 4, figures: 5, bulk: 1, size: 1, color_family: 2, theme: 2, color: 3, set: 3, category: 4, category_color: 5, part: 5 };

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
  const ranked = Object.entries(STRATEGIES).filter(([id]) => id !== 'custom' || customPlan()).map(([id, st]) => {
    let groups = new Set(parts.map((i) => st.key(i))).size;
    if (id === 'pile') {
      const totals = new Map();
      for (const i of parts) totals.set(st.key(i), (totals.get(st.key(i)) || 0) + (i.qty || 1));
      const big = [...totals.values()].filter((n) => n >= pileSettings().threshold).length;
      groups = big + (big < totals.size ? 1 : 0);
    }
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
    if (id === 'custom') { score += 25; reasons.push('Claude designed it for your pieces and drawers.'); }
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
    if (id === 'pile' && pieces) {
      const full = new Set(parts.map((i) => partCategory(i))).size;
      if (drawers && full > drawers) { score += 14; reasons.push(`Sorting every kind into its own drawer would take ${full} drawers. This only uses drawers for kinds you have ${pileSettings().threshold} or more of, and the rest share a mixed bin.`); }
      else reasons.push(`Only kinds you have ${pileSettings().threshold} or more of get their own drawer; the rest share a mixed bin until they pile up.`);
    }
    if (figHeavy && ['color', 'color_family', 'size', 'bulk'].includes(id)) { score -= 12; reasons.push('Minifig parts get mixed together here, so finding a particular head or torso takes digging.'); }
    if (id === 'part' && stats.part_numbers && stats.lots / stats.part_numbers > 2.5) { score += 8; reasons.push('You own many colors of the same parts, which this style keeps together.'); }
    if (id === 'color' && stats.colors && stats.colors <= 12 && pieces > 0) { score += 6; reasons.push(`You only have ${stats.colors} colors, so color bins stay few.`); }
    return { id, label: st.label, score: Math.round(Math.max(0, Math.min(100, score))), groups, fits: !drawers || groups <= drawers, reasons };
  }).sort((a, b) => b.score - a.score);

  const tips = [];
  if (figHeavy) tips.push('Most of your collection is minifigs. A good setup: complete figures in a display frame or case sorted as complete minifigs, one slot each, and loose parts in a drawer cabinet sorted by minifig part type. Set this up below under Give one cabinet its own rules. If you haven\'t added storage yet, the Storage page has a sample setup for minifigs.');
  if (tinyShare > 0.3 && drawers) tips.push(`${Math.round(tinyShare * 100)}% of your pieces are tiny (1 or 2 studs). Give them their own small-parts case: in Storage, open Set up, choose Give one cabinet its own rules, and have that case take Size: Tiny, sorted by exact part.`);
  if (technicShare > 0.15) tips.push(`${Math.round(technicShare * 100)}% of your pieces are Technic. A separate cabinet for Technic, sorted by exact part, keeps pins and axles easy to find.`);
  if (items.some((i) => i.damaged) && !damagedAreaExists()) tips.push('You have damaged pieces but no damaged area. In Storage, add a repair bin, or mark a whole cabinet as the damaged area, so damaged pieces stay out of builds.');
  if (displayItems && !db.get("SELECT 1 FROM storage_units WHERE accepts IN ('sets','minifigs','any')")) tips.push('Add a shelf for sets or a case for minifigs, so they are not filed with loose parts.');

  const best = ranked[0];
  const summary = pieces
    ? `For your ${pieces} loose pieces and ${drawers} drawers, ${best.label.toLowerCase().replace('claude', 'Claude')} works best.`
    : drawers ? `You haven't added pieces yet. For ${drawers} drawers, ${best.label.toLowerCase().replace('claude', 'Claude')} is a good start; this updates as you add pieces.`
      : 'Add your storage and some pieces, and this will recommend a style for your collection.';
  return { stats, summary, recommended: best.id, ranked, tips };
}
