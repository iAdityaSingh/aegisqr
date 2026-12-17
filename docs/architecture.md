# Architecture

```mermaid
flowchart LR
  G[Guest phone] -->|scan QR: GET /m?t=signed-token| P[nginx edge<br/>rate limits, headers, 3 routes only]
  PP[Payment provider] -->|POST /api/pay-hook + HMAC| P
  P -->|/webhook/menu| N
  P -->|/webhook/order| N
  P -->|/webhook/payment-hook| N
  subgraph backend [internal network, no internet]
    N[n8n workflows<br/>verify, validate, price] -->|aegis_app role: least privilege| D[(PostgreSQL)]
  end
  A[Admin] -.->|SSH tunnel to 127.0.0.1:5678| N
  D --> L[hash-chained audit_log]
```

## Trust boundaries
1. **Internet to edge.** Everything is hostile. Only three routes exist; the rest return 404.
2. **Edge to n8n.** The edge overwrites `X-Real-IP`; workflows trust it only because nothing else can reach n8n.
3. **n8n to database.** n8n uses a role that can read the menu, insert orders and move an order to *paid*. It cannot change prices or totals, or edit or delete audit history.
4. **Admin plane.** The n8n editor is bound to localhost. Anyone who can edit workflows can read secrets (see R9).

## The three workflows
| Workflow | Route | What it enforces |
|---|---|---|
| 1 Menu page | `GET /m?t=` | HMAC-signed, expiring, revocable table token; HTML output-encoded; strict CSP with per-response nonce |
| 2 Place order | `POST /api/order` | Allow-list validation; prices only from the database; integer paise; idempotency key; quantity and total caps |
| 3 Payment webhook | `POST /api/pay-hook` | HMAC over the *raw* body before parsing; event-id replay protection; amount must equal the order total |

Every rejection writes an `audit_log` row and returns a generic error, so clients learn nothing about why.

## Audit events (input for SIEM detections in Phase 2)
`menu.rejected`, `order.created`, `order.replayed`, `order.rejected`, `payment.applied`,
`payment.replayed`, `payment.anomaly`, `payment.rejected`.
