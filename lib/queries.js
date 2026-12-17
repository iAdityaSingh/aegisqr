'use strict';
// All SQL used by the workflows. Parameterised ($1...) only: no string-built SQL anywhere.
// Embedded into workflows by tools/build-workflows.js and exercised by tests/db.integration.test.js.
module.exports = {
  TABLE_CHECK:
    'SELECT EXISTS (SELECT 1 FROM tables WHERE table_no = $1 AND token_version = $2 AND active) AS valid;',

  MENU_PAGE:
    'SELECT id, category, name, description, allergens, price_paise, (available AND active) AS available ' +
    'FROM menu_items WHERE active ORDER BY category_sort, category, sort, id;',

  MENU_FOR_ORDER:
    'SELECT id, price_paise, (available AND active) AS available FROM menu_items WHERE id = ANY($1::int[]);',

  // $1 table, $2 total_paise, $3 note, $4 idempotency key, $5 lines as JSON  (guest, dine-in)
  INSERT_ORDER:
    'WITH ins AS (' +
    ' INSERT INTO orders (table_no, total_paise, note, idempotency_key) VALUES ($1, $2, $3, $4)' +
    ' ON CONFLICT (idempotency_key) DO NOTHING RETURNING id, ticket_no' +
    '), oi AS (' +
    ' INSERT INTO order_items (order_id, item_id, qty, unit_price_paise)' +
    ' SELECT ins.id, x.item_id, x.qty, x.price FROM ins,' +
    ' jsonb_to_recordset($5::jsonb) AS x(item_id int, qty int, price int) RETURNING 1' +
    ') SELECT COALESCE((SELECT id FROM ins), (SELECT id FROM orders WHERE idempotency_key = $4)) AS id,' +
    ' COALESCE((SELECT ticket_no FROM ins), (SELECT ticket_no FROM orders WHERE idempotency_key = $4)) AS ticket_no,' +
    ' EXISTS (SELECT 1 FROM ins) AS inserted;',

  // $1 event, $2 ip, $3 detail JSON, $4 http status to echo, $5 public error code to echo
  AUDIT:
    'INSERT INTO audit_log (event, actor_ip, detail) VALUES ($1, $2, $3::jsonb) ' +
    'RETURNING id, $4::int AS http_status, $5::text AS public_error;',

  // $1 event id, $2 order id, $3 amount paise, $4 link id
  RECORD_PAYMENT:
    'WITH ev AS (' +
    ' INSERT INTO payment_events (event_id, order_id, amount_paise, link_id) VALUES ($1, $2::uuid, $3, $4)' +
    ' ON CONFLICT (event_id) DO NOTHING RETURNING order_id, amount_paise' +
    '), upd AS (' +
    " UPDATE orders SET paid_at = now(), pay_method = 'online'" +
    ' WHERE id IN (SELECT order_id FROM ev) AND total_paise = (SELECT amount_paise FROM ev)' +
    " AND paid_at IS NULL AND status <> 'cancelled' RETURNING id" +
    ') SELECT (SELECT count(*) FROM ev)::int AS new_event, (SELECT count(*) FROM upd)::int AS marked_paid;',

  // ---- owner dashboard (also used by the local demo server) ----
  TABLES_ACTIVE: 'SELECT table_no, token_version FROM tables WHERE active ORDER BY table_no;',

  DASH_STATS:
    "SELECT count(*)::int AS orders, COALESCE(sum(total_paise),0)::int AS total_paise, " +
    "COALESCE(sum(total_paise) FILTER (WHERE paid_at IS NOT NULL),0)::int AS paid_paise FROM orders " +
    "WHERE status <> 'cancelled' AND (created_at AT TIME ZONE 'Asia/Kolkata')::date = (now() AT TIME ZONE 'Asia/Kolkata')::date;",

  DASH_ORDERS:
    "SELECT o.id, o.ticket_no::int AS ticket_no, o.order_type, o.table_no, o.customer_name, o.total_paise, o.note, o.status, " +
    "o.pay_method, o.paid_at, o.created_at, " +
    "COALESCE(json_agg(json_build_object('name', m.name, 'qty', oi.qty)) FILTER (WHERE oi.item_id IS NOT NULL), '[]') AS items " +
    "FROM orders o LEFT JOIN order_items oi ON oi.order_id = o.id LEFT JOIN menu_items m ON m.id = oi.item_id " +
    "WHERE o.created_at > now() - interval '24 hours' GROUP BY o.id ORDER BY o.created_at DESC LIMIT 100;",

  DASH_MENU: 'SELECT id, category, name, price_paise, available FROM menu_items WHERE active ORDER BY category_sort, sort, id;',

  // $1 order id, $2 new kitchen status. Finished (served/cancelled) orders are frozen; paid orders cannot be cancelled.
  SET_ORDER_STATUS:
    "UPDATE orders SET status = $2 WHERE id = $1::uuid AND status NOT IN ('served','cancelled') " +
    "AND $2 IN ('preparing','ready','served','cancelled') AND NOT ($2 = 'cancelled' AND paid_at IS NOT NULL) RETURNING id, status;",

  // $1 order id, $2 method. Money received at the counter; only an authenticated staff session reaches this.
  MARK_PAID:
    "UPDATE orders SET paid_at = now(), pay_method = $2 WHERE id = $1::uuid AND paid_at IS NULL AND status <> 'cancelled' " +
    "AND $2 IN ('cash','upi','card') RETURNING id;",

  TABLE_ACTIVE: 'SELECT EXISTS (SELECT 1 FROM tables WHERE table_no = $1 AND active) AS valid;',

  // Counter / parcel order. $1 type, $2 table (NULL for parcel), $3 customer name, $4 total, $5 note,
  // $6 idempotency key, $7 lines JSON, $8 pay method (NULL = pay later)
  COUNTER_ORDER:
    'WITH ins AS (' +
    ' INSERT INTO orders (order_type, table_no, customer_name, total_paise, note, idempotency_key, paid_at, pay_method)' +
    ' VALUES ($1, $2::int, $3, $4, $5, $6, CASE WHEN $8::text IS NULL THEN NULL ELSE now() END, $8::text)' +
    ' ON CONFLICT (idempotency_key) DO NOTHING RETURNING id, ticket_no' +
    '), oi AS (' +
    ' INSERT INTO order_items (order_id, item_id, qty, unit_price_paise)' +
    ' SELECT ins.id, x.item_id, x.qty, x.price FROM ins,' +
    ' jsonb_to_recordset($7::jsonb) AS x(item_id int, qty int, price int) RETURNING 1' +
    ') SELECT COALESCE((SELECT id FROM ins), (SELECT id FROM orders WHERE idempotency_key = $6)) AS id,' +
    ' COALESCE((SELECT ticket_no FROM ins), (SELECT ticket_no FROM orders WHERE idempotency_key = $6)) AS ticket_no,' +
    ' EXISTS (SELECT 1 FROM ins) AS inserted;',

  TOGGLE_ITEM: 'UPDATE menu_items SET available = NOT available WHERE id = $1::int RETURNING id, available;',

  ORDER_TOTAL: 'SELECT total_paise FROM orders WHERE id = $1::uuid;',

  // ---- guest order tracking and online payment ----
  // Public view of ONE order, looked up by its random id (an unguessable capability). Deliberately tiny:
  // no items, notes, prices or payment details leave the server through this query.
  ORDER_PUBLIC_STATUS:
    "SELECT ticket_no::int AS ticket_no, status, (paid_at IS NOT NULL) AS paid, order_type FROM orders WHERE id = $1::uuid;",

  // What the server needs to start an online payment. The amount always comes from here, never from the client.
  ORDER_FOR_PAY:
    "SELECT ticket_no::int AS ticket_no, total_paise, status, (paid_at IS NOT NULL) AS paid FROM orders WHERE id = $1::uuid;",
};
