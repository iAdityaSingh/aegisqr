// Browser-level smoke test: loads the real page in jsdom and clicks through it.
// Needs a FRESH database (schema + seed, no orders): npm i --no-save jsdom ; then npm run test:ui
const { JSDOM, VirtualConsole } = require('jsdom');
const { Pool } = require('pg');
const { createServer } = require('../../tools/dev-server.js');
(async () => {
  const db = new Pool({ connectionString: process.env.TEST_APP_DATABASE_URL, max: 4 });
  const env = { TABLE_TOKEN_SECRET: 't'.repeat(48), PAYMENT_WEBHOOK_SECRET: 'p'.repeat(48), SESSION_SECRET: 's'.repeat(48), DASH_PASSWORD: 'demo-pass-1' };
  const server = createServer({ db, env, baseUrl: 'http://localhost:0' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  let cookie = '';
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => errors.push('jsdomError: ' + e.message));
  vc.on('error', (e) => errors.push('console.error: ' + e));
  const html = await (await fetch(base + '/dash')).text();
  const dom = new JSDOM(html, { url: base + '/dash', runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      w.fetch = async (u, o = {}) => { const r = await fetch(base + u, { ...o, headers: { ...(o.headers || {}), Cookie: cookie, Origin: base } }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return r; };
      w.AudioContext = function () { throw new Error('no audio in test'); };
    } });
  const w = dom.window, d = w.document;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const $ = (id) => d.getElementById(id);
  const vis = (id) => !$(id).classList.contains('hidden');
  const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
  await wait(300);
  ok(vis('login') && !vis('app'), 'login screen shown when signed out');
  // wrong, then right password
  $('pw').value = 'wrong-pass'; $('go').click(); await wait(300);
  ok($('err').textContent.includes('Wrong password / गलत पासवर्ड'), 'wrong password message is bilingual: ' + $('err').textContent);
  $('pw').value = 'demo-pass-1'; $('go').click(); await wait(500);
  ok(vis('app') && !vis('login'), 'dashboard shown after login');
  ok($('t-orders').textContent.includes('Orders / ऑर्डर'), 'tab labels bilingual');
  // 2 + 3: new order tab, parcel, add dishes
  $('t-new').click(); await wait(100);
  ok(vis('v-new') && vis('cartbar'), 'New order tab opens with cart bar');
  ok($('place').disabled && $('place-hint').textContent.includes('Choose a table first'), 'cannot place without table: ' + $('place-hint').textContent);
  $('ty-parcel').click(); await wait(50);
  ok(vis('f-name') && !vis('f-table'), 'parcel shows name box, hides table');
  $('cname').value = 'Rahul'; $('cname').dispatchEvent(new w.Event('input'));
  const tiles = d.querySelectorAll('#tiles .tile'); ok(tiles.length >= 2, 'menu tiles shown: ' + tiles.length);
  tiles[0].querySelectorAll('button')[1].click(); await wait(30);
  d.querySelectorAll('#tiles .tile')[0].querySelectorAll('button')[1].click(); await wait(30);
  ok($('cb-sum').textContent.includes('2 items / आइटम'), 'cart total updates: ' + $('cb-sum').textContent);
  $('pay-cash').click(); await wait(30);
  ok(!$('place').disabled, 'Place order enabled');
  $('place').click(); await wait(800);
  ok(vis('v-orders'), 'goes back to Orders tab after placing');
  ok(!$('toast').classList.contains('hidden') && $('toast').textContent.includes('Order placed / ऑर्डर हो गया'), 'success toast: ' + $('toast').textContent);
  const cards = d.querySelectorAll('#c-received .card');
  ok(cards.length === 1, 'new order card appears in NEW column');
  const txt = cards[0].textContent;
  ok(txt.includes('Parcel / पार्सल - Rahul') && txt.includes('2 ×') && txt.includes('Paid / पेमेंट मिला (Cash)'), 'card shows parcel, name, qty and paid-by-cash');
  ok(d.querySelector('#c-received .card .go').textContent === 'Start cooking / बनाना शुरू करें', 'one big next-step button');
  // kitchen flow
  d.querySelector('#c-received .card .go').click(); await wait(500);
  ok(d.querySelectorAll('#c-preparing .card').length === 1, 'moves to COOKING');
  d.querySelector('#c-preparing .card .go').click(); await wait(500);
  ok(d.querySelectorAll('#c-ready .card').length === 1, 'moves to READY');
  d.querySelector('#c-ready .card .go').click(); await wait(500);
  ok(d.querySelectorAll('#c-ready .card').length === 0 && $('done').textContent.includes('Finished / पूरे हो चुके'), 'served and paid order moves to Finished');
  // dine-in unpaid, then take payment
  $('t-new').click(); $('ty-dine').click(); await wait(50);
  const sel = $('sel-table'); sel.value = '4'; sel.dispatchEvent(new w.Event('change')); await wait(30);
  d.querySelectorAll('#tiles .tile')[1].querySelectorAll('button')[1].click(); await wait(30);
  ok(!$('place').disabled, 'dine-in order ready to place'); $('place').click(); await wait(800);
  const c2 = d.querySelector('#c-received .card'); ok(c2 && c2.textContent.includes('Table / टेबल 4') && c2.textContent.includes('Not paid yet / पेमेंट बाकी'), 'dine-in card shows table 4 and unpaid');
  const upi = Array.from(c2.querySelectorAll('.sm')).find((b) => b.textContent.startsWith('UPI')); upi.click(); await wait(500);
  ok(d.querySelector('#c-received .card').textContent.includes('Paid / पेमेंट मिला (UPI)'), 'payment by UPI recorded');
  // served but not paid: must not be forgotten
  $('t-new').click(); $('ty-dine').click(); await wait(50);
  const sel2 = $('sel-table'); sel2.value = '5'; sel2.dispatchEvent(new w.Event('change')); await wait(30);
  d.querySelectorAll('#tiles .tile')[0].querySelectorAll('button')[1].click(); await wait(30);
  $('place').click(); await wait(800);
  const c5 = () => Array.from(d.querySelectorAll('.card')).find((x) => x.textContent.includes('Table / टेबल 5'));
  ok(c5() && d.querySelector('#c-received').contains(c5()), 'table 5 order is NEW');
  for (const col of ['c-received', 'c-preparing', 'c-ready']) { c5().querySelector('.go').click(); await wait(500); }
  ok(c5() && $('pending').contains(c5()) && $('pending').textContent.includes('Waiting for payment / पेमेंट बाकी'), 'served-but-unpaid order shows under WAITING FOR PAYMENT');
  ok(!c5().querySelector('.go') && !Array.from(c5().querySelectorAll('button')).some((b) => b.textContent.startsWith('Cancel')), 'no kitchen button and no Cancel on a served order');
  Array.from(c5().querySelectorAll('.sm')).find((b) => b.textContent.startsWith('Cash')).click(); await wait(500);
  ok(!$('pending').textContent.includes('Waiting for payment') && $('done').textContent.includes('Cash'), 'after cash payment it moves to Finished with the method');
  // sold-out toggle
  $('t-menu').click(); await wait(50);
  const sw = d.querySelectorAll('#menulist .sw'); ok(sw.length >= 5, 'menu switches shown'); sw[0].click(); await wait(500);
  ok(d.querySelectorAll('#menulist .sw')[0].classList.contains('on') === false, 'dish switched to Sold out');
  d.querySelectorAll('#menulist .sw')[0].click(); await wait(500);
  // QR tab
  $('t-qr').click(); await wait(800);
  ok(d.querySelectorAll('#qrgrid .qrc img').length === 8 && !$('qrwarn').classList.contains('hidden'), '8 QR cards and the phone warning (localhost mode)');
  // stats
  $('t-orders').click(); await wait(100);
  ok($('s1').textContent === '3' && $('s2').textContent.startsWith('₹'), 'stats show 3 orders: ' + $('s1').textContent + ' / ' + $('s2').textContent + ' / ' + $('s3').textContent);
  // sign out
  $('out').click(); await wait(500); ok(vis('login') && !vis('app'), 'sign out returns to login');
  ok(errors.length === 0, 'no JavaScript errors in the page' + (errors.length ? ': ' + errors.join(' | ') : ''));
  server.close(); await db.end(); dom.window.close(); process.exit(process.exitCode || 0);
})().catch((e) => { console.error('UI TEST CRASH', e); process.exit(2); });
