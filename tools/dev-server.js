#!/usr/bin/env node
'use strict';
// AegisQR local demo server.
//   - Runs the REAL generated workflows (workflows/*.json) through tools/n8n-emulator.js, so /m, /api/order
//     and /api/pay-hook behave exactly like the n8n flows (same security library, same SQL).
//   - Adds an owner dashboard (/dash) and a table-QR page (/dash/qr) for trying the system in a browser.
// This is a DEMO/DEV tool, not the production path (production = n8n behind nginx, see docker-compose.yml).
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const Q = require('../lib/queries.js');
const S = require('../lib/security.js');
const A = require('../lib/dashboard-auth.js');
const C = require('../lib/counter.js');
const P = require('../lib/payments.js');
const { dashHtml } = require('./dashboard-page.js');
const { runWorkflow } = require('./n8n-emulator.js');

const load = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'workflows', f), 'utf8'));
const MAX_BODY = 16 * 1024;
const SESSION_TTL = 8 * 3600;

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0; let done = false;
    req.on('data', (c) => {
      if (done) return;                       // keep draining (discarding) so the client can read our 413
      n += c.length;
      if (n > MAX_BODY) { done = true; chunks.length = 0; reject(Object.assign(new Error('too large'), { status: 413 })); } else chunks.push(c);
    });
    req.on('end', () => { if (!done) resolve(Buffer.concat(chunks)); });
    req.on('error', (e) => { if (!done) reject(e); });
  });
}

async function readJson(req) {
  const raw = await readBody(req);            // a 413 propagates
  try { return JSON.parse(raw.toString('utf8')); } catch (e) { return null; }   // malformed JSON -> null
}

// DEMO payment gateway page. Clearly labelled; only served when demo payments are enabled.
function demoGatewayHtml(orderId, o, nonce) {
  const css = 'body{margin:0;font:16px/1.4 system-ui,"Segoe UI","Noto Sans Devanagari",sans-serif;background:#f3f4f6;color:#111}' +
    '.top{background:#fde68a;color:#92400e;text-align:center;padding:10px;font-weight:700;font-size:14px}main{max-width:440px;margin:auto;padding:18px}' +
    '.card{background:#fff;border-radius:20px;padding:20px;box-shadow:0 8px 28px #0001;margin-bottom:14px}.amt{font-size:42px;font-weight:900;margin:2px 0}' +
    '.app{display:flex;align-items:center;gap:14px;width:100%;border:2px solid #e5e7eb;background:#fff;border-radius:16px;padding:14px;margin-top:10px;font:inherit;font-weight:700;font-size:17px;cursor:pointer;text-align:left}' +
    '.app:hover{border-color:#2563eb}.ic{width:40px;height:40px;border-radius:12px;color:#fff;display:flex;align-items:center;justify-content:center;font-weight:900}' +
    '#st{text-align:center;font-weight:700;min-height:24px;margin-top:12px}a{color:#2563eb}';
  const js = `(function(){var id=document.body.dataset.id;var st=document.getElementById('st');
document.querySelectorAll('.app').forEach(function(b){b.addEventListener('click',function(){
document.querySelectorAll('.app').forEach(function(x){x.disabled=true});st.textContent='Opening '+b.dataset.n+'... / '+b.dataset.n+' खुल रहा है...';
setTimeout(function(){st.textContent='Confirming payment... / पेमेंट की पुष्टि हो रही है...';
fetch('/pay/demo/complete',{method:'POST',headers:{'Content-Type':'application/json','X-Aegis':'1'},body:JSON.stringify({id:id})}).then(function(r){return r.json()}).then(function(j){
if(j.ok){st.textContent='\u2713 Payment successful / पेमेंट सफल';setTimeout(function(){location.href='/t?o='+encodeURIComponent(id)+'&razorpay_payment_link_status=paid'},900)}else{st.textContent='Payment failed. Please go back. / पेमेंट नहीं हुआ। वापस जाएं।'}}).catch(function(){st.textContent='Network error / नेटवर्क त्रुटि'})},1200)})})})();`;
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Demo payment</title><style nonce="' + nonce + '">' + css +
    '.c1{background:#4285f4}.c2{background:#5f259f}.c3{background:#00baf2}.c4{background:#ff6a2b}</style></head><body data-id="' + S.escapeHtml(orderId) + '">' +
    '<div class="top">DEMO PAYMENT PAGE: no real money moves / डेमो पेमेंट पेज: असली पैसे नहीं कटेंगे</div><main><div class="card"><div>Order #' + S.escapeHtml(o.ticket_no) + '</div><div class="amt">' + S.escapeHtml(S.formatRupees(o.total_paise)) + '</div>' +
    '<div>Pay with / इससे पेमेंट करें</div>' +
    ['Google Pay|c1|G', 'PhonePe|c2|Pe', 'Paytm|c3|P', 'Any UPI app|c4|U'].map((x) => { const [n, c, ch] = x.split('|'); return '<button class="app" type="button" data-n="' + n + '"><span class="ic ' + c + '">' + ch + '</span>' + n + '</button>'; }).join('') +
    '<div id="st"></div></div><p style="text-align:center"><a href="/t?o=' + S.escapeHtml(orderId) + '">&larr; Back to my order / वापस ऑर्डर पर</a></p></main><script nonce="' + nonce + '">' + js + '</script></body></html>';
}

