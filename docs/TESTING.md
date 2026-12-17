# What is tested, and what is not

Run everything: `npm test` (the database tests need `TEST_DATABASE_URL` and `TEST_APP_DATABASE_URL`;
CI sets them up automatically; locally see the CI file for the commands).

| Layer | How | Status |
|---|---|---|
| Security library (tokens, validation, pricing, signatures, HTML encoding, CSP) | `tests/security.test.js` (16 tests); 23 tests in total with the files below | verified |
| SQL, constraints, idempotency, least privilege, audit chain | `tests/db.integration.test.js` on real PostgreSQL 16 | verified |
| The generated workflow JSON, node by node, with attack traffic | `tests/workflow-sim.test.js`: an emulator executes the real nodes, expressions and SQL | verified (emulated) |
| Demo server + owner dashboard over HTTP: login throttling, CSRF, forged cookies, order-to-paid journey | `tests/dev-server.test.js`, `tests/dashboard-auth.test.js` | verified |
| Dashboard, guest menu and live tracker clicked through in a simulated browser (jsdom): login, parcel and dine-in orders, kitchen flow, waiting-for-payment list, payments, QR tab, live status updates, ready alert, Pay online redirect | `tests/ui/*.ui.js` via `npm run test:ui` | verified (simulated browser, not a real one) |
| Online payment: demo gateway, Razorpay request shape, amount from DB, redirect allow-list, demo gateway off with real keys, webhook marks paid | `tests/dev-server.test.js`, `tests/payments.test.js` (network stubbed) | verified; **not run against real Razorpay** |
| Import and execution inside real n8n | not run in the authoring environment | **needs your check** |
| `docker-compose.yml`, `nginx.conf` | YAML parsed, configuration reviewed; containers not started | **needs your check** |

## Smoke-test checklist (30 minutes, once)
1. `cp .env.example .env`, fill secrets (`openssl rand -hex 32`), `docker compose up -d`.
2. SSH-tunnel to `127.0.0.1:5678`, create the n8n owner account, add a **Postgres credential** for role `aegis_app` (host `postgres`, database `aegis`), then import `workflows/*.json` and select that credential on every Postgres node.
3. Activate the three workflows. If a node shows a parameter error after import, note the node name: the generator targets n8n 1.x node versions (Webhook 2, Code 2, IF 2.2, Postgres 2.5, Respond 1.1).
4. `npm run tokens -- --base https://<your-domain> --tables 1-8`, open one URL: the menu should load.
5. Place an order; confirm a row appears in `orders`; place it twice (same page, double tap) and confirm one row.
6. Replay a signed webhook body twice (use the Razorpay test mode): the second must be a no-op.
7. Tamper with the token in the URL: expect the "invalid or expired" page.
8. `SELECT audit_verify();` should return NULL.

Known unknowns to confirm in real n8n: raw-body access in the payment workflow
(`this.helpers.getBinaryDataBuffer`), and array-valued `queryReplacement` handling.

## Upgrading an existing database (from the first release)
```powershell
Get-Content db\migrations\002_counter_orders.sql | docker exec -i aegis-pg psql -U postgres -d aegis_test -v ON_ERROR_STOP=1
```
Adds parcel orders, order numbers and separate payment tracking; old "paid" orders become "served + paid online".
It is safe to run twice. Fresh installs already get the new schema from `db/schema.sql`.

## Browser smoke tests
```powershell
npm i --no-save jsdom
npm run test:ui     # needs an empty database: schema + seed only
```
