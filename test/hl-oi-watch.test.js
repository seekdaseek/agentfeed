// lib/hl-oi-watch.js + bin/hl-oi-collect.js: the retry and the stale alert added after the 10 Nov 2026 outage (Hyperliquid fetches failed
// 11:40Z-15:50Z, get_move_alert and get_anomaly_flag answered 503 "Not charged" 426 times, nobody was told).
// That a stale sampler is a 503 that is never billed is proved on the real server in test/briefs-real-server.test.js
// ('a 503 is never settled or billed', all three brief routes) and on the handlers in test/briefs.test.js (rejects503 ... sampler).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const W = require('../lib/hl-oi-watch');
const OI = require('../lib/hl-oi');

const payload = (n) => [{ universe: Array.from({ length: n }, (_, i) => ({ name: `C${i}` })) }, Array.from({ length: n }, () => ({ openInterest: '10', markPx: '1', funding: '0.0001', dayNtlVlm: '5' }))];
const resp = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => { if (body === undefined) throw new Error('not json'); return body; } });
const seq = (...steps) => { const calls = []; const f = async () => { calls.push(1); const s = steps[Math.min(calls.length - 1, steps.length - 1)]; if (s instanceof Error) throw s; return s; }; f.calls = calls; return f; };
const naps = () => { const n = []; const f = async (ms) => { n.push(ms); }; f.n = n; return f; };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hl-oi-watch-'));

test('retry: a 503, then a network error, then a good answer is one stored sample, with backoff between attempts', async () => {
  const f = seq(resp(503), new TypeError('fetch failed'), resp(200, payload(80)));
  const nap = naps();
  const j = await W.fetchWithRetry('http://x', { fetchImpl: f, sleepImpl: nap });
  assert.equal(j[0].universe.length, 80);
  assert.equal(f.calls.length, 3);
  assert.deepEqual(nap.n, W.BACKOFF_MS);
});

test('retry: 429, malformed JSON and a partial answer are retried; three failures throw the last error', async () => {
  for (const bad of [resp(429), resp(200, undefined), resp(200, payload(10))]) {
    const f = seq(bad, resp(200, payload(80)));
    assert.equal((await W.fetchWithRetry('http://x', { fetchImpl: f, sleepImpl: naps() })).length, 2, 'recovers on the second attempt');
    assert.equal(f.calls.length, 2);
  }
  const f = seq(new TypeError('fetch failed'));
  await assert.rejects(W.fetchWithRetry('http://x', { fetchImpl: f, sleepImpl: naps() }), /fetch failed/);
  assert.equal(f.calls.length, 3, '3 attempts, no more');
});

test('retry: a final answer (400, 404) is not retried', async () => {
  for (const code of [400, 404]) {
    const f = seq(resp(code));
    const nap = naps();
    await assert.rejects(W.fetchWithRetry('http://x', { fetchImpl: f, sleepImpl: nap }), new RegExp(`hyperliquid ${code}`));
    assert.equal(f.calls.length, 1); assert.deepEqual(nap.n, []);
  }
});

test('decide: alert at 20 minutes and not before, once per incident, recovery when a sample lands, a never-written record alerts', () => {
  const NOW = 1_800_000_000;
  assert.equal(W.decide({ alertedAt: null }, NOW - 1199, NOW).action, null);
  assert.equal(W.decide({ alertedAt: null }, NOW - 1200, NOW).action, 'alert');
  assert.equal(W.decide({ alertedAt: NOW - 600 }, NOW - 3000, NOW).action, null, 'already alerted: silent');
  assert.equal(W.decide({ alertedAt: NOW - 600 }, NOW - 10, NOW).action, 'recover');
  assert.equal(W.decide({ alertedAt: null }, NOW - 10, NOW).action, null);
  assert.equal(W.decide({ alertedAt: null }, null, NOW).action, 'alert');
  assert.ok(W.ALERT_AFTER_S > OI.FRESH_S, 'the routes refuse (15 min) before the alert (20 min): the alert never fires on a healthy sampler');
});

test('checkStale: one alert for the incident, one recovery, a failed send is retried on the next run', async () => {
  const state = path.join(tmp(), 's.json'); const NOW = 1_800_000_000; const sent = [];
  let ok = false;
  const send = async (t) => { sent.push(t); return ok; };
  assert.equal(await W.checkStale({ lastTs: NOW - 1500, nowS: NOW, reason: 'fetch failed', statePath: state, send }), null, 'telegram down: not remembered');
  ok = true;
  assert.equal(await W.checkStale({ lastTs: NOW - 1800, nowS: NOW + 300, reason: 'fetch failed', statePath: state, send }), 'alert');
  assert.equal(sent.length, 2);
  assert.match(sent[1], /stale/); assert.match(sent[1], /fetch failed/); assert.match(sent[1], /Not charged/);
  assert.equal(await W.checkStale({ lastTs: NOW - 2100, nowS: NOW + 600, statePath: state, send }), null, 'same incident: silent');
  assert.equal(await W.checkStale({ lastTs: NOW - 2400, nowS: NOW + 900, statePath: state, send }), null);
  assert.equal(sent.length, 2);
  assert.equal(await W.checkStale({ lastTs: NOW + 1000, nowS: NOW + 1005, statePath: state, send }), 'recover');
  assert.match(sent[2], /writing again/);
  assert.equal(await W.checkStale({ lastTs: NOW + 1300, nowS: NOW + 1305, statePath: state, send }), null, 'after recovery: silent again');
  assert.equal(sent.length, 3);
});

