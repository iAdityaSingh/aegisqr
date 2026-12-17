'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../lib/payments.js');
const oid = '11111111-1111-4111-8111-111111111111';
const base = { keyId: 'rzp_test_abc', keySecret: 'secret123', orderId: oid, ticket: 7, amountPaise: 48000, callbackUrl: 'https://shop.example/t?o=' + oid, nowSec: 1_800_000_000 };

test('payment link request: exact amount, order reference, expiry, basic auth', () => {
  const r = P.buildPaymentLinkRequest(base);
  assert.equal(r.url, 'https://api.razorpay.com/v1/payment_links');
  assert.equal(r.options.method, 'POST');
  const b = JSON.parse(r.options.body);
  assert.equal(b.amount, 48000); assert.equal(b.currency, 'INR');
  assert.equal(b.reference_id, oid);                       // how the webhook finds the order
  assert.equal(b.expire_by, 1_800_000_000 + 1800);
  assert.equal(b.accept_partial, false); assert.equal(b.callback_method, 'get');
  assert.equal(b.upi_link, undefined);
  assert.equal(r.options.headers.Authorization, 'Basic ' + Buffer.from('rzp_test_abc:secret123').toString('base64'));
  assert.ok(!r.options.body.includes('secret123'));        // the secret never goes into the body
});
test('payment link request: UPI-only flag, missing keys, silly amounts', () => {
  assert.equal(JSON.parse(P.buildPaymentLinkRequest({ ...base, upiOnly: true }).options.body).upi_link, true);
  assert.throws(() => P.buildPaymentLinkRequest({ ...base, keyId: '' }));
  assert.throws(() => P.buildPaymentLinkRequest({ ...base, amountPaise: 50 }));
  assert.throws(() => P.buildPaymentLinkRequest({ ...base, amountPaise: 99.5 }));
});
test('redirect safety: only https payment domains', () => {
  assert.equal(P.safePaymentUrl('https://rzp.io/i/abc'), 'https://rzp.io/i/abc');
  assert.ok(P.safePaymentUrl('https://pages.razorpay.com/pl_x'));
  for (const bad of ['http://rzp.io/x', 'https://evil.example/rzp.io', 'https://rzp.io.evil.example/x', 'https://notrazorpay.com/x', 'javascript:alert(1)', '//evil.example', '', null, undefined, 'data:text/html,x']) {
    assert.equal(P.safePaymentUrl(bad), null, String(bad));
  }
});
