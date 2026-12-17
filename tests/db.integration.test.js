'use strict';
// Runs only when TEST_DATABASE_URL (owner) and TEST_APP_DATABASE_URL (aegis_app role) are set.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const Q = require('../lib/queries.js');

const OWNER = process.env.TEST_DATABASE_URL;
const APP = process.env.TEST_APP_DATABASE_URL;
const skip = !OWNER || !APP ? 'set TEST_DATABASE_URL and TEST_APP_DATABASE_URL to run' : false;

test('database: constraints, idempotency, least privilege, audit chain', { skip }, async () => {
  const { Client } = require('pg');
  const owner = new Client({ connectionString: OWNER });
  const app = new Client({ connectionString: APP });
  await owner.connect(); await app.connect();
  try {
    // table check
    assert.equal((await app.query(Q.TABLE_CHECK, [3, 1])).rows[0].valid, true);
    assert.equal((await app.query(Q.TABLE_CHECK, [3, 2])).rows[0].valid, false); // wrong token version
    assert.equal((await app.query(Q.TABLE_CHECK, [999, 1])).rows[0].valid, false);

    // menu
    const page = (await app.query(Q.MENU_PAGE)).rows;
    assert.ok(page.length >= 5 && page[0].category === 'Starters');
    const ids = page.slice(0, 2).map((r) => r.id);
    const menu = (await app.query(Q.MENU_FOR_ORDER, ['{' + ids.join(',') + '}'])).rows;
    assert.equal(menu.length, 2);

    // order insert + idempotent replay
    const key = 'test-' + crypto.randomUUID();
    const lines = JSON.stringify(ids.map((id) => ({ item_id: id, qty: 2, price: 1000 })));
    const a = (await app.query(Q.INSERT_ORDER, [3, 4000, 'no onions', key, lines])).rows[0];
    assert.equal(a.inserted, true);
    const b = (await app.query(Q.INSERT_ORDER, [3, 4000, 'no onions', key, lines])).rows[0];
    assert.equal(b.inserted, false);
    assert.equal(b.id, a.id);
    assert.equal((await owner.query('SELECT count(*)::int c FROM order_items WHERE order_id=$1', [a.id])).rows[0].c, 2);

    // payment: wrong amount is flagged, right amount marks paid, replay is a no-op
    const evt = 'evt_' + crypto.randomUUID().slice(0, 12);
    let r = (await app.query(Q.RECORD_PAYMENT, [evt + 'a', a.id, 1, 'plink_x'])).rows[0];
    assert.deepEqual(r, { new_event: 1, marked_paid: 0 });
    r = (await app.query(Q.RECORD_PAYMENT, [evt + 'b', a.id, 4000, 'plink_x'])).rows[0];
    assert.deepEqual(r, { new_event: 1, marked_paid: 1 });
    r = (await app.query(Q.RECORD_PAYMENT, [evt + 'b', a.id, 4000, 'plink_x'])).rows[0];
    assert.deepEqual(r, { new_event: 0, marked_paid: 0 }); // replay
    r = (await app.query(Q.RECORD_PAYMENT, [evt + 'c', crypto.randomUUID(), 4000, 'plink_x'])).rows[0];
    assert.deepEqual(r, { new_event: 1, marked_paid: 0 }); // unknown order recorded, not applied

    // least privilege: app role cannot tamper
    await assert.rejects(app.query('UPDATE orders SET total_paise = 1 WHERE id = $1', [a.id]), /permission denied/);
    await assert.rejects(app.query('UPDATE menu_items SET price_paise = 1'), /permission denied/);
    await assert.rejects(app.query('DELETE FROM orders'), /permission denied/);
    await assert.rejects(app.query('DELETE FROM audit_log'), /permission denied/);
    await assert.rejects(app.query('DROP TABLE orders'), /must be owner/);
    // DB-level constraints
    await assert.rejects(app.query(Q.INSERT_ORDER, [3, 0, '', 'k' + key, lines]), /check constraint/);
    await assert.rejects(app.query(Q.INSERT_ORDER, [3, 100, 'x'.repeat(201), 'z' + key, lines]), /check constraint/);

    // ---- counter / parcel orders and the separate payment state ----
    const cl = JSON.stringify(ids.map((id) => ({ item_id: id, qty: 1, price: 1000 })));
    const pk = 'p-' + crypto.randomUUID();
    const parcel = (await app.query(Q.COUNTER_ORDER, ['parcel', null, 'Rahul', 2000, '', pk, cl, 'cash'])).rows[0];
    assert.equal(parcel.inserted, true);
    const prow = (await owner.query('SELECT * FROM orders WHERE id=$1', [parcel.id])).rows[0];
    assert.equal(prow.order_type, 'parcel'); assert.equal(prow.table_no, null);
    assert.equal(prow.pay_method, 'cash'); assert.ok(prow.paid_at); assert.equal(prow.status, 'received');
    assert.equal((await app.query(Q.COUNTER_ORDER, ['parcel', null, 'Rahul', 2000, '', pk, cl, 'cash'])).rows[0].inserted, false); // replay
    assert.ok(Number((await app.query(Q.COUNTER_ORDER, ['dine_in', 2, '', 2000, '', 'd-' + crypto.randomUUID(), cl, null])).rows[0].ticket_no) > Number(parcel.ticket_no)); // numbers keep increasing
    // database refuses impossible orders even if the app had a bug
    await assert.rejects(app.query(Q.COUNTER_ORDER, ['dine_in', null, '', 2000, '', 'x1-' + crypto.randomUUID(), cl, null]), /orders_type_table/);
    await assert.rejects(app.query(Q.COUNTER_ORDER, ['parcel', 3, '', 2000, '', 'x2-' + crypto.randomUUID(), cl, null]), /orders_type_table/);
    await assert.rejects(app.query(Q.COUNTER_ORDER, ['takeaway', null, '', 2000, '', 'x3-' + crypto.randomUUID(), cl, null]), /check constraint/);
    await assert.rejects(app.query(Q.COUNTER_ORDER, ['parcel', null, 'n'.repeat(41), 2000, '', 'x4-' + crypto.randomUUID(), cl, null]), /check constraint/);
    const fresh = (await app.query(Q.COUNTER_ORDER, ['parcel', null, '', 2000, '', 'f-' + crypto.randomUUID(), cl, null])).rows[0];
    await assert.rejects(owner.query('UPDATE orders SET paid_at = now() WHERE id = $1', [fresh.id]), /orders_paid_consistent/); // paid needs a method
    // staff payment: only once, only valid methods, never on cancelled orders
    assert.equal((await app.query(Q.MARK_PAID, [fresh.id, 'upi'])).rows.length, 1);
    assert.equal((await app.query(Q.MARK_PAID, [fresh.id, 'cash'])).rows.length, 0);      // already paid
    assert.equal((await app.query(Q.MARK_PAID, [a.id, 'cash'])).rows.length, 0);          // paid earlier by webhook
    assert.equal((await app.query(Q.MARK_PAID, [crypto.randomUUID(), 'cash'])).rows.length, 0);
    const pay2 = (await app.query(Q.COUNTER_ORDER, ['parcel', null, '', 2000, '', 'm-' + crypto.randomUUID(), cl, null])).rows[0];
    assert.equal((await app.query(Q.MARK_PAID, [pay2.id, 'bitcoin'])).rows.length, 0);
    // kitchen flow and its guard rails
    assert.equal((await app.query(Q.SET_ORDER_STATUS, [pay2.id, 'preparing'])).rows.length, 1);
    assert.equal((await app.query(Q.SET_ORDER_STATUS, [pay2.id, 'paid'])).rows.length, 0);       // not a kitchen state
    assert.equal((await app.query(Q.SET_ORDER_STATUS, [pay2.id, 'served'])).rows.length, 1);
    assert.equal((await app.query(Q.SET_ORDER_STATUS, [pay2.id, 'ready'])).rows.length, 0);       // finished orders are frozen
    assert.equal((await app.query(Q.SET_ORDER_STATUS, [a.id, 'cancelled'])).rows.length, 0);      // paid orders cannot be cancelled
    const unpaid = (await app.query(Q.COUNTER_ORDER, ['parcel', null, '', 2000, '', 'c-' + crypto.randomUUID(), cl, null])).rows[0];
    assert.equal((await app.query(Q.SET_ORDER_STATUS, [unpaid.id, 'cancelled'])).rows.length, 1);
    assert.equal((await app.query(Q.MARK_PAID, [unpaid.id, 'cash'])).rows.length, 0);              // no payment on a cancelled order

    // audit chain: intact, append-only even for the owner, tamper-evident
    const au = (await app.query(Q.AUDIT, ['order.rejected', '203.0.113.9', JSON.stringify({ reason: 'bad_signature' }), 403, 'invalid_or_expired_qr'])).rows[0];
    assert.equal(au.http_status, 403); assert.equal(au.public_error, 'invalid_or_expired_qr');
    await app.query(Q.AUDIT, ['order.created', '203.0.113.9', '{}', 201, 'x']);
    assert.equal((await owner.query('SELECT audit_verify() v')).rows[0].v, null);
    await assert.rejects(owner.query("UPDATE audit_log SET event='x' WHERE id=$1", [au.id]), /append-only/);
    await assert.rejects(owner.query('TRUNCATE audit_log'), /append-only/);
    // simulate a privileged attacker bypassing triggers (inside a transaction that is rolled back,
    // so the shared test database stays intact for other tests)
    await owner.query('BEGIN');
    await owner.query('ALTER TABLE audit_log DISABLE TRIGGER audit_no_mutation');
    await owner.query("UPDATE audit_log SET detail='{\"reason\":\"edited\"}' WHERE id=$1", [au.id]);
    assert.equal(String((await owner.query('SELECT audit_verify() v')).rows[0].v), String(au.id));
    await owner.query('ROLLBACK');
    assert.equal((await owner.query('SELECT audit_verify() v')).rows[0].v, null);
  } finally {
    await owner.end(); await app.end();
  }
});
