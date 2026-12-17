'use strict';
// The owner/counter dashboard (single page). Written for non-technical staff:
// big buttons, one obvious next action per order, every label in English / Hindi.
// Security: strict nonce CSP (no inline handlers, no style attributes), and every piece of
// data is written with textContent, never HTML.

const CSS = `
:root{--bg:#fff7f0;--card:#fff;--ink:#1f2430;--mut:#6b7280;--acc:#ff6a2b;--acc2:#fff1e6;--ok:#16a34a;--okbg:#dcfce7;--warn:#b45309;--warnbg:#fef3c7;--bad:#dc2626;--blue:#2563eb;--bluebg:#dbeafe;--line:#f1e4d8;--r:18px}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.4 system-ui,"Segoe UI","Noto Sans Devanagari","Nirmala UI",sans-serif}
button{font:inherit;cursor:pointer}
.hidden{display:none!important}
.top{position:sticky;top:0;z-index:20;background:#fff;box-shadow:0 2px 14px #0000000d}
.top .in{max-width:1240px;margin:auto;padding:10px 16px;display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.brand{font-weight:900;font-size:20px;color:var(--acc);letter-spacing:-.02em}
.tabs{display:flex;gap:6px;flex:1;overflow-x:auto;padding:2px;scrollbar-width:none}
.tabs::-webkit-scrollbar{display:none}
@media(max-width:1240px){.tabs{order:3;flex:1 1 100%}.top .in{row-gap:4px}}
.tab{border:0;background:transparent;padding:10px 14px;border-radius:999px;font-weight:700;color:var(--mut);white-space:nowrap}
.tab.on{background:var(--acc);color:#fff;box-shadow:0 6px 16px #ff6a2b55}
.tab .dot{display:inline-block;min-width:22px;padding:0 6px;margin-left:6px;border-radius:999px;background:#fff;color:var(--acc);font-size:13px;text-align:center}
.ghost{border:1px solid var(--line);background:#fff;border-radius:999px;padding:9px 14px;font-weight:600;color:var(--mut)}
main{max-width:1240px;margin:auto;padding:16px 16px 90px}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin-bottom:18px}
.stat{background:var(--card);border-radius:var(--r);padding:14px 16px;box-shadow:0 6px 20px #ff6a2b14}
.stat b{display:block;font-size:28px;letter-spacing:-.02em}.stat span{color:var(--mut);font-size:13px}
.board{display:grid;grid-template-columns:repeat(3,1fr);gap:14px;align-items:start}
@media(max-width:900px){.board{grid-template-columns:1fr}}
.col h2{margin:0 0 10px;font-size:15px;display:flex;align-items:center;gap:8px}
.col h2 .n{background:var(--ink);color:#fff;border-radius:999px;padding:1px 9px;font-size:13px}
.empty{color:var(--mut);background:#ffffff99;border:2px dashed var(--line);border-radius:var(--r);padding:20px;text-align:center}
.card{background:var(--card);border-radius:var(--r);padding:14px;margin-bottom:12px;box-shadow:0 6px 20px #ff6a2b14;border-left:6px solid var(--acc)}
.card.preparing{border-left-color:var(--blue)}.card.ready{border-left-color:var(--ok)}
.card .hd{display:flex;justify-content:space-between;align-items:flex-start;gap:8px}
.who{font-weight:800;font-size:18px}.tk{background:var(--acc2);color:var(--acc);font-weight:800;border-radius:10px;padding:3px 9px;font-size:14px}
.age{color:var(--mut);font-size:13px}
.lines{margin:8px 0;padding:0;list-style:none}.lines li{padding:3px 0;font-size:17px}.lines b{color:var(--acc)}
.nt{background:var(--warnbg);color:var(--warn);border-radius:12px;padding:8px 10px;margin:6px 0;font-weight:600}
.money{display:flex;justify-content:space-between;align-items:center;margin:8px 0}
.money b{font-size:20px}
.pill{border-radius:999px;padding:4px 10px;font-size:13px;font-weight:700}.pill.paid{background:var(--okbg);color:var(--ok)}.pill.unpaid{background:var(--warnbg);color:var(--warn)}
.go{width:100%;border:0;border-radius:14px;background:var(--acc);color:#fff;font-weight:800;font-size:17px;padding:14px;margin-top:4px;box-shadow:0 8px 18px #ff6a2b44}
.preparing .go{background:var(--blue);box-shadow:0 8px 18px #2563eb44}.ready .go{background:var(--ok);box-shadow:0 8px 18px #16a34a44}
.paybox{margin-top:10px;padding-top:10px;border-top:1px dashed var(--line)}
.paybox small{display:block;color:var(--mut);margin-bottom:6px;font-weight:600}
.row{display:flex;gap:6px;flex-wrap:wrap}
.sm{border:1px solid var(--line);background:#fff;border-radius:12px;padding:9px 12px;font-weight:700;flex:1;min-width:70px}
.sm:hover{border-color:var(--acc)}
.link{border:0;background:none;color:var(--mut);text-decoration:underline;padding:8px 0;font-size:13px}
.link.sure{color:var(--bad);font-weight:700}
.pend{margin-top:18px}.pend h2{margin:0 0 10px;font-size:15px;display:flex;align-items:center;gap:8px}.pend h2 .n{background:var(--warn);color:#fff;border-radius:999px;padding:1px 9px;font-size:13px}
.pendgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:12px}.card.served{border-left-color:var(--warn)}
.done h3{margin:22px 0 8px;font-size:14px;color:var(--mut);text-transform:uppercase;letter-spacing:.05em}
.drow{display:flex;justify-content:space-between;gap:8px;background:#fff;border-radius:12px;padding:10px 12px;margin-bottom:6px;font-size:14px}
.drow.x{opacity:.5;text-decoration:line-through}
.panel{background:var(--card);border-radius:var(--r);padding:16px;box-shadow:0 6px 20px #ff6a2b14;margin-bottom:14px}
.panel h2{margin:0 0 10px;font-size:16px}
.seg{display:flex;gap:8px;margin-bottom:12px}
.seg button{flex:1;border:2px solid var(--line);background:#fff;border-radius:14px;padding:14px;font-weight:800;font-size:16px}
.seg button.on{border-color:var(--acc);background:var(--acc2);color:var(--acc)}
select,input[type=text],input[type=password],textarea{width:100%;border:2px solid var(--line);border-radius:12px;padding:12px;font:inherit;background:#fff}
select:focus,input:focus,textarea:focus{outline:none;border-color:var(--acc)}
label.f{display:block;font-weight:700;margin:10px 0 6px}
.cats{display:flex;gap:8px;overflow-x:auto;margin:6px 0 12px}
.chip{border:1px solid var(--line);background:#fff;border-radius:999px;padding:8px 14px;font-weight:700;white-space:nowrap}.chip.on{background:var(--ink);color:#fff;border-color:var(--ink)}
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:10px}
.tile{background:#fff;border:2px solid var(--line);border-radius:16px;padding:12px;display:flex;flex-direction:column;justify-content:space-between;gap:8px;min-height:104px}
.tile.on{border-color:var(--acc);background:var(--acc2)}.tile.off{opacity:.45}
.tile b{display:block}.tile span{color:var(--acc);font-weight:800}
.step{display:flex;align-items:center;justify-content:space-between}
.step button{width:42px;height:42px;border-radius:50%;border:0;background:var(--acc);color:#fff;font-size:22px;font-weight:800}
.step button.m{background:#eee;color:var(--ink)}.step .q{font-weight:800;font-size:18px;min-width:30px;text-align:center}
.cartbar{position:fixed;left:0;right:0;bottom:0;background:#fff;box-shadow:0 -8px 26px #0002;border-radius:22px 22px 0 0;padding:12px 16px calc(12px + env(safe-area-inset-bottom));z-index:15}
.cartbar .in{max-width:1240px;margin:auto;display:grid;grid-template-columns:1fr auto;gap:10px;align-items:center}
.cartbar .tot{font-weight:900;font-size:20px}
.place{border:0;border-radius:14px;background:var(--acc);color:#fff;font-weight:900;font-size:17px;padding:14px 22px}
.place:disabled{opacity:.45}
.menurow{display:flex;justify-content:space-between;align-items:center;gap:10px;background:#fff;border-radius:14px;padding:12px 14px;margin-bottom:8px}
.sw{position:relative;width:62px;height:34px;border-radius:999px;border:0;background:#fca5a5;transition:.2s;flex:none}
.sw::after{content:"";position:absolute;top:4px;left:4px;width:26px;height:26px;border-radius:50%;background:#fff;transition:.2s;box-shadow:0 1px 3px #0004}
.sw.on{background:var(--ok)}.sw.on::after{left:32px}
.qrgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:14px}
.qrc{background:#fff;border-radius:var(--r);padding:14px;text-align:center;box-shadow:0 6px 20px #ff6a2b14;break-inside:avoid}
.qrc img{width:200px;height:200px}.qrc b{font-size:20px;display:block}
.warn{background:var(--warnbg);color:var(--warn);border-radius:14px;padding:12px 14px;margin-bottom:14px;font-weight:600}
.toast{position:fixed;left:50%;bottom:110px;transform:translateX(-50%);background:var(--ink);color:#fff;padding:14px 20px;border-radius:14px;font-weight:700;z-index:50;box-shadow:0 10px 30px #0005;max-width:90vw;text-align:center}
#login{max-width:380px;margin:9vh auto;background:#fff;border-radius:24px;padding:28px;box-shadow:0 20px 60px #ff6a2b30;text-align:center}
#login h1{margin:0 0 4px;color:var(--acc)}#login p{color:var(--mut);margin:0 0 16px}
#login .go{margin-top:12px}#err{color:var(--bad);min-height:22px;margin-top:8px;font-weight:600}
.demo{margin-top:10px}
@media print{.top,.cartbar,.stats,.warn,.noprint{display:none!important}body{background:#fff}main{padding:0}}
`;

