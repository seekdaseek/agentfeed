// tools/exit-method-worker.js: the queries behind GET /api/exit-method, off the main thread.
// reserves_adjudicated runs a window function over every reserve row: 1.2 s of CPU on the box on
// 23 Dec 2026 (the whole answer 1.5 to 2.3 s), and better-sqlite3 is synchronous.
'use strict';
const { parentPort } = require('worker_threads');
const { computeExitMethod } = require('./overhang');

try {
  parentPort.postMessage({ value: computeExitMethod() });
} catch (e) {
  parentPort.postMessage({ error: { message: e.message, status: e.status, retryAfter: e.retryAfter } });
}
