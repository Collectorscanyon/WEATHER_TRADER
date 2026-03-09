const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const validatorPath = path.join(root, 'scripts', 'validate-gamma-temperature.js');
const reconHistoryPath = path.join(root, 'dashboard', 'state', 'reconciliation-history.json');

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

let latestHistoryRow = null;
try {
  const history = JSON.parse(fs.readFileSync(reconHistoryPath, 'utf8'));
  if (Array.isArray(history) && history.length) latestHistoryRow = history[history.length - 1];
} catch {}

console.log(JSON.stringify({
  ok: true,
  failClosedStatus: result.failClosedStatus,
  unresolvedMissingSlugs: result.unresolvedMissingSlugs.length,
  trueMissingPageSeedSlugs: result.trueMissingPageSeedSlugs.length,
  actionableCount: result.actionableCount,
  watchlistCount: result.watchlistCount,
  reconciliationDelta: result.reconciliationDelta,
  historyRowTimestamp: latestHistoryRow?.timestamp || null,
  historyRowSeq: latestHistoryRow?.seq || null,
  historyRowHash: latestHistoryRow?.hash || null
}, null, 2));
