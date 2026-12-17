'use strict';
// HTTP-level test of the demo server + dashboard against a real Postgres.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const S = require('../lib/security.js');

const OWNER = process.env.TEST_DATABASE_URL;
const APP = process.env.TEST_APP_DATABASE_URL;
const skip = !OWNER || !APP ? 'set TEST_DATABASE_URL and TEST_APP_DATABASE_URL to run' : false;

test('demo server: dashboard security and full order-to-paid journey', { skip }, async () => {
  const { Pool } = require('pg');
  const { createServer } = require('../tools/dev-server.js');
  const db = new Pool({ connectionString: APP, max: 4 });
  const owner = new Pool({ connectionString: OWNER, max: 2 });
  const env = { TABLE_TOKEN_SECRET: 't'.repeat(48), PAYMENT_WEBHOOK_SECRET: 'p'.repeat(48), SESSION_SECRET: 's'.repeat(48), DASH_PASSWORD: 'owner-pass-123' };
  const server = createServer({ db, env, baseUrl: 'http://localhost:0' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const J = { 'Content-Type': 'application/json', 'X-Aegis': '1' };
  const tamper = (t) => t.slice(0, -1) + (t.slice(-1) === '0' ? '1' : '0');
  const post = (p, body, h = {}) => fetch(base + p, { method: 'POST', headers: { ...J, ...h }, body: JSON.stringify(body) });
  try {
    // dashboard is closed by default
    assert.equal((await fetch(base + '/dash/api/state')).status, 401);
    assert.equal((await fetch(base + '/dash/api/qr')).status, 401);       // QR issuing is owner-only
    assert.equal((await post('/dash/api/counter-order', { type: 'parcel', items: [{ id: 1, qty: 1 }], key: 'k'.repeat(20) })).status, 401);
    assert.equal((await post('/dash/api/mark-paid', { id: crypto.randomUUID(), method: 'cash' })).status, 401);
    assert.equal((await post('/dash/api/toggle-item', { id: 1 })).status, 401);
    // CSRF defences
    assert.equal((await fetch(base + '/dash/login', { method: 'POST', body: '{"password":"x"}' })).status, 403);               // no header / type
    assert.equal((await post('/dash/login', { password: 'owner-pass-123' }, { Origin: 'http://evil.example' })).status, 403);  // cross-origin
    // brute force: 5 wrong passwords then throttled, even the right one is refused for a while
    for (let i = 0; i < 5; i++) assert.equal((await post('/dash/login', { password: 'nope' + i })).status, 401);
    const th = await post('/dash/login', { password: 'owner-pass-123' });
    assert.equal(th.status, 429); assert.ok(th.headers.get('retry-after'));
  } finally { /* limiter is per server instance: start a fresh one for the happy path */ server.close(); }

  const server2 = createServer({ db, env, baseUrl: 'http://localhost:0' });
  await new Promise((r) => server2.listen(0, '127.0.0.1', r));
  const b2 = 'http://127.0.0.1:' + server2.address().port;
  const post2 = (p, body, h = {}) => fetch(b2 + p, { method: 'POST', headers: { ...J, ...h }, body: JSON.stringify(body) });
  try {
    const login = await post2('/dash/login', { password: 'owner-pass-123' });
    assert.equal(login.status, 200);
    const set = login.headers.get('set-cookie');
    assert.match(set, /HttpOnly/); assert.match(set, /SameSite=Strict/);
    const cookie = set.split(';')[0];
    const get = (p) => fetch(b2 + p, { headers: { Cookie: cookie } });
    const authPost = (p, body) => post2(p, body, { Cookie: cookie });

    // forged cookie
    assert.equal((await fetch(b2 + '/dash/api/state', { headers: { Cookie: 'sid=abc.def' } })).status, 401);
    // dashboard shell is served with a nonce CSP and no inline-script allowance
    const shell = await fetch(b2 + '/dash');
    assert.equal(shell.status, 200);
    assert.ok(!/unsafe-inline/.test(shell.headers.get('content-security-policy')));
    // QR codes: owner-only API returns one scannable image per table
    const qr = await (await get('/dash/api/qr')).json();
    assert.equal(qr.cards.length, 8);
    assert.match(qr.cards[0].img, /^data:image\/png;base64,/);
    assert.equal(qr.local, true);   // localhost base URL: the dashboard warns that phones cannot open it
    const token = S.signTableToken({ table: 3, version: 1, expiresAt: Math.floor(Date.now() / 1000) + 3600 }, env.TABLE_TOKEN_SECRET);
    const mp = await fetch(b2 + '/m?t=' + token);
    assert.equal(mp.status, 200);
    const mhtml = await mp.text();
    assert.match(mhtml, /Table 3 \/ टेबल 3/);          // bilingual guest page
    assert.equal((await fetch(b2 + '/m?t=' + tamper(token))).status, 403);

    // place an order through the REAL order workflow, over HTTP
    const state0 = await (await get('/dash/api/state')).json();
    const item = state0.menu[0];
    const key = 'k' + crypto.randomUUID().replace(/-/g, '');
    const o = await fetch(b2 + '/api/order', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, key, items: [{ id: item.id, qty: 2 }], note: '<b>no onions</b>' }) });
    assert.equal(o.status, 201);
    const ob = await o.json();
    assert.ok(Number(ob.ticket) > 0);
    const orderId = ob.orderId;
    // oversized body is refused
    const big = await fetch(b2 + '/api/order', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'x'.repeat(20000) });
    assert.equal(big.status, 413);

    // the order shows on the dashboard; note is returned as data (front-end uses textContent)
    let st = await (await get('/dash/api/state')).json();
    const row = st.orders.find((x) => x.id === orderId);
    assert.ok(row); assert.equal(row.total_paise, item.price_paise * 2); assert.equal(row.status, 'received');
    assert.ok(st.stats.orders >= 1);

    // kitchen status, with validation
    assert.equal((await authPost('/dash/api/order-status', { id: orderId, status: 'preparing' })).status, 200);
    assert.equal((await authPost('/dash/api/order-status', { id: orderId, status: 'paid' })).status, 400);          // cannot self-mark paid
    assert.equal((await authPost('/dash/api/order-status', { id: "1'; DROP TABLE orders;--", status: 'ready' })).status, 400);

    // sold-out toggle: menu hides ordering for that dish, ordering it is refused, toggle back
    assert.equal((await authPost('/dash/api/toggle-item', { id: item.id })).status, 200);
    assert.match(await (await fetch(b2 + '/m?t=' + token)).text(), /Sold out/);
    const refused = await fetch(b2 + '/api/order', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, key: 'k' + crypto.randomUUID().replace(/-/g, ''), items: [{ id: item.id, qty: 1 }] }) });
    assert.equal(refused.status, 422);
    await authPost('/dash/api/toggle-item', { id: item.id });

    // signed payment through the real webhook workflow marks it paid; unsigned webhook is refused
    assert.equal((await authPost('/dash/api/simulate-payment', { id: orderId })).status, 200);
    st = await (await get('/dash/api/state')).json();
    const paidRow = st.orders.find((x) => x.id === orderId);
    assert.ok(paidRow.paid_at); assert.equal(paidRow.pay_method, 'online');
    assert.equal(paidRow.status, 'preparing');   // paying does not skip the kitchen
    assert.ok(st.stats.paid_paise >= item.price_paise * 2);
    const forged = await fetch(b2 + '/api/pay-hook', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': 'a'.repeat(64), 'x-razorpay-event-id': 'evt_forged1234' }, body: '{"event":"payment_link.paid"}' });
    assert.equal(forged.status, 401);
    // cancelled/paid orders cannot be changed from the kitchen buttons
    assert.equal((await authPost('/dash/api/order-status', { id: orderId, status: 'cancelled' })).status, 409);

    // ---- counter orders: dine-in and parcel typed in by staff ----
    const ck = () => 'c' + crypto.randomUUID().replace(/-/g, '');
    const co = (b) => authPost('/dash/api/counter-order', b);
    const dish = state0.menu[1];
    let r = await co({ type: 'parcel', name: 'Rahul', items: [{ id: dish.id, qty: 3 }], note: 'extra chutney', key: ck(), payNow: 'cash' });
    assert.equal(r.status, 201);
    const pj = await r.json(); assert.ok(pj.ticket > 0);
    st = await (await get('/dash/api/state')).json();
    const prow = st.orders.find((x) => x.id === pj.orderId);
    assert.equal(prow.order_type, 'parcel'); assert.equal(prow.table_no, null); assert.equal(prow.customer_name, 'Rahul');
    assert.equal(prow.total_paise, dish.price_paise * 3);   // priced by the server
    assert.equal(prow.pay_method, 'cash'); assert.ok(prow.paid_at);
    const dkey = ck();
    r = await co({ type: 'dine_in', table: 2, items: [{ id: dish.id, qty: 1 }], key: dkey });
    assert.equal(r.status, 201); const dj = await r.json();
    assert.equal((await co({ type: 'dine_in', table: 2, items: [{ id: dish.id, qty: 1 }], key: dkey })).status, 200);   // double-click is safe
    // validation and tampering
    assert.equal((await co({ type: 'dine_in', table: 999, items: [{ id: dish.id, qty: 1 }], key: ck() })).status, 400);
    assert.equal((await co({ type: 'dine_in', items: [{ id: dish.id, qty: 1 }], key: ck() })).status, 400);
    assert.equal((await co({ type: 'parcel', table: 2, items: [{ id: dish.id, qty: 1 }], key: ck() })).status, 400);
    assert.equal((await co({ type: 'parcel', items: [{ id: dish.id, qty: 1 }], key: ck(), total: 1 })).status, 400);
    assert.equal((await co({ type: 'parcel', items: [{ id: dish.id, qty: 1 }], key: ck(), payNow: 'bitcoin' })).status, 400);
    assert.equal((await co({ type: 'parcel', items: [{ id: 99999, qty: 1 }], key: ck() })).status, 422);
    assert.equal((await co({ type: 'parcel', items: [{ id: dish.id, qty: 500 }], key: ck() })).status, 400);
    // payment at the counter: valid once, with a valid method
    assert.equal((await authPost('/dash/api/mark-paid', { id: dj.orderId, method: 'bitcoin' })).status, 400);
    assert.equal((await authPost('/dash/api/mark-paid', { id: dj.orderId, method: 'upi' })).status, 200);
    assert.equal((await authPost('/dash/api/mark-paid', { id: dj.orderId, method: 'cash' })).status, 409);
    // kitchen flow for the parcel: new -> cooking -> ready -> given; then it is frozen
    for (const next of ['preparing', 'ready', 'served']) assert.equal((await authPost('/dash/api/order-status', { id: pj.orderId, status: next })).status, 200);
    assert.equal((await authPost('/dash/api/order-status', { id: pj.orderId, status: 'ready' })).status, 409);
    // unpaid orders can be cancelled, paid ones cannot
    r = await co({ type: 'parcel', items: [{ id: dish.id, qty: 1 }], key: ck() });
    const cj = await r.json();
    assert.equal((await authPost('/dash/api/order-status', { id: cj.orderId, status: 'cancelled' })).status, 200);
    assert.equal((await authPost('/dash/api/order-status', { id: dj.orderId, status: 'cancelled' })).status, 409);
    // staff actions are accountable
    assert.ok((await owner.query("SELECT count(*)::int c FROM audit_log WHERE event IN ('counter_order.created','payment.counter','dash.order_status')")).rows[0].c >= 5);

    // logout clears the session cookie
    const out = await authPost('/dash/logout', {});
    assert.match(out.headers.get('set-cookie'), /Max-Age=0/);
    // unknown routes
    assert.equal((await fetch(b2 + '/admin')).status, 404);
    // audit chain still intact after everything above
    assert.equal((await owner.query('SELECT audit_verify() v')).rows[0].v, null);
  } finally { server2.close(); await db.end(); await owner.end(); }
});

