// R40 (21 Dec 2026): 2.13.0. The MCP registry refuses a republish at the same version, and 8 tool descriptions changed in R39 (the pass sentence). One version across package.json, the lock's
// root, server.json (which feeds /api/status service.version, /openapi.json info.version and the MCP server card), and the one a live /api/status reports.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const V = '2.13.0';
test('one version, 2.13.0, in package.json, the lock root and server.json', () => {
  const pkg = require('../package.json'), lock = require('../package-lock.json'), sj = require('../server.json');
  assert.equal(sj.version, V);
  assert.equal(pkg.version, V);
  assert.equal(lock.version, V);
  assert.equal(lock.packages[''].version, V);
});
test('the documents that print the version read it from server.json', () => {
  const D = require('../tools/discovery');
  assert.ok(D, 'discovery loads');
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'tools', 'discovery.js'), 'utf8');
  assert.ok(src.includes("version: require('../server.json').version"), 'openapi info.version is server.json');
  const server = require('fs').readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
  assert.ok(server.includes("makeStatus({ version: require('./server.json').version })"), '/api/status service.version is server.json');
});
