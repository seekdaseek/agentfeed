// lib/hl-oi-watch.js — what keeps the Hyperliquid open-interest sampler honest (bin/hl-oi-collect.js).
//
// 10 Nov 2026: Hyperliquid fetches failed from 11:40Z to 15:50Z, the record went stale, and get_move_alert / get_anomaly_flag answered
// 503 "Not charged" for four hours (426 refusals, nothing billed). Nobody was told. Two additions, both here so a test can drive them:
//   1. fetchWithRetry — a transient failure (network, timeout, 429, 5xx, a partial answer) is retried with backoff inside the
//      cron's 90 s timeout, so one blip no longer costs a 5-minute sample.
//   2. checkStale — when the newest row in hl-oi.db is 20 minutes old (the routes start refusing at 15, lib/hl-oi.js FRESH_S) one
//      Telegram message goes to the private alert chat, and one recovery message when a sample lands again. One per incident:
//      the incident is remembered in a small state file, and a failed send is not remembered, so the next run tries again.
// The token is read from the liqbot env file at send time and is never printed or put in a log line: only HTTP status + Telegram's
// own description are logged.
'use strict';
const fs = require('fs');
const path = require('path');

const ALERT_AFTER_S = 1200;                       // 20 minutes without a write
const ATTEMPT_TIMEOUT_MS = 15_000;
const BACKOFF_MS = [3_000, 9_000];                // 3 attempts: 15+3+15+9+15 = 57 s worst case, inside the 90 s cron timeout
const ENV_PATH = () => process.env.HL_OI_ALERT_ENV || '/opt/liqbot/.env';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** an error the caller should retry; anything else (a 4xx other than 429) is final */
const retryable = (e) => !!(e && e.retryable);
function fail(msg, retry) { const e = new Error(msg); e.retryable = retry; return e; }

/**
 * POST the metaAndAssetCtxs query, retrying transient failures. `minCoins` guards a partial answer (the collector refuses to store one).
 * opts: { fetchImpl, backoffMs, timeoutMs, minCoins, sleepImpl } -> parsed JSON payload; throws the last error.
 */
async function fetchWithRetry(url, opts = {}) {
  const f = opts.fetchImpl || fetch;
  const backoff = opts.backoffMs || BACKOFF_MS;
  const nap = opts.sleepImpl || sleep;
  const minCoins = opts.minCoins == null ? 50 : opts.minCoins;
  let last;
  for (let i = 0; i <= backoff.length; i++) {
    if (i > 0) await nap(backoff[i - 1]);
    try {
      const r = await f(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'metaAndAssetCtxs' }), signal: AbortSignal.timeout(opts.timeoutMs || ATTEMPT_TIMEOUT_MS) });
      if (!r.ok) throw fail(`hyperliquid ${r.status}`, r.status === 429 || r.status >= 500);
      let j;
      try { j = await r.json(); } catch { throw fail('hyperliquid answer is not JSON', true); }
      const n = Array.isArray(j) && j[0] && Array.isArray(j[0].universe) ? j[0].universe.length : 0;
      if (n < minCoins) throw fail(`only ${n} coins in the answer, refusing to store a partial sample`, true);
      return j;
    } catch (e) {
      last = e;
      if (e && e.retryable === false) throw e;      // a final answer: do not hammer
    }
  }
  throw last;
}

/**
 * Pure decision. state = { alertedAt: epoch s | null }; lastTs = newest row (epoch s) or null for a record that was never written.
 * -> { action: 'alert' | 'recover' | null, ageS }
 */
function decide(state, lastTs, nowS) {
  const ageS = lastTs == null ? Infinity : nowS - lastTs;
  const open = !!(state && state.alertedAt);
  if (ageS >= ALERT_AFTER_S && !open) return { action: 'alert', ageS };
  if (ageS < ALERT_AFTER_S && open) return { action: 'recover', ageS };
  return { action: null, ageS };
}

function readEnv(file) {
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

/** one message to the private alert chat (TG_ALERT_CHAT, never the public liqbot channel). true only when Telegram says ok. */
async function sendTelegram(text, opts = {}) {
  const f = opts.fetchImpl || fetch;
  let env;
  try { env = readEnv(opts.envPath || ENV_PATH()); } catch { console.log(`${new Date().toISOString()} hl-oi alert: env file unreadable`); return false; }
  if (!env.TG_BOT_TOKEN || !env.TG_ALERT_CHAT) { console.log(`${new Date().toISOString()} hl-oi alert: TG_BOT_TOKEN or TG_ALERT_CHAT missing`); return false; }
  let ok = false, status = 0, desc = '';
  try {
    const r = await f(`https://api.telegram.org/bot${env.TG_BOT_TOKEN}/sendMessage`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: env.TG_ALERT_CHAT, text, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(10_000),
    });
    status = r.status; const j = await r.json().catch(() => ({})); ok = j.ok === true; desc = j.description || '';
  } catch { desc = 'network error'; }
  if (!ok) console.log(`${new Date().toISOString()} hl-oi alert: telegram send failed: HTTP ${status} ${String(desc).slice(0, 120)}`); // never the URL: it holds the token
  return ok;
}

const loadState = (file) => { try { const s = JSON.parse(fs.readFileSync(file, 'utf8')); return s && typeof s === 'object' ? s : { alertedAt: null }; } catch { return { alertedAt: null }; } };
function saveState(file, s) { fs.writeFileSync(`${file}.tmp`, JSON.stringify(s)); fs.renameSync(`${file}.tmp`, file); }

/**
 * Called by the collector after every run (success or failure). Never throws: an alerting fault must not change the sampler's exit code.
 * opts: { lastTs, nowS, reason, statePath, send(text) -> Promise<boolean> }
 * -> the action taken ('alert' | 'recover' | null)
 */
async function checkStale(opts) {
  try {
    const nowS = opts.nowS == null ? Math.floor(Date.now() / 1000) : opts.nowS;
    const state = loadState(opts.statePath);
    const d = decide(state, opts.lastTs, nowS);
    if (!d.action) return null;
    const send = opts.send || sendTelegram;
    if (d.action === 'alert') {
      const age = d.ageS === Infinity ? 'never written' : `${Math.round(d.ageS / 60)} minutes old`;
      const text = `AgentFeed: the Hyperliquid open-interest sampler is stale (newest row ${age}, alert at ${ALERT_AFTER_S / 60}).\n`
        + `get_move_alert, get_anomaly_flag, get_morning_brief and the OI routes answer 503 "Not charged" until it writes again.\n`
        + `Last failure: ${String(opts.reason || 'none recorded').slice(0, 160)}`;
      if (!(await send(text))) return null;          // not remembered: the next run tries again
      saveState(opts.statePath, { alertedAt: nowS });
      return 'alert';
    }
    const downMin = Math.max(1, Math.round((nowS - state.alertedAt) / 60));
    if (!(await send(`AgentFeed: the Hyperliquid open-interest sampler is writing again (alerted ${downMin} minutes ago). The OI routes serve normally.`))) return null;
    saveState(opts.statePath, { alertedAt: null });
    return 'recover';
  } catch (e) {
    console.log(`${new Date().toISOString()} hl-oi alert: check failed: ${String(e && e.message || e).slice(0, 120)}`);
    return null;
  }
}

module.exports = { ALERT_AFTER_S, BACKOFF_MS, fetchWithRetry, decide, sendTelegram, checkStale, readEnv };
