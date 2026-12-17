# Threat model (STRIDE + OWASP API Top 10)

**System:** guests order from a table QR code; staff and the owner receive orders; a payment provider
confirms payment by webhook. **Assets:** order integrity, payment state, guest data, secrets, availability,
audit integrity.

**Baseline.** The public tutorial flow this project started from trusts client-supplied data (table, prices),
accepts unauthenticated "payment success" calls, has no replay protection and no rate limiting.
Each row below is a fix for one of those gaps.

## STRIDE

| # | Threat | Example | Control | Test |
|---|---|---|---|---|
| S1 | **Spoofing** a table | Guest edits QR URL to order as table 8 | HMAC-signed token binds table, version, expiry | `security.test` forged-token; `workflow-sim` forged table |
| S2 | Spoofing the payment provider | `curl` a fake "paid" event | HMAC-SHA256 over raw body, constant-time compare | forged and post-signature-modified body, 401 |
| T1 | **Tampering** with prices | Client sends `price:1` or `total:1` | No price accepted from client; server recomputes from DB; unknown fields rejected | `total` field, price ignored |
| T2 | Tampering with stored data | App compromise rewrites totals | DB role has column-level UPDATE only (`status`, `paid_at`) | `integration`: UPDATE total denied |
| T3 | Tampering with history | Attacker edits audit rows | Append-only triggers + hash chain, `audit_verify()` | tamper detected |
| R1 | **Repudiation** | "I never placed that order" | Every accept/reject audited with source IP and reason | audit assertions |
| I1 | **Information disclosure** via errors | Stack traces, SQL errors | Generic public errors; internals only in the audit log | `deepEqual` generic body |
| I2 | Disclosure via execution logs | Payment payloads (PII) stored by n8n | `EXECUTIONS_DATA_SAVE_ON_SUCCESS=none`, pruning | config review |
| I3 | Secrets in git | `.env` committed | `.gitignore`, gitleaks in CI, env-only secrets | CI |
| D1 | **DoS** / cost abuse | Order flood, huge bodies | nginx per-IP limits, 16 KB body cap, quantity and total caps | config review |
| D2 | Duplicate-submit chaos | Double tap, retries | Idempotency key (UNIQUE) | replay returns same order |
| D3 | Webhook replay | Resend a real "paid" event | `payment_events.event_id` PRIMARY KEY | replay acknowledged, no state change |
| E1 | **Elevation** via injection | SQLi in note, XSS in dish name | Parameterised SQL only; output encoding; CSP `script-src nonce` | injection payload tests |
| E2 | Elevation via editor exposure | Internet-reachable n8n UI | Editor bound to 127.0.0.1; edge routes 3 paths only | config review |
| E3 | Leaked QR keeps working | Photo of an old QR | Token version: bump `tables.token_version` | revoked table, 403 |

## OWASP API Security Top 10 (2023)

| Item | Status |
|---|---|
| API1 Broken object-level auth | No read-by-id endpoint exists; order ids are random UUIDs |
| API2 Broken authentication | Signed tokens for guests, HMAC for the provider. *Owner dashboard auth: Phase 2* |
| API3 Broken object property-level auth | Strict allow-list of request fields; DB column-level grants |
| API4 Unrestricted resource consumption | Rate limits, body cap, line/qty/total caps |
| API5 Broken function-level auth | Admin functions are not exposed publicly. *Hide-item will need auth: Phase 2* |
| API6 Unrestricted access to sensitive flows | Idempotency + rate limits; per-table throttling is Phase 2 |
| API7 SSRF | No user-controlled URLs are fetched |
| API8 Security misconfiguration | CSP, nosniff, DENY framing, no-store, pinned ports; Trivy in CI |
| API9 Improper inventory | Three documented routes, everything else 404 |
| API10 Unsafe consumption of APIs | Provider payload validated field by field after signature check |


