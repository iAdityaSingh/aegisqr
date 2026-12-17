'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const S = require('../lib/security.js');

const SECRET = 'a'.repeat(40);
const NOW = 1_800_000_000;
const good = () => S.signTableToken({ table: 7, version: 1, expiresAt: NOW + 3600 }, SECRET);

test('table token: valid token verifies', () => {
  const r = S.verifyTableToken(good(), SECRET, NOW);
  assert.deepEqual(r, { ok: true, table: 7, version: 1 });
});

test('table token: tampering with the table number is rejected', () => {
  const [p, sig] = good().split('.');
  const d = JSON.parse(Buffer.from(p, 'base64url').toString());
  d.t = 1; // guest tries to order as another table
  const forged = Buffer.from(JSON.stringify(d)).toString('base64url') + '.' + sig;
  assert.equal(S.verifyTableToken(forged, SECRET, NOW).reason, 'bad_signature');
});

test('table token: wrong secret, expired, malformed, oversized', () => {
  assert.equal(S.verifyTableToken(good(), 'b'.repeat(40), NOW).reason, 'bad_signature');
  assert.equal(S.verifyTableToken(good(), SECRET, NOW + 7200).reason, 'expired');
  for (const t of ['', 'abc', 'a.b.c', null, undefined, 42, {}]) {
    assert.equal(S.verifyTableToken(t, SECRET, NOW).ok, false);
  }
  assert.equal(S.verifyTableToken('x'.repeat(301), SECRET, NOW).reason, 'malformed');
});

test('table token: validly signed but nonsense payload is rejected', () => {
  const p = Buffer.from(JSON.stringify({ t: -5, v: 1, e: NOW + 10 })).toString('base64url');
  const tok = p + '.' + S.hmacHex(SECRET, p);
  assert.equal(S.verifyTableToken(tok, SECRET, NOW).reason, 'malformed');
});

test('weak or missing secrets are refused', () => {
  assert.throws(() => S.verifyTableToken(good(), 'short', NOW));
  assert.throws(() => S.signTableToken({ table: 1, version: 1, expiresAt: 1 }, undefined));
  assert.throws(() => S.verifyWebhookSignature(Buffer.from('{}'), 'x', ''));
});

const key = 'k'.repeat(20);
test('order input: happy path merges duplicate lines', () => {
  const r = S.validateOrderInput({ token: 't', key, items: [{ id: 1, qty: 2 }, { id: 1, qty: 3 }, { id: 2, qty: 1 }], note: 'no onions' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.items, [{ id: 1, qty: 5 }, { id: 2, qty: 1 }]);
});

test('order input: client-supplied price or unknown fields are rejected', () => {
  const r = S.validateOrderInput({ token: 't', key, items: [{ id: 1, qty: 1, price: 1 }] });
  assert.equal(r.ok, true); // extra item fields are ignored, never read
  assert.equal(r.items[0].price, undefined);
  assert.equal(S.validateOrderInput({ token: 't', key, items: [{ id: 1, qty: 1 }], total: 1 }).reason, 'unexpected_field');
  assert.equal(S.validateOrderInput({ token: 't', key, items: [{ id: 1, qty: 1 }], __proto__x: 1 }).reason, 'unexpected_field');
});

test('order input: bad quantities, ids, keys, shapes', () => {
  const base = { token: 't', key };
  for (const items of [[], 'x', [{ id: 1, qty: 0 }], [{ id: 1, qty: -1 }], [{ id: 1, qty: 21 }], [{ id: 1.5, qty: 1 }], [{ id: '1', qty: 1 }], [{ id: 1, qty: '1' }], [null],
    [{ id: 1, qty: 15 }, { id: 1, qty: 15 }], Array.from({ length: 31 }, (_, i) => ({ id: i + 1, qty: 1 }))]) {
    assert.equal(S.validateOrderInput({ ...base, items }).ok, false, JSON.stringify(items).slice(0, 60));
  }
  assert.equal(S.validateOrderInput({ token: 't', key: 'short', items: [{ id: 1, qty: 1 }] }).reason, 'bad_idempotency_key');
  assert.equal(S.validateOrderInput(null).ok, false);
  assert.equal(S.validateOrderInput([]).ok, false);
});

test('note sanitising: control chars, bidi, length', () => {
  assert.equal(S.sanitizeNote('a\r\nb\u202Ec').value, 'a b c');
  assert.equal(S.sanitizeNote('x'.repeat(201)).ok, false);
  assert.equal(S.sanitizeNote({}).ok, false);
  assert.equal(S.sanitizeNote(undefined).value, '');
});

const menu = [
  { id: 1, price_paise: 12500, available: true },
  { id: 2, price_paise: 9900, available: true },
  { id: 3, price_paise: 5000, available: false },
];
test('pricing: total is computed server-side in integer paise', () => {
  const r = S.priceOrder([{ id: 1, qty: 2 }, { id: 2, qty: 1 }], menu);
  assert.equal(r.ok, true);
  assert.equal(r.total, 34900);
  assert.deepEqual(r.lines[0], { item_id: 1, qty: 2, price: 12500 });
});
test('pricing: unknown, sold-out, and absurd orders are rejected', () => {
  assert.equal(S.priceOrder([{ id: 99, qty: 1 }], menu).reason, 'unknown_item');
  assert.equal(S.priceOrder([{ id: 3, qty: 1 }], menu).reason, 'item_unavailable');
  const rich = [{ id: 1, price_paise: 400000, available: true }];
  assert.equal(S.priceOrder([{ id: 1, qty: 20 }], rich).reason, 'total_out_of_range');
  assert.equal(S.priceOrder([{ id: 1, qty: 1 }], [{ id: 1, price_paise: 'abc', available: true }]).ok, false);
  assert.equal(S.priceOrder([{ id: 1, qty: 1 }], [{ id: 1, price_paise: 10, available: 'true' }]).ok, false);
});

test('webhook signature: raw-body HMAC, constant time, case-insensitive hex', () => {
  const raw = Buffer.from('{"event":"payment_link.paid"}');
  const sig = S.hmacHex(SECRET, raw);
  assert.equal(S.verifyWebhookSignature(raw, sig, SECRET), true);
  assert.equal(S.verifyWebhookSignature(raw, sig.toUpperCase(), SECRET), true);
  assert.equal(S.verifyWebhookSignature(Buffer.from('{"event":"payment_link.paid" }'), sig, SECRET), false);
  assert.equal(S.verifyWebhookSignature(raw, 'deadbeef', SECRET), false);
  assert.equal(S.verifyWebhookSignature(raw, undefined, SECRET), false);
  assert.equal(S.verifyWebhookSignature('not a buffer', sig, SECRET), false);
});

const oid = crypto.randomUUID();
const ev = (over = {}) => ({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: 'plink_abc123', reference_id: oid, amount_paid: 34900, status: 'paid', ...over } } } });
test('payment parsing: valid, wrong event, bad reference, bad amount, replayable event id', () => {
  const ok = S.parsePaymentLinkPaid(ev(), 'evt_12345678');
  assert.equal(ok.ok, true);
  assert.equal(ok.orderId, oid);
  assert.equal(ok.amountPaise, 34900);
  assert.equal(S.parsePaymentLinkPaid({ event: 'payment.failed' }, 'evt_12345678').reason, 'ignored_event');
  assert.equal(S.parsePaymentLinkPaid(ev({ reference_id: "1'; DROP TABLE orders;--" }), 'evt_12345678').reason, 'bad_reference');
  assert.equal(S.parsePaymentLinkPaid(ev({ amount_paid: -1 }), 'evt_12345678').reason, 'bad_amount');
  assert.equal(S.parsePaymentLinkPaid(ev({ amount_paid: 1.5 }), 'evt_12345678').reason, 'bad_amount');
  assert.equal(S.parsePaymentLinkPaid(ev({ status: 'created' }), 'evt_12345678').reason, 'not_paid');
  assert.equal(S.parsePaymentLinkPaid(ev(), undefined).reason, 'bad_event_id');
  assert.equal(S.parsePaymentLinkPaid(null, 'evt_12345678').ok, false);
  assert.equal(S.parsePaymentLinkPaid({ event: 'payment_link.paid' }, 'evt_12345678').reason, 'malformed_payload');
});

