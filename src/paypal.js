// PayPal, look only: reads your payments to fill in the real fee on each sale. It never sends, refunds or moves money.
// API: https://developer.paypal.com/docs/api/transaction-search/v1/ (up to 31 days per call, payments show up within 3 hours).
import { db, getSetting, setSetting, logActivity } from './db.js';

const BASE = () => process.env.PAYPAL_API_BASE || 'https://api-m.paypal.com';
const SCOPE = 'https://uri.paypal.com/services/reporting/search/read';
const DAY = 864e5;
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

async function token(id, secret) {
  let r;
  try {
    r = await fetch(`${BASE()}/v1/oauth2/token`, {
      method: 'POST', signal: AbortSignal.timeout(20000),
      headers: { Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=client_credentials',
    });
  } catch { throw bad('PayPal can’t be reached. Check your internet connection.', 502); }
  if (r.status === 401) throw bad('PayPal didn’t accept those codes. Copy both again from the Live side of your app, not Sandbox.');
  if (!r.ok) throw bad(`PayPal answered with an error (${r.status}). Try again later.`, 502);
  const j = await r.json();
  if (!String(j.scope || '').split(' ').includes(SCOPE)) throw bad('The codes work, but Transaction Search is off. Turn it on in your PayPal app’s features and save. PayPal can take a few hours to switch it on.');
  return j.access_token;
}

export const paypalStatus = () => ({ connected: !!(getSetting('paypal_client_id') && getSetting('paypal_secret')), last_check: getSetting('paypal_last', null), result: getSetting('paypal_result', null) });

/** Checks the codes with PayPal first, and keeps them only if they work. */
export async function connectPaypal({ client_id: id, secret } = {}) {
  id = String(id || '').trim(); secret = String(secret || '').trim();
  if (!id || !secret) throw bad('Paste both codes: the client ID and the secret.');
  await token(id, secret);
  setSetting('paypal_client_id', id); setSetting('paypal_secret', secret);
  logActivity('paypal', 'PayPal connected (look only)');
  return paypalStatus();
}
export function disconnectPaypal() {
  for (const k of ['paypal_client_id', 'paypal_secret', 'paypal_last', 'paypal_result']) setSetting(k, null);
  return paypalStatus();
}

async function payments(from, to) {
  const auth = await token(getSetting('paypal_client_id'), getSetting('paypal_secret'));
  const out = [];
  const iso = (t) => new Date(t).toISOString().replace(/\.\d+Z$/, 'Z');
  for (let a = from; a < to; a += 30 * DAY) {
    for (let page = 1, pages = 1; page <= pages; page++) {
      const qs = new URLSearchParams({ start_date: iso(a), end_date: iso(Math.min(a + 30 * DAY, to)), fields: 'transaction_info', transaction_status: 'S', page_size: '500', page: String(page) });
      const r = await fetch(`${BASE()}/v1/reporting/transactions?${qs}`, { headers: { Authorization: `Bearer ${auth}` }, signal: AbortSignal.timeout(60000) }).catch(() => { throw bad('PayPal can’t be reached. Check your internet connection.', 502); });
      if (!r.ok) throw bad(r.status === 429 ? 'PayPal is busy. Try again in a few minutes.' : `PayPal didn’t send your payments (error ${r.status}). Try again later.`, 502);
      const j = await r.json();
      pages = Math.min(Number(j.total_pages) || 1, 40);
      for (const d of j.transaction_details || []) {
        const t = d.transaction_info || {};
        const amount = Number(t.transaction_amount?.value); const fee = -Number(t.fee_amount?.value);
        // Money in, with a fee taken from it: a sale. Everything else is ignored and never saved.
        if (amount > 0 && fee > 0) out.push({ id: t.transaction_id, amount, fee, currency: t.transaction_amount.currency_code, at: Date.parse(t.transaction_initiation_date), text: [t.invoice_id, t.custom_field, t.transaction_subject, t.transaction_note].filter(Boolean).join(' ') });
      }
    }
  }
  return out;
}

let running = null;
/** Match payments to sales and fill in the real fee. A fee you typed yourself is never changed. */
export function syncPaypal() { return (running ||= run().finally(() => { running = null; })); }
async function run() {
  if (!paypalStatus().connected) throw bad('Connect PayPal first.');
  const started = Date.now();
  const last = Date.parse(getSetting('paypal_last', null) || '');
  const from = Number.isFinite(last) ? last - 10 * DAY : started - 365 * DAY;
  const list = await payments(from, started);
  const used = new Set(db.all('SELECT payment_ref r FROM orders WHERE payment_ref IS NOT NULL').map((x) => x.r));
  const sales = db.all(`SELECT id, order_no, total, ordered_at FROM orders WHERE direction = 'sale' AND status != 'cancelled' AND fee_payment IS NULL AND payment_ref IS NULL`);
  const currency = getSetting('currency', 'USD') || 'USD';
  const fresh = list.filter((p) => p.currency === currency && !used.has(p.id));
  const seen = new Set(); const pairs = [];
  const pair = (o, p) => { pairs.push([o, p]); seen.add(p.id); o.done = true; };
  // The order number written on the payment is certain.
  for (const o of sales) {
    const no = String(o.order_no || '');
    if (no.length < 5) continue;
    const p = fresh.find((x) => !seen.has(x.id) && new RegExp(`(^|\\D)${no.replace(/[^\w-]/g, '')}(\\D|$)`).test(x.text));
    if (p) pair(o, p);
  }
  // Otherwise the same amount within a week, and only when there is a single possibility both ways.
  const near = (o, p) => Math.abs(p.amount - o.total) < 0.005 && p.at - Date.parse(o.ordered_at) > -DAY && p.at - Date.parse(o.ordered_at) < 8 * DAY;
  const loose = sales.filter((o) => !o.done && o.total); const left = fresh.filter((p) => !seen.has(p.id));
  for (const o of loose) {
    const ps = left.filter((p) => near(o, p));
    if (ps.length === 1 && loose.filter((x) => near(x, ps[0])).length === 1) pair(o, ps[0]);
  }
  db.transaction(() => { for (const [o, p] of pairs) db.run("UPDATE orders SET fee_payment = ?, payment_ref = ?, payment_method = COALESCE(payment_method, 'PayPal') WHERE id = ?", p.fee, p.id, o.id); });
  const result = { matched: pairs.length, unmatched: fresh.length - pairs.length };
  setSetting('paypal_last', new Date(started).toISOString()); setSetting('paypal_result', result);
  return { ...paypalStatus(), ...result };
}
/** Once a day while the app is open. */
export async function paypalDaily() {
  const s = paypalStatus();
  if (s.connected && !(Date.now() - Date.parse(s.last_check || '') < 20 * 3600 * 1000)) await syncPaypal();
}
