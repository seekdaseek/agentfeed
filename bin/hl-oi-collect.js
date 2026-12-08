#!/usr/bin/env node
// bin/hl-oi-collect.js — the Hyperliquid open-interest sampler (R7 R1c): one metaAndAssetCtxs call, every coin's OI stored,
// 7 days kept in hl-oi.db (lib/hl-oi.js). cron, every 5 minutes, under flock and timeout, small heap:
//   */5 * * * * cd /opt/agentfeed && /usr/bin/flock -n /var/lock/hl-oi.lock /usr/bin/timeout 90 /usr/bin/node --max-old-space-size=192 bin/hl-oi-collect.js >> /opt/agentfeed/hl-oi.log 2>&1
// Silent on success (the watchdog reads the newest row); a failure prints one line and exits 1. Retry + stale alert: lib/hl-oi-watch.js.
'use strict';
const path = require('path');
const store = require('../lib/hl-oi');
const watch = require('../lib/hl-oi-watch');

const API = process.env.HL_API || 'https://api.hyperliquid.xyz/info';
const STATE = process.env.HL_OI_ALERT_STATE || path.join(path.dirname(store.DB_FILE()), 'hl-oi-alert.json');

// Transient failures are retried with backoff (lib/hl-oi-watch.js, 3 attempts, 57 s worst case, inside the cron's 90 s timeout).
// After every run, success or failure, the newest row's age is checked: 20 minutes stale sends one Telegram alert, the next write one recovery.
let lastTs = null, reason = '';
(async () => {
  const payload = await watch.fetchWithRetry(API);
  const ts = Math.floor(Date.now() / 1000);          // the time the answer arrived: a retry must not back-date the sample
  const rows = store.rowsFrom(payload, ts);
  if (rows.length < 50) throw new Error(`only ${rows.length} coins in the answer, refusing to store a partial sample`);
  const db = store.openRw();
  const s = store.record(db, rows, ts);
  db.close();
  lastTs = ts;
  if (process.env.HL_OI_VERBOSE) console.log(new Date().toISOString(), 'ok', JSON.stringify(s));
})().catch((e) => {
  reason = String(e && e.message || e).slice(0, 200);
  console.log(new Date().toISOString(), 'FAILED', reason);
  process.exitCode = 1;
}).then(async () => {
  if (lastTs == null) { try { lastTs = store.warm(0).last_ts; } catch { lastTs = null; } }
  await watch.checkStale({ lastTs, reason, statePath: STATE });
  process.exit(process.exitCode || 0);
});