function createServer({ db, env, baseUrl, demoPayments = true, fetchImpl, trustProxy = false }) {
  const menuWf = load('1-menu-page.json'), orderWf = load('2-place-order.json'), payWf = load('3-payment-webhook.json');
  const statusWf = load('4-order-status.json'), trackerWf = load('5-order-tracker.json');
  const payLimiter = A.makeRateLimiter({ max: 10, windowMs: 60000 });
  const baseHost = (() => { try { return new URL(baseUrl).host; } catch (e) { return ''; } })();
  const limiter = A.makeRateLimiter({ max: 5, windowMs: 60000 });
  const SEC = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' };
  const send = (res, status, body, headers = {}) => {
    const isObj = body !== null && typeof body === 'object';
    res.writeHead(status, { ...SEC, 'Content-Type': isObj ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8', ...headers });
    res.end(isObj ? JSON.stringify(body) : String(body));
  };
  const sendWf = (res, r) => send(res, r.status, r.body, r.headers);
  const authed = (req) => A.verifySession(A.parseCookies(req.headers.cookie).sid, env.SESSION_SECRET);
  const audit = (event, ip, detail) => db.query(Q.AUDIT, [event, ip, JSON.stringify(detail), 200, 'ok']);

  // Cross-site request guards. A browser on another website cannot send JSON with a custom header (that needs a
  // CORS preflight we never allow), and its Origin would not match ours.
  const originOk = (req) => {
    const o = req.headers.origin;
    if (!o) return true;
    try { const h = new URL(o).host; return h === req.headers.host || h === baseHost; } catch (e) { return false; }
  };
  const isJson = (req) => /^application\/json/.test(req.headers['content-type'] || '');
  const csrfOk = (req) => req.headers['x-aegis'] === '1' && isJson(req) && originOk(req);

  // Builds a correctly signed "payment_link.paid" webhook for an order and runs it through the REAL payment
  // workflow, exactly as the payment provider would. Used by the demo gateway and the dashboard demo button.
  async function sendSignedPayment(orderId, ip) {
    const t = await db.query(Q.ORDER_TOTAL, [orderId]);
    if (!t.rows.length) return { found: false };
    const payload = Buffer.from(JSON.stringify({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: 'plink_demo', reference_id: orderId, amount_paid: t.rows[0].total_paise, status: 'paid' } } } }));
    const h = { 'x-real-ip': ip, 'x-razorpay-signature': S.hmacHex(env.PAYMENT_WEBHOOK_SECRET, payload), 'x-razorpay-event-id': 'evt_demo_' + crypto.randomBytes(6).toString('hex') };
    const r = await runWorkflow(payWf, db, { json: { headers: h, body: JSON.parse(payload.toString()) } }, payload, env);
    return { found: true, ok: r.status === 200 };
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const remote = String(req.socket.remoteAddress || 'unknown');
    // Behind a tunnel/proxy on THIS machine the real client address arrives in a header. It is trusted only when
    // the connection itself comes from loopback, so nobody on the network can spoof it.
    const viaLocalProxy = trustProxy && /^(::1|127\.|::ffff:127\.)/.test(remote) && req.headers['cf-connecting-ip'];
    const ip = String(viaLocalProxy || remote).slice(0, 64);
    const headers = { ...req.headers, 'x-real-ip': ip };   // the edge always overwrites this header
    const p = url.pathname;

    // ---- the three public routes: run the real workflows ----
    if (req.method === 'GET' && p === '/m') {
      return sendWf(res, await runWorkflow(menuWf, db, { json: { headers, query: Object.fromEntries(url.searchParams) } }, null, env));
    }
    if (req.method === 'POST' && p === '/api/order') {
      const body = await readJson(req);
      return sendWf(res, await runWorkflow(orderWf, db, { json: { headers, body } }, null, env));
    }
    if (req.method === 'POST' && p === '/api/pay-hook') {
      const raw = await readBody(req); let body = {}; try { body = JSON.parse(raw.toString('utf8')); } catch (e) { /* signature check will fail first */ }
      return sendWf(res, await runWorkflow(payWf, db, { json: { headers, body } }, raw, env));
    }

    if (req.method === 'GET' && p === '/t') {
      return sendWf(res, await runWorkflow(trackerWf, db, { json: { headers, query: Object.fromEntries(url.searchParams) } }, null, env));
    }
    if (req.method === 'GET' && p === '/api/order-status') {
      return sendWf(res, await runWorkflow(statusWf, db, { json: { headers, query: Object.fromEntries(url.searchParams) } }, null, env));
    }
    if (req.method === 'POST' && p === '/api/pay-online') {
      // Start an online payment for an order. The amount ALWAYS comes from our database, never from the client.
      if (!isJson(req) || !originOk(req)) return send(res, 403, { error: 'forbidden' });
      const lim = payLimiter.check(ip);
      if (!lim.ok) return send(res, 429, { error: 'too_many_attempts' }, { 'Retry-After': String(lim.retryAfter) });
      const b = (await readJson(req)) || {};
      const id = String(b.id || '').toLowerCase();
      if (!S.UUID_RE.test(id)) return send(res, 400, { error: 'invalid_request' });
      const o = (await db.query(Q.ORDER_FOR_PAY, [id])).rows[0];
      if (!o) return send(res, 404, { error: 'not_found' });
      if (o.paid) return send(res, 409, { error: 'already_paid' });
      if (o.status === 'cancelled') return send(res, 409, { error: 'order_cancelled' });
      let link = null; let provider = 'demo';
      if (env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET) {
        provider = 'razorpay';
        try {
          const rq = P.buildPaymentLinkRequest({ keyId: env.RAZORPAY_KEY_ID, keySecret: env.RAZORPAY_KEY_SECRET, orderId: id, ticket: o.ticket_no,
            amountPaise: o.total_paise, callbackUrl: baseUrl + '/t?o=' + id, upiOnly: env.RAZORPAY_UPI_ONLY === '1' });
          const resp = await (fetchImpl || fetch)(rq.url, rq.options);
          if (resp.ok) link = P.safePaymentUrl((await resp.json()).short_url);
        } catch (e) { link = null; }
        if (!link) { await audit('payment.link_failed', ip, { order: id }); return send(res, 502, { error: 'payment_unavailable' }); }
      } else if (demoPayments) {
        link = baseUrl + '/pay/demo?o=' + id;
      } else return send(res, 503, { error: 'payment_unavailable' });
      await audit('payment.link_created', ip, { order: id, provider });
      return send(res, 200, { url: link });
    }
    if (demoPayments && req.method === 'GET' && p === '/pay/demo') {
      // DEMO payment page: shows how the real flow feels (pick a UPI app, pay, come back). No real money moves.
      const id = String(url.searchParams.get('o') || '').toLowerCase();
      const o = S.UUID_RE.test(id) ? (await db.query(Q.ORDER_FOR_PAY, [id])).rows[0] : null;
      if (!o) return send(res, 404, 'Not found');
      if (o.paid) { res.writeHead(302, { Location: '/t?o=' + id, ...SEC }); return res.end(); }
      const nonce = crypto.randomBytes(16).toString('base64url');
      return send(res, 200, demoGatewayHtml(id, o, nonce), { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': S.cspHeader(nonce) });
    }
    if (demoPayments && req.method === 'POST' && p === '/pay/demo/complete') {
      if (!csrfOk(req)) return send(res, 403, { error: 'forbidden' });
      const b = (await readJson(req)) || {};
      const id = String(b.id || '').toLowerCase();
      if (!S.UUID_RE.test(id)) return send(res, 400, { error: 'invalid_request' });
      const r = await sendSignedPayment(id, ip);
      if (!r.found) return send(res, 404, { error: 'not_found' });
      return send(res, 200, { ok: r.ok });
    }

    // ---- owner dashboard ----
    if (req.method === 'GET' && (p === '/' || p === '/dash')) {
      if (p === '/') { res.writeHead(302, { Location: '/dash', ...SEC }); return res.end(); }
      const nonce = crypto.randomBytes(16).toString('base64url');
      return send(res, 200, dashHtml(nonce), { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': S.cspHeader(nonce) });
    }
    if (p.startsWith('/dash/') && req.method === 'POST' && !csrfOk(req)) return send(res, 403, { error: 'forbidden' });
    if (req.method === 'POST' && p === '/dash/login') {
      const lim = limiter.check(ip);
      if (!lim.ok) { await audit('dash.login_throttled', ip, {}); return send(res, 429, { error: 'too_many_attempts' }, { 'Retry-After': String(lim.retryAfter) }); }
      const body = (await readJson(req)) || {};
      if (!A.passwordMatches(body && body.password, env.DASH_PASSWORD)) { await audit('dash.login_failed', ip, {}); return send(res, 401, { error: 'unauthorized' }); }
      limiter.reset(ip);
      await audit('dash.login_ok', ip, {});
      const sid = A.signSession(env.SESSION_SECRET, SESSION_TTL);
      return send(res, 200, { ok: true }, { 'Set-Cookie': 'sid=' + sid + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=' + SESSION_TTL });
    }
    if (req.method === 'POST' && p === '/dash/logout') {
      return send(res, 200, { ok: true }, { 'Set-Cookie': 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
    }
    if (p.startsWith('/dash/') && !authed(req)) return send(res, 401, { error: 'unauthorized' });

    if (req.method === 'GET' && p === '/dash/api/state') {
      const [stats, orders, menu, tables] = await Promise.all([db.query(Q.DASH_STATS), db.query(Q.DASH_ORDERS), db.query(Q.DASH_MENU), db.query(Q.TABLES_ACTIVE)]);
      return send(res, 200, { stats: stats.rows[0], orders: orders.rows, menu: menu.rows, tables: tables.rows, demo: demoPayments });
    }
    if (req.method === 'POST' && p === '/dash/api/order-status') {
      const b = (await readJson(req)) || {};
      if (!S.UUID_RE.test(String(b.id)) || !['preparing', 'ready', 'served', 'cancelled'].includes(b.status)) return send(res, 400, { error: 'invalid_request' });
      const r = await db.query(Q.SET_ORDER_STATUS, [b.id, b.status]);
      await audit('dash.order_status', ip, { order: b.id, status: b.status, changed: r.rows.length });
      return send(res, r.rows.length ? 200 : 409, { ok: r.rows.length === 1 });
    }
    if (req.method === 'POST' && p === '/dash/api/toggle-item') {
      const b = (await readJson(req)) || {};
      if (!Number.isInteger(b.id) || b.id < 1) return send(res, 400, { error: 'invalid_request' });
      const r = await db.query(Q.TOGGLE_ITEM, [b.id]);
      await audit('dash.toggle_item', ip, { item: b.id, available: r.rows[0] && r.rows[0].available });
      return send(res, 200, { ok: r.rows.length === 1 });
    }
    if (req.method === 'POST' && p === '/dash/api/simulate-payment' && demoPayments) {
      const b = (await readJson(req)) || {};
      if (!S.UUID_RE.test(String(b.id))) return send(res, 400, { error: 'invalid_request' });
      const r = await sendSignedPayment(b.id, ip);
      if (!r.found) return send(res, 404, { error: 'not_found' });
      return send(res, 200, { ok: r.ok });
    }
    if (req.method === 'POST' && p === '/dash/api/mark-paid') {
      const b = (await readJson(req)) || {};
      if (!S.UUID_RE.test(String(b.id)) || !C.PAY.includes(b.method)) return send(res, 400, { error: 'invalid_request' });
      const r = await db.query(Q.MARK_PAID, [b.id, b.method]);
      await audit('payment.counter', ip, { order: b.id, method: b.method, changed: r.rows.length });
      return send(res, r.rows.length ? 200 : 409, { ok: r.rows.length === 1 });
    }
    if (req.method === 'POST' && p === '/dash/api/counter-order') {
      // Staff-entered order (dine-in or parcel). Same rules as guest orders: allow-list validation,
      // prices only from the database, integer paise, idempotency key.
      const v = C.validateCounterOrder(await readJson(req));
      if (!v.ok) { await audit('counter_order.rejected', ip, { reason: v.reason }); return send(res, 400, { error: 'invalid_request' }); }
      if (v.type === 'dine_in') {
        const t = await db.query(Q.TABLE_ACTIVE, [v.table]);
        if (t.rows[0].valid !== true) return send(res, 400, { error: 'invalid_request' });
      }
      const menu = await db.query(Q.MENU_FOR_ORDER, ['{' + v.items.map((i) => i.id).join(',') + '}']);
      const priced = S.priceOrder(v.items, menu.rows);
      if (!priced.ok) { await audit('counter_order.rejected', ip, { reason: priced.reason }); return send(res, priced.status, { error: priced.publicError }); }
      const ins = await db.query(Q.COUNTER_ORDER, [v.type, v.table, v.name, priced.total, v.note, v.key, JSON.stringify(priced.lines), v.payNow]);
      const row = ins.rows[0];
      await audit(row.inserted ? 'counter_order.created' : 'counter_order.replayed', ip, { order: row.id, type: v.type, table: v.table, paid_now: v.payNow });
      return send(res, row.inserted ? 201 : 200, { ok: true, orderId: row.id, ticket: Number(row.ticket_no) });
    }
    if (req.method === 'GET' && p === '/dash/api/qr') {
      const QR = require('qrcode');
      const tables = (await db.query(Q.TABLES_ACTIVE)).rows;
      const exp = Math.floor(Date.now() / 1000) + 30 * 86400;
      const cards = await Promise.all(tables.map(async (t) => {
        const link = baseUrl + '/m?t=' + S.signTableToken({ table: t.table_no, version: t.token_version, expiresAt: exp }, env.TABLE_TOKEN_SECRET);
        return { table: t.table_no, img: await QR.toDataURL(link, { errorCorrectionLevel: 'M', margin: 2, width: 280 }) };
      }));
      return send(res, 200, { base: baseUrl, local: /localhost|127\.0\.0\.1/.test(baseUrl), cards });
    }
    return send(res, 404, { error: 'not_found' });
  }

  return http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (e && e.status === 413) return send(res, 413, { error: 'too_large' }, { Connection: 'close' });
      console.error('request error:', e && e.message);
      if (!res.headersSent) send(res, 500, { error: 'server_error' });
    });
  });
}

// Candidate addresses a phone on the same Wi-Fi could use. Prefers home/office ranges over virtual adapters.
function lanCandidates() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const i of list || []) {
      if (i.family !== 'IPv4' || i.internal) continue;
      const virtual = /vethernet|wsl|docker|virtual|vmware|vbox|hyper-v|loopback|tailscale|zerotier/i.test(name);
      const rank = i.address.startsWith('192.168.') ? 0 : i.address.startsWith('10.') ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(i.address) ? 2 : 3;
      out.push({ name, address: i.address, score: rank + (virtual ? 10 : 0) });
    }
  }
  return out.sort((a, b) => a.score - b.score);
}

