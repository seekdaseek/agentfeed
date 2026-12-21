#!/usr/bin/env node
// gen-readme-ladder.js (R39): rewrite the README's price ladder from lib/ladder.js, between the two markers. Idempotent; fails if the markers are missing.
// usage: node gen-readme-ladder.js [README.md]
'use strict';
const fs = require('node:fs');
const { PRICES } = require('./payments');
const { ladder } = require('./lib/ladder');
const FILE = process.argv[2] || 'README.md';
const A = '<!-- ladder:start -->', B = '<!-- ladder:end -->';
const md = fs.readFileSync(FILE, 'utf8');
const a = md.indexOf(A), b = md.indexOf(B);
if (a < 0 || b < a) throw new Error('the ladder markers are not in ' + FILE);
const body = ladder(PRICES).lines.map((l) => `- ${l}`).join('\n');
fs.writeFileSync(FILE, md.slice(0, a + A.length) + '\n' + body + '\n' + md.slice(b));
console.log(`ladder: ${body.split('\n').length} lines written to ${FILE}`);
process.exit(0);
