'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../lib/dashboard-auth.js');
const SECRET = 's'.repeat(40);

test('password check: right, wrong, short expected, wrong types', () => {
  assert.equal(A.passwordMatches('correct horse', 'correct horse'), true);
  assert.equal(A.passwordMatches('correct horsf', 'correct horse'), false);
  assert.equal(A.passwordMatches('', 'correct horse'), false);
  assert.equal(A.passwordMatches('abc', 'abc'), false);        // refuse weak configured passwords
  assert.equal(A.passwordMatches(undefined, 'correct horse'), false);
  assert.equal(A.passwordMatches({ toString: () => 'correct horse' }, 'correct horse'), false);
});

test('session: valid, expired, tampered, wrong secret, junk', () => {
  const now = 1_800_000_000;
  const c = A.signSession(SECRET, 3600, now);
  assert.equal(A.verifySession(c, SECRET, now + 10), true);
  assert.equal(A.verifySession(c, SECRET, now + 4000), false);
  const [p, sig] = c.split('.');
  const forged = Buffer.from(JSON.stringify({ e: now + 999999, n: 'x' })).toString('base64url') + '.' + sig;
  assert.equal(A.verifySession(forged, SECRET, now + 10), false);
  assert.equal(A.verifySession(c, 'o'.repeat(40), now + 10), false);
  for (const j of ['', 'a.b.c', 'x', null, undefined, 'x'.repeat(300)]) assert.equal(A.verifySession(j, SECRET, now), false);
  assert.throws(() => A.signSession('short', 10));
});

test('rate limiter: blocks after max, recovers after window, reset works', () => {
  const rl = A.makeRateLimiter({ max: 3, windowMs: 1000 });
  for (let i = 0; i < 3; i++) assert.equal(rl.check('ip', 0).ok, true);
  const r = rl.check('ip', 10);
  assert.equal(r.ok, false); assert.ok(r.retryAfter >= 1);
  assert.equal(rl.check('other', 10).ok, true);      // per-key
  assert.equal(rl.check('ip', 1500).ok, true);       // window passed
  rl.reset('ip'); assert.equal(rl.check('ip', 1501).ok, true);
});

test('cookie parsing', () => {
  assert.deepEqual(A.parseCookies('a=1; sid=abc.def; z=9'), { a: '1', sid: 'abc.def', z: '9' });
  assert.deepEqual(A.parseCookies(undefined), {});
});
