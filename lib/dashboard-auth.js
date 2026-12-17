'use strict';
// Owner-dashboard authentication helpers: password check, signed session cookie, login rate limiter.
const crypto = require('crypto');

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
// Compare digests, not the strings: constant time and no length leak.
function passwordMatches(input, expected) {
  if (typeof input !== 'string' || typeof expected !== 'string' || expected.length < 8) return false;
  return crypto.timingSafeEqual(sha(input), sha(expected));
}

const hmac = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('hex');

function signSession(secret, ttlSec, nowSec) {
  if (typeof secret !== 'string' || secret.length < 32) throw new Error('SESSION_SECRET must be >= 32 chars');
  const now = nowSec === undefined ? Math.floor(Date.now() / 1000) : nowSec;
  const payload = Buffer.from(JSON.stringify({ e: now + ttlSec, n: crypto.randomBytes(8).toString('hex') })).toString('base64url');
  return payload + '.' + hmac(secret, payload);
}

function verifySession(cookie, secret, nowSec) {
  if (typeof cookie !== 'string' || cookie.length > 200 || typeof secret !== 'string' || secret.length < 32) return false;
  const parts = cookie.split('.');
  if (parts.length !== 2) return false;
  const good = hmac(secret, parts[0]);
  const a = Buffer.from(good), b = Buffer.from(parts[1]);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  try {
    const d = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    const now = nowSec === undefined ? Math.floor(Date.now() / 1000) : nowSec;
    return Number.isInteger(d.e) && d.e > now;
  } catch (e) { return false; }
}

function makeRateLimiter({ max, windowMs }) {
  const hits = new Map();
  return {
    check(key, now = Date.now()) {
      const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
      if (arr.length >= max) { hits.set(key, arr); return { ok: false, retryAfter: Math.ceil((windowMs - (now - arr[0])) / 1000) }; }
      arr.push(now); hits.set(key, arr); return { ok: true };
    },
    reset(key) { hits.delete(key); },
  };
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}
module.exports = { passwordMatches, signSession, verifySession, makeRateLimiter, parseCookies };
