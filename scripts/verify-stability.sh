#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "[1/4] Syntax checks"
node --check dashboard/server.js
node --check dashboard/quick-edge.js
node --check src/agents/contracts.js
node --check src/agents/forecast-agent.js
node --check src/agents/mispricing-agent.js
node --check src/agents/execution-agent.js
node --check src/agents/index.js

echo "[1b/4] Pass 1: New module syntax checks"
node --check dashboard/src/adapters/clob-adapter.js
node --check dashboard/src/adapters/merged-market-view.js
node --check dashboard/src/compliance-state.js

echo "[1c/4] Pass 1: Module smoke tests (run from dashboard dir for correct node_modules resolution)"
# compliance-state has no external deps — can run from root
node -e "
const m = require('./dashboard/src/compliance-state');
const s = m.getComplianceState();
if (!s.executionBackend) throw new Error('compliance-state: missing executionBackend');
if (s.polymarketWriteAllowed !== false) throw new Error('compliance-state: polymarketWriteAllowed should default to false');
if (!s.directWritesDisabledByPolicy) throw new Error('compliance-state: directWritesDisabledByPolicy should be true');
console.log('compliance-state ok | backend=' + s.executionBackend + ' mode=' + s.executionMode + ' writes=' + s.polymarketWriteAllowed);
"
# clob-adapter and merged-market-view require axios — run from dashboard dir
(cd dashboard && node -e "
const m = require('./src/adapters/clob-adapter');
if (typeof m.fetchOrderbook !== 'function') throw new Error('clob-adapter: missing fetchOrderbook');
if (typeof m.fetchMidpoint !== 'function') throw new Error('clob-adapter: missing fetchMidpoint');
if (typeof m.fetchSpread !== 'function') throw new Error('clob-adapter: missing fetchSpread');
if (typeof m.getClobStatus !== 'function') throw new Error('clob-adapter: missing getClobStatus');
const st = m.getClobStatus();
if (st.writeOperations !== false) throw new Error('clob-adapter: writeOperations must be false');
console.log('clob-adapter ok | writeOperations=' + st.writeOperations + ' authenticated=' + st.authenticated);
")
(cd dashboard && node -e "
const m = require('./src/adapters/merged-market-view');
if (typeof m.enrichMarketsWithClob !== 'function') throw new Error('merged-market-view: missing enrichMarketsWithClob');
if (typeof m.extractYesTokenId !== 'function') throw new Error('merged-market-view: missing extractYesTokenId');
const tid = m.extractYesTokenId({ tokens: [{ outcome: 'Yes', token_id: 'abc123' }] });
if (tid !== 'abc123') throw new Error('merged-market-view: token extraction failed, got: ' + tid);
console.log('merged-market-view ok | extractYesTokenId works');
")

echo "[2/4] Agent pipeline dry run (requires root-level node_modules)"
# Guard: agent pipeline needs root-level node_modules (axios). Skip gracefully if absent.
if node -e "require('axios')" 2>/dev/null; then
  node src/agents/index.js > /tmp/weatherclaw-agent-pipeline.json
  node - <<'JS'
const fs = require('fs');
const r = JSON.parse(fs.readFileSync('/tmp/weatherclaw-agent-pipeline.json','utf8'));
if (!r.ok) {
  console.error('Agent pipeline failed', r.stage || '', r?.forecast?.error || r?.mispricing?.error || r?.execution?.error || 'unknown');
  process.exit(1);
}
console.log(`Pipeline ok | fetched=${r.forecast?.marketsFetched || 0} | tradeable=${r.mispricing?.candidatesTradeable || 0}`);
JS
else
  echo "  [SKIP] Agent pipeline: root node_modules not installed (pre-existing condition, not a regression)"
fi

echo "[3/4] Dashboard HTTP smoke (canonical dashboard mode)"
PORT=3199
DASHBOARD_PORT="$PORT" DASHBOARD_PASSWORD= CANONICAL_EXECUTOR=dashboard ENFORCE_CANONICAL_PATH=true node dashboard/server.js > /tmp/weatherclaw-dashboard-smoke.log 2>&1 &
PID=$!
trap 'kill $PID >/dev/null 2>&1 || true' EXIT
for i in $(seq 1 25); do
  if curl -sSf "http://127.0.0.1:${PORT}/api/health" >/tmp/weatherclaw-health.json 2>/dev/null; then
    break
  fi
  sleep 1
done
curl -sS "http://127.0.0.1:${PORT}/api/governance" >/tmp/weatherclaw-governance.json
curl -sS "http://127.0.0.1:${PORT}/api/compliance" >/tmp/weatherclaw-compliance.json
node - <<'JS'
const fs = require('fs');
const h = JSON.parse(fs.readFileSync('/tmp/weatherclaw-health.json','utf8'));
const g = JSON.parse(fs.readFileSync('/tmp/weatherclaw-governance.json','utf8'));
const c = JSON.parse(fs.readFileSync('/tmp/weatherclaw-compliance.json','utf8'));
if (!h.ok) throw new Error('health endpoint not ok');
if (String(g.canonicalExecutor || '').toLowerCase() !== 'dashboard') throw new Error('governance canonicalExecutor is not dashboard');
if (g.enforceCanonicalPath !== true) throw new Error('governance enforceCanonicalPath is not true');
if (!c.executionBackend) throw new Error('compliance endpoint: missing executionBackend');
if (c.polymarketWriteAllowed !== false) throw new Error('compliance endpoint: polymarketWriteAllowed should be false by default');
console.log(`Health ok | scanInFlight=${h.scanInFlight} | canonicalExecutor=${g.canonicalExecutor} | enforceCanonicalPath=${g.enforceCanonicalPath}`);
console.log(`Compliance ok | backend=${c.executionBackend} | mode=${c.executionMode} | reads=${c.polymarketReadAllowed} | writes=${c.polymarketWriteAllowed}`);
JS

kill "$PID" >/dev/null 2>&1 || true
wait "$PID" >/dev/null 2>&1 || true
trap - EXIT

echo "[4/4] PASS"