// Browser script. No template literals / backticks / dollar-brace inside (this file embeds it in a template literal).
const JS = `(function(){
var $=function(i){return document.getElementById(i)};
function el(t,c,x){var e=document.createElement(t);if(c)e.className=c;if(x!==undefined)e.textContent=x;return e}
function bi(en,hi){return en+' / '+hi}
function rs(p){return '\\u20B9'+(p/100).toFixed(2).replace('.00','')}
function api(p,body){return fetch(p,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json','X-Aegis':'1'}:{},body:body?JSON.stringify(body):undefined,credentials:'same-origin'}).then(function(r){return r.json().catch(function(){return{}}).then(function(j){return{status:r.status,j:j}})})}
var data=null,lastSig=null,tab='orders',lastNew=null,sound=true,ac=null,toastT=null;
var cart={},ctype='dine_in',ctable='',cname='',cnote='',cpay='',ccat='',ckey=null,qrLoaded=false;
function newKey(){var k=(window.crypto&&crypto.randomUUID?crypto.randomUUID():String(Date.now())+Math.random().toString(36).slice(2)).replace(/[^A-Za-z0-9_-]/g,'');while(k.length<16)k+='x';return k}
function toast(m){var t=$('toast');t.textContent=m;t.classList.remove('hidden');clearTimeout(toastT);toastT=setTimeout(function(){t.classList.add('hidden')},3500)}
function beep(){if(!sound)return;try{ac=ac||new (window.AudioContext||window.webkitAudioContext)();var o=ac.createOscillator(),g=ac.createGain();o.connect(g);g.connect(ac.destination);o.frequency.value=880;g.gain.value=0.15;o.start();o.stop(ac.currentTime+0.3)}catch(e){}}
function ago(d){var m=Math.max(0,Math.round((Date.now()-new Date(d).getTime())/60000));return m<1?bi('just now','अभी'):m+' '+bi('min ago','मिनट पहले')}
function showTab(t){tab=t;['orders','new','menu','qr'].forEach(function(x){$('v-'+x).classList.toggle('hidden',x!==t);$('t-'+x).classList.toggle('on',x===t)});$('cartbar').classList.toggle('hidden',t!=='new');if(t==='qr'&&!qrLoaded)loadQr();if(t==='new')renderNew()}
function act(path,body,okMsg){return api(path,body).then(function(r){if(r.status===401){show(false);return r}if(r.status>=400&&r.j&&r.j.error)toast(bi('That did not work. Please refresh.','यह नहीं हो पाया। कृपया रिफ्रेश करें।'));else if(okMsg)toast(okMsg);return refresh().then(function(){return r})})}
var NEXT={received:['preparing','Start cooking','बनाना शुरू करें'],preparing:['ready','Food is ready','खाना तैयार है'],ready:['served','Given to customer','ग्राहक को दे दिया']};
function who(o){return o.order_type==='parcel'?'\\uD83E\\uDD61 '+bi('Parcel','पार्सल')+(o.customer_name?' - '+o.customer_name:''):'\\uD83C\\uDF7D\\uFE0F '+bi('Table','टेबल')+' '+o.table_no}
var PAYNAME={cash:['Cash','कैश'],upi:['UPI','यूपीआई'],card:['Card','कार्ड'],online:['Online','ऑनलाइन']};
function card(o,j){var c=el('div','card '+o.status);var h=el('div','hd');var l=el('div');l.appendChild(el('div','who',who(o)));l.appendChild(el('div','age',ago(o.created_at)));h.appendChild(l);h.appendChild(el('div','tk','#'+o.ticket_no));c.appendChild(h);
var ul=el('ul','lines');o.items.forEach(function(i){var li=el('li');li.appendChild(el('b','',i.qty+' \\u00D7 '));li.appendChild(document.createTextNode(i.name));ul.appendChild(li)});c.appendChild(ul);
if(o.note)c.appendChild(el('div','nt','\\uD83D\\uDCDD '+bi('Note','नोट')+': '+o.note));
var m=el('div','money');m.appendChild(el('b','',rs(o.total_paise)));
m.appendChild(o.paid_at?el('span','pill paid','\\u2713 '+bi('Paid','पेमेंट मिला')+' ('+PAYNAME[o.pay_method][0]+')'):el('span','pill unpaid',bi('Not paid yet','पेमेंट बाकी')));c.appendChild(m);
var n=NEXT[o.status];if(n){var b=el('button','go',n[1]+' / '+n[2]);b.type='button';b.addEventListener('click',function(){act('/dash/api/order-status',{id:o.id,status:n[0]})});c.appendChild(b)}
if(!o.paid_at){var pb=el('div','paybox');pb.appendChild(el('small','',bi('Got the money? Tap how they paid','पैसे मिल गए? कैसे दिए, दबाएं')));var r=el('div','row');
['cash','upi','card'].forEach(function(k){var x=el('button','sm',PAYNAME[k][0]+' / '+PAYNAME[k][1]);x.type='button';x.addEventListener('click',function(){act('/dash/api/mark-paid',{id:o.id,method:k},bi('Payment saved','पेमेंट दर्ज हुआ'))});r.appendChild(x)});pb.appendChild(r);c.appendChild(pb)}
var cx=el('button','link',bi('Cancel order','ऑर्डर रद्द करें'));cx.type='button';var armed=false;cx.addEventListener('click',function(){if(!armed){armed=true;cx.classList.add('sure');cx.textContent=bi('Sure? Tap again','पक्का? फिर दबाएं');setTimeout(function(){armed=false;cx.classList.remove('sure');cx.textContent=bi('Cancel order','ऑर्डर रद्द करें')},4000)}else act('/dash/api/order-status',{id:o.id,status:'cancelled'})});
if(!o.paid_at&&NEXT[o.status])c.appendChild(cx);
if(j.demo&&!o.paid_at){var d=el('button','link demo',bi('Demo: test an online payment','डेमो: ऑनलाइन पेमेंट टेस्ट'));d.type='button';d.addEventListener('click',function(){act('/dash/api/simulate-payment',{id:o.id},bi('Online payment received','ऑनलाइन पेमेंट मिला'))});c.appendChild(d)}
return c}
function renderOrders(j){
$('s1').textContent=j.stats.orders;$('s2').textContent=rs(j.stats.total_paise);$('s3').textContent=rs(j.stats.paid_paise);
var cols={received:$('c-received'),preparing:$('c-preparing'),ready:$('c-ready')},cnt={received:0,preparing:0,ready:0};
Object.keys(cols).forEach(function(k){cols[k].textContent=''});
var done=$('done');done.textContent='';var doneList=[],pendList=[];
j.orders.slice().reverse().forEach(function(o){if(cols[o.status]){cnt[o.status]++;cols[o.status].appendChild(card(o,j))}else if(o.status==='served'&&!o.paid_at)pendList.push(o);else doneList.push(o)});
var pend=$('pending');pend.textContent='';
if(pendList.length){var ph=el('h2','');ph.appendChild(document.createTextNode('\uD83D\uDCB0 '+bi('Waiting for payment','पेमेंट बाकी')+' '));ph.appendChild(el('span','n',pendList.length));pend.appendChild(ph);var pg=el('div','pendgrid');pendList.forEach(function(o){pg.appendChild(card(o,j))});pend.appendChild(pg)}
Object.keys(cols).forEach(function(k){$('n-'+k).textContent=cnt[k];if(!cnt[k])cols[k].appendChild(el('div','empty',k==='received'?bi('No new orders','कोई नया ऑर्डर नहीं'):'-'))});
$('t-orders-n').textContent=cnt.received;$('t-orders-n').classList.toggle('hidden',!cnt.received);
if(doneList.length){done.appendChild(el('h3','',bi('Finished','पूरे हो चुके')));doneList.slice(0,15).forEach(function(o){var r=el('div','drow'+(o.status==='cancelled'?' x':''));r.appendChild(el('span','','#'+o.ticket_no+'  '+who(o)));r.appendChild(el('span','',o.status==='cancelled'?bi('Cancelled','रद्द'):rs(o.total_paise)+'  \\u2713 '+(o.pay_method?PAYNAME[o.pay_method][0]:'')));done.appendChild(r)})}
if(lastNew!==null&&cnt.received>lastNew)beep();lastNew=cnt.received}
function lines(){var out=[],tot=0,n=0;(data?data.menu:[]).forEach(function(i){var q=cart[i.id]||0;if(q>0){out.push({id:i.id,qty:q});tot+=q*i.price_paise;n+=q}});return{items:out,total:tot,count:n}}
function renderNew(){
if(!data)return;var cats=[];data.menu.forEach(function(i){if(cats.indexOf(i.category)<0)cats.push(i.category)});if(!ccat||cats.indexOf(ccat)<0)ccat=cats[0]||'';
$('ty-dine').classList.toggle('on',ctype==='dine_in');$('ty-parcel').classList.toggle('on',ctype==='parcel');
$('f-table').classList.toggle('hidden',ctype!=='dine_in');$('f-name').classList.toggle('hidden',ctype!=='parcel');
var sel=$('sel-table');if(sel.options.length!==data.tables.length+1){sel.textContent='';var o0=el('option','',bi('Choose a table','टेबल चुनें'));o0.value='';sel.appendChild(o0);data.tables.forEach(function(t){var o=el('option','',bi('Table','टेबल')+' '+t.table_no);o.value=t.table_no;sel.appendChild(o)})}sel.value=ctable;
var cc=$('cats');cc.textContent='';cats.forEach(function(c){var b=el('button','chip'+(c===ccat?' on':''),c);b.type='button';b.addEventListener('click',function(){ccat=c;renderNew()});cc.appendChild(b)});
var tl=$('tiles');tl.textContent='';data.menu.filter(function(i){return i.category===ccat}).forEach(function(i){var q=cart[i.id]||0;var t=el('div','tile'+(q?' on':'')+(i.available?'':' off'));var top=el('div');top.appendChild(el('b','',i.name));top.appendChild(el('span','',rs(i.price_paise)));t.appendChild(top);
if(!i.available)t.appendChild(el('small','',bi('Sold out','खत्म')));else{var s=el('div','step');var m=el('button','m','\\u2212');m.type='button';m.addEventListener('click',function(){cart[i.id]=Math.max(0,(cart[i.id]||0)-1);renderNew()});var p=el('button','','+');p.type='button';p.addEventListener('click',function(){cart[i.id]=Math.min(20,(cart[i.id]||0)+1);renderNew()});s.appendChild(m);s.appendChild(el('span','q',q));s.appendChild(p);t.appendChild(s)}tl.appendChild(t)});
['cash','upi','card',''].forEach(function(k){var b=$('pay-'+(k||'later'));b.classList.toggle('on',cpay===k)});
var L=lines();$('cb-sum').textContent=L.count+' '+bi('items','आइटम')+'  \\u2022  '+rs(L.total);
var ok=L.count>0&&(ctype==='parcel'||ctable!=='');$('place').disabled=!ok;
$('place-hint').textContent=ctype==='dine_in'&&ctable===''?bi('Choose a table first','पहले टेबल चुनें'):(L.count===0?bi('Tap + on dishes to add','व्यंजन के आगे + दबाकर जोड़ें'):'')}
function placeOrder(){var L=lines();if(!ckey)ckey=newKey();var body={type:ctype,items:L.items,note:cnote,key:ckey,payNow:cpay||null};if(ctype==='dine_in')body.table=Number(ctable);else body.name=cname;
$('place').disabled=true;api('/dash/api/counter-order',body).then(function(r){if(r.status===401){show(false);return}
if(r.status===200||r.status===201){toast('\\u2705 '+bi('Order placed','ऑर्डर हो गया')+'  #'+r.j.ticket);cart={};cnote='';cname='';cpay='';ckey=null;$('note').value='';$('cname').value='';refresh().then(function(){showTab('orders')})}
else{toast(r.j.error==='item_unavailable'?bi('An item is sold out. Please refresh.','कोई आइटम खत्म है। रिफ्रेश करें।'):bi('Could not place the order','ऑर्डर नहीं हो पाया'));renderNew()}})}
function renderMenu(j){var m=$('menulist');m.textContent='';j.menu.forEach(function(i){var r=el('div','menurow');var l=el('div');l.appendChild(el('b','',i.name));l.appendChild(el('div','age',i.category+'  \\u2022  '+rs(i.price_paise)+'  \\u2022  '+(i.available?bi('Available','उपलब्ध'):bi('Sold out','खत्म'))));r.appendChild(l);
var s=el('button','sw'+(i.available?' on':''));s.type='button';s.setAttribute('aria-label',i.name);s.addEventListener('click',function(){act('/dash/api/toggle-item',{id:i.id})});r.appendChild(s);m.appendChild(r)})}
function loadQr(){api('/dash/api/qr').then(function(r){if(r.status!==200)return;qrLoaded=true;$('qrwarn').classList.toggle('hidden',!r.j.local);var g=$('qrgrid');g.textContent='';r.j.cards.forEach(function(c){var d=el('div','qrc');d.appendChild(el('b','',bi('Table','टेबल')+' '+c.table));var im=document.createElement('img');im.src=c.img;im.alt='QR '+c.table;d.appendChild(im);d.appendChild(el('div','age',bi('Scan to order','ऑर्डर के लिए स्कैन करें')));g.appendChild(d)});$('qrbase').textContent=r.j.base})}
function render(j){data=j;renderOrders(j);renderMenu(j);if(tab==='new')renderNew()}
function show(a){$('login').classList.toggle('hidden',a);$('app').classList.toggle('hidden',!a)}
function refresh(){return api('/dash/api/state').then(function(r){if(r.status===401){show(false);lastSig=null;return}show(true);var sig=JSON.stringify(r.j);if(sig!==lastSig){lastSig=sig;render(r.j)}})}
function wire(){
['orders','new','menu','qr'].forEach(function(t){$('t-'+t).addEventListener('click',function(){showTab(t)})});
$('ty-dine').addEventListener('click',function(){ctype='dine_in';renderNew()});$('ty-parcel').addEventListener('click',function(){ctype='parcel';renderNew()});
$('sel-table').addEventListener('change',function(e){ctable=e.target.value;renderNew()});
$('cname').addEventListener('input',function(e){cname=e.target.value});$('note').addEventListener('input',function(e){cnote=e.target.value});
[['cash','cash'],['upi','upi'],['card','card'],['later','']].forEach(function(p){$('pay-'+p[0]).addEventListener('click',function(){cpay=p[1];renderNew()})});
$('place').addEventListener('click',placeOrder);
$('snd').addEventListener('click',function(){sound=!sound;$('snd').textContent=sound?'\\uD83D\\uDD14 '+bi('Sound on','आवाज़ चालू'):'\\uD83D\\uDD15 '+bi('Sound off','आवाज़ बंद');if(sound)beep()});
$('prn').addEventListener('click',function(){window.print()});
$('go').addEventListener('click',function(){api('/dash/login',{password:$('pw').value}).then(function(r){if(r.status===200){$('pw').value='';$('err').textContent='';lastNew=null;lastSig=null;refresh()}else $('err').textContent=r.status===429?bi('Too many tries. Please wait a minute.','बहुत बार कोशिश हुई। एक मिनट रुकें।'):bi('Wrong password','गलत पासवर्ड')})});
$('pw').addEventListener('keydown',function(e){if(e.key==='Enter')$('go').click()});
$('out').addEventListener('click',function(){api('/dash/logout',{}).then(function(){qrLoaded=false;refresh()})})}
wire();refresh();setInterval(function(){if(!$('app').classList.contains('hidden'))refresh()},4000);
})();`;

