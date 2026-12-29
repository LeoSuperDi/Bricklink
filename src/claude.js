// Claude integration: a collection assistant with tools over the local inventory,
// plus photo analysis (damage assessment, color/ID hints).
import Anthropic from '@anthropic-ai/sdk';
import crypto from 'node:crypto';
import { db, hydrate, getSetting, logActivity } from './db.js';
import { suggestLocation, applyPlacement, unitPath, STRATEGIES, activeStrategy, adviseStrategies, pileReport, inventoryProfile, customKey, SPLITS } from './organizer.js';
import { catalogSearch, catalogResolve } from './partsdb.js';
import { listOrders, getOrder } from './orders.js';
import { lookupValue } from './integrations.js';

const DEFAULT_MODEL = 'claude-opus-5-5';
const conversations = new Map(); // id -> Anthropic.Beta.BetaMessageParam[]

function client() {
  const apiKey = getSetting('anthropic_key') || process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    const e = new Error('Claude: no Anthropic API key set. Add one in Settings (console.anthropic.com).');
    e.status = 400; throw e;
  }
  return new Anthropic({ apiKey });
}

// An empty Settings field means the default.
const model = () => getSetting('claude_model') || DEFAULT_MODEL;
const effort = () => getSetting('claude_effort') || 'medium';

// Server-side refusal fallback (beta) so a declined request is retried on a fallback model.
const BASE = () => ({
  model: model(),
  betas: ['server-side-fallback-2026-07-01'],
  fallbacks: 'default',
  output_config: { effort: effort() },
});

const SYSTEM = `You are the assistant inside BrickVault, a desktop app for managing a LEGO collection: parts, sets and minifigs, their values, condition (including damage), and exactly where each thing is physically stored (cabinets, drawers, bins, boxes).

Use the tools to look things up instead of guessing — the inventory, storage map and organization rules live in the app's database. When someone asks where something is or where to put something, answer with the full storage path (e.g. "Cabinet A › Drawer 3"). When you change data (tagging damage, moving items), say exactly what you changed.

Be concise and practical. Prices are estimates from BrickLink price guide data; say so when it matters. If a question needs data the app doesn't have (e.g. BrickLink isn't connected, so there are no prices), say what's missing and where to add it (Settings).`;

