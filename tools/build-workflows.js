#!/usr/bin/env node
'use strict';
// Generates importable n8n workflows from the tested sources:
//   lib/security.js  -> embedded in every Code node
//   lib/queries.js   -> embedded in every Postgres node
// Re-run `npm run build:workflows` after changing either file.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Q = require('../lib/queries.js');

const root = path.join(__dirname, '..');
let LIB = fs.readFileSync(path.join(root, 'lib/security.js'), 'utf8');
LIB = LIB.slice(0, LIB.indexOf('// ---- exports')).replace("'use strict';\n", '');

// Deterministic ids so regenerating produces byte-identical files (CI checks this).
const uid = (label) => { const h = crypto.createHash('sha256').update(String(label)).digest('hex'); return [h.slice(0,8),h.slice(8,12),'4'+h.slice(13,16),'8'+h.slice(17,20),h.slice(20,32)].join('-'); };
const node = (name, type, typeVersion, parameters, position, extra = {}) =>
  ({ parameters, id: uid('node:' + name), name, type, typeVersion, position, ...extra });
const webhook = (name, method, p, pos, options = {}) =>
  node(name, 'n8n-nodes-base.webhook', 2, { httpMethod: method, path: p, responseMode: 'responseNode', options }, pos, { webhookId: uid('webhook:' + p) });
const code = (name, body, pos) =>
  node(name, 'n8n-nodes-base.code', 2, { mode: 'runOnceForAllItems', jsCode: LIB + '\n// ---- node logic ----\n' + body }, pos);
const pg = (name, query, replacement, pos) =>
  node(name, 'n8n-nodes-base.postgres', 2.5,
    { operation: 'executeQuery', query, options: { queryReplacement: replacement } }, pos,
    { credentials: { postgres: { id: 'REPLACE_ME', name: 'AegisQR Postgres (aegis_app)' } }, alwaysOutputData: true });
const iff = (name, expr, pos) =>
  node(name, 'n8n-nodes-base.if', 2.2, {
    conditions: {
      options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
      conditions: [{ id: uid('cond:' + name), leftValue: expr, rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }],
      combinator: 'and',
    }, options: {},
  }, pos);
const respond = (name, respondWith, body, codeExpr, headers, pos) =>
  node(name, 'n8n-nodes-base.respondToWebhook', 1.1, {
    respondWith, responseBody: body,
    options: { responseCode: codeExpr, responseHeaders: { entries: Object.entries(headers).map(([n, v]) => ({ name: n, value: v })) } },
  }, pos);

const BASE_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
const JSON_HEADERS = { ...BASE_HEADERS, 'Content-Type': 'application/json; charset=utf-8' };

function workflow(name, nodes, links) {
  const connections = {};
  for (const [from, outputs] of Object.entries(links)) {
    connections[from] = { main: outputs.map((targets) => targets.map((t) => ({ node: t, type: 'main', index: 0 }))) };
  }
  const names = new Set(nodes.map((n) => n.name));
  for (const [from, outs] of Object.entries(links)) {
    if (!names.has(from)) throw new Error('unknown source ' + from);
    for (const t of outs.flat()) if (!names.has(t)) throw new Error('unknown target ' + t);
  }
  return {
    name, nodes, connections, active: false,
    settings: { executionOrder: 'v1', saveDataSuccessExecution: 'none', saveManualExecutions: false, timezone: 'Asia/Kolkata' },
    pinData: {}, meta: { generatedBy: 'tools/build-workflows.js' }, tags: [],
  };
}

const IP = "String((item.json.headers && item.json.headers['x-real-ip']) || 'unknown').slice(0, 64)";

// Common reject tail: audit the rejection, then answer with a generic error. No internal detail leaks to clients.
const rejectAudit = (event, pos) =>
  pg('Audit reject', Q.AUDIT,
    `={{ ['${event}', $json.ip, JSON.stringify({ reason: $json.reason, table: $json.table || null }), $json.status, $json.publicError] }}`, pos);

