-- Upgrade an existing AegisQR database (created from the first schema.sql) to support
-- parcel / counter orders, order numbers and separate payment tracking.
-- Safe to run once; run as the database owner:
--   Get-Content db\migrations\002_counter_orders.sql | docker exec -i aegis-pg psql -U postgres -d aegis_test -v ON_ERROR_STOP=1
BEGIN;
CREATE SEQUENCE IF NOT EXISTS orders_ticket_seq;

ALTER TABLE orders ADD COLUMN IF NOT EXISTS order_type text NOT NULL DEFAULT 'dine_in';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS customer_name text NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS ticket_no bigint;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS pay_method text;

-- number the existing orders oldest-first
WITH numbered AS (SELECT id, row_number() OVER (ORDER BY created_at) AS rn FROM orders WHERE ticket_no IS NULL)
UPDATE orders o SET ticket_no = (SELECT COALESCE(max(ticket_no), 0) FROM orders) + numbered.rn FROM numbered WHERE o.id = numbered.id;
SELECT setval('orders_ticket_seq', GREATEST((SELECT COALESCE(max(ticket_no), 0) FROM orders), 1));
ALTER TABLE orders ALTER COLUMN ticket_no SET DEFAULT nextval('orders_ticket_seq');
ALTER TABLE orders ALTER COLUMN ticket_no SET NOT NULL;

-- the old model used status='paid'; payment is now its own state.
-- (drop the old status rule first, otherwise the new 'served' value is refused)
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
UPDATE orders SET paid_at = COALESCE(paid_at, now()), pay_method = COALESCE(pay_method, 'online'), status = 'served' WHERE status = 'paid';

ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK (status IN ('received','preparing','ready','served','cancelled'));
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_order_type_check;
ALTER TABLE orders ADD CONSTRAINT orders_order_type_check CHECK (order_type IN ('dine_in','parcel'));
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_pay_method_check;
ALTER TABLE orders ADD CONSTRAINT orders_pay_method_check CHECK (pay_method IN ('cash','upi','card','online'));
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_customer_name_check;
ALTER TABLE orders ADD CONSTRAINT orders_customer_name_check CHECK (char_length(customer_name) <= 40);
ALTER TABLE orders ALTER COLUMN table_no DROP NOT NULL;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_type_table;
ALTER TABLE orders ADD CONSTRAINT orders_type_table CHECK ((order_type = 'dine_in' AND table_no IS NOT NULL) OR (order_type = 'parcel' AND table_no IS NULL));
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_paid_consistent;
ALTER TABLE orders ADD CONSTRAINT orders_paid_consistent CHECK ((paid_at IS NULL) = (pay_method IS NULL));

REVOKE UPDATE ON orders FROM aegis_app;
GRANT UPDATE (status, paid_at, pay_method) ON orders TO aegis_app;
GRANT USAGE ON SEQUENCE orders_ticket_seq TO aegis_app;
COMMIT;
