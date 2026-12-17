'use strict';
// Minimal emulator for the n8n node types AegisQR uses (Webhook, Code, IF, Postgres, Respond to Webhook).
// It executes the REAL generated workflows (workflows/*.json) so tests and the local demo exercise the same
// nodes, n8n-style expressions and SQL. It is not n8n itself (see docs/TESTING.md).
const crypto = require('crypto');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

async function runWorkflow(wf, db, item, rawBody, env) {
  const byName = Object.fromEntries(wf.nodes.map((n) => [n.name, n]));
  const outputs = {};
  const dollar = (name) => ({ first: () => outputs[name][0], all: () => outputs[name] });
  const evalExpr = (v, json) => {
    if (typeof v !== 'string' || !v.startsWith('=')) return v;
    const m = v.match(/^=\{\{([\s\S]*)\}\}$/);
    if (!m) return v.slice(1);
    return new Function('$json', '$', 'return (' + m[1] + ');')(json, dollar);
  };
  const trigger = wf.nodes.find((n) => n.type === 'n8n-nodes-base.webhook').name;
  let response = null;
  const queue = [[trigger, [item]]];
  let steps = 0;
  while (queue.length) {
    if (++steps > 100) throw new Error('loop');
    const [name, items] = queue.shift();
    const n = byName[name];
    let out; let port = 0;
    switch (n.type) {
      case 'n8n-nodes-base.webhook': out = items; break;
      case 'n8n-nodes-base.code': {
        const fn = new AsyncFunction('$input', '$env', '$', 'require', n.parameters.jsCode);
        const $input = { first: () => items[0], all: () => items };
        out = await fn.call({ helpers: { getBinaryDataBuffer: async () => { if (!rawBody) throw new Error('no raw'); return rawBody; } } },
          $input, env, dollar, require);
        break;
      }
      case 'n8n-nodes-base.if':
        port = evalExpr(n.parameters.conditions.conditions[0].leftValue, items[0].json) ? 0 : 1; out = items; break;
      case 'n8n-nodes-base.postgres': {
        const vals = evalExpr(n.parameters.options.queryReplacement, items[0].json);
        const res = await db.query(n.parameters.query, vals);
        out = res.rows.length ? res.rows.map((r) => ({ json: r })) : [{ json: {} }];
        break;
      }
      case 'n8n-nodes-base.respondToWebhook': {
        const p = n.parameters; const j = items[0].json;
        const code = evalExpr(p.options.responseCode, j);
        const body = evalExpr(p.responseBody, j);
        const headers = Object.fromEntries(p.options.responseHeaders.entries.map((e) => [e.name, evalExpr(e.value, j)]));
        response = { status: Number(code), body, headers };
        out = items; break;
      }
      default: throw new Error('unsupported node ' + n.type);
    }
    outputs[name] = out;
    const next = (wf.connections[name] && wf.connections[name].main[port]) || [];
    for (const t of next) queue.push([t.node, out]);
  }
  return response;
}
module.exports = { runWorkflow };
