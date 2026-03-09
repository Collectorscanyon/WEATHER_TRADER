const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const dashboardDir = path.resolve(__dirname, '..');
const validatorPath = path.join(root, 'scripts', 'validate-gamma-temperature.js');
const quickEdgePath = path.join(dashboardDir, 'quick-edge.js');

function shellEscape(value) {
  return `'${String(value).replace(/'/g, `'"'"'`)}'`;
}

function runJson(command, cwd) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamma-closeout-'));
  const outPath = path.join(tmpDir, 'out.json');
  execFileSync('bash', ['-lc', `${command} > ${shellEscape(outPath)} 2>/dev/null`], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024
  });
  const stdout = fs.readFileSync(outPath, 'utf8');
  fs.rmSync(tmpDir, { recursive: true, force: true });
  return JSON.parse(stdout);
}

test('validator closeout leaves no unresolved missing slugs', () => {
  const result = runJson(`node ${shellEscape(validatorPath)}`, root);

  assert.ok(Array.isArray(result.unresolvedMissingSlugs), 'unresolvedMissingSlugs should be an array');
  assert.equal(result.unresolvedMissingSlugs.length, 0, 'closeout flow must not leave unresolved missing slugs');
  assert.ok(Array.isArray(result.trueMissingPageSeedSlugs), 'trueMissingPageSeedSlugs should be an array');
  assert.equal(result.trueMissingPageSeedSlugs.length, 0, 'trueMissingPageSeedSlugs should be empty in validated closeout flow');
});

test('production scan never marks non-gamma markets as tradeEligible', () => {
  const result = runJson(`node ${shellEscape(quickEdgePath)} --json --ml --all --mode=research`, dashboardDir);
  const actionable = (result.allEdges || []).filter(edge => edge.tradeEligible === true);
  const nonGamma = actionable.filter(edge => edge.discoverySource !== 'gamma_tag_103040');

  assert.equal(nonGamma.length, 0, `expected 0 non-gamma tradeEligible edges, found ${nonGamma.length}`);
  assert.ok(actionable.every(edge => edge.marketClass === 'local_city_temperature'), 'all actionable edges must be local city temperature');
  assert.ok(!(Number(result.actionableCount || 0) > 0 && result.failClosedStatus !== 'PASS'), 'failClosedStatus must be PASS whenever actionableCount > 0');
});
