// Browser-level test of the guest order tracker (jsdom). Needs a database with schema + seed.
const { JSDOM, VirtualConsole } = require('jsdom');
const crypto = require('crypto');
const { Pool } = require('pg');
const { createServer } = require('../../tools/dev-server.js');
(async () => {
  const db = new Pool({ connectionString: process.env.TEST_APP_DATABASE_URL, max: 4 });
  const env = { TABLE_TOKEN_SECRET: 't'.repeat(48), PAYMENT_WEBHOOK_SECRET: 'p'.repeat(48), SESSION_SECRET: 's'.repeat(48), DASH_PASSWORD: 'demo-pass-1' };
  const server = createServer({ db, env, baseUrl: 'http://localhost:0' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const o = (await db.query("INSERT INTO orders (table_no,total_paise,idempotency_key) VALUES (4,48000,$1) RETURNING id, ticket_no", ['trk-' + crypto.randomUUID()])).rows[0];
  const errors = []; const vc = new VirtualConsole(); vc.on('jsdomError', (e) => errors.push(e.message));
  const html = await (await fetch(base + '/t?o=' + o.id)).text();
  const dom = new JSDOM(html, { url: base + '/t?o=' + o.id, runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) { w.fetch = (u, opt) => fetch(base + u, opt); w.AudioContext = function () { throw new Error('no audio'); }; } });
  const d = dom.window.document; const $ = (s) => d.querySelector(s);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
  const steps = () => Array.from(d.querySelectorAll('.steps li')).map((li) => li.className || '-').join(',');
  await wait(600);
  ok($('#num').textContent === '#' + o.ticket_no, 'shows the order number #' + o.ticket_no);
  ok(steps() === 'now,-,-,-', 'step 1 (received) is current: ' + steps());
  ok($('#payBtn') && $('#payBtn').textContent === 'Pay online / ऑनलाइन पेमेंट करें', 'Pay online button shown while unpaid');
  ok($('#pay').textContent.includes('Or pay at the counter.') && $('#pay').textContent.includes('या काउंटर पर पेमेंट करें'), 'counter payment option mentioned');
  await db.query("UPDATE orders SET status='preparing' WHERE id=$1", [o.id]); await wait(4600);
  ok(steps() === 'done,now,-,-', 'moves to COOKING by itself (no refresh): ' + steps());
  ok(!$('#banner').classList.contains('show'), 'no banner yet');
  await db.query("UPDATE orders SET status='ready' WHERE id=$1", [o.id]); await wait(4600);
  ok(steps() === 'done,done,now,-', 'moves to READY: ' + steps());
  ok($('#banner').classList.contains('show') && $('#banner').textContent === 'Your food is ready! / आपका खाना तैयार है!', 'big green "food is ready" banner');
  ok(dom.window.document.title.includes('Ready'), 'tab title changes to Ready');
  // online payment button asks the server for a payment page
  let asked = null; const realFetch = dom.window.fetch;
  dom.window.fetch = (u, opt) => { if (String(u).includes('pay-online')) asked = { u, body: opt.body }; return realFetch(u, opt); };
  $('#payBtn').click(); await wait(700);
  ok(asked && JSON.parse(asked.body).id === o.id && !JSON.parse(asked.body).amount, 'Pay online sends only the order id (no amount)');
  ok(errors.filter((e) => /navigation/i.test(e)).length === 1, 'then redirects the guest to the payment page');
  // payment arrives (webhook) -> tracker shows Paid by itself
  await db.query("UPDATE orders SET paid_at=now(), pay_method='online' WHERE id=$1", [o.id]); await wait(4600);
  ok($('#pay').textContent.includes('Payment received. Thank you! / पेमेंट मिल गया। धन्यवाद!'), 'shows "Payment received" automatically');
  ok(!$('#payBtn'), 'Pay button removed once paid');
  await db.query("UPDATE orders SET status='served' WHERE id=$1", [o.id]); await wait(4600);
  ok(steps() === 'done,done,done,done' && $('#banner').textContent.includes('Enjoy your meal'), 'served: all steps done');
  // unknown order
  const dom2 = new JSDOM(await (await fetch(base + '/t?o=' + crypto.randomUUID())).text(), { url: base + '/t', runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) { w.fetch = (u, opt) => fetch(base + u, opt); } });
  await wait(600);
  ok(dom2.window.document.querySelector('#banner').textContent === 'Order not found. / ऑर्डर नहीं मिला।', 'unknown order shows a friendly not-found message');
  const real = errors.filter((e) => !/navigation/i.test(e));
  ok(real.length === 0, 'no JavaScript errors' + real.join('|'));
  server.close(); await db.end(); dom.window.close(); dom2.window.close(); process.exit(process.exitCode || 0);
})().catch((e) => { console.error('CRASH', e); process.exit(2); });