## Owner dashboard and QR issuing (demo server, Phase 1b)
| Threat | Control | Test |
|---|---|---|
| Guessing the dashboard password | 5 attempts/min per IP then 429 (even the right password is refused during lockout); failures audited | `dev-server.test` |
| Forged or stolen-style session | HMAC-signed, expiring cookie; `HttpOnly`, `SameSite=Strict` | forged cookie, 401 |
| CSRF on dashboard actions | JSON content type + custom header + same-origin check + SameSite cookie | missing header and cross-origin, 403 |
| Stored XSS via order note or dish name | Front-end builds DOM with `textContent` only; strict nonce CSP | hostile note stored as data |
| Anyone minting valid QR codes | QR page is owner-only | unauthenticated, 401 |
| Staff marking an order paid without payment | Counter payment is a separate, authenticated, audited action (`payment.counter`) limited to cash/UPI/card, once per order; the kitchen status endpoint cannot touch payment; online payment can only come from a verified webhook | `mark-paid` tests, bad method 400, repeat 409 |
| Prices or table forged on counter orders | Staff orders use the same strict validation and database-side pricing as guest orders; unknown fields rejected; DB constraints forbid impossible orders | counter-order tests |
| Cancelling after taking money | Paid orders cannot be cancelled (needs a refund process, Phase 2) | cancel-paid, 409 |
| Changing finished orders | Served and cancelled orders are frozen | 409 |
| Dashboard actions unaccountable | Login, status and stock changes are written to the audit chain | audit_verify intact |

Residual (demo only): plain http so the cookie is not `Secure`; one shared password; in-memory rate limiter
(resets on restart). Production should add TLS, per-user accounts with MFA, and a shared limiter.


## Guest tracking and online payment
| Threat | Control | Test |
|---|---|---|
| Reading other guests' orders by guessing ids | The status view is looked up by a random UUID (122 bits) and returns only ticket, status, paid, type: no items, notes, prices or payment details; invalid and unknown ids give the same 404 | `workflow-sim` status tests |
| Paying a different amount | The payment link amount is read from the database; any client-sent amount is ignored | `dev-server` Razorpay test (`amount: 1` ignored) |
| Free orders via the demo gateway | Demo gateway is disabled automatically when real keys are set; its completion endpoint needs the JSON + header + same-origin guard | 404 with real keys, 403 without header |
| Open redirect after "Pay online" | The redirect target must be https on a Razorpay domain, otherwise the request fails with 502 | evil, http and error cases |
| Paying twice or paying a cancelled order | 409 `already_paid` / `order_cancelled`; webhook replays are idempotent | covered |
| Link-creation spam | 10 per minute per client, and edge rate limits | 429 test |
| Spoofed client address via proxy headers | Proxy headers are trusted only from a loopback connection (the tunnel on the same machine) | spoof ignored without proxy |
| Tracker page injection | Order id must be a UUID; values are escaped; nonce CSP; no `innerHTML`; forged table token is not reflected | `security.test`, `workflow-sim` |

Residual: payment is confirmed only by the provider's signed webhook, never by the guest's browser returning
to the site. A guest who closes the page after paying still gets marked paid when the webhook arrives.

## Residual risks (honest list)
- **R1: remote ordering with a photographed QR.** The token proves "a valid QR for table N", not "the person is at table N". Mitigation (Phase 2): per-table order throttling, staff confirmation for large or unusual orders, optional short-lived session token issued at scan time.
- **R2: shared-NAT rate limiting.** Café Wi-Fi guests share one IP bucket. Limits are generous, and tuning is in `nginx.conf`.
- **R3: audit log lives in the same database.** The hash chain detects edits but not a wipe by a DB superuser. Phase 2 ships events to Wazuh / Sentinel.
- **R4: audit flooding.** An attacker can create rejection rows. Rate limiting bounds it; add retention and alerting.
- **R5: TLS is not in the compose file.** Terminate TLS at a front proxy. QR generation refuses non-https base URLs.
- **R6: unpinned n8n image by default.** Pin a tested version and digest (`N8N_IMAGE`).
- **R7: n8n is a large dependency.** Keep it patched; subscribe to its security advisories.
- **R8: customer PII.** Phase 1 collects none (no phone number). When WhatsApp is added: explicit consent, minimisation, retention limits (India's DPDP Act, 2023; get legal advice before production).
- **R9: workflow editors can read env secrets.** `N8N_BLOCK_ENV_ACCESS_IN_NODE=false` is required for the Code nodes to read the signing secrets. Restrict editor accounts, use the localhost-only editor, and consider an external secrets store.

## Phase 3: AI-specific threats (planned, OWASP LLM Top 10)
When the allergy-aware menu assistant and review triage are added:
**LLM01 prompt injection** (the order `note` and review text are attacker-controlled and reach the model),
**LLM02 sensitive-information disclosure**, **LLM05 improper output handling**, **LLM06 excessive agency**
(the model never calls kitchen, payment or menu-write functions; it can only return structured text that is
validated), **LLM09 misinformation** (an allergen answer must come from the database, never from model memory).
The red-team suite and its published results will live in `ai-redteam/`.