const TOOLS = [
  {
    name: 'search_inventory',
    description: 'Search the user\'s collection. Matches part/set numbers, names, colors, categories, themes and tags. Returns up to 50 items with quantity, condition, damage and storage location.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Free text, e.g. "red 2x4 plate", "3023", "Star Wars"' },
        kind: { type: 'string', enum: ['part', 'set', 'minifig', 'other', 'any'] },
        damaged_only: { type: 'boolean' },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_storage_map',
    description: 'List every storage unit (cabinet/drawer/bin/box…) with its path, what it is labeled for, pinned rules, capacity and how full it is.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'where_should_this_go',
    description: 'Ask the organization engine where a (possibly new) item should be stored under the active organization style. Does not change anything.',
    input_schema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['part', 'set', 'minifig', 'other'] },
        item_no: { type: 'string' },
        name: { type: 'string' },
        color_name: { type: 'string' },
        category: { type: 'string' },
        theme: { type: 'string' },
        qty: { type: 'integer' },
        damaged: { type: 'boolean' },
      },
      required: ['kind', 'item_no'],
    },
  },
  {
    name: 'search_catalog',
    description: 'Search the built-in LEGO catalog (every part, minifig and set, plus LEGO element ids) by number or by words in the name. Works offline. Use it to identify what a number is or to find the number for something described in words.',
    input_schema: { type: 'object', properties: { query: { type: 'string', description: 'A part/set/minifig number, a LEGO element id, or words like "plate 1x2" or "minifig head smile".' }, kind: { type: 'string', enum: ['any', 'part', 'minifig', 'set'] } }, required: ['query'] },
  },
  {
    name: 'get_orders',
    description: 'Sales and purchases: status, buyer or seller, tracking, and for one order its lines with the drawer to pick each piece from. Give order_id for one order, or direction/status to list.',
    input_schema: { type: 'object', properties: { order_id: { type: 'integer' }, direction: { type: 'string', enum: ['sale', 'purchase'] }, status: { type: 'string', description: '"open" for everything not yet delivered, received or cancelled, or a status like shipped.' } } },
  },
  {
    name: 'mixed_bin_status',
    description: 'For the "mixed bins, sort as they pile up" style: what is in each mixed bin, how many of each kind, the count at which a kind gets its own drawer, and which kinds are ready to be taken out (and into which drawer).',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'sorting_advice',
    description: 'Compare every sorting style against this collection and storage: how many groups each makes, whether they fit the drawers, a score, reasons, the recommended style, and tips such as giving tiny or Technic parts their own cabinet. Also returns each style\'s best-for, pros, cons and storage needs.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'collection_summary',
    description: 'Totals for the collection: number of lots and pieces, value, cost basis, gain, breakdown by kind, top-value items, damaged count, active organization style.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'tag_damage',
    description: 'Mark an inventory item as damaged (or clear damage). Optionally re-route it to the damaged bin.',
    input_schema: {
      type: 'object',
      properties: {
        item_id: { type: 'integer' },
        damaged: { type: 'boolean' },
        tags: { type: 'array', items: { type: 'string' }, description: 'e.g. scratched, cracked, bite marks, discolored, faded print, stress marks, missing parts, box damage' },
        severity: { type: 'string', enum: ['minor', 'moderate', 'severe'] },
        notes: { type: 'string' },
        move_to_damaged_bin: { type: 'boolean' },
      },
      required: ['item_id', 'damaged'],
    },
  },
  {
    name: 'move_item',
    description: 'Move an inventory item to a storage unit (by id), or to wherever the organization engine suggests if storage_id is omitted.',
    input_schema: {
      type: 'object',
      properties: { item_id: { type: 'integer' }, storage_id: { type: 'integer' } },
      required: ['item_id'],
    },
  },
  {
    name: 'lookup_value',
    description: 'Fetch the current market value (new and used) of a set, minifig or part from the BrickLink price guide (needs BrickLink connected in Settings).',
    input_schema: {
      type: 'object',
      properties: { kind: { type: 'string', enum: ['part', 'set', 'minifig'] }, item_no: { type: 'string' }, color_id: { type: 'integer' } },
      required: ['kind', 'item_no'],
    },
  },
];

function itemBrief(i) {
  return {
    id: i.id, kind: i.kind, item_no: i.item_no, name: i.name, color: i.color_name, category: i.category, theme: i.theme,
    qty: i.qty, condition: i.condition, damaged: i.damaged, damage_tags: i.damage_tags, damage_severity: i.damage_severity,
    location: i.storage_id ? unitPath(i.storage_id) : 'Unsorted', unit_value: i.current_value, from_set: i.from_set,
  };
}

export function collectionSummary() {
  const t = db.get(`SELECT COUNT(*) lots, COALESCE(SUM(qty),0) pieces, COALESCE(SUM(qty*current_value),0) value,
    COALESCE(SUM(qty*purchase_price),0) cost, SUM(damaged) damaged FROM items`);
  const byKind = db.all('SELECT kind, COUNT(*) lots, SUM(qty) qty, COALESCE(SUM(qty*current_value),0) value FROM items GROUP BY kind');
  const top = db.all('SELECT * FROM items WHERE current_value IS NOT NULL ORDER BY qty*current_value DESC LIMIT 10').map(hydrate).map(itemBrief);
  const unsorted = db.get('SELECT COUNT(*) n FROM items WHERE storage_id IS NULL').n;
  return { ...t, gain: t.value - t.cost, by_kind: byKind, top_items: top, unsorted, organization_style: STRATEGIES[activeStrategy()].label, currency: getSetting('currency', 'USD') };
}