if (require.main === module) {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) { console.error('Set DATABASE_URL first, e.g.\n  $env:DATABASE_URL="postgres://aegis_app:apppw@127.0.0.1:5432/aegis_test"'); process.exit(1); }
  const { Pool } = require('pg');
  const rnd = () => crypto.randomBytes(24).toString('hex');
  const env = {
    TABLE_TOKEN_SECRET: process.env.TABLE_TOKEN_SECRET || rnd(),
    PAYMENT_WEBHOOK_SECRET: process.env.PAYMENT_WEBHOOK_SECRET || rnd(),
    SESSION_SECRET: process.env.SESSION_SECRET || rnd(),
    DASH_PASSWORD: process.env.DASH_PASSWORD || crypto.randomBytes(5).toString('hex'),
  };
  const lan = process.env.DEMO_LAN === '1' || process.argv.includes('--lan');
  const host = lan ? '0.0.0.0' : '127.0.0.1';
  const port = Number(process.env.PORT || 3000);
  const cands = lanCandidates();
  const lanIp = process.env.DEMO_HOST || (cands[0] && cands[0].address) || 'localhost';
  const publicUrl = (process.env.PUBLIC_URL || '').replace(/\/$/, '');
  if (publicUrl && !/^https?:\/\/[^\s/]+$/.test(publicUrl)) { console.error('PUBLIC_URL must look like https://something.trycloudflare.com (no path)'); process.exit(1); }
  const baseUrl = publicUrl || 'http://' + (lan ? lanIp : 'localhost') + ':' + port;
  const realPay = !!(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);
  if (realPay) {
    env.RAZORPAY_KEY_ID = process.env.RAZORPAY_KEY_ID; env.RAZORPAY_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET; env.RAZORPAY_UPI_ONLY = process.env.RAZORPAY_UPI_ONLY || '';
    if (!process.env.PAYMENT_WEBHOOK_SECRET) { console.error('With Razorpay keys you must also set PAYMENT_WEBHOOK_SECRET to the secret you typed in the Razorpay webhook settings.'); process.exit(1); }
    if (!publicUrl) console.warn('  WARNING: Razorpay needs a public https address for the payment webhook. Set PUBLIC_URL (see docs/TESTING.md).');
  }
  // The demo gateway would let anyone "pay" for free, so it is switched off as soon as real keys are present.
  const demoPayments = !realPay;
  const server = createServer({ db: new Pool({ connectionString: dbUrl, max: 5 }), env, baseUrl, demoPayments, trustProxy: !!publicUrl });
  server.listen(port, host, () => {
    console.log('\n  AegisQR demo is running\n');
    console.log('  Dashboard (open on THIS computer): http://localhost:' + port + '/dash');
    console.log('  Dashboard password (this run only): ' + env.DASH_PASSWORD + '\n');
    if (publicUrl) {
      console.log('  PUBLIC LINK MODE: QR codes point to ' + publicUrl + '  (works on mobile data, any network)');
      console.log('  This makes the dashboard reachable from the internet: use a strong DASH_PASSWORD, and stop when finished.');
      if (!realPay) console.log('  NOTE: the DEMO payment page is on. Anyone holding an order link could mark it paid, so use this mode only for testing.');
      if (realPay) console.log('  Razorpay webhook URL to set: ' + publicUrl + '/api/pay-hook   event: payment_link.paid');
    }
    console.log('  Online payment: ' + (realPay ? 'REAL Razorpay (test/live depends on your keys)' : 'DEMO payment page (no real money)') + '\n');
    if (lan) {
      console.log('  PHONE MODE is ON. QR codes point to: ' + baseUrl);
      console.log('  Phone and computer must be on the same Wi-Fi. If Windows asks, click "Allow" (Private networks).');
      if (cands.length > 1) console.log('  Other addresses found: ' + cands.slice(1).map((c) => c.address + ' (' + c.name + ')').join(', ') + '\n  If the phone cannot open the page, restart with:  $env:DEMO_HOST="<one of those>"');
    } else if (!publicUrl) {
      console.log('  Phone scanning is OFF. To scan QR codes with a phone, stop (Ctrl+C) and run:  npm run demo:phone');
    }
    console.log('\n  Stop with Ctrl+C.\n');
  });
}
module.exports = { createServer };
