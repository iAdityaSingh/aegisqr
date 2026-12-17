# AegisQR

**A security-hardened QR table-ordering automation on n8n, with an AI-security layer in progress.**

Guests scan a table QR, order from their phone, and the kitchen, payments and audit trail are handled by
n8n workflows on PostgreSQL. Most public "n8n restaurant QR" tutorials trust whatever the browser sends.
AegisQR treats every request as hostile and shows, with tests, how each attack is stopped.

> **Status: Phase 1 (secure core) complete.** Phases 2 and 3 are planned below.
> Authored with an emphasis on being honest about what is and isn't verified: see [docs/TESTING.md](docs/TESTING.md).

## What makes it different

| Typical tutorial flow | AegisQR |
|---|---|
| Table number in the URL (`?table=7`) | HMAC-signed, expiring, **revocable** table token |
| Client sends item prices | Prices come **only** from the database, in integer paise |
| `/payment-success` accepts anyone | **HMAC over the raw body**, event-id replay protection, amount must match |
| Double-tap creates two orders | Idempotency key enforced by a UNIQUE constraint |
| One powerful DB user | **Least-privilege role** (can't change totals or prices, can't delete audit rows) |
| No logs, or editable logs | **Hash-chained, append-only audit log** with `audit_verify()` |
| Editor and webhooks on one public port | nginx exposes **3 routes only**; editor is localhost-only; rate limits and body cap |
| Menu HTML built by string concat | Output encoding + CSP with per-response nonce (no `unsafe-inline`) |

## Quick start
```bash
cp .env.example .env            # fill secrets: openssl rand -hex 32
docker compose up -d
# import workflows/*.json in n8n (see docs/TESTING.md), then:
TABLE_TOKEN_SECRET=... npm run tokens -- --base https://order.example.com --tables 1-8 --png out
```

## Try it in your browser (no n8n needed)
A local demo server runs the **real generated workflows** and adds a restaurant dashboard for staff:
bilingual (English / हिन्दी), one big "next step" button per order, a **New order** screen for the counter
(dine-in or parcel, pay now or later), a **Waiting for payment** list, sold-out switches, printable table QR codes, and a bell for new orders.
Guests get a **live order tracker** (received, cooking, ready, served) and a **Pay online** button that opens their UPI app
(demo payment page, or real Razorpay when keys are set). See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for phone, mobile-data and hosting options.
```powershell
# needs the Postgres from the test setup (see docs/TESTING.md), then:
$env:DATABASE_URL="postgres://aegis_app:apppw@127.0.0.1:5432/aegis_test"
npm run demo          # this computer only
npm run demo:phone    # QR codes work from a phone on the same Wi-Fi
```
It prints a dashboard URL and a random password for that run. Upgrading an older database? Run
`db/migrations/002_counter_orders.sql` once (see docs/TESTING.md). The demo is a dev tool (plain http, one shared
password); production is n8n behind nginx with TLS.

## Develop and test
```bash
npm ci
npm test                         # unit tests; add TEST_DATABASE_URL / TEST_APP_DATABASE_URL for DB + workflow tests
npm run build:workflows          # regenerate workflows/*.json from lib/*.js (single source of truth)
```
The same `lib/security.js` that the tests attack is embedded verbatim into the n8n Code nodes, so what is
tested is what runs.

## Repo map
```
lib/            security.js (tokens, validation, pricing, signatures, HTML+CSP), queries.js (all SQL)
workflows/      generated n8n workflows: menu, order, payment webhook
db/             schema (roles, constraints, audit chain), demo seed
docker/         nginx edge config, Postgres init
scripts/        signed-QR generator
tests/          unit, database, workflow-simulation, dashboard/HTTP attack tests, browser smoke tests (tests/ui)
tools/          workflow generator, n8n emulator, local demo server + owner dashboard
docs/           architecture, threat model (STRIDE + OWASP API Top 10), testing notes
```

## Roadmap
- [x] **Phase 1: secure core**: signed QR tokens, server-side pricing, webhook HMAC + replay protection, least-privilege DB, audit chain, edge hardening, threat model, CI.
- [ ] **Phase 2: detection and operations**: Razorpay payment-link creation, kitchen/staff/owner flows with proper auth, WhatsApp with consent and templates, structured logs to Wazuh/Sentinel, detection rules (order bursts, amount mismatches, repeated token failures), incident runbook.
- [ ] **Phase 3: AI layer and red-teaming**: allergy-aware menu assistant and review triage, defended against the OWASP LLM Top 10 (prompt injection via order notes and reviews, excessive agency, output handling, allergen hallucination), with a published promptfoo/garak results report.

## Acknowledgements and scope
Concept inspired by public n8n restaurant-ordering tutorials and open-source POS projects. No third-party
code, text or branding is copied here; the implementation is original. This is a reference/portfolio project:
review it, test it and get legal advice (payments, data protection) before running it for a real restaurant.

## License
MIT: see [LICENSE](LICENSE).