async function runTool(name, input) {
  switch (name) {
    case 'search_inventory': {
      const q = `%${(input.query || '').trim()}%`;
      const rows = db.all(`SELECT * FROM items WHERE (item_no LIKE ? OR name LIKE ? OR color_name LIKE ? OR category LIKE ? OR theme LIKE ? OR tags LIKE ? OR (color_name || ' ' || name) LIKE ?)
        ${input.kind && input.kind !== 'any' ? 'AND kind = ?' : ''} ${input.damaged_only ? 'AND damaged = 1' : ''} ORDER BY name LIMIT 50`,
      ...[q, q, q, q, q, q, q], ...(input.kind && input.kind !== 'any' ? [input.kind] : []));
      return { count: rows.length, items: rows.map(hydrate).map(itemBrief) };
    }
    case 'get_storage_map': {
      const units = db.all(`SELECT u.*, (SELECT COUNT(*) FROM items i WHERE i.storage_id=u.id) lots,
        (SELECT COALESCE(SUM(qty),0) FROM items i WHERE i.storage_id=u.id) pieces FROM storage_units u ORDER BY sort_order, id`).map(hydrate);
      return units.map((u) => ({ id: u.id, path: unitPath(u.id), type: u.type, label: u.slot_key, pinned_rule: u.rule, own_sorting_style: u.strategy || null, capacity: u.capacity || 'unlimited', pieces: u.pieces, lots: u.lots, damaged_bin: u.is_damaged_bin, accepts: u.accepts }));
    }
    case 'where_should_this_go': {
      const s = suggestLocation({ qty: 1, ...input });
      return { location: s.path, storage_id: s.unit?.id ?? null, label: s.key, reason: s.reason, alternatives: s.alternatives };
    }
    case 'collection_summary':
      return collectionSummary();
    case 'search_catalog': {
      const exact = catalogResolve(input.query, input.kind || 'any');
      return { exact, matches: catalogSearch(input.query, { kind: input.kind || 'any', limit: 15 }) };
    }
    case 'get_orders':
      if (input.order_id) return getOrder(input.order_id) || { error: `No order ${input.order_id}` };
      return listOrders({ direction: input.direction, status: input.status }).slice(0, 50).map((o) => ({ id: o.id, direction: o.direction, platform: o.platform, order_no: o.order_no, status: o.status, name: o.name, pieces: o.pieces, total: o.total, tracking: o.tracking }));
    case 'mixed_bin_status':
      return pileReport();
    case 'sorting_advice':
      return { ...adviseStrategies(), active_style: activeStrategy(), styles: Object.fromEntries(Object.entries(STRATEGIES).map(([id, st]) => [id, { label: st.label, best_for: st.best_for, pros: st.pros, cons: st.cons, storage: st.storage }])) };
    case 'tag_damage': {
      const item = hydrate(db.get('SELECT * FROM items WHERE id = ?', input.item_id));
      if (!item) return { error: `No item with id ${input.item_id}` };
      db.run("UPDATE items SET damaged=?, damage_tags=?, damage_severity=?, damage_notes=COALESCE(?, damage_notes), updated_at=datetime('now') WHERE id=?",
        input.damaged ? 1 : 0, JSON.stringify(input.damaged ? (input.tags || item.damage_tags || []) : []),
        input.damaged ? (input.severity || item.damage_severity || 'moderate') : null, input.notes ?? null, item.id);
      logActivity('damage', `Claude ${input.damaged ? 'marked' : 'cleared damage on'} ${item.item_no} ${item.name || ''}${input.damaged ? ' as damaged' : ''}`);
      let movedTo = null;
      if (input.move_to_damaged_bin && input.damaged) {
        const s = suggestLocation({ ...item, damaged: true }, { excludeItemId: item.id });
        if (s.damaged_area && s.unit) { applyPlacement(item.id, s); movedTo = s.path; }
      }
      return { ok: true, item_id: item.id, damaged: input.damaged, moved_to: movedTo };
    }
    case 'move_item': {
      const item = hydrate(db.get('SELECT * FROM items WHERE id = ?', input.item_id));
      if (!item) return { error: `No item with id ${input.item_id}` };
      if (input.storage_id) {
        if (!db.get('SELECT id FROM storage_units WHERE id = ?', input.storage_id)) return { error: 'No such storage unit' };
        db.run("UPDATE items SET storage_id=?, updated_at=datetime('now') WHERE id=?", input.storage_id, item.id);
        logActivity('move', `Claude moved ${item.item_no} to ${unitPath(input.storage_id)}`);
        return { ok: true, location: unitPath(input.storage_id) };
      }
      const s = suggestLocation(item, { excludeItemId: item.id });
      if (!s.unit) return { error: s.reason };
      applyPlacement(item.id, s);
      logActivity('move', `Claude moved ${item.item_no} to ${s.path}`);
      return { ok: true, location: s.path, reason: s.reason };
    }
    case 'lookup_value':
      return lookupValue(input).then((v) => ({ value_new: v.value_new, value_used: v.value_used, source: v.source, currency: getSetting('currency', 'USD') }));
    default:
      return { error: `Unknown tool ${name}` };
  }
}

