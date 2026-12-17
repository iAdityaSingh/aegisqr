// Browser-level smoke test: loads the real page in jsdom and clicks through it.
// Needs a FRESH database (schema + seed, no orders): npm i --no-save jsdom ; then npm run test:ui
const { JSDOM, VirtualConsole } = require('jsdom');
const { Pool } = require('pg');
const { createServer } = require('../../tools/dev-server.js');
const S = require('../../lib/security.js');
(async () => {
  const db = new Pool({ connectionString: process.env.TEST_APP_DATABASE_URL, max: 4 });
  const env = { TABLE_TOKEN_SECRET: 't'.repeat(48), PAYMENT_WEBHOOK_SECRET: 'p'.repeat(48), SESSION_SECRET: 's'.repeat(48), DASH_PASSWORD: 'demo-pass-1' };
  const server = createServer({ db, env, baseUrl: 'http://localhost:0' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const token = S.signTableToken({ table: 6, version: 1, expiresAt: Math.floor(Date.now() / 1000) + 3600 }, env.TABLE_TOKEN_SECRET);
  const errors = []; const vc = new VirtualConsole(); vc.on('jsdomError', (e) => errors.push(e.message));
  const res = await fetch(base + '/m?t=' + token);
  const html = await res.text();
  const dom = new JSDOM(html, { url: base + '/m?t=' + token, runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) { w.fetch = (u, o) => fetch(base + u, o); w.scrollTo = () => {}; } });
  const d = dom.window.document; const $ = (s) => d.querySelector(s);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
  ok(res.headers.get('content-security-policy').includes("script-src 'nonce-"), 'CSP header with nonce');
  ok($('header h1').textContent === 'Table 6 / टेबल 6', 'header: ' + $('header h1').textContent);
  ok(d.querySelectorAll('.chip').length === 3, 'category chips: ' + Array.from(d.querySelectorAll('.chip')).map((c) => c.textContent).join(', '));
  ok(d.querySelectorAll('.item').length === 7, '7 dishes listed');
  ok(!$('#bar').classList.contains('show'), 'cart bar hidden until something is added');
  const item = d.querySelectorAll('.item')[2]; // dal makhani
  item.querySelector('[data-act=plus]').click(); item.querySelector('[data-act=plus]').click();
  ok($('#bar').classList.contains('show') && $('#cnt').textContent === '2' && $('#sum').textContent === '₹480', 'cart: ' + $('#cnt').textContent + ' items ' + $('#sum').textContent);
  ok(item.classList.contains('on'), 'selected dish highlighted');
  $('#note').value = 'less spicy';
  $('#go').click(); await wait(800);
  const nav = errors.filter((e) => /navigation/i.test(e));   // jsdom cannot navigate; it reports the attempt
  ok(nav.length === 1, 'after ordering the page redirects to the live tracker (' + nav.length + ' navigation)');
  ok(!$('#done'), 'old dead-end thank-you overlay is gone');
  // order really stored with note and table 6
  const row = (await db.query("SELECT table_no, order_type, note, total_paise FROM orders ORDER BY created_at DESC LIMIT 1 ")).rows[0];
  ok(row.table_no === 6 && row.order_type === 'dine_in' && row.note === 'less spicy' && row.total_paise === 48000, 'stored: ' + JSON.stringify(row));
  const real = errors.filter((e) => !/navigation/i.test(e));
  ok(real.length === 0, 'no JavaScript errors' + real.join('|'));
  server.close(); await db.end(); process.exit(process.exitCode || 0);
})().catch((e) => { console.error('CRASH', e); process.exit(2); });
