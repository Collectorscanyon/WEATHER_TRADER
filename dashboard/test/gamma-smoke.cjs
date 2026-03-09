const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const validatorPath = path.join(root, 'scripts', 'validate-gamma-temperature.js');

const stdout = execFileSync('node', [validatorPath], {
  cwd: root,
  encoding: 'utf8',
  maxBuffer: 20 * 1024 * 1024
});

const result = JSON.parse(stdout);
assert.equal(result.failClosedStatus, 'PASS', 'validator smoke check expects failClosedStatus=PASS');
assert.ok(Array.isArray(result.unresolvedMissingSlugs), 'unresolvedMissingSlugs should be an array');
assert.equal(result.unresolvedMissingSlugs.length, 0, 'validator smoke check expects unresolvedMissingSlugs to be empty');
assert.ok(Array.isArray(result.trueMissingPageSeedSlugs), 'trueMissingPageSeedSlugs should be an array');

console.log(JSON.stringify({
  ok: true,
  failClosedStatus: result.failClosedStatus,
  unresolvedMissingSlugs: result.unresolvedMissingSlugs.length,
  trueMissingPageSeedSlugs: result.trueMissingPageSeedSlugs.length,
  actionableCount: result.actionableCount,
  watchlistCount: result.watchlistCount,
  reconciliationDelta: result.reconciliationDelta
}, null, 2));