test('menu page: hostile dish data cannot inject markup or script', () => {
  const evil = [{ id: 1, name: '<img src=x onerror=alert(1)>', description: '"><script>alert(2)</script>', category: "x'><svg onload=alert(3)>", price_paise: 100, available: true, allergens: '</small><b>' }];
  const nonce = 'N0NCE';
  const html = S.buildMenuHtml(evil, '7<script>', 'tok"onmouseover="alert(4)', nonce);
  assert.ok(!/<img src=x/.test(html));
  assert.ok(!/<svg onload/.test(html));
  assert.ok(!html.includes('"><script>alert(2)'));
  assert.ok(!html.includes('<script>alert'));
  assert.ok(!html.includes('tok"onmouseover'));
  // exactly one script tag, and it carries our nonce
  assert.equal((html.match(/<script/g) || []).length, 1);
  assert.ok(html.includes('<script nonce="N0NCE">'));
});

test('CSP: no unsafe-inline / unsafe-eval, framing and base tag blocked', () => {
  const csp = S.cspHeader('abc');
  assert.ok(!/unsafe-/.test(csp));
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /base-uri 'none'/);
});

test('sold-out dishes render without an order button', () => {
  const html = S.buildMenuHtml([{ id: 3, name: 'Soup', category: 'A', price_paise: 500, available: false }], 1, 't', 'n');
  assert.ok(html.includes('Sold out'));
  assert.ok(!html.includes('data-act="plus"'));
});

test('tracker page: hostile values cannot inject markup; uses nonce CSP and no innerHTML', () => {
  const html = S.buildTrackerHtml('"><script>alert(1)</script>', 'tok"onmouseover="alert(2)', 'N0NCE');
  assert.ok(!html.includes('<script>alert'));
  assert.ok(!html.includes('tok"onmouseover'));
  assert.equal((html.match(/<script/g) || []).length, 1);
  assert.ok(html.includes('<script nonce="N0NCE">'));
  assert.ok(!html.includes('innerHTML'));
  assert.ok(!/ on[a-z]+=/.test(html));      // no inline event handlers
  assert.ok(!/ style=/.test(html));         // no style attributes (CSP forbids them)
  assert.ok(html.includes('data-order="&quot;&gt;&lt;script&gt;'));
});

test('menu page redirects to the tracker after ordering', () => {
  const html = S.buildMenuHtml([{ id: 1, name: 'A', category: 'C', price_paise: 100, available: true }], 1, 't', 'N');
  assert.ok(html.includes("'/t?o='+encodeURIComponent(x.j.orderId)"));
});
