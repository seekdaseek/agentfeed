'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exm-'));
process.env.OVERHANG_DB_PATH = path.join(dir, 'overhang.db');
const Database = require('better-sqlite3');
const w = new Database(process.env.OVERHANG_DB_PATH);
w.pragma('journal_mode = WAL');
w.exec(`CREATE TABLE reserves (id INTEGER PRIMARY KEY, sweep_id INTEGER, ts INTEGER, protocol TEXT, market TEXT, symbol TEXT, status TEXT, marked_usd REAL,
    max_exitable_usd REAL, exitable_fraction REAL, unbacked_usd_lb REAL, session TEXT, floor_observation TEXT, corroboration TEXT);
  CREATE TABLE sweeps (id INTEGER PRIMARY KEY, ts INTEGER);
  CREATE TABLE controls (id INTEGER PRIMARY KEY, sweep_id INTEGER, ts INTEGER, symbol TEXT, size_usd REAL, routed INTEGER, haircut_bps REAL, transient INTEGER);
  CREATE TABLE quotes (id INTEGER PRIMARY KEY, reserve_id INTEGER, size_usd REAL, reason TEXT);
  CREATE VIEW reserves_adjudicated AS SELECT id, ts, symbol, CASE WHEN status='no_route_any_size' THEN 'no_route' ELSE 'cleared' END AS observation FROM reserves;`);
const T = 1798000000;
const sweep = (i, symbol, status) => {
  w.prepare('INSERT INTO sweeps (id, ts) VALUES (?, ?)').run(i, T + i * 900);
  w.prepare('INSERT INTO reserves (sweep_id, ts, protocol, market, symbol, status, marked_usd) VALUES (?, ?, \'kamino\', \'main\', ?, ?, 100)').run(i, T + i * 900, symbol, status);
  w.prepare('INSERT INTO controls (sweep_id, ts, symbol, size_usd, routed, haircut_bps, transient) VALUES (?, ?, \'SOL\', 100, 1, 5, 0)').run(i, T + i * 900);
};
sweep(1, 'SPYx', 'partial'); sweep(2, 'SPYx', 'no_route_any_size');

const mainThreadSql = [];
const prepare = Database.prototype.prepare;
Database.prototype.prepare = function (sql) { mainThreadSql.push(sql); return prepare.call(this, sql); };
const { getExitMethod, computeExitMethod } = require('../tools/overhang');

test('the exit-method queries never run on the main thread, and the answer is the one they give', async () => {
  const first = await getExitMethod();
  assert.deepStrictEqual(mainThreadSql.filter((q) => /reserves|sweeps|controls/.test(q)), []);
  assert.strictEqual(first.coverage.sweeps, 2);
  assert.deepStrictEqual(first, computeExitMethod());
  assert.strictEqual(await getExitMethod(), first, 'nothing was committed: the same answer is reused');
  sweep(3, 'cbBTC', 'clears_full_ladder');
  const next = await getExitMethod();
  assert.strictEqual(next.coverage.sweeps, 3);
  assert.strictEqual(next.coverage.symbols, 2);
  assert.deepStrictEqual(next, computeExitMethod());
  w.close(); fs.rmSync(dir, { recursive: true, force: true });
});
