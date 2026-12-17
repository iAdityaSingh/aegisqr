#!/usr/bin/env node
'use strict';
// Generate signed QR URLs (and PNGs) for tables.
//   TABLE_TOKEN_SECRET=... node scripts/gen-table-tokens.js --base https://order.example.com --tables 1-12
//   options: --days 365   token lifetime
//            --set 5=2    use token version 2 for table 5 (after revoking it in the DB); repeatable
//            --png out    also write PNG QR codes into ./out
const fs = require('fs');
const path = require('path');
const { signTableToken } = require('../lib/security.js');

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : def; };
const all = (name) => args.flatMap((a, i) => (a === '--' + name ? [args[i + 1]] : []));

const secret = process.env.TABLE_TOKEN_SECRET;
if (!secret || secret.length < 32) { console.error('Set TABLE_TOKEN_SECRET (>= 32 chars, same value as the n8n container).'); process.exit(1); }
const base = (opt('base') || '').replace(/\/$/, '');
if (!/^https:\/\//.test(base)) { console.error('--base must be an https:// URL (QR codes on tables must not point to plain http).'); process.exit(1); }
const [lo, hi] = String(opt('tables', '1-8')).split('-').map(Number);
if (!Number.isInteger(lo) || !Number.isInteger(hi || lo) || lo < 1 || (hi || lo) > 999) { console.error('--tables like 1-12'); process.exit(1); }
const versions = Object.fromEntries(all('set').map((s) => s.split('=').map(Number)));
const days = Number(opt('days', 365));
const expiresAt = Math.floor(Date.now() / 1000) + days * 86400;

const rows = [];
for (let t = lo; t <= (hi || lo); t++) {
  const token = signTableToken({ table: t, version: versions[t] || 1, expiresAt }, secret);
  rows.push({ table: t, url: base + '/m?t=' + token });
}
rows.forEach((r) => console.log('Table ' + r.table + '\t' + r.url));

const png = opt('png');
if (png) {
  const QR = require('qrcode');
  fs.mkdirSync(png, { recursive: true });
  Promise.all(rows.map((r) => QR.toFile(path.join(png, 'table-' + r.table + '.png'), r.url, { errorCorrectionLevel: 'M', width: 512, margin: 2 })))
    .then(() => console.error('PNG QR codes written to ' + png + '/'));
}