test('checkStale never throws: a send that throws and an unwritable state path leave the sampler running', async () => {
  assert.equal(await W.checkStale({ lastTs: 1, nowS: 5000, statePath: path.join(tmp(), 'no', 'dir', 's.json'), send: async () => true }), null);
  assert.equal(await W.checkStale({ lastTs: 1, nowS: 5000, statePath: path.join(tmp(), 's.json'), send: async () => { throw new Error('boom'); } }), null);
});

test('telegram: goes to TG_ALERT_CHAT (not the public TG_CHANNEL), and the token never reaches a log line', async () => {
  const dir = tmp(); const env = path.join(dir, '.env'); const TOKEN = '123456:SECRET-TOKEN-VALUE';
  fs.writeFileSync(env, `TG_CHANNEL=@public\nTG_BOT_TOKEN=${TOKEN}\nTG_ALERT_CHAT=777\n`);
  let seen;
  assert.equal(await W.sendTelegram('hello', { envPath: env, fetchImpl: async (url, o) => { seen = { url, body: JSON.parse(o.body) }; return { status: 200, json: async () => ({ ok: true }) }; } }), true);
  assert.equal(seen.body.chat_id, '777'); assert.ok(seen.url.includes(TOKEN) && !JSON.stringify(seen.body).includes(TOKEN));
  const logs = []; const real = console.log; console.log = (...a) => logs.push(a.join(' '));
  try {
    assert.equal(await W.sendTelegram('x', { envPath: env, fetchImpl: async () => ({ status: 401, json: async () => ({ ok: false, description: 'Unauthorized' }) }) }), false);
    assert.equal(await W.sendTelegram('x', { envPath: env, fetchImpl: async () => { throw new Error(`connect ECONNREFUSED https://api.telegram.org/bot${TOKEN}/sendMessage`); } }), false);
    assert.equal(await W.sendTelegram('x', { envPath: path.join(dir, 'missing.env') }), false);
  } finally { console.log = real; }
  assert.ok(logs.length >= 3 && logs.every((l) => !l.includes(TOKEN)), logs.join('\n'));
});

// ---- the collector script itself, against a local stand-in for Hyperliquid
const runCollector = (api, dir, extra = {}) => new Promise((resolve) => {
  const p = spawn(process.execPath, [path.join(__dirname, '..', 'bin', 'hl-oi-collect.js')], { env: { ...process.env, HL_API: api, HL_OI_DB: path.join(dir, 'hl-oi.db'), HL_OI_ALERT_STATE: path.join(dir, 'alert.json'), HL_OI_ALERT_ENV: path.join(dir, 'none.env'), ...extra } });
  let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  p.on('close', (code) => resolve({ code, out }));
});
const serve = (handler) => new Promise((r) => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => r(s)); });

test('collector: a good answer stores a sample silently (exit 0); a 400 fails at once (exit 1) and names the status, with no stale alert while the record is fresh', async () => {
  const dir = tmp();
  const good = await serve((q, r) => { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(payload(80))); });
  let res = await runCollector(`http://127.0.0.1:${good.address().port}/info`, dir);
  good.close();
  assert.equal(res.code, 0, res.out); assert.equal(res.out.trim(), '');
  const Database = require('better-sqlite3');
  const d = new Database(path.join(dir, 'hl-oi.db'), { readonly: true });
  assert.equal(d.prepare('SELECT COUNT(DISTINCT coin) n FROM hl_oi').get().n, 80); d.close();
  const bad = await serve((q, r) => { r.statusCode = 400; r.end('{}'); });
  const t0 = Date.now();
  res = await runCollector(`http://127.0.0.1:${bad.address().port}/info`, dir);
  bad.close();
  assert.equal(res.code, 1); assert.match(res.out, /FAILED hyperliquid 400/); assert.ok(Date.now() - t0 < 8000, 'no retry on a final answer');
  assert.ok(!fs.existsSync(path.join(dir, 'alert.json')), 'the sample is seconds old: no alert state written');
});

test('collector: with a record that was never written, a failure reaches the alert path (telegram env missing here, so offline-safe) and still exits 1', async () => {
  const dir = tmp();
  const bad = await serve((q, r) => { r.statusCode = 404; r.end('{}'); });
  const res = await runCollector(`http://127.0.0.1:${bad.address().port}/info`, dir);
  bad.close();
  assert.equal(res.code, 1);
  assert.match(res.out, /FAILED hyperliquid 404/);
  assert.match(res.out, /hl-oi alert: env file unreadable/);
});
