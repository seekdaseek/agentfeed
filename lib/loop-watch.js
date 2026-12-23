// lib/loop-watch.js: says when the event loop was held, for how long, and during which routes.
// One line per block over thresholdMs. Route names only: no IP, no key, no query, no path parameter.
'use strict';
const { performance } = require('perf_hooks');

const NAME = /^[a-z][a-z0-9.-]{0,30}$/;
/** '/api/wallet-activity/<addr>?x=y' -> '/api/wallet-activity/:x' */
function routeName(method, url) {
  const parts = String(url || '/').split('?')[0].split('/').filter(Boolean);
  const keep = parts[0] === 'api' ? 2 : 1;
  const head = parts.slice(0, keep).map((p) => (NAME.test(p) || p === '.well-known' ? p : ':x'));
  if (parts.length > keep) head.push(':x');
  return `${method} /${head.join('/')}`;
}

function makeLoopWatch({ thresholdMs = 1000, tickMs = 200, log = console.log } = {}) {
  const open = new Set();
  const done = [];
  let timer = null;

  function middleware(req, res, next) {
    const r = { route: routeName(req.method, req.url), start: performance.now(), end: null };
    open.add(r);
    const finish = () => {
      if (!open.delete(r)) return;
      r.end = performance.now();
      done.push(r);
      if (done.length > 300) done.shift();
    };
    res.once('finish', finish);
    res.once('close', finish);
    next();
  }

  function start() {
    let last = performance.now();
    let cpu = process.cpuUsage();
    timer = setInterval(() => {
      const now = performance.now();
      const blocked = now - last - tickMs;
      if (blocked > thresholdMs) {
        const from = last + tickMs;
        const seen = new Map();
        for (const r of [...open, ...done.filter((d) => d.end >= from)]) seen.set(r.route, (seen.get(r.route) || 0) + 1);
        const routes = [...seen].slice(0, 12).map(([k, n]) => (n > 1 ? `${k} x${n}` : k));
        const used = process.cpuUsage(cpu);
        log(`[loop-block] ${new Date().toISOString()} blocked_ms=${Math.round(blocked)} cpu_ms=${Math.round((used.user + used.system) / 1000)} routes=${routes.join(', ') || 'none'}`);
      }
      last = now;
      cpu = process.cpuUsage();
    }, tickMs);
    timer.unref();
  }

  const stop = () => clearInterval(timer);
  return { middleware, start, stop };
}

module.exports = { makeLoopWatch, routeName };
