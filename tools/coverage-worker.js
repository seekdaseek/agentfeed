// tools/coverage-worker.js: the perp-coverage count behind `/`, off the main thread.
// Two COUNT(DISTINCT) over the liquidation tape. With its pages out of cache they took 25 s on the
// box (23 Dec 2026), and better-sqlite3 is synchronous: on the main thread every request waited.
'use strict';
const { parentPort, workerData } = require('worker_threads');
const Database = require('better-sqlite3');

const { dbPath, now } = workerData;
const d = new Database(dbPath, { readonly: true, fileMustExist: true });
const since = now - 7 * 86400 * 1000;
const symbols7d = d.prepare('SELECT COUNT(DISTINCT symbol) n FROM liquidations WHERE ts > ?').get(since).n;
const venues = d.prepare('SELECT exchange, COUNT(DISTINCT symbol) n FROM liquidations WHERE ts > ? GROUP BY exchange ORDER BY n DESC').all(since);
d.close();
parentPort.postMessage({
  perp_markets_7d: symbols7d,
  venues: venues.map((v) => ({ exchange: v.exchange, symbols: v.n })),
  window_days: 7,
  measured_at: new Date(now).toISOString(),
});