const MUTATING = new Set(['tag_damage', 'move_item']);

export async function chat(conversationId, userText) {
  const c = client();
  const id = conversationId && conversations.has(conversationId) ? conversationId : crypto.randomUUID();
  const messages = conversations.get(id) || [];
  const start = messages.length;
  messages.push({ role: 'user', content: userText });
  const actions = [];

  for (let turn = 0; turn < 12; turn++) {
    let response;
    try {
      response = await c.beta.messages.create({
        ...BASE(),
        max_tokens: 16000,
        cache_control: { type: 'ephemeral' },
        system: SYSTEM,
        tools: TOOLS,
        messages,
      });
    } catch (e) {
      messages.length = start; // drop this whole exchange (including tool turns) so the history stays valid for a retry
      throw friendlyError(e);
    }
    messages.push({ role: 'assistant', content: response.content });

    if (response.stop_reason === 'refusal') {
      conversations.set(id, messages);
      return { conversation_id: id, text: 'Claude declined to answer that one.', actions };
    }
    if (response.stop_reason === 'pause_turn') continue;
    const toolUses = response.content.filter((b) => b.type === 'tool_use');
    if (response.stop_reason !== 'tool_use' || toolUses.length === 0) {
      conversations.set(id, messages);
      const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
      return { conversation_id: id, text: text || '(no answer)', actions };
    }
    const results = await Promise.all(toolUses.map(async (tu) => {
      try {
        const out = await runTool(tu.name, tu.input || {});
        if (MUTATING.has(tu.name)) actions.push({ tool: tu.name, input: tu.input, result: out });
        return { type: 'tool_result', tool_use_id: tu.id, content: JSON.stringify(out) };
      } catch (e) {
        return { type: 'tool_result', tool_use_id: tu.id, content: String(e.message || e), is_error: true };
      }
    }));
    messages.push({ role: 'user', content: results });
  }
  conversations.set(id, messages);
  return { conversation_id: id, text: 'Stopped after too many steps — try a narrower question.', actions };
}

export function resetChat(id) { conversations.delete(id); }

const PHOTO_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    kind_guess: { type: 'string', enum: ['part', 'set', 'minifig', 'other', 'unknown'] },
    identification: { type: 'string', description: 'Best guess of what this is, e.g. "Plate 2 x 4 (3020)"' },
    item_no_guess: { type: 'string' },
    color_name: { type: 'string', description: 'BrickLink color name, e.g. "Light Bluish Gray"' },
    damaged: { type: 'boolean' },
    severity: { type: 'string', enum: ['none', 'minor', 'moderate', 'severe'] },
    damage_tags: { type: 'array', items: { type: 'string' } },
    damage_notes: { type: 'string' },
    condition_guess: { type: 'string', enum: ['new', 'used', 'unknown'] },
    confidence: { type: 'string', enum: ['low', 'medium', 'high'] },
  },
  required: ['kind_guess', 'identification', 'item_no_guess', 'color_name', 'damaged', 'severity', 'damage_tags', 'damage_notes', 'condition_guess', 'confidence'],
};

