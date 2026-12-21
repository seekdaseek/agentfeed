// lib/ladder.js (R39, 21 Dec 2026): the price ladder, in ONE place. Per call over x402, then the signals day pass, then the 30-day signals pass, then (for a bot that cannot pay
// x402 at all) a prepaid key. Every number is read from the price table and the pass constants; nothing here is typed, so a repriced route or pass cannot leave the text behind.
// The same lines are used by /.well-known/x402 `instructions`, the top of /llms.txt (and so /llms-full.txt), the /keys page header and the README pricing section.
// The pass sentence (passNote) is the one line appended to the 8 pass-covered routes' descriptions.
'use strict';
const KEYLIB = require('./keys');
const BRIEFS = require('../tools/briefs/config');

const ORIGIN = 'https://x402.ochinimus.app';
const MAX_INSTRUCTIONS = 400;   // the brief's limit; test/r39-pass-ladder.test.js fails the build if the text outgrows it (a discovery document must never throw at request time)
const money = (n) => `$${Number(n)}`;
const micro = (n) => Math.round(Number(n) * 1e6);
const isKeyRoute = (r) => r.startsWith('GET /api/keys/');
/** whole calls at `unitUsd` that still cost less than `passUsd`: past this many calls the pass is the cheaper way (integer micro-dollars, no float drift) */
const callsBefore = (passUsd, unitUsd) => Math.floor(micro(passUsd) / micro(unitUsd));

/** the routes the signals pass covers, as price-table keys */
const coveredRoutes = () => BRIEFS.passRoutes().map((r) => `GET ${r}`);

/** the sentence appended to each covered route's description */
function passNote() {
  const p = KEYLIB.SIGNALS_PASS;
  return `Also covered by the ${money(p.usd)} ${p.days}-day signals pass (${p.path}).`;
}

/** the ladder as short lines: [{ lines, instructions }] */
function ladder(PRICES) {
  const pass = KEYLIB.SIGNALS_PASS;
  const day = KEYLIB.SIGNALS_DAY_PASS;
  const unit = PRICES['GET /api/morning-brief'];   // the break-even is measured in calls of this route; a table without it (a test stand-in) states the passes without the clause
  const data = Object.entries(PRICES).filter(([r]) => !isKeyRoute(r) && Number.isFinite(PRICES[r].usd)).map(([, p]) => p.usd);
  const n = pass.allow.length;
  const per = data.length ? `${money(Math.min(...data))} to ${money(Math.max(...data))} a route` : 'one price per route';
  const lines = [
    `Per call over x402: ${per}, USDC, no account.`,
    `${money(day.usd)} signals day pass (${day.path}): ${day.days * 24} h, ${n} routes${unit ? `, cheaper than per call after ${callsBefore(day.usd, unit.usd)} morning-brief calls` : ''}.`,
    `${money(pass.usd)} signals pass (${pass.path}): ${pass.days} days, the same ${n} routes${unit ? `, cheaper after ${callsBefore(pass.usd, unit.usd)} morning-brief calls` : ''}.`,
    'Bots that cannot pay x402: a prepaid key at /keys.',
  ];
  const instructions = `${lines.join(' ')} Docs: ${ORIGIN}/llms.txt`;
  return { lines, instructions };
}

/** a price-table entry's description with the pass sentence after it (the entry is never modified) */
const withPassNote = (p, text) => (p && p.passNote ? `${text} ${p.passNote}` : text);

module.exports = { ladder, passNote, coveredRoutes, withPassNote, callsBefore, MAX_INSTRUCTIONS };
