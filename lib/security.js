'use strict';
// AegisQR security core.
// Single source of truth: this file is unit-tested with `node --test` AND embedded
// verbatim into the n8n Code nodes by tools/build-workflows.js.
// Everything above the "exports" marker must run inside the n8n Code-node sandbox
// (needs NODE_FUNCTION_ALLOW_BUILTIN=crypto).

const crypto = require('crypto');

const LIMITS = Object.freeze({
  MAX_LINES: 30,          // distinct dishes per order
  MAX_QTY: 20,            // per dish
  MAX_NOTE: 200,          // characters
  MAX_TOTAL_PAISE: 5000000, // sanity cap: Rs 50,000 per order
  MAX_TABLE: 999,
});

const hmacHex = (secret, data) =>
  crypto.createHmac('sha256', secret).update(data).digest('hex');

// Constant-time comparison. Never use === on signatures.
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function requireSecret(secret, name) {
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new Error(name + ' must be set and at least 32 characters');
  }
}

// ---------- Signed table tokens (the QR payload) ----------
// token = base64url(JSON{t:table, v:version, e:expiryEpochSec}) + "." + HMAC-SHA256 hex
// A guest cannot forge or alter a table number; "v" lets staff revoke a leaked QR
// by bumping tables.token_version in the database.
function signTableToken({ table, version, expiresAt }, secret) {
  requireSecret(secret, 'TABLE_TOKEN_SECRET');
  const payload = Buffer.from(JSON.stringify({ t: table, v: version, e: expiresAt })).toString('base64url');
  return payload + '.' + hmacHex(secret, payload);
}

function verifyTableToken(token, secret, nowSec) {
  requireSecret(secret, 'TABLE_TOKEN_SECRET');
  const now = nowSec === undefined ? Math.floor(Date.now() / 1000) : nowSec;
  if (typeof token !== 'string' || token.length === 0 || token.length > 300) return { ok: false, reason: 'malformed' };
  const parts = token.split('.');
  if (parts.length !== 2) return { ok: false, reason: 'malformed' };
  const [payload, sig] = parts;
  if (!safeEqual(hmacHex(secret, payload), sig)) return { ok: false, reason: 'bad_signature' };
  let d;
  try { d = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); }
  catch (e) { return { ok: false, reason: 'malformed' }; }
  const int = (x) => Number.isInteger(x);
  if (!d || !int(d.t) || d.t < 1 || d.t > LIMITS.MAX_TABLE || !int(d.v) || d.v < 1 || !int(d.e)) {
    return { ok: false, reason: 'malformed' };
  }
  if (d.e < now) return { ok: false, reason: 'expired' };
  return { ok: true, table: d.t, version: d.v };
}

// ---------- Order input validation ----------
// Allow-list validation. Prices are NEVER accepted from the client.
function sanitizeNote(note) {
  if (note === undefined || note === null || note === '') return { ok: true, value: '' };
  if (typeof note !== 'string') return { ok: false };
  // strip control chars and bidi overrides, collapse whitespace
  const cleaned = note
    .normalize('NFKC')
    .replace(/[\u0000-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length > LIMITS.MAX_NOTE) return { ok: false };
  return { ok: true, value: cleaned };
}

function validateOrderInput(body) {
  const bad = (reason) => ({ ok: false, status: 400, reason, publicError: 'invalid_request' });
  if (!body || typeof body !== 'object' || Array.isArray(body)) return bad('body_not_object');
  const allowed = new Set(['token', 'items', 'note', 'key']);
  for (const k of Object.keys(body)) if (!allowed.has(k)) return bad('unexpected_field');
  if (typeof body.key !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(body.key)) return bad('bad_idempotency_key');
  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > LIMITS.MAX_LINES) return bad('bad_items');
  const merged = new Map();
  for (const it of body.items) {
    if (!it || typeof it !== 'object') return bad('bad_item');
    const { id, qty } = it;
    if (!Number.isInteger(id) || id < 1 || id > 2147483647) return bad('bad_item_id');
    if (!Number.isInteger(qty) || qty < 1 || qty > LIMITS.MAX_QTY) return bad('bad_qty');
    merged.set(id, (merged.get(id) || 0) + qty);
  }
  for (const q of merged.values()) if (q > LIMITS.MAX_QTY) return bad('bad_qty');
  const note = sanitizeNote(body.note);
  if (!note.ok) return bad('bad_note');
  return {
    ok: true,
    token: body.token,
    key: body.key,
    note: note.value,
    items: Array.from(merged, ([id, qty]) => ({ id, qty })),
  };
}

