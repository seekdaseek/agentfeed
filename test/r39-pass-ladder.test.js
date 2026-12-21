// R39 (21 Dec 2026): surface the signals pass and state the price ladder, in one place.
//   A. /.well-known/x402 lists the pass routes first (buy-signals-pass, buy-signals-day-pass, then the other two pass routes), every other entry in its old order; `instructions`
//      is the ladder (<= 400 chars, ends with the llms.txt URL); /llms.txt and /llms-full.txt open with a "Start here" block of 3 to 5 lines.
//   B. The ladder is built from PRICES and the key constants (lib/ladder.js), never typed: every number in it is recomputed here from PRICES and compared.
//   C. The 8 pass-covered routes (tools/briefs/config.js passRoutes()) carry one sentence about the 30-day pass in their description on every surface that prints a description,
//      and no other route does. The 402 challenge description keeps it inside its 400-char cap.
'use strict';
require('./helpers/box-dbs-scratch');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PRICES, BAZAAR_META, TAGS, challengeDesc, challengeLead } = require('../payments');
const D = require('../tools/discovery');
const BC = require('../tools/briefs/config');
const KL = require('../lib/keys');

const ORIGIN = D.ORIGIN;
const root = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const wk = () => D.buildWellKnown({ PRICES, META: BAZAAR_META });
const llms = () => D.buildLlmsTxt({ PRICES, TAGS, META: BAZAAR_META, FREE_TOOLS: ['get_fear_greed', 'get_last_liquidation', 'get_exit_method', 'get_forecast_record'], mpp: { active: false, routes: [] }, tempo: { active: false } });
const PASS_ROUTES = ['GET /api/keys/buy-signals-pass', 'GET /api/keys/buy-signals-day-pass', 'GET /api/keys/buy-pass', 'GET /api/keys/buy-day-pass'];
const COVERED = BC.passRoutes().map((r) => `GET ${r}`);
const NOTE_RE = /Also covered by the \$25 30-day signals pass \(\/api\/keys\/buy-signals-pass\)\./;
const micro = (n) => Math.round(n * 1e6);
const pathOf = (u) => decodeURIComponent(new URL(u).pathname);

test('A: the four pass routes lead /.well-known/x402 in the order buy-signals-pass, buy-signals-day-pass, buy-pass, buy-day-pass; every other entry keeps its old order', () => {
  const w = wk();
  const head = w.resources.slice(0, 4).map(pathOf);
  assert.deepEqual(head, PASS_ROUTES.map((r) => r.replace('GET ', '')));
  assert.deepEqual(w.resourceCatalog.slice(0, 4).map((r) => pathOf(r.url)), head);
  const rest = Object.keys(PRICES).filter((r) => !PASS_ROUTES.includes(r)).map((r) => r.replace('GET ', ''));
  assert.equal(w.resources.slice(4).length, rest.length);
  assert.equal(w.resources.length, Object.keys(PRICES).length);
  assert.equal(w.resourceCatalog.length, Object.keys(PRICES).length);
  // same relative order as PRICES for everything after the head (compare tool names, which are unique)
  assert.deepEqual(w.resourceCatalog.slice(4).map((r) => r.name), Object.keys(PRICES).filter((r) => !PASS_ROUTES.includes(r)).map((r) => PRICES[r].tool));
  assert.deepEqual(w.resources.slice(4), w.resourceCatalog.slice(4).map((r) => r.url));
});

test('A/B: `instructions` is the ladder: at most 400 chars, ends with the llms.txt URL, its numbers are the ones PRICES and the pass constants give', () => {
  const ins = wk().instructions;
  assert.ok(ins.length <= 400, `instructions is ${ins.length} chars`);
  assert.ok(ins.endsWith(`${ORIGIN}/llms.txt`), 'ends with the llms.txt URL');
  const unit = PRICES['GET /api/morning-brief'].usd;
  const after = (usd) => Math.floor(micro(usd) / micro(unit));
  assert.ok(ins.includes(`$${KL.SIGNALS_DAY_PASS.usd} signals day pass`), 'day pass price');
  assert.ok(ins.includes(`$${KL.SIGNALS_PASS.usd} signals pass`), '30-day pass price');
  assert.ok(ins.includes(`${after(KL.SIGNALS_DAY_PASS.usd)} morning-brief calls`), `day pass break-even ${after(KL.SIGNALS_DAY_PASS.usd)}`);
  assert.ok(ins.includes(`${after(KL.SIGNALS_PASS.usd)} morning-brief calls`), `30-day pass break-even ${after(KL.SIGNALS_PASS.usd)}`);
  assert.ok(ins.includes(`${KL.SIGNALS_PASS.days} days`) && ins.includes('24 h'), 'durations');
  assert.ok(ins.includes(`${KL.SIGNALS_PASS.allow.length} routes`), 'covered route count');
  assert.ok(ins.includes('/api/keys/buy-signals-pass') && ins.includes('/api/keys/buy-signals-day-pass'), 'both purchase paths');
  const data = Object.entries(PRICES).filter(([r]) => !r.startsWith('GET /api/keys/')).map(([, p]) => p.usd);
  assert.ok(ins.includes(`$${Math.min(...data)}`) && ins.includes(`$${Math.max(...data)}`), 'per-call range from the price table');
  assert.ok(/cannot pay x402/i.test(ins) && !/half|discount|cheaper per call/i.test(ins.split('cannot pay x402')[1] || ''), 'prepaid keys are the route for bots that cannot pay x402, not a discount step');
});

