#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "[1/4] Syntax checks"
node --check dashboard/server.js
node --check src/agents/contracts.js
node --check src/agents/forecast-agent.js
node --check src/agents/mispricing-agent.js
node --check src/agents/execution-agent.js
node --check src/agents/index.js

echo "[2/4] Agent pipeline dry run"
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

echo "[3/4] Dashboard HTTP smoke (agent mode OFF)"
PORT=3199
DASHBOARD_PORT="$PORT" DASHBOARD_PASSWORD= AUTO_USE_AGENT_SIGNALS=false node dashboard/server.js > /tmp/weatherclaw-dashboard-smoke.log 2>&1 &
PID=$!
trap 'kill $PID >/dev/null 2>&1 || true' EXIT
for i in $(seq 1 25); do
  if curl -sSf "http://127.0.0.1:${PORT}/api/health" >/tmp/weatherclaw-health.json 2>/dev/null; then
    break
  fi
  sleep 1
done
curl -sS "http://127.0.0.1:${PORT}/api/agent-health" >/tmp/weatherclaw-agent-health.json
node - <<'JS'
const fs = require('fs');
const h = JSON.parse(fs.readFileSync('/tmp/weatherclaw-health.json','utf8'));
const a = JSON.parse(fs.readFileSync('/tmp/weatherclaw-agent-health.json','utf8'));
if (!h.ok) throw new Error('health endpoint not ok');
if (!a.ok) throw new Error('agent-health endpoint not ok');
if (!a.available) throw new Error('agent modules unavailable');
console.log(`Health ok | scanInFlight=${h.scanInFlight} | agentMode=${a.autoUsesAgentSignals ? 'on' : 'off'}`);
JS

kill "$PID" >/dev/null 2>&1 || true
wait "$PID" >/dev/null 2>&1 || true
trap - EXIT

echo "[4/4] PASS"
