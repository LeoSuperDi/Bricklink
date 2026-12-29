// Keeps BrickVault and your BrickLink store in step while the app is open.
// Every 10 minutes: new orders and store changes come in, then your changes go out.
// A change you make here goes out about a minute after you stop editing.
import { db, getSetting, setSetting, logActivity } from './db.js';
import * as store from './store.js';
import * as orders from './orders.js';
import { ApiError, bricklinkCallsLeft } from './integrations.js';

const EVERY = 10 * 60 * 1000;
const RETRY_FAILED = 60 * 60 * 1000;
const state = { running: null, error: null, review: null, tried: 0, retried: 0, waiting: 0, pending: '', rev: 0 };

const hasKeys = () => !!getSetting('bricklink_consumer_key') && !!getSetting('bricklink_token');
const canSend = () => store.storeSettings().auto_push && !!getSetting('store_synced_once', false);
// Changes when an order or a BrickLink lot does, so open pages know to refresh.
const fingerprint = () => JSON.stringify([
  db.get('SELECT COUNT(*) n, SUM(stock_done) d, GROUP_CONCAT(status) s FROM orders'),
  db.get('SELECT COUNT(bl_inventory_id) n, SUM(bl_qty) q, SUM(bl_price) p FROM listings'),
  db.get('SELECT COUNT(*) n, SUM(qty) q FROM items')]);

export function status() {
  const keys = hasKeys();
  return {
    keys, enabled: store.storeSettings().auto_sync, running: !!state.running, last_sync: getSetting('auto_sync_last', null),
    error: state.error, review: state.review, waiting: state.waiting, synced_once: !!getSetting('store_synced_once', false), rev: state.rev,
    to_ship: orders.salesByDay(1).to_ship,
  };
}

/** One full sync. If orders can't be read nothing is sent, so sold pieces never go back up for sale. */
export function run() {
  if (state.running) return state.running;
  state.tried = Date.now();
  state.running = (async () => {
    const before = fingerprint();
    try {
      if (!hasKeys()) throw Object.assign(new Error('Add your BrickLink API keys in Settings first.'), { status: 400 });
      await store.pullStore({ guard: true });
      await orders.syncBrickLink(); // after reading the store: a piece sold in between counts as sold
      const all = store.previewSync().ops.filter((o) => o.op !== 'skip');
      state.waiting = all.length;
      state.review = null;
      if (all.length && !getSetting('store_synced_once', false)) {
        state.review = 'Check the first changes yourself. After that they go to BrickLink on their own.';
      } else if (all.length && canSend()) {
        // Many lots vanishing at once is more likely a mistake (a restored backup, a bad import) than a sale.
        const linked = db.get('SELECT COUNT(*) n FROM listings WHERE bl_inventory_id IS NOT NULL').n;
        const gone = all.filter((o) => o.op === 'delete').length;
        if (gone > 5 && gone > linked * 0.2) {
          state.review = `${gone} lots would be removed from BrickLink. Check them first.`;
        } else {
          // A lot BrickLink refused is tried again once an hour, not every time.
          const again = Date.now() - state.retried > RETRY_FAILED;
          if (again) state.retried = Date.now();
          const failed = new Set(db.all('SELECT id FROM listings WHERE sync_error IS NOT NULL').map((l) => l.id));
          const ids = all.map((o) => o.listing_id).filter((id) => again || !failed.has(id));
          const r = ids.length ? await store.pushSync({ listingIds: ids, pulled: true }) : null;
          state.waiting = store.previewSync().ops.filter((o) => o.op !== 'skip').length;
          if (r?.stopped) throw new Error(r.stopped);
        }
      }
      state.error = null;
      setSetting('auto_sync_last', new Date().toISOString());
    } catch (e) {
      if (e.review) state.review = e.message;
      else {
        if (state.error !== e.message) logActivity('store', `BrickLink sync stopped: ${e.message}`);
        state.error = e.message;
      }
      if (e instanceof ApiError || e.status) e.status ||= 502;
      throw e;
    } finally {
      state.running = null;
      if (fingerprint() !== before) state.rev++;
    }
    return status();
  })();
  return state.running;
}

/** Called every minute: syncs when it's time, or when a change made here has settled. */
export async function tick() {
  if (state.running || !hasKeys() || !store.storeSettings().auto_sync || bricklinkCallsLeft() < 5) return;
  let due = Date.now() - state.tried >= EVERY;
  if (!due && canSend() && !state.review && !state.error) {
    const failed = new Set(db.all('SELECT id FROM listings WHERE sync_error IS NOT NULL').map((l) => l.id));
    const ops = store.previewSync().ops.filter((o) => o.op !== 'skip' && !failed.has(o.listing_id));
    const now = JSON.stringify(ops.map((o) => [o.listing_id, o.op, o.why]));
    due = ops.length > 0 && now === state.pending;
    state.pending = now;
    state.waiting = ops.length;
  }
  if (due) await run().catch(() => {}); // the reason is in status()
}

/** After a sync you started yourself: what was held for review has been dealt with. */
export function reviewed() { setSetting('auto_sync_last', new Date().toISOString()); state.review = null; state.error = null; state.waiting = 0; }