export async function analyzePhoto(buffer, mimetype, hint = '') {
  const c = client();
  const media = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(mimetype) ? mimetype : 'image/jpeg';
  try {
    const response = await c.beta.messages.create({
      ...BASE(),
      output_config: { effort: effort(), format: { type: 'json_schema', schema: PHOTO_SCHEMA } },
      max_tokens: 4000,
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: media, data: buffer.toString('base64') } },
          { type: 'text', text: `Inspect this LEGO item photo for a collection inventory. Identify it if you can (use BrickLink numbering and color names), and assess physical condition carefully: scratches, cracks, stress marks (white lines), bite/teeth marks, discoloration or yellowing, sun fading, worn or faded printing, sticker residue, missing pieces, box/packaging damage. If it looks fine, damaged=false and severity="none". ${hint ? `Context from the user: ${hint}` : ''}` },
        ],
      }],
    });
    if (response.stop_reason === 'refusal') throw Object.assign(new Error('Claude declined to analyze this image.'), { status: 422 });
    return parseJson(response, 'analyze the photo');
  } catch (e) { throw friendlyError(e); }
}

// The JSON answer of a structured-output request, or a clear error if it was cut off or empty.
function parseJson(response, what) {
  const text = response.content.find((b) => b.type === 'text')?.text;
  try { return JSON.parse(text); } catch {
    const why = response.stop_reason === 'max_tokens' ? 'the answer was too long and got cut off' : 'the answer was not readable';
    throw Object.assign(new Error(`Claude couldn't ${what}: ${why}. Try again.`), { status: 502 });
  }
}

function friendlyError(e) {
  if (e instanceof Anthropic.AuthenticationError) return Object.assign(new Error('Claude: the Anthropic API key was rejected. Check it in Settings.'), { status: 401 });
  if (e instanceof Anthropic.RateLimitError) return Object.assign(new Error('Claude: rate limited — wait a moment and try again.'), { status: 429 });
  if (e instanceof Anthropic.BadRequestError) return Object.assign(new Error(`Claude: ${e.message}`), { status: 400 });
  if (e instanceof Anthropic.APIConnectionError) return Object.assign(new Error('Claude: could not reach the Anthropic API. Check your internet connection.'), { status: 502 });
  if (e instanceof Anthropic.APIError) return Object.assign(new Error(`Claude API error ${e.status}: ${e.message}`), { status: 502 });
  return e;
}

// ---------------------------------------------------------------- storage plan designer
const MATCH_FIELDS = ['kind', 'group', 'category', 'color_family', 'color', 'size', 'minifig', 'theme', 'condition', 'name_contains'];
const PLAN_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    summary: { type: 'string' },
    storage: { type: 'string' },
    cabinets: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        properties: {
          name: { type: 'string' },
          type: { type: 'string', enum: ['cabinet', 'case', 'tackle box', 'shelf unit', 'tub stack'] },
          holds: { type: 'string', enum: ['parts', 'minifigs', 'sets', 'any'] },
          rows: { type: 'integer' }, cols: { type: 'integer' },
          capacity: { type: 'integer' },
          damaged_only: { type: 'boolean' },
        },
        required: ['name', 'type', 'holds', 'rows', 'cols', 'capacity', 'damaged_only'],
      },
    },
    groups: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        properties: {
          name: { type: 'string' },
          match: { type: 'object', additionalProperties: false, properties: Object.fromEntries(MATCH_FIELDS.map((f) => [f, { type: 'string' }])), required: MATCH_FIELDS },
          split: { type: 'string', enum: Object.keys(SPLITS) },
          why: { type: 'string' },
        },
        required: ['name', 'match', 'split', 'why'],
      },
    },
    tips: { type: 'array', items: { type: 'string' } },
  },
  required: ['summary', 'storage', 'cabinets', 'groups', 'tips'],
};

/**
 * Ask Claude to set up storage the way the owner describes it, from what they own and their drawers.
 * With `current` (a plan it made before), `goals` is what to change about it.
 */