function dashHtml(nonce) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><title>Restaurant Dashboard / रेस्टोरेंट डैशबोर्ड</title><style nonce="${nonce}">${CSS}</style></head><body>
<div id="login" class="hidden"><h1>&#127869;&#65039; AegisQR</h1><p>Owner login / मालिक लॉगिन</p>
<input id="pw" type="password" placeholder="Password / पासवर्ड" autocomplete="current-password"><button class="go" id="go" type="button">Sign in / साइन इन</button><div id="err"></div></div>
<div id="app" class="hidden">
<div class="top"><div class="in"><span class="brand">AegisQR</span>
<div class="tabs"><button class="tab on" id="t-orders" type="button">&#128203; Orders / ऑर्डर <span class="dot hidden" id="t-orders-n">0</span></button>
<button class="tab" id="t-new" type="button">&#10133; New order / नया ऑर्डर</button>
<button class="tab" id="t-menu" type="button">&#127860; Menu / मेनू</button>
<button class="tab" id="t-qr" type="button">&#128306; QR codes / QR कोड</button></div>
<button class="ghost" id="snd" type="button">&#128276; Sound on / आवाज़ चालू</button><button class="ghost" id="out" type="button">Sign out / बाहर</button></div></div>
<main>
<section id="v-orders"><div class="stats"><div class="stat"><b id="s1">0</b><span>Orders today / आज के ऑर्डर</span></div><div class="stat"><b id="s2">&#8377;0</b><span>Sales today / आज की बिक्री</span></div><div class="stat"><b id="s3">&#8377;0</b><span>Money received / मिला हुआ पैसा</span></div></div>
<div class="board"><div class="col"><h2>&#128309; New / नया <span class="n" id="n-received">0</span></h2><div id="c-received"></div></div>
<div class="col"><h2>&#128104;&#8205;&#127859; Cooking / बन रहा है <span class="n" id="n-preparing">0</span></h2><div id="c-preparing"></div></div>
<div class="col"><h2>&#9989; Ready / तैयार <span class="n" id="n-ready">0</span></h2><div id="c-ready"></div></div></div><div class="pend" id="pending"></div><div class="done" id="done"></div></section>
<section id="v-new" class="hidden"><div class="panel"><h2>1. Who is this order for? / यह ऑर्डर किसके लिए है?</h2>
<div class="seg"><button id="ty-dine" class="on" type="button">&#127869;&#65039; Dine-in / टेबल पर</button><button id="ty-parcel" type="button">&#129505; Parcel / पार्सल</button></div>
<div id="f-table"><label class="f">Table / टेबल</label><select id="sel-table"></select></div>
<div id="f-name" class="hidden"><label class="f">Customer name (optional) / ग्राहक का नाम (ज़रूरी नहीं)</label><input id="cname" type="text" maxlength="40" placeholder="e.g. Rahul / जैसे: राहुल"></div></div>
<div class="panel"><h2>2. Pick the dishes / व्यंजन चुनें</h2><div class="cats" id="cats"></div><div class="tiles" id="tiles"></div></div>
<div class="panel"><h2>3. Extra details / और जानकारी</h2><label class="f">Note for the kitchen / रसोई के लिए नोट</label><textarea id="note" rows="2" maxlength="200" placeholder="e.g. less spicy / जैसे: कम तीखा"></textarea>
<label class="f">Payment / पेमेंट</label><div class="row"><button class="sm" id="pay-cash" type="button">Paid: Cash / कैश दिया</button><button class="sm" id="pay-upi" type="button">Paid: UPI / यूपीआई दिया</button><button class="sm" id="pay-card" type="button">Paid: Card / कार्ड दिया</button><button class="sm on" id="pay-later" type="button">Pay later / बाद में</button></div></div></section>
<section id="v-menu" class="hidden"><div class="panel"><h2>Tap the switch when a dish runs out / कोई चीज़ खत्म हो जाए तो स्विच दबाएं</h2><div id="menulist"></div></div></section>
<section id="v-qr" class="hidden"><div class="warn hidden" id="qrwarn">&#9888;&#65039; These QR codes open only on this computer. To scan with a phone, restart with: npm run demo:phone / ये QR सिर्फ इसी कंप्यूटर पर खुलेंगे। फोन से स्कैन करने के लिए npm run demo:phone चलाएं।</div>
<div class="noprint row"><button class="sm" id="prn" type="button">&#128424;&#65039; Print QR cards / QR प्रिंट करें</button></div><p class="age noprint" id="qrbase"></p><div class="qrgrid" id="qrgrid"></div></section>
</main>
<div class="cartbar hidden" id="cartbar"><div class="in"><div><div class="tot" id="cb-sum"></div><div class="age" id="place-hint"></div></div><button class="place" id="place" type="button" disabled>Place order / ऑर्डर दें</button></div></div>
</div><div class="toast hidden" id="toast"></div>
<script nonce="${nonce}">${JS}</script></body></html>`;
}
module.exports = { dashHtml, JS, CSS };
