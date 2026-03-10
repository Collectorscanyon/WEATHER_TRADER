#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "[1/3] Validation contract drift checks"
if rg -n "/api/agent-health|AUTO_USE_AGENT_SIGNALS" scripts/verify-stability.sh docs/SHADOW_PROMOTION_PLAN.md >/tmp/weatherclaw-stale-refs.txt; then
  echo "Found stale references:"
  cat /tmp/weatherclaw-stale-refs.txt
  exit 1
fi
rg -n "/api/governance|CANONICAL_EXECUTOR|ENFORCE_CANONICAL_PATH" scripts/verify-stability.sh docs/SHADOW_PROMOTION_PLAN.md >/tmp/weatherclaw-governance-refs.txt
cat /tmp/weatherclaw-governance-refs.txt

echo "[2/3] Startup decision-ledger reconcile boot-order check"
node - <<'JS'
const fs = require('fs');
const src = fs.readFileSync('dashboard/server.js', 'utf8');
const a = src.indexOf('await reconcilePendingJobsOnStartup();');
const b = src.indexOf('await reconcileDecisionLedgerOnStartup()');
const c = src.indexOf('await refreshTicker();');
if (a < 0) throw new Error('missing reconcilePendingJobsOnStartup boot call');
if (b < 0) throw new Error('missing reconcileDecisionLedgerOnStartup boot call');
if (c < 0) throw new Error('missing refreshTicker boot call');
if (!(a < b && b < c)) throw new Error('unexpected boot order; expected pendingJobs -> decisionLedger -> refreshTicker');
console.log('Boot order ok: pendingJobs -> decisionLedger -> refreshTicker');
JS

echo "[3/3] Forecast-agent canonical scanner path check"
node - <<'JS'
const fs = require('fs');
const src = fs.readFileSync('src/agents/forecast-agent.js', 'utf8');
if (!src.includes("path.join(root, 'dashboard', 'quick-edge.js')")) {
  throw new Error('forecast-agent is not pinned to dashboard/quick-edge.js');
}
console.log('Forecast-agent scanner path is canonical dashboard/quick-edge.js');
JS

echo "PASS: recent-fix validation pack"