// ---------- Server-side pricing ----------
// menuRows come from the database. Integer paise only: no floating point money.
function priceOrder(items, menuRows) {
  const byId = new Map();
  for (const r of menuRows) if (r && Number.isInteger(Number(r.id))) byId.set(Number(r.id), r);
  const lines = [];
  let total = 0;
  for (const it of items) {
    const row = byId.get(it.id);
    if (!row) return { ok: false, status: 422, reason: 'unknown_item', publicError: 'item_unavailable' };
    if (row.available !== true) return { ok: false, status: 422, reason: 'item_unavailable', publicError: 'item_unavailable' };
    const price = Number(row.price_paise);
    if (!Number.isInteger(price) || price < 0) return { ok: false, status: 500, reason: 'bad_price_in_db', publicError: 'server_error' };
    lines.push({ item_id: it.id, qty: it.qty, price });
    total += price * it.qty;
  }
  if (total <= 0 || total > LIMITS.MAX_TOTAL_PAISE) return { ok: false, status: 422, reason: 'total_out_of_range', publicError: 'invalid_request' };
  return { ok: true, lines, total };
}

// ---------- Payment webhook (Razorpay-style) ----------
// Signature = HMAC-SHA256(raw request body, webhook secret), hex, in x-razorpay-signature.
// It MUST be computed over the raw bytes, not re-serialised JSON.
function verifyWebhookSignature(rawBody, headerSig, secret) {
  requireSecret(secret, 'PAYMENT_WEBHOOK_SECRET');
  if (!Buffer.isBuffer(rawBody) || typeof headerSig !== 'string') return false;
  return safeEqual(hmacHex(secret, rawBody), headerSig.trim().toLowerCase());
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function parsePaymentLinkPaid(json, eventIdHeader) {
  try {
    if (!json || json.event !== 'payment_link.paid') return { ok: false, reason: 'ignored_event' };
    const e = json.payload.payment_link.entity;
    const orderId = String(e.reference_id || '').toLowerCase();
    if (!UUID_RE.test(orderId)) return { ok: false, reason: 'bad_reference' };
    const amount = e.amount_paid;
    if (!Number.isInteger(amount) || amount <= 0) return { ok: false, reason: 'bad_amount' };
    if (e.status !== 'paid') return { ok: false, reason: 'not_paid' };
    const linkId = String(e.id || '').slice(0, 64);
    const eventId = String(eventIdHeader || '').slice(0, 64);
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(eventId)) return { ok: false, reason: 'bad_event_id' };
    return { ok: true, orderId, amountPaise: amount, linkId, eventId };
  } catch (err) {
    return { ok: false, reason: 'malformed_payload' };
  }
}

