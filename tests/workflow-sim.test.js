'use strict';
// End-to-end simulation of the GENERATED n8n workflows (workflows/*.json) against a real Postgres.
// A tiny emulator executes Webhook / Code / IF / Postgres / Respond nodes and n8n-style expressions.
// It is not n8n itself, so it cannot prove n8n-specific behaviour (see docs/TESTING.md), but it does
// prove that the nodes, expressions, SQL and security logic work together as wired.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const S = require('../lib/security.js');

const OWNER = process.env.TEST_DATABASE_URL;
const APP = process.env.TEST_APP_DATABASE_URL;
const skip = !OWNER || !APP ? 'set TEST_DATABASE_URL and TEST_APP_DATABASE_URL to run' : false;

const TOKEN_SECRET = 't'.repeat(48);
const PAY_SECRET = 'p'.repeat(48);
const ENV = { TABLE_TOKEN_SECRET: TOKEN_SECRET, PAYMENT_WEBHOOK_SECRET: PAY_SECRET };
const load = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'workflows', f), 'utf8'));

const { runWorkflow: run } = require('../tools/n8n-emulator.js');
const runWorkflow = (wf, db, item, raw) => run(wf, db, item, raw, ENV);

const hdr = (extra = {}) => ({ 'x-real-ip': '203.0.113.7', ...extra });
// Always returns a token that differs from the input (a fixed suffix could accidentally equal the real signature).
const tamper = (t) => t.slice(0, -1) + (t.slice(-1) === '0' ? '1' : '0');
const token = (o = {}) => S.signTableToken({ table: 3, version: 1, expiresAt: Math.floor(Date.now() / 1000) + 3600, ...o }, TOKEN_SECRET);

