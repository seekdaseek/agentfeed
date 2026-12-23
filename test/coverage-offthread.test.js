'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cov-'));
process.env.LIQ_DB = path.join(dir, 'liq.db');
const Database = require('better-sqlite3');
const d = new Database(process.env.LIQ_DB);
d.exec(`CREATE TABLE liquidations (id INTEGER PRIMARY KEY, ts INTEGER, symbol TEXT, side TEXT, size REAL, price REAL, usd REAL, exchange TEXT);
  CREATE INDEX idx_liq_sym_ts ON liquidations(symbol, ts); CREATE INDEX idx_liq_ex_ts ON liquidations(exchange, ts); CREATE INDEX idx_liq_ts ON liquidations(ts);`);
const add = d.prepare('INSERT INTO liquidations (ts, symbol, exchange) VALUES (?, ?, ?)');
const t0 = Date.now();
add.run(t0 - 1000, 'BTCUSDT', 'binance'); add.run(t0 - 1000, 'ETHUSDT', 'binance'); add.run(t0 - 1000, 'BTCUSDT', 'okx');
const { getPerpCoverage, coverageSettled } = require('../tools/liqdb');

test('the coverage count never runs on the caller: nothing first, then the value, then the old one while recounting', async () => {
  assert.strictEqual(getPerpCoverage(t0), null);
  await coverageSettled();
  const first = getPerpCoverage(t0 + 1000);
  assert.strictEqual(first.perp_markets_7d, 2);
  assert.deepStrictEqual(first.venues, [{ exchange: 'binance', symbols: 2 }, { exchange: 'okx', symbols: 1 }]);
  add.run(t0 - 500, 'SOLUSDT', 'okx');
  assert.strictEqual(getPerpCoverage(t0 + 3_600_001), first);
  await coverageSettled();
  assert.strictEqual(getPerpCoverage(t0 + 3_600_002).perp_markets_7d, 3);
  d.close(); fs.rmSync(dir, { recursive: true, force: true });
});
