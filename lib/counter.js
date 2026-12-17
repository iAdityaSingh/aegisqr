'use strict';
// Validation for orders typed in by staff at the counter (dine-in or parcel).
// Prices are still never accepted from the client: the server prices every line from the database.
const S = require('./security.js');

const PAY = ['cash', 'upi', 'card'];

function validateCounterOrder(body) {
  const bad = (reason) => ({ ok: false, status: 400, reason, publicError: 'invalid_request' });
  if (!body || typeof body !== 'object' || Array.isArray(body)) return bad('body_not_object');
  const allowed = new Set(['type', 'table', 'name', 'items', 'note', 'key', 'payNow']);
  for (const k of Object.keys(body)) if (!allowed.has(k)) return bad('unexpected_field');
  if (body.type !== 'dine_in' && body.type !== 'parcel') return bad('bad_type');
  let table = null;
  if (body.type === 'dine_in') {
    if (!Number.isInteger(body.table) || body.table < 1 || body.table > S.LIMITS.MAX_TABLE) return bad('bad_table');
    table = body.table;
  } else if (body.table !== undefined && body.table !== null) return bad('parcel_has_table');
  let name = '';
  if (body.name !== undefined && body.name !== null && body.name !== '') {
    const n = S.sanitizeNote(body.name);
    if (!n.ok || n.value.length > 40) return bad('bad_name');
    name = n.value;
  }
  let payNow = null;
  if (body.payNow !== undefined && body.payNow !== null) {
    if (!PAY.includes(body.payNow)) return bad('bad_pay_method');
    payNow = body.payNow;
  }
  // items, note and idempotency key: same strict rules as guest orders
  const v = S.validateOrderInput({ token: '-', key: body.key, items: body.items, note: body.note });
  if (!v.ok) return v;
  return { ok: true, type: body.type, table, name, items: v.items, note: v.note, key: v.key, payNow };
}
module.exports = { validateCounterOrder, PAY };