test('demo server: guest tracking and online payment (demo gateway and Razorpay with a stubbed network)', { skip }, async () => {
  const { Pool } = require('pg');
  const { createServer } = require('../tools/dev-server.js');
  const db = new Pool({ connectionString: APP, max: 4 });
  const owner = new Pool({ connectionString: OWNER, max: 2 });
  const env = { TABLE_TOKEN_SECRET: 't'.repeat(48), PAYMENT_WEBHOOK_SECRET: 'p'.repeat(48), SESSION_SECRET: 's'.repeat(48), DASH_PASSWORD: 'owner-pass-123' };
  const mkOrder = async (total = 48000) => (await owner.query("INSERT INTO orders (table_no,total_paise,idempotency_key) VALUES (3,$1,$2) RETURNING id, ticket_no", [total, 'pay-' + crypto.randomUUID()])).rows[0];
  const start = async (opts) => { const sv = createServer({ db, env: { ...env, ...(opts.env || {}) }, baseUrl: opts.baseUrl || 'http://localhost:0', demoPayments: opts.demo, fetchImpl: opts.fetchImpl, trustProxy: !!opts.trustProxy });
    await new Promise((r) => sv.listen(0, '127.0.0.1', r)); return { sv, url: 'http://127.0.0.1:' + sv.address().port }; };
  const J = { 'Content-Type': 'application/json' };
  const jpost = (u, body, h = {}) => fetch(u, { method: 'POST', headers: { ...J, ...h }, body: JSON.stringify(body) });

  // ================= DEMO gateway =================
  const D = await start({ demo: true, baseUrl: 'http://localhost:0' });
  try {
    const o = await mkOrder(48000);
    // tracker + public status
    const tr = await fetch(D.url + '/t?o=' + o.id);
    assert.equal(tr.status, 200); assert.match(tr.headers.get('content-security-policy'), /nonce-/);
    let st = await (await fetch(D.url + '/api/order-status?id=' + o.id)).json();
    assert.deepEqual(st, { ticket: Number(o.ticket_no), status: 'received', paid: false, type: 'dine_in' });
    assert.equal((await fetch(D.url + '/api/order-status?id=nope')).status, 404);
    // pay-online: input checks
    assert.equal((await jpost(D.url + '/api/pay-online', { id: 'nope' })).status, 400);
    assert.equal((await jpost(D.url + '/api/pay-online', { id: crypto.randomUUID() })).status, 404);
    // a client-supplied amount is simply ignored: the page shows what the database says
    const p = await jpost(D.url + '/api/pay-online', { id: o.id, amount: 1, amount_paise: 1 });
    assert.equal(p.status, 200);
    const link = (await p.json()).url;
    assert.equal(link, 'http://localhost:0/pay/demo?o=' + o.id);
    const gw = await (await fetch(D.url + '/pay/demo?o=' + o.id)).text();
    assert.match(gw, /DEMO PAYMENT PAGE/); assert.match(gw, /\u20B9480/);
    // completing needs the JSON + header guard (no cross-site form posts) and moves the real workflow
    assert.equal((await fetch(D.url + '/pay/demo/complete', { method: 'POST', body: '{}' })).status, 403);
    const done = await jpost(D.url + '/pay/demo/complete', { id: o.id }, { 'X-Aegis': '1' });
    assert.equal(done.status, 200); assert.equal((await done.json()).ok, true);
    st = await (await fetch(D.url + '/api/order-status?id=' + o.id)).json();
    assert.equal(st.paid, true);
    assert.equal((await owner.query('SELECT pay_method FROM orders WHERE id=$1', [o.id])).rows[0].pay_method, 'online');
    assert.equal((await jpost(D.url + '/api/pay-online', { id: o.id })).status, 409);       // cannot pay twice
    const gwAgain = await fetch(D.url + '/pay/demo?o=' + o.id, { redirect: 'manual' });
    assert.equal(gwAgain.status, 302);
    // cancelled orders cannot be paid
    const c = await mkOrder(1000);
    await owner.query("UPDATE orders SET status='cancelled' WHERE id=$1", [c.id]);
    assert.equal((await jpost(D.url + '/api/pay-online', { id: c.id })).status, 409);
    // throttle: payment-link creation is rate limited per client
    let last = 0; for (let i = 0; i < 12; i++) last = (await jpost(D.url + '/api/pay-online', { id: 'bad' })).status;
    assert.equal(last, 429);
  } finally { D.sv.close(); }

  // ================= REAL Razorpay path (network stubbed) =================
  const calls = [];
  const okFetch = async (u, opt) => { calls.push({ u, opt }); return { ok: true, json: async () => ({ short_url: 'https://rzp.io/i/abc123' }) }; };
  const R = await start({ demo: false, baseUrl: 'https://shop.example.com', env: { RAZORPAY_KEY_ID: 'rzp_test_k', RAZORPAY_KEY_SECRET: 'sec_s' }, fetchImpl: okFetch });
  try {
    const o = await mkOrder(48000);
    const r = await jpost(R.url + '/api/pay-online', { id: o.id, amount: 1 });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).url, 'https://rzp.io/i/abc123');
    const sent = JSON.parse(calls[0].opt.body);
    assert.equal(calls[0].u, 'https://api.razorpay.com/v1/payment_links');
    assert.equal(sent.amount, 48000);                                   // from the database, not from the client's "amount: 1"
    assert.equal(sent.reference_id, o.id);
    assert.equal(sent.callback_url, 'https://shop.example.com/t?o=' + o.id);
    assert.equal(calls[0].opt.headers.Authorization, 'Basic ' + Buffer.from('rzp_test_k:sec_s').toString('base64'));
    // the demo gateway is OFF when real payments are on: nobody can "pay" for free
    assert.equal((await fetch(R.url + '/pay/demo?o=' + o.id)).status, 404);
    assert.equal((await jpost(R.url + '/pay/demo/complete', { id: o.id }, { 'X-Aegis': '1' })).status, 404);
    // the real confirmation arrives as a signed webhook and marks the order paid
    const body = Buffer.from(JSON.stringify({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: 'plink_1', reference_id: o.id, amount_paid: 48000, status: 'paid' } } } }));
    const hook = await fetch(R.url + '/api/pay-hook', { method: 'POST', headers: { ...J, 'x-razorpay-signature': S.hmacHex(env.PAYMENT_WEBHOOK_SECRET, body), 'x-razorpay-event-id': 'evt_' + crypto.randomUUID().slice(0, 12) }, body });
    assert.equal(hook.status, 200);
    assert.equal((await (await fetch(R.url + '/api/order-status?id=' + o.id)).json()).paid, true);
  } finally { R.sv.close(); }

  // a hostile or broken payment-provider response never turns into a redirect
  for (const [label, fetchImpl] of [
    ['evil redirect', async () => ({ ok: true, json: async () => ({ short_url: 'https://evil.example/pay' }) })],
    ['http redirect', async () => ({ ok: true, json: async () => ({ short_url: 'http://rzp.io/i/x' }) })],
    ['provider error', async () => ({ ok: false, json: async () => ({}) })],
    ['network down', async () => { throw new Error('ECONNRESET'); }]]) {
    const X = await start({ demo: false, env: { RAZORPAY_KEY_ID: 'k', RAZORPAY_KEY_SECRET: 's' }, fetchImpl });
    try {
      const o = await mkOrder(5000);
      const r = await jpost(X.url + '/api/pay-online', { id: o.id });
      assert.equal(r.status, 502, label); assert.deepEqual(await r.json(), { error: 'payment_unavailable' });
    } finally { X.sv.close(); }
  }

  // ================= tunnel / public-link safety =================
  const T = await start({ demo: true, baseUrl: 'https://abc.trycloudflare.com', trustProxy: true });
  const N = await start({ demo: true, baseUrl: 'http://localhost:0', trustProxy: false });
  try {
    await jpost(T.url + '/dash/login', { password: 'wrong-password' }, { 'X-Aegis': '1', 'CF-Connecting-IP': '198.51.100.23' });
    await jpost(N.url + '/dash/login', { password: 'wrong-password' }, { 'X-Aegis': '1', 'CF-Connecting-IP': '203.0.113.99' });
    const ips = (await owner.query("SELECT actor_ip FROM audit_log WHERE event='dash.login_failed' ORDER BY id DESC LIMIT 2")).rows.map((x) => x.actor_ip);
    assert.ok(ips.includes('198.51.100.23'), 'proxy header used when running behind the local tunnel');
    assert.ok(!ips.includes('203.0.113.99'), 'proxy header ignored when not behind a proxy (cannot be spoofed)');
    // the public hostname is an allowed Origin; any other site is not
    assert.equal((await jpost(T.url + '/dash/login', { password: 'owner-pass-123' }, { 'X-Aegis': '1', Origin: 'https://abc.trycloudflare.com' })).status, 200);
    assert.equal((await jpost(T.url + '/dash/login', { password: 'owner-pass-123' }, { 'X-Aegis': '1', Origin: 'https://evil.example' })).status, 403);
  } finally { T.sv.close(); N.sv.close(); await db.end(); await owner.end(); }
});