// ---------- Output encoding + HTML (menu page) ----------
function escapeHtml(s) {
  return String(s).replace(/[&<>"'`]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]));
}

function cspHeader(nonce) {
  return [
    "default-src 'none'",
    "script-src 'nonce-" + nonce + "'",
    "style-src 'nonce-" + nonce + "'",
    "connect-src 'self'",
    "img-src 'self' data:",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

function formatRupees(paise) {
  const p = Number(paise);
  return '\u20B9' + (p / 100).toFixed(2).replace('.00', '');
}

// Guest menu page. Every dynamic value is HTML-escaped; the inline script (nonce-protected by the CSP)
// only reads data-* attributes and writes with textContent, never builds HTML from data.
function buildMenuHtml(menuRows, tableNo, token, nonce) {
  const rows = menuRows.filter((r) => r && r.id !== undefined && r.name);
  const cats = [];
  for (const r of rows) if (!cats.includes(r.category)) cats.push(r.category);
  const chips = cats.map((c, i) => '<a class="chip" href="#c' + i + '">' + escapeHtml(c) + '</a>').join('');
  const section = (cat, i) =>
    '<h2 id="c' + i + '">' + escapeHtml(cat) + '</h2>' +
    rows.filter((r) => r.category === cat).map((r) =>
      '<div class="item' + (r.available ? '' : ' off') + '" data-id="' + escapeHtml(r.id) + '" data-price="' + escapeHtml(r.price_paise) + '">' +
      '<div class="info"><div class="nm">' + escapeHtml(r.name) + '</div>' +
      (r.description ? '<div class="ds">' + escapeHtml(r.description) + '</div>' : '') +
      (r.allergens ? '<div class="al">&#9888; Contains / इसमें है: ' + escapeHtml(r.allergens) + '</div>' : '') +
      '<div class="pr">' + escapeHtml(formatRupees(r.price_paise)) + '</div></div>' +
      '<div class="act">' + (r.available
        ? '<div class="step"><button type="button" data-act="minus" aria-label="Remove one">&minus;</button><span class="q">0</span><button type="button" data-act="plus" aria-label="Add one">+</button></div>'
        : '<span class="so">Sold out / खत्म</span>') +
      '</div></div>').join('');
  const css = `
:root{--acc:#ff6a2b;--ink:#1f2430;--mut:#6b7280;--bg:#fff7f0;--line:#f1e4d8}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.4 system-ui,"Segoe UI","Noto Sans Devanagari","Nirmala UI",sans-serif;padding-bottom:150px}
header{background:linear-gradient(135deg,#ff6a2b,#ff9a3c);color:#fff;padding:22px 18px 18px;border-radius:0 0 26px 26px}
header h1{margin:0;font-size:24px}header p{margin:4px 0 0;opacity:.95;font-size:14px}
.chips{display:flex;gap:8px;overflow-x:auto;padding:14px 14px 4px;position:sticky;top:0;background:var(--bg);z-index:3}
.chip{white-space:nowrap;background:#fff;border:1px solid var(--line);border-radius:999px;padding:8px 14px;color:var(--ink);text-decoration:none;font-weight:600;font-size:14px}
main{padding:0 14px}
h2{font-size:15px;letter-spacing:.04em;text-transform:uppercase;color:var(--mut);margin:20px 4px 8px;scroll-margin-top:64px}
.item{display:flex;justify-content:space-between;gap:12px;background:#fff;border-radius:18px;padding:14px;margin-bottom:10px;box-shadow:0 4px 16px #ff6a2b14;border:2px solid transparent}
.item.on{border-color:var(--acc)}.item.off{opacity:.5}
.nm{font-weight:700}.ds{color:var(--mut);font-size:13px;margin-top:2px}.al{color:#b45309;font-size:12px;margin-top:4px}.pr{margin-top:6px;font-weight:700;color:var(--acc)}
.act{display:flex;align-items:center}.so{font-size:12px;font-weight:700;color:#b91c1c;background:#fee2e2;border-radius:999px;padding:6px 10px}
.step{display:flex;align-items:center;background:#fff3ea;border-radius:999px;padding:3px}
.step button{width:40px;height:40px;border-radius:50%;border:0;background:#fff;color:var(--acc);font-size:22px;font-weight:700;box-shadow:0 1px 3px #0002;cursor:pointer}
.q{min-width:32px;text-align:center;font-weight:700}
.note{margin:18px 4px 0}.note label{display:block;font-weight:700;margin-bottom:6px}
textarea{width:100%;border:1px solid var(--line);border-radius:14px;padding:12px;font:inherit;background:#fff}
#bar{position:fixed;left:0;right:0;bottom:0;background:#fff;padding:12px 16px calc(12px + env(safe-area-inset-bottom));box-shadow:0 -6px 24px #0002;border-radius:22px 22px 0 0;transform:translateY(110%);transition:transform .25s}
#bar.show{transform:none}
.sumrow{display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;font-weight:700}
#go{width:100%;border:0;border-radius:14px;background:var(--acc);color:#fff;font-size:17px;font-weight:800;padding:15px;cursor:pointer}
#go:disabled{opacity:.5}
#msg{color:#b91c1c;font-size:14px;min-height:18px;margin-top:6px}
`;
  const js = `(function(){
var cart={};var T=document.body.dataset.token;var busy=false;
function q(s){return document.querySelector(s)}
function money(p){return '\u20B9'+(p/100).toFixed(2).replace('.00','')}
function newKey(){var k=(window.crypto&&crypto.randomUUID?crypto.randomUUID():String(Date.now())+Math.random().toString(36).slice(2)).replace(/[^A-Za-z0-9_-]/g,'');while(k.length<16)k+='x';return k}
var key=newKey();
function update(){var n=0,t=0;document.querySelectorAll('.item').forEach(function(e){var c=cart[e.dataset.id]||0;var s=e.querySelector('.q');if(s)s.textContent=c;e.classList.toggle('on',c>0);n+=c;t+=c*Number(e.dataset.price)});
q('#cnt').textContent=n;q('#sum').textContent=money(t);q('#go').disabled=(n===0||busy);q('#bar').classList.toggle('show',n>0)}
document.addEventListener('click',function(ev){var b=ev.target.closest('button[data-act]');if(!b)return;var it=b.closest('.item');var id=it.dataset.id;var c=cart[id]||0;
c+=b.dataset.act==='plus'?1:-1;c=Math.max(0,Math.min(20,c));cart[id]=c;q('#msg').textContent='';update()});
var ERR={item_unavailable:'An item just sold out. Please refresh the page. / कोई आइटम खत्म हो गया है। पेज रिफ्रेश करें।',invalid_or_expired_qr:'This QR code is no longer valid. Please ask our staff. / यह QR अब मान्य नहीं है। कृपया स्टाफ से पूछें।'};
q('#go').addEventListener('click',function(){
var items=Object.keys(cart).filter(function(k){return cart[k]>0}).map(function(k){return{id:Number(k),qty:cart[k]}});
busy=true;update();q('#msg').textContent='Sending... / भेज रहे हैं...';
fetch('/api/order',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:T,items:items,note:q('#note').value,key:key})})
.then(function(r){return r.json().then(function(j){return{ok:r.ok,j:j}})})
.then(function(x){busy=false;if(x.ok){window.location.href='/t?o='+encodeURIComponent(x.j.orderId)+'&t='+encodeURIComponent(T);return}else{q('#msg').textContent=ERR[x.j.error]||'Could not place the order. Please try again. / ऑर्डर नहीं हो पाया। दोबारा कोशिश करें।'}update()})
.catch(function(){busy=false;q('#msg').textContent='No internet. Please try again. / इंटरनेट नहीं है। दोबारा कोशिश करें।';update()})});
update()})();`;
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta name="referrer" content="no-referrer"><title>Menu / मेनू</title><style nonce="' + nonce + '">' + css + '</style></head>' +
    '<body data-token="' + escapeHtml(token) + '">' +
    '<header><h1>Table ' + escapeHtml(tableNo) + ' / टेबल ' + escapeHtml(tableNo) + '</h1><p>Pick your dishes and tap Place order. / अपनी पसंद चुनें और ऑर्डर दबाएं।</p></header>' +
    '<nav class="chips">' + chips + '</nav><main>' + cats.map(section).join('') +
    '<div class="note"><label for="note">Note for the kitchen / रसोई के लिए नोट</label><textarea id="note" maxlength="200" rows="2" placeholder="e.g. less spicy, no onions / जैसे: कम तीखा, प्याज नहीं"></textarea></div></main>' +
    '<div id="bar"><div class="sumrow"><span><span id="cnt">0</span> items / आइटम</span><span id="sum">\u20B90</span></div>' +
    '<button id="go" type="button" disabled>Place order / ऑर्डर करें</button><div id="msg"></div></div>' +
    '<script nonce="' + nonce + '">' + js + '</script></body></html>';
}


// Live order tracker for the guest. Opened as /t?o=<order id>. Data comes from /api/order-status (a tiny public view),
// is written with textContent only, and the page runs under the same strict nonce CSP as the menu.
function buildTrackerHtml(orderId, backToken, nonce) {
  const css = `
:root{--acc:#ff6a2b;--ink:#1f2430;--mut:#6b7280;--bg:#fff7f0;--line:#f1e4d8;--ok:#16a34a}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.4 system-ui,"Segoe UI","Noto Sans Devanagari","Nirmala UI",sans-serif;min-height:100vh}
header{background:linear-gradient(135deg,#ff6a2b,#ff9a3c);color:#fff;padding:26px 18px 22px;border-radius:0 0 26px 26px;text-align:center}
header p{margin:0;opacity:.95}.num{font-size:54px;font-weight:900;line-height:1.1;margin:4px 0}
main{max-width:520px;margin:0 auto;padding:16px}
.banner{display:none;background:#dcfce7;color:#166534;border-radius:18px;padding:16px;margin-bottom:14px;font-weight:800;font-size:18px;text-align:center}
.banner.show{display:block;animation:pop .5s}.banner.cx{background:#fee2e2;color:#991b1b}
@keyframes pop{0%{transform:scale(.9)}60%{transform:scale(1.04)}100%{transform:scale(1)}}
.card{background:#fff;border-radius:20px;padding:18px;box-shadow:0 6px 22px #ff6a2b18;margin-bottom:14px}
.steps{list-style:none;margin:0;padding:0}
.steps li{display:flex;gap:14px;align-items:center;padding:10px 0;position:relative;color:var(--mut)}
.steps li::before{content:"";position:absolute;left:17px;top:44px;bottom:-10px;width:3px;background:var(--line)}
.steps li:last-child::before{display:none}
.dot{flex:none;width:36px;height:36px;border-radius:50%;background:var(--line);display:flex;align-items:center;justify-content:center;font-weight:800;color:var(--mut);z-index:1}
.steps li.done{color:var(--ink)}.steps li.done .dot{background:var(--ok);color:#fff}.steps li.done::before{background:var(--ok)}
.steps li.now{color:var(--ink);font-weight:800}.steps li.now .dot{background:var(--acc);color:#fff;box-shadow:0 0 0 6px #ff6a2b30;animation:pulse 1.6s infinite}
@keyframes pulse{50%{box-shadow:0 0 0 10px #ff6a2b10}}
.hi{display:block;font-weight:500;font-size:13px;color:var(--mut)}
.pay h2{margin:0 0 4px;font-size:17px}.pay p{margin:0 0 12px;color:var(--mut);font-size:14px}
.btn{display:block;width:100%;border:0;border-radius:14px;background:var(--acc);color:#fff;font:inherit;font-weight:800;font-size:17px;padding:15px;cursor:pointer;box-shadow:0 8px 18px #ff6a2b44}
.btn:disabled{opacity:.55}.alt{margin-top:10px;font-size:14px;color:var(--mut);text-align:center}
.paid{background:#dcfce7;color:#166534;border-radius:14px;padding:14px;font-weight:800;text-align:center}
.conf{background:#fef3c7;color:#92400e;border-radius:14px;padding:12px;margin-bottom:10px;font-weight:600;font-size:14px}
a.more{display:block;text-align:center;margin:8px 0 24px;color:var(--acc);font-weight:700;text-decoration:none}
#msg{color:#b91c1c;min-height:18px;margin-top:8px;font-size:14px;text-align:center}.fine{text-align:center;color:var(--mut);font-size:12px;margin-bottom:24px}
`;
  const js = `(function(){
var id=document.body.dataset.order,T=document.body.dataset.token;
function q(s){return document.querySelector(s)}
var ORDER=['received','preparing','ready','served'];var last=null,timer=null,alerted=false;
var returning=location.search.indexOf('razorpay_payment_link_status=paid')>=0;
function beep(){try{var C=window.AudioContext||window.webkitAudioContext;var c=new C();var o=c.createOscillator(),g=c.createGain();o.connect(g);g.connect(c.destination);o.frequency.value=880;g.gain.value=0.2;o.start();o.stop(c.currentTime+0.4)}catch(e){}}
function ready(){if(alerted)return;alerted=true;try{navigator.vibrate&&navigator.vibrate([300,150,300,150,300])}catch(e){}beep();document.title='\\u2705 Ready! / तैयार है!'}
function render(s){
q('#num').textContent='#'+s.ticket;
var cx=s.status==='cancelled';var idx=ORDER.indexOf(s.status);
var b=q('#banner');b.className='banner'+(s.status==='ready'||s.status==='served'||cx?' show':'')+(cx?' cx':'');
b.textContent=cx?'This order was cancelled. Please ask our staff. / यह ऑर्डर रद्द हो गया है। कृपया स्टाफ से पूछें।':(s.status==='ready'?'Your food is ready! / आपका खाना तैयार है!':(s.status==='served'?'Enjoy your meal! / भोजन का आनंद लें!':''));
document.querySelectorAll('.steps li').forEach(function(li,i){li.className=cx?'':(i<idx||s.status==='served'?'done':(i===idx?'now':''));var d=li.querySelector('.dot');d.textContent=(i<idx||s.status==='served')&&!cx?'\\u2713':String(i+1)});
if(s.status==='ready')ready();
var pay=q('#pay');var done=s.status==='served'||cx;
if(s.paid){pay.textContent='';var p=document.createElement('div');p.className='paid';p.textContent='\\u2713 Payment received. Thank you! / पेमेंट मिल गया। धन्यवाद!';pay.appendChild(p)}
else if(cx){pay.textContent=''}
else if(!pay.dataset.built){pay.dataset.built='1';pay.textContent='';
if(returning){var c=document.createElement('div');c.className='conf';c.textContent='Confirming your payment... / पेमेंट की पुष्टि हो रही है...';pay.appendChild(c)}
var h=document.createElement('h2');h.textContent='Pay now / अभी पेमेंट करें';pay.appendChild(h);
var pp=document.createElement('p');pp.textContent='Pay with any UPI app, card or net banking. / किसी भी UPI ऐप, कार्ड या नेट बैंकिंग से।';pay.appendChild(pp);
var btn=document.createElement('button');btn.type='button';btn.className='btn';btn.id='payBtn';btn.textContent='Pay online / ऑनलाइन पेमेंट करें';btn.addEventListener('click',payOnline);pay.appendChild(btn);
var a=document.createElement('div');a.className='alt';a.textContent='Or pay at the counter. / या काउंटर पर पेमेंट करें।';pay.appendChild(a)}
if(done&&s.paid&&timer){clearInterval(timer);timer=null}}
function payOnline(){var b=q('#payBtn');b.disabled=true;b.textContent='Opening payment... / पेमेंट खुल रहा है...';q('#msg').textContent='';
fetch('/api/pay-online',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:id})})
.then(function(r){return r.json().then(function(j){return{ok:r.ok,j:j}})})
.then(function(x){if(x.ok&&x.j.url){window.location.href=x.j.url}else{b.disabled=false;b.textContent='Pay online / ऑनलाइन पेमेंट करें';q('#msg').textContent=x.j.error==='already_paid'?'Already paid. / पेमेंट हो चुका है।':'Online payment is not available right now. Please pay at the counter. / ऑनलाइन पेमेंट अभी उपलब्ध नहीं है। कृपया काउंटर पर दें।'}})
.catch(function(){b.disabled=false;b.textContent='Pay online / ऑनलाइन पेमेंट करें';q('#msg').textContent='No internet. Please try again. / इंटरनेट नहीं है। दोबारा कोशिश करें।'})}
function poll(){fetch('/api/order-status?id='+encodeURIComponent(id)).then(function(r){if(r.status===404){q('#banner').className='banner show cx';q('#banner').textContent='Order not found. / ऑर्डर नहीं मिला।';return null}return r.json()}).then(function(s){if(!s)return;var sig=JSON.stringify(s);if(sig!==last){last=sig;render(s)}}).catch(function(){})}
if(T){var m=q('#more');m.href='/m?t='+encodeURIComponent(T);m.hidden=false}
poll();timer=setInterval(poll,4000);
})();`;
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta name="referrer" content="no-referrer"><title>Your order / आपका ऑर्डर</title><style nonce="' + nonce + '">' + css + '</style></head>' +
    '<body data-order="' + escapeHtml(orderId) + '" data-token="' + escapeHtml(backToken || '') + '">' +
    '<header><p>Your order number / आपका ऑर्डर नंबर</p><div class="num" id="num">#</div><p>We update this page by itself. / यह पेज अपने आप अपडेट होता है।</p></header><main>' +
    '<div class="banner" id="banner"></div>' +
    '<div class="card"><ol class="steps">' +
    '<li><span class="dot">1</span><span>Order received<span class="hi">ऑर्डर मिल गया</span></span></li>' +
    '<li><span class="dot">2</span><span>Being cooked<span class="hi">खाना बन रहा है</span></span></li>' +
    '<li><span class="dot">3</span><span>Ready<span class="hi">तैयार है</span></span></li>' +
    '<li><span class="dot">4</span><span>Served<span class="hi">परोसा गया</span></span></li></ol></div>' +
    '<div class="card pay" id="pay"><p>Loading... / लोड हो रहा है...</p></div><div id="msg"></div>' +
    '<a class="more" id="more" href="#" hidden>+ Order more / और मंगाएं</a>' +
    '<div class="fine">Keep this page open to hear when your food is ready. / खाना तैयार होने की आवाज़ के लिए यह पेज खुला रखें।</div></main>' +
    '<script nonce="' + nonce + '">' + js + '</script></body></html>';
}

// ---- exports (everything below is stripped when embedding into n8n) ----
module.exports = {
  LIMITS, hmacHex, safeEqual, signTableToken, verifyTableToken, sanitizeNote,
  validateOrderInput, priceOrder, verifyWebhookSignature, parsePaymentLinkPaid,
  escapeHtml, cspHeader, buildMenuHtml, buildTrackerHtml, formatRupees, UUID_RE,
};