// ================= 1. GET /menu?t=<signed token> =================
function menuWorkflow() {
  const nodes = [
    webhook('GET menu', 'GET', 'menu', [0, 200]),
    code('Verify QR token', `
const item = $input.first();
const ip = ${IP};
const t = verifyTableToken(item.json.query && item.json.query.t, $env.TABLE_TOKEN_SECRET);
if (!t.ok) return [{ json: { ok: false, status: 403, reason: t.reason, publicError: 'invalid_or_expired_qr', ip } }];
return [{ json: { ok: true, ip, table: t.table, version: t.version, token: item.json.query.t } }];`, [220, 200]),
    iff('Token valid?', '={{ $json.ok }}', [440, 200]),
    pg('Check table', Q.TABLE_CHECK, '={{ [$json.table, $json.version] }}', [660, 120]),
    code('Table check', `
const ctx = $('Verify QR token').first().json;
if ($input.first().json.valid !== true) return [{ json: { ok: false, status: 403, reason: 'revoked_table', publicError: 'invalid_or_expired_qr', ip: ctx.ip, table: ctx.table } }];
return [{ json: { ok: true } }];`, [880, 120]),
    iff('Table active?', '={{ $json.ok }}', [1100, 120]),
    pg('Load menu', Q.MENU_PAGE, '={{ [] }}', [1320, 40]),
    code('Render page', `
const ctx = $('Verify QR token').first().json;
const rows = $input.all().map((i) => i.json).filter((r) => r && r.id !== undefined);
const nonce = crypto.randomBytes(16).toString('base64url');
return [{ json: { html: buildMenuHtml(rows, ctx.table, ctx.token, nonce), csp: cspHeader(nonce) } }];`, [1540, 40]),
    respond('Respond menu', 'text', '={{ $json.html }}', 200,
      { ...BASE_HEADERS, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': '={{ $json.csp }}', 'X-Frame-Options': 'DENY' }, [1760, 40]),
    rejectAudit('menu.rejected', [1320, 360]),
    respond('Respond reject', 'text', 'This QR code is invalid or has expired. Please ask a member of staff.', '={{ $json.http_status }}',
      { ...BASE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' }, [1540, 360]),
  ];
  return workflow('AegisQR 1 - Menu page', nodes, {
    'GET menu': [['Verify QR token']],
    'Verify QR token': [['Token valid?']],
    'Token valid?': [['Check table'], ['Audit reject']],
    'Check table': [['Table check']],
    'Table check': [['Table active?']],
    'Table active?': [['Load menu'], ['Audit reject']],
    'Load menu': [['Render page']],
    'Render page': [['Respond menu']],
    'Audit reject': [['Respond reject']],
  });
}

// ================= 2. POST /order =================
function orderWorkflow() {
  const nodes = [
    webhook('POST order', 'POST', 'order', [0, 200]),
    code('Validate request', `
const item = $input.first();
const ip = ${IP};
const fail = (status, reason, publicError) => [{ json: { ok: false, status, reason, publicError, ip } }];
const v = validateOrderInput(item.json.body);
if (!v.ok) return fail(v.status, v.reason, v.publicError);
const t = verifyTableToken(v.token, $env.TABLE_TOKEN_SECRET);
if (!t.ok) return fail(403, t.reason, 'invalid_or_expired_qr');
return [{ json: { ok: true, ip, table: t.table, version: t.version, items: v.items, note: v.note, key: v.key } }];`, [220, 200]),
    iff('Request valid?', '={{ $json.ok }}', [440, 200]),
    pg('Check table', Q.TABLE_CHECK, '={{ [$json.table, $json.version] }}', [660, 120]),
    code('Table check', `
const ctx = $('Validate request').first().json;
if ($input.first().json.valid !== true) return [{ json: { ok: false, status: 403, reason: 'revoked_table', publicError: 'invalid_or_expired_qr', ip: ctx.ip, table: ctx.table } }];
return [{ json: { ok: true, ids: '{' + ctx.items.map((i) => i.id).join(',') + '}' } }];`, [880, 120]),
    iff('Table active?', '={{ $json.ok }}', [1100, 120]),
    pg('Load prices', Q.MENU_FOR_ORDER, '={{ [$json.ids] }}', [1320, 40]),
    code('Price order (server-side)', `
const ctx = $('Validate request').first().json;
const rows = $input.all().map((i) => i.json).filter((r) => r && r.id !== undefined);
const p = priceOrder(ctx.items, rows);
if (!p.ok) return [{ json: { ok: false, status: p.status, reason: p.reason, publicError: p.publicError, ip: ctx.ip, table: ctx.table } }];
return [{ json: { ok: true, total: p.total, lines: JSON.stringify(p.lines) } }];`, [1540, 40]),
    iff('Priced?', '={{ $json.ok }}', [1760, 40]),
    pg('Insert order', Q.INSERT_ORDER,
      "={{ [$('Validate request').first().json.table, $json.total, $('Validate request').first().json.note, $('Validate request').first().json.key, $json.lines] }}", [1980, -40]),
    code('Prepare audit', `
const ctx = $('Validate request').first().json;
const r = $input.first().json;
return [{ json: { event: r.inserted ? 'order.created' : 'order.replayed', ip: ctx.ip,
  detail: JSON.stringify({ order: r.id, table: ctx.table, lines: ctx.items.length }) } }];`, [2200, -40]),
    pg('Audit created', Q.AUDIT, '={{ [$json.event, $json.ip, $json.detail, 201, "ok"] }}', [2420, -40]),
    respond('Respond created', 'json', "={{ { ok: true, orderId: $('Insert order').first().json.id, ticket: $('Insert order').first().json.ticket_no } }}",
      "={{ $('Insert order').first().json.inserted ? 201 : 200 }}", JSON_HEADERS, [2640, -40]),
    rejectAudit('order.rejected', [1980, 300]),
    respond('Respond reject', 'json', '={{ { error: $json.public_error } }}', '={{ $json.http_status }}', JSON_HEADERS, [2200, 300]),
  ];
  return workflow('AegisQR 2 - Place order', nodes, {
    'POST order': [['Validate request']],
    'Validate request': [['Request valid?']],
    'Request valid?': [['Check table'], ['Audit reject']],
    'Check table': [['Table check']],
    'Table check': [['Table active?']],
    'Table active?': [['Load prices'], ['Audit reject']],
    'Load prices': [['Price order (server-side)']],
    'Price order (server-side)': [['Priced?']],
    'Priced?': [['Insert order'], ['Audit reject']],
    'Insert order': [['Prepare audit']],
    'Prepare audit': [['Audit created']],
    'Audit created': [['Respond created']],
    'Audit reject': [['Respond reject']],
  });
}

// ================= 3. POST /payment-hook (Razorpay payment_link.paid) =================
function paymentWorkflow() {
  const nodes = [
    webhook('POST payment-hook', 'POST', 'payment-hook', [0, 200], { rawBody: true }),
    code('Verify signature & parse', `
const item = $input.first();
const ip = ${IP};
const h = item.json.headers || {};
const fail = (status, reason) => [{ json: { ok: false, status, reason, publicError: status === 401 ? 'unauthorized' : 'invalid_request', ip } }];
let raw;
try { raw = await this.helpers.getBinaryDataBuffer(0, 'data'); } catch (e) { return fail(400, 'no_raw_body'); }
// 1. authenticate the sender BEFORE looking at the contents
if (!verifyWebhookSignature(raw, h['x-razorpay-signature'], $env.PAYMENT_WEBHOOK_SECRET)) return fail(401, 'bad_signature');
let json;
try { json = JSON.parse(raw.toString('utf8')); } catch (e) { return fail(400, 'bad_json'); }
const p = parsePaymentLinkPaid(json, h['x-razorpay-event-id']);
// authentic but not actionable: acknowledge so the provider stops retrying
if (!p.ok) return [{ json: { ok: true, ignore: true, reason: p.reason, ip } }];
return [{ json: { ok: true, ignore: false, ip, ...p } }];`, [220, 200]),
    iff('Authentic?', '={{ $json.ok }}', [440, 200]),
    iff('Actionable?', '={{ !$json.ignore }}', [660, 120]),
    pg('Record payment', Q.RECORD_PAYMENT, '={{ [$json.eventId, $json.orderId, $json.amountPaise, $json.linkId] }}', [880, 40]),
    code('Decide outcome', `
const ctx = $('Verify signature & parse').first().json;
const r = $input.first().json;
let event = 'payment.applied';
if (r.new_event === 0) event = 'payment.replayed';
else if (r.marked_paid === 0) event = 'payment.anomaly'; // amount mismatch, unknown order, or already paid/cancelled
return [{ json: { event, ip: ctx.ip, detail: JSON.stringify({ order: ctx.orderId, amount_paise: ctx.amountPaise, event_id: ctx.eventId, new_event: r.new_event, marked_paid: r.marked_paid }) } }];`, [1100, 40]),
    pg('Audit payment', Q.AUDIT, '={{ [$json.event, $json.ip, $json.detail, 200, "ok"] }}', [1320, 40]),
    respond('Respond ack', 'json', '={{ { ok: true } }}', 200, JSON_HEADERS, [1540, 120]),
    rejectAudit('payment.rejected', [660, 340]),
    respond('Respond reject', 'json', '={{ { error: $json.public_error } }}', '={{ $json.http_status }}', JSON_HEADERS, [880, 340]),
  ];
  return workflow('AegisQR 3 - Payment webhook', nodes, {
    'POST payment-hook': [['Verify signature & parse']],
    'Verify signature & parse': [['Authentic?']],
    'Authentic?': [['Actionable?'], ['Audit reject']],
    'Actionable?': [['Record payment'], ['Respond ack']],
    'Record payment': [['Decide outcome']],
    'Decide outcome': [['Audit payment']],
    'Audit payment': [['Respond ack']],
    'Audit reject': [['Respond reject']],
  });
}


// ================= 4. GET /order-status?id=<order uuid>  (tiny public view for the guest tracker) =================
function statusWorkflow() {
  const nodes = [
    webhook('GET order-status', 'GET', 'order-status', [0, 200]),
    code('Validate id', `
const item = $input.first();
const id = String((item.json.query && item.json.query.id) || '').toLowerCase();
if (!UUID_RE.test(id)) return [{ json: { ok: false, status: 404, publicError: 'not_found' } }];
return [{ json: { ok: true, id } }];`, [220, 200]),
    iff('Id valid?', '={{ $json.ok }}', [440, 200]),
    pg('Load status', Q.ORDER_PUBLIC_STATUS, '={{ [$json.id] }}', [660, 120]),
    code('Shape answer', `
const r = $input.first().json;
if (r.ticket_no === undefined) return [{ json: { ok: false, status: 404, publicError: 'not_found' } }];
// Only these four fields ever leave the server: no items, notes, prices or payment details.
return [{ json: { ok: true, ticket: r.ticket_no, status: r.status, paid: r.paid === true, type: r.order_type } }];`, [880, 120]),
    iff('Found?', '={{ $json.ok }}', [1100, 120]),
    respond('Respond status', 'json', '={{ { ticket: $json.ticket, status: $json.status, paid: $json.paid, type: $json.type } }}', 200, JSON_HEADERS, [1320, 40]),
    respond('Respond not found', 'json', '={{ { error: $json.publicError } }}', '={{ $json.status }}', JSON_HEADERS, [660, 340]),
  ];
  return workflow('AegisQR 4 - Order status', nodes, {
    'GET order-status': [['Validate id']],
    'Validate id': [['Id valid?']],
    'Id valid?': [['Load status'], ['Respond not found']],
    'Load status': [['Shape answer']],
    'Shape answer': [['Found?']],
    'Found?': [['Respond status'], ['Respond not found']],
  });
}

// ================= 5. GET /t?o=<order uuid>&t=<table token>  (guest order tracker page) =================
function trackerWorkflow() {
  const nodes = [
    webhook('GET tracker', 'GET', 'tracker', [0, 200]),
    code('Render tracker', `
const item = $input.first();
const q = item.json.query || {};
const id = String(q.o || '').toLowerCase();
const nonce = crypto.randomBytes(16).toString('base64url');
if (!UUID_RE.test(id)) return [{ json: { status: 404, html: 'This link is not valid. / यह लिंक सही नहीं है।', csp: "default-src 'none'", type: 'text/plain; charset=utf-8' } }];
// the "order more" link is only shown if the table token is genuine
const t = verifyTableToken(q.t, $env.TABLE_TOKEN_SECRET);
return [{ json: { status: 200, html: buildTrackerHtml(id, t.ok ? q.t : '', nonce), csp: cspHeader(nonce), type: 'text/html; charset=utf-8' } }];`, [220, 200]),
    respond('Respond tracker', 'text', '={{ $json.html }}', '={{ $json.status }}',
      { ...BASE_HEADERS, 'Content-Type': '={{ $json.type }}', 'Content-Security-Policy': '={{ $json.csp }}', 'X-Frame-Options': 'DENY' }, [440, 200]),
  ];
  return workflow('AegisQR 5 - Order tracker page', nodes, {
    'GET tracker': [['Render tracker']],
    'Render tracker': [['Respond tracker']],
  });
}

const out = path.join(root, 'workflows');
fs.mkdirSync(out, { recursive: true });
const all = { '1-menu-page.json': menuWorkflow(), '2-place-order.json': orderWorkflow(), '3-payment-webhook.json': paymentWorkflow(), '4-order-status.json': statusWorkflow(), '5-order-tracker.json': trackerWorkflow() };
for (const [f, wf] of Object.entries(all)) {
  fs.writeFileSync(path.join(out, f), JSON.stringify(wf, null, 2) + '\n');
  console.log('wrote workflows/' + f, '(' + wf.nodes.length + ' nodes)');
}