export async function designStorage(goals = '', current = null) {
  const profile = inventoryProfile();
  const c = client();
  try {
    const response = await c.beta.messages.create({
      ...BASE(),
      output_config: { effort: effort(), format: { type: 'json_schema', schema: PLAN_SCHEMA } },
      max_tokens: 16000,
      messages: [{ role: 'user', content: `Design a storage plan for this LEGO seller's loose parts. It decides which drawer every piece goes in.

Their inventory and storage, with piece counts (JSON):
${JSON.stringify(profile)}
${current ? `\nThe plan you made for them (JSON):\n${JSON.stringify({ summary: current.summary, cabinets: current.cabinets || [], groups: current.groups })}\n\nWhat they said they wanted at first: ${current.asked || '(nothing)'}\nWhat they want changed now: ${goals}\nChange only what they ask for and what must follow from it. Return the whole plan.\n`
    : goals ? `\nHow they want their storage, in their own words. This comes first: follow it even where you would do it differently.\n${goals}\n` : ''}
How the plan works:
- "groups" is an ordered list. Each piece goes to the FIRST group whose "match" fits it; put specific groups before broad ones, and end with a catch-all group whose match fields are all "".
- match fields (use "" for "any"; values must be copied exactly from the names in the inventory data): kind (part|minifig|set|other), group (from by_group), category (from by_category), color_family (from by_color_family), color (from by_color), size (from by_size), minifig (from by_minifig_part), theme, condition (from by_condition), name_contains (a word in the part name).
- "split" subdivides a group into one drawer per value: none, color, color_family, category, part (exact part number), size, minifig (minifig part type).
- Size it to how many pieces they have: with typical_drawer_capacity and drawers_for_parts, aim for the total number of drawers (groups x their splits) to fit the drawers they have, with room to grow. Split a group only when it holds more than about one drawer's worth; merge small categories into a shared group so no drawer sits mostly empty. If they have no storage yet, suggest how many drawers to get in "storage".
- "cabinets" is storage to ADD in the app: only what they say they have or want that is not already in the storage listed above. rows x cols is how it is laid out (a 44-drawer cabinet could be 11 rows x 4 cols; at most 26 rows and 50 cols). If they have several of the same, add each one with its own name. capacity is about how many pieces fit in one drawer, 0 if you can't tell. damaged_only is true for a place just for damaged pieces. Use [] when nothing is missing, and never invent storage they didn't mention: suggest it in "storage" instead.
- Count the drawers in "cabinets" as theirs when sizing the plan.
- They sell on BrickLink, so pieces should be quick to find by part and color when picking orders.
- Keep group names short, like drawer labels ("Plates", "Minifig heads", "Technic pins").
"summary": 1-2 plain sentences on how the plan does what they asked. If part of it isn't possible, say so here. "storage": what storage it needs. "tips": up to 4 short practical tips.` }],
    });
    if (response.stop_reason === 'refusal') throw Object.assign(new Error('Claude declined to design a plan.'), { status: 422 });
    const plan = parseJson(response, 'design a plan');
    if (!Array.isArray(plan.groups)) plan.groups = [];
    plan.cabinets = (Array.isArray(plan.cabinets) ? plan.cabinets : []).slice(0, 20).map((b) => ({ ...b, name: String(b.name || 'Cabinet').slice(0, 60), rows: Math.min(26, Math.max(1, b.rows || 1)), cols: Math.min(50, Math.max(1, b.cols || 1)), capacity: Math.max(0, b.capacity || 0) }));
    plan.asked = current ? [current.asked, goals].filter(Boolean).join('\n') : goals;
    return { ...plan, preview: previewPlan(plan), designed_at: new Date().toISOString() };
  } catch (e) { throw friendlyError(e); }
}

/** How the plan splits what you own: drawers and pieces per group. */
export function previewPlan(plan) {
  const parts = db.all("SELECT * FROM items WHERE kind IN ('part','other')").map(hydrate);
  const groups = new Map((plan.groups || []).map((g) => [g.name, { name: g.name, drawers: new Set(), pieces: 0 }]));
  for (const i of parts) {
    const key = customKey(i, plan);
    const g = [...groups.values()].sort((a, b) => b.name.length - a.name.length).find((x) => key === x.name || key.startsWith(x.name + ', '));
    if (g) { g.drawers.add(key); g.pieces += i.qty || 1; }
  }
  return [...groups.values()].map((g) => ({ name: g.name, drawers: g.drawers.size, pieces: g.pieces }));
}