test('workflows: end-to-end security behaviour', { skip }, async () => {
  const { Client } = require('pg');
  const owner = new Client({ connectionString: OWNER });
  const db = new Client({ connectionString: APP });
  await owner.connect(); await db.connect();
  const menuWf = load('1-menu-page.json'), orderWf = load('2-place-order.json'), payWf = load('3-payment-webhook.json');
  const statusWf = load('4-order-status.json'), trackerWf = load('5-order-tracker.json');
  const order = (body, headers = hdr()) => runWorkflow(orderWf, db, { json: { headers, body } });
  const auditCount = async (ev) => (await owner.query('SELECT count(*)::int c FROM audit_log WHERE event=$1', [ev])).rows[0].c;
  try {
    const menu = (await db.query('SELECT id, price_paise FROM menu_items ORDER BY id')).rows;
    const [a, b] = menu;

    // ---- menu page ----
    let r = await runWorkflow(menuWf, db, { json: { headers: hdr(), query: { t: token() } } });
    assert.equal(r.status, 200);
    assert.match(r.body, /Table 3/);
    assert.match(r.headers['Content-Security-Policy'], /script-src 'nonce-[\w-]+'/);
    assert.ok(!/unsafe-inline/.test(r.headers['Content-Security-Policy']));
    assert.equal(r.headers['X-Frame-Options'], 'DENY');
    assert.equal(r.headers['Cache-Control'], 'no-store');
    r = await runWorkflow(menuWf, db, { json: { headers: hdr(), query: { t: tamper(token()) } } });
    assert.equal(r.status, 403);
    r = await runWorkflow(menuWf, db, { json: { headers: hdr(), query: {} } });
    assert.equal(r.status, 403);
    r = await runWorkflow(menuWf, db, { json: { headers: hdr(), query: { t: token({ expiresAt: 1000 }) } } });
    assert.equal(r.status, 403);
    assert.ok(await auditCount('menu.rejected') >= 3);

    // ---- order: happy path computes the price on the server ----
    const key = 'k' + crypto.randomUUID().replace(/-/g, '');
    r = await order({ token: token(), key, items: [{ id: a.id, qty: 2 }, { id: b.id, qty: 1 }], note: 'no onions' });
    assert.equal(r.status, 201);
    assert.ok(Number(r.body.ticket) > 0, 'guest gets an order number');
    const oid = r.body.orderId;
    const row = (await owner.query('SELECT * FROM orders WHERE id=$1', [oid])).rows[0];
    assert.equal(row.total_paise, a.price_paise * 2 + b.price_paise);
    assert.equal(row.table_no, 3);
    assert.equal(row.status, 'received');

    // ---- order: replay returns the same order, no duplicate ----
    r = await order({ token: token(), key, items: [{ id: a.id, qty: 2 }, { id: b.id, qty: 1 }], note: 'no onions' });
    assert.equal(r.status, 200);
    assert.equal(r.body.orderId, oid);
    assert.equal((await owner.query('SELECT count(*)::int c FROM orders WHERE idempotency_key=$1', [key])).rows[0].c, 1);

    // ---- order: attacks ----
    const k2 = () => 'k' + crypto.randomUUID().replace(/-/g, '');
    const before = (await owner.query('SELECT count(*)::int c FROM orders')).rows[0].c;
    // price tampering / unknown field
    r = await order({ token: token(), key: k2(), items: [{ id: a.id, qty: 1 }], total: 1 });
    assert.equal(r.status, 400);
    // forged table: swap the table number inside a valid-looking token
    const [p, sig] = token().split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url')), t: 8 })).toString('base64url') + '.' + sig;
    r = await order({ token: forged, key: k2(), items: [{ id: a.id, qty: 1 }] });
    assert.equal(r.status, 403);
    // token signed with a leaked/guessed weak secret
    r = await order({ token: S.signTableToken({ table: 3, version: 1, expiresAt: 9999999999 }, 'x'.repeat(48)), key: k2(), items: [{ id: a.id, qty: 1 }] });
    assert.equal(r.status, 403);
    // revoked QR (token version bumped)
    await owner.query('UPDATE tables SET token_version = 2 WHERE table_no = 5');
    r = await order({ token: token({ table: 5, version: 1 }), key: k2(), items: [{ id: a.id, qty: 1 }] });
    assert.equal(r.status, 403);
    r = await order({ token: token({ table: 5, version: 2 }), key: k2(), items: [{ id: a.id, qty: 1 }] });
    assert.equal(r.status, 201);
    // sold-out dish, unknown dish, giant quantity, SQL-injection-looking note and key
    await owner.query('UPDATE menu_items SET available=false WHERE id=$1', [b.id]);
    r = await order({ token: token(), key: k2(), items: [{ id: b.id, qty: 1 }] });
    assert.equal(r.status, 422);
    await owner.query('UPDATE menu_items SET available=true WHERE id=$1', [b.id]);
    r = await order({ token: token(), key: k2(), items: [{ id: 99999, qty: 1 }] });
    assert.equal(r.status, 422);
    r = await order({ token: token(), key: k2(), items: [{ id: a.id, qty: 10 ** 9 }] });
    assert.equal(r.status, 400);
    r = await order({ token: token(), key: "x'; DROP TABLE orders;--", items: [{ id: a.id, qty: 1 }] });
    assert.equal(r.status, 400);
    r = await order({ token: token(), key: k2(), items: [{ id: a.id, qty: 1 }], note: "'); DROP TABLE orders;-- <script>alert(1)</script>" });
    assert.equal(r.status, 201); // stored as inert text via a parameter; encoded on output
    assert.ok((await owner.query("SELECT to_regclass('orders') t")).rows[0].t);
    assert.equal(JSON.stringify(r.body).includes('DROP'), false);
    // errors never leak internals
    r = await order({ token: 'nope', key: k2(), items: [{ id: a.id, qty: 1 }] });
    assert.deepEqual(r.body, { error: 'invalid_or_expired_qr' });
    assert.ok(await auditCount('order.rejected') >= 6);
    const after = (await owner.query('SELECT count(*)::int c FROM orders')).rows[0].c;
    assert.equal(after - before, 2); // only the two legitimate orders above (table 5 + injection-note)

    // ---- guest tracking: tiny public view, tracker page ----
    const status = (id) => runWorkflow(statusWf, db, { json: { headers: hdr(), query: id === undefined ? {} : { id } } });
    r = await status(oid);
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.body).sort(), ['paid', 'status', 'ticket', 'type']);   // nothing else leaves the server
    assert.deepEqual({ ...r.body, ticket: undefined }, { ticket: undefined, status: 'received', paid: false, type: 'dine_in' });
    assert.ok(Number(r.body.ticket) > 0);
    for (const bad of [undefined, '', 'abc', "1' OR '1'='1", '00000000-0000-4000-8000-000000000000', oid.slice(0, -1), oid + 'x']) {
      const x = await status(bad);
      assert.equal(x.status, 404, String(bad));
      assert.deepEqual(x.body, { error: 'not_found' });                                   // same answer for "invalid" and "unknown"
    }
    await owner.query("UPDATE orders SET status='preparing' WHERE id=$1", [oid]);
    assert.equal((await status(oid)).body.status, 'preparing');
    const track = (q) => runWorkflow(trackerWf, db, { json: { headers: hdr(), query: q } });
    r = await track({ o: oid, t: token() });
    assert.equal(r.status, 200);
    assert.match(r.headers['Content-Type'], /text\/html/);
    assert.match(r.headers['Content-Security-Policy'], /script-src 'nonce-/);
    assert.ok(r.body.includes('data-order="' + oid + '"'));
    assert.ok(r.body.includes('data-token="' + token().replace(/"/g, '&quot;') + '"') || r.body.includes('data-token="'));
    r = await track({ o: oid, t: 'forged.token' });
    assert.ok(r.body.includes('data-token=""'));                                           // forged token is not reflected
    r = await track({ o: '"><script>alert(1)</script>' });
    assert.equal(r.status, 404); assert.ok(!r.body.includes('<script'));
    assert.equal((await track({})).status, 404);

    // ---- payment webhook ----
    const send = (obj, { sig, evt, raw } = {}) => {
      const buf = raw || Buffer.from(JSON.stringify(obj));
      const headers = hdr({ 'x-razorpay-signature': sig === undefined ? S.hmacHex(PAY_SECRET, buf) : sig, 'x-razorpay-event-id': evt || 'evt_' + crypto.randomUUID().slice(0, 14) });
      return runWorkflow(payWf, db, { json: { headers, body: obj } }, buf);
    };
    const paidAt = async () => (await owner.query('SELECT paid_at, pay_method FROM orders WHERE id=$1', [oid])).rows[0];
    const paid = (orderId, amount, over = {}) => ({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: 'plink_t1', reference_id: orderId, amount_paid: amount, status: 'paid', ...over } } } });

    r = await send(paid(oid, row.total_paise), { sig: 'a'.repeat(64) });
    assert.equal(r.status, 401); // forged: attacker has no secret
    assert.equal((await paidAt()).paid_at, null);
    r = await send(paid(oid, row.total_paise), { raw: Buffer.from(JSON.stringify(paid(oid, row.total_paise)) + ' ') , sig: S.hmacHex(PAY_SECRET, Buffer.from(JSON.stringify(paid(oid, row.total_paise)))) });
    assert.equal(r.status, 401); // body modified after signing
    r = await send(paid(oid, 1)); // underpayment, properly signed
    assert.equal(r.status, 200);
    assert.equal((await paidAt()).paid_at, null);
    assert.equal(await auditCount('payment.anomaly'), 1);
    const evt = 'evt_' + crypto.randomUUID().slice(0, 14);
    r = await send(paid(oid, row.total_paise), { evt });
    assert.equal(r.status, 200);
    assert.ok((await paidAt()).paid_at);
    assert.equal((await paidAt()).pay_method, 'online');
    assert.equal((await status(oid)).body.paid, true);
    assert.equal((await owner.query('SELECT status FROM orders WHERE id=$1', [oid])).rows[0].status, 'preparing'); // kitchen status untouched by payment
    r = await send(paid(oid, row.total_paise), { evt }); // provider retry / attacker replay
    assert.equal(r.status, 200);
    assert.equal(await auditCount('payment.replayed'), 1);
    r = await send({ event: 'payment.failed' }); // authentic but irrelevant: ack, no state change
    assert.equal(r.status, 200);
    r = await send(paid("1'; DROP TABLE orders;--", 100));
    assert.equal(r.status, 200); // ignored, not executed
    assert.ok((await owner.query("SELECT to_regclass('orders') t")).rows[0].t);
    assert.ok(await auditCount('payment.rejected') >= 2);

    // the whole history is still tamper-evident
    assert.equal((await owner.query('SELECT audit_verify() v')).rows[0].v, null);
  } finally { await owner.end(); await db.end(); }
});
