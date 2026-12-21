// test/helpers/fresh-calibration.js (R40): a move-alert calibration file fetched "now", for tests that run `ops/af-digest.js --alert` as a child process.
// The digest's --alert also reads the repo's tools/briefs/calibration.json and sends one line when it is 30+ days old; that file was 52 days old on 21 Dec 2026, so every alert test that
// expects a silent run failed for a reason that has nothing to do with what it tests. BRIEF_CALIBRATION (the digest's own override) points the child at this file instead.
'use strict';
const fs = require('fs');
const path = require('path');
module.exports = function freshCalibration(dir) {
  const f = path.join(dir, 'fresh-calibration.json');
  fs.writeFileSync(f, JSON.stringify({ fetched_at: new Date().toISOString(), coins: {} }));
  return f;
};