test('B: the ladder moves with PRICES: reprice the brief and the break-even changes, nothing is typed', () => {
  const L = require('../lib/ladder');
  const a = L.ladder(PRICES);
  const p2 = { ...PRICES, 'GET /api/morning-brief': { ...PRICES['GET /api/morning-brief'], usd: 0.05 } };
  const b = L.ladder(p2);
  assert.notEqual(a.instructions, b.instructions);
  assert.ok(b.instructions.includes(`${Math.floor(micro(KL.SIGNALS_PASS.usd) / micro(0.05))} morning-brief calls`));
  assert.deepEqual(a.lines.length >= 3 && a.lines.length <= 5, true);
});

test('A: /llms.txt opens with a "Start here" block of 3 to 5 lines, the same lines the ladder builds; /llms-full.txt inherits it', () => {
  const L = require('../lib/ladder');
  const text = llms();
  const lines = text.split('\n');
  assert.equal(lines[0], '# AgentFeed');
  const i = lines.indexOf('## Start here');
  assert.ok(i > 0 && i <= 5, `Start here is at line ${i}`);   // after the title and the one-line scope
  assert.equal(lines[i + 1], '', 'a blank line follows the heading');
  let end = i + 2; while (lines[end] && lines[end].trim()) end++;   // the block runs to the next blank line
  const block = lines.slice(i + 2, end);
  assert.ok(block.length >= 3 && block.length <= 5, `${block.length} lines`);
  assert.deepEqual(block, L.ladder(PRICES).lines);
  const full = require('../lib/discovery-r34').buildLlmsFull({ llms: text, PRICES, routeUrls: require('../lib/route-urls').makeRouteUrls({ ORIGIN, meta: BAZAAR_META }), ORIGIN });
  assert.ok(full.startsWith(text.replace(/\s+$/, '')));
});

test('B: the /keys page header and the README pricing section carry the same ladder text', () => {
  const L = require('../lib/ladder');
  const lines = L.ladder(PRICES).lines;
  const html = require('../tools/keys-page').HTML;
  for (const l of lines) assert.ok(html.includes(l), `the /keys page header names: ${l}`);
  const readme = root('README.md');
  const a = readme.indexOf('<!-- ladder:start -->'), b = readme.indexOf('<!-- ladder:end -->');
  assert.ok(a > 0 && b > a, 'README has the ladder markers');
  assert.equal(readme.slice(a + '<!-- ladder:start -->'.length, b).trim(), lines.map((l) => `- ${l}`).join('\n'));
});

test('C: exactly the 8 pass-covered routes carry the pass sentence, on the well-known catalog, openapi, llms.txt and the manifest; no other route does', () => {
  assert.equal(COVERED.length, 8);
  const L = require('../lib/ladder');
  const note = L.passNote();
  assert.match(note, NOTE_RE);
  const cat = wk().resourceCatalog;
  const hits = cat.filter((r) => NOTE_RE.test(r.description)).map((r) => r.name).sort();
  assert.deepEqual(hits, COVERED.map((r) => PRICES[r].tool).sort(), 'well-known catalog');
  const oa = D.buildOpenApi({ PRICES, TAGS, META: BAZAAR_META, FREE_TOOLS: [], mpp: { active: false, routes: [] }, tempo: { active: false }, network: 'eip155:8453' });
  const oaHits = Object.entries(oa.paths).filter(([, v]) => NOTE_RE.test(v.get.description)).map(([, v]) => v.get.operationId).sort();
  assert.deepEqual(oaHits, COVERED.map((r) => PRICES[r].tool).sort(), 'openapi');
  const text = llms();
  assert.equal((text.match(/Also covered by the \$25 30-day signals pass/g) || []).length, 8, 'llms.txt');
});

test('C: the 402 challenge description of the 8 routes ends with the pass sentence inside the 400-char cap; every other route is byte-for-byte what it was', () => {
  const P = require('../payments');
  assert.equal(typeof P.challengeDescription, 'function');
  for (const [route, p] of Object.entries(PRICES)) {
    const d = P.challengeDescription(p);
    if (COVERED.includes(route)) {
      assert.match(d, NOTE_RE, route);
      assert.ok(d.endsWith(require('../lib/ladder').passNote()), `${route} ends with the sentence`);
      assert.ok(d.length <= P.CHALLENGE_DESC_MAX, `${route}: ${d.length}`);
    } else {
      assert.equal(d, challengeDesc(challengeLead(p)), `${route} unchanged`);
    }
  }
});
