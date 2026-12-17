-- AegisQR schema. Run as a superuser/owner (the docker-compose init does this).
-- Design goals: least privilege, idempotency, tamper-evident audit log, integer money.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE tables (
  table_no       int PRIMARY KEY CHECK (table_no BETWEEN 1 AND 999),
  token_version  int NOT NULL DEFAULT 1 CHECK (token_version >= 1), -- bump to revoke a leaked QR
  active         boolean NOT NULL DEFAULT true
);

CREATE TABLE menu_items (
  id          serial PRIMARY KEY,
  category    text NOT NULL,
  name        text NOT NULL,
  description text NOT NULL DEFAULT '',
  allergens   text NOT NULL DEFAULT '',
  price_paise int  NOT NULL CHECK (price_paise >= 0),   -- integer paise, never floats
  available   boolean NOT NULL DEFAULT true,            -- the "sold out" switch
  active      boolean NOT NULL DEFAULT true,
  category_sort int NOT NULL DEFAULT 0,
  sort        int NOT NULL DEFAULT 0
);

CREATE SEQUENCE orders_ticket_seq;   -- short, human-friendly order numbers for the kitchen and counter

CREATE TABLE orders (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_type      text NOT NULL DEFAULT 'dine_in' CHECK (order_type IN ('dine_in','parcel')),
  table_no        int  REFERENCES tables(table_no),               -- NULL for parcel orders
  customer_name   text NOT NULL DEFAULT '' CHECK (char_length(customer_name) <= 40),
  ticket_no       bigint NOT NULL DEFAULT nextval('orders_ticket_seq'),
  total_paise     int  NOT NULL CHECK (total_paise > 0),
  note            text NOT NULL DEFAULT '' CHECK (char_length(note) <= 200),
  idempotency_key text NOT NULL UNIQUE,                 -- a double-tap/retry cannot create two orders
  -- Kitchen progress. Payment is tracked separately (paid_at / pay_method) because parcel orders are
  -- often paid before cooking and dine-in orders after eating.
  status          text NOT NULL DEFAULT 'received' CHECK (status IN ('received','preparing','ready','served','cancelled')),
  pay_method      text CHECK (pay_method IN ('cash','upi','card','online')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  paid_at         timestamptz,
  CONSTRAINT orders_type_table CHECK ((order_type = 'dine_in' AND table_no IS NOT NULL) OR (order_type = 'parcel' AND table_no IS NULL)),
  CONSTRAINT orders_paid_consistent CHECK ((paid_at IS NULL) = (pay_method IS NULL))
);
CREATE INDEX orders_table_status_idx ON orders (table_no, status);

CREATE TABLE order_items (
  order_id         uuid NOT NULL REFERENCES orders(id),
  item_id          int  NOT NULL REFERENCES menu_items(id),
  qty              int  NOT NULL CHECK (qty BETWEEN 1 AND 20),
  unit_price_paise int  NOT NULL CHECK (unit_price_paise >= 0),  -- price at time of order
  PRIMARY KEY (order_id, item_id)
);

-- One row per payment-provider event id. The UNIQUE key makes webhook replays harmless.
-- Deliberately no FK to orders: an event for an unknown order is recorded and flagged, not lost.
CREATE TABLE payment_events (
  event_id     text PRIMARY KEY,
  order_id     uuid NOT NULL,
  amount_paise int  NOT NULL,
  link_id      text NOT NULL,
  received_at  timestamptz NOT NULL DEFAULT now()
);

-- Append-only, hash-chained audit log: each row commits to the previous row's hash,
-- so editing or deleting history is detectable with audit_verify().
CREATE TABLE audit_log (
  id         bigserial PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  event      text NOT NULL,
  actor_ip   text,
  detail     jsonb NOT NULL DEFAULT '{}'::jsonb,
  prev_hash  text NOT NULL,
  hash       text NOT NULL
);
CREATE INDEX audit_event_time_idx ON audit_log (event, created_at);

CREATE FUNCTION audit_chain() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE prev text;
BEGIN
  PERFORM pg_advisory_xact_lock(7001);   -- serialise inserts so the chain has no forks
  SELECT hash INTO prev FROM audit_log ORDER BY id DESC LIMIT 1;
  NEW.prev_hash := COALESCE(prev, repeat('0', 64));
  NEW.hash := encode(digest(
      NEW.prev_hash || '|' || NEW.event || '|' || COALESCE(NEW.actor_ip,'') || '|' ||
      NEW.detail::text || '|' || NEW.created_at::text, 'sha256'), 'hex');
  RETURN NEW;
END $$;
CREATE TRIGGER audit_chain_trg BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_chain();

CREATE FUNCTION audit_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'audit_log is append-only'; END $$;
CREATE TRIGGER audit_no_mutation BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_immutable();
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON audit_log FOR EACH STATEMENT EXECUTE FUNCTION audit_immutable();

-- Returns the id of the first row whose hash chain is broken, or NULL if intact.
CREATE FUNCTION audit_verify() RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE r record; expected_prev text := repeat('0', 64); calc text;
BEGIN
  FOR r IN SELECT * FROM audit_log ORDER BY id LOOP
    calc := encode(digest(r.prev_hash || '|' || r.event || '|' || COALESCE(r.actor_ip,'') || '|' ||
            r.detail::text || '|' || r.created_at::text, 'sha256'), 'hex');
    IF r.prev_hash <> expected_prev OR r.hash <> calc THEN RETURN r.id; END IF;
    expected_prev := r.hash;
  END LOOP;
  RETURN NULL;
END $$;

-- ---------- Least-privilege application role (used by the n8n Postgres credential) ----------
-- Set the password after init:  ALTER ROLE aegis_app PASSWORD '...';
-- (docker/initdb/10-init.sh does this from the AEGIS_APP_DB_PASSWORD env var.)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'aegis_app') THEN
    CREATE ROLE aegis_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
  END IF;
END $$;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM aegis_app;
GRANT SELECT ON tables, menu_items TO aegis_app;
GRANT SELECT, INSERT ON orders, order_items, payment_events TO aegis_app;
GRANT UPDATE (status, paid_at, pay_method) ON orders TO aegis_app;  -- cannot rewrite totals, tables or items
GRANT USAGE ON SEQUENCE orders_ticket_seq TO aegis_app;
GRANT SELECT, INSERT ON audit_log TO aegis_app;            -- no UPDATE/DELETE, also blocked by trigger
GRANT USAGE ON SEQUENCE audit_log_id_seq TO aegis_app;
GRANT EXECUTE ON FUNCTION audit_verify() TO aegis_app;
-- The app role can mark a dish sold out but cannot change prices:
GRANT UPDATE (available) ON menu_items TO aegis_app;
