'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { makeLoopWatch, routeName } = require('../lib/loop-watch');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hold = (ms) => { const end = Date.now() + ms; while (Date.now() < end); };
const ADDR = '6wjqWWra8ombzaw6VHrG5xpQ972jCYF6bbHiFCbWmr4U';

test('a held loop is logged once with its length and the route, nothing else from the request', async () => {
  const lines = [];
  const w = makeLoopWatch({ thresholdMs: 100, tickMs: 20, log: (l) => lines.push(l) });
  w.start();
  await sleep(60);
  const res = new EventEmitter();
  w.middleware({ method: 'GET', url: `/api/wallet-activity/${ADDR}?apiKey=SECRET123`, ip: '203.0.113.9' }, res, () => { hold(300); res.emit('finish'); });
  await sleep(100);
  w.stop();
  assert.strictEqual(lines.length, 1);
  assert.match(lines[0], /^\[loop-block\] \d{4}-\d\d-\d\dT[\d:.]+Z blocked_ms=\d+ cpu_ms=\d+ routes=GET \/api\/wallet-activity\/:x$/);
  assert.ok(Number(/blocked_ms=(\d+)/.exec(lines[0])[1]) >= 200);
  assert.ok(![ADDR, 'SECRET123', 'apiKey', '203.0.113.9'].some((s) => lines[0].includes(s)));
});

test('no line when the loop is free', async () => {
  const lines = [];
  const w = makeLoopWatch({ thresholdMs: 100, tickMs: 20, log: (l) => lines.push(l) });
  w.start();
  await sleep(150);
  w.stop();
  assert.deepStrictEqual(lines, []);
});

test('route names carry no parameters', () => {
  assert.strictEqual(routeName('GET', '/'), 'GET /');
  assert.strictEqual(routeName('GET', '/health?x=1'), 'GET /health');
  assert.strictEqual(routeName('POST', '/api/keys/buy-1'), 'POST /api/keys/:x');
  assert.strictEqual(routeName('GET', `/${ADDR}`), 'GET /:x');
  assert.strictEqual(routeName('GET', `/api/${ADDR}`), 'GET /api/:x');
});
