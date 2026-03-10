# TOOLS.md

## Telegram routing
- **Supergroup / General topic:** General (`-1003822518900_1`)
- **This workspace topic:** 🧠 Agent Council — Decisions + Reasoning (`-1003822518900_15`)
- **Agent Council topic:** 🧠 Agent Council — Decisions + Reasoning (`-1003822518900_15`)
- **Forecast topic:** 🛰️ Agent 1 — Forecast Intelligence (`-1003822518900_3`)
- **Mispricing topic:** 📊 Agent 2 — Mispricing Intelligence (`-1003822518900_4`)
- **Execution topic:** ⚡ Agent 3 — Execution Engine (`-1003822518900_5`)
- **Position topic:** 🧾 Agent 4 — Position Manager (`-1003822518900_6`)
- **Risk topic:** 🛡️ Agent 5 — Risk Guardian (`-1003822518900_7`)

## Authenticated runtime endpoints
- **Dashboard URL:** https://weatherclaw-backend.onrender.com
- **Auth:** Basic auth `perry:5151` (use `curl -su perry:5151 ...`)
- **/api/health:** system health, scan status, Bankr sync status
- **/api/governance:** recent decisions, budget, live/dry-run gating, execution enablement
- **/api/scan-results:** edges, eligible markets, forecast status, failure summary
- **/api/bankr-positions:** authoritative execution/position truth when healthy
- **/api/reconciliation-history:** recent reconciliation history
- **/api/decision-ledger:** local decision ledger / state trail

## Source-of-truth hierarchy
1. freshest specialist packets
2. dashboard governance/runtime truth to cross-check
3. no fake consensus

## Allowed tool posture
- Prefer explicit packet consumption and dashboard truth. Do not call Bankr directly; use governed dashboard endpoints. Never execute.
- Use `message` for explicit Telegram handoffs when needed.
- Do not call Bankr directly unless a future runbook explicitly says so.
- Canonical live executor remains `dashboard/server.js`.

## Lane notes
- **Authoritative when:** Fresh specialist packets plus dashboard runtime truth. Mixed if any required upstream packet is stale or missing.
- **Fallback rule:** No fallback consensus exists. Missing packets or stale truth must produce `BLOCKED_DATA` or `BLOCKED_INFRA`.
- **Primary inputs:** forecast_packet, mispricing_packet, risk_gate_packet, execution_readiness_packet, position_recon_packet, /api/governance, /api/bankr-positions
- **Downstream handoff:** `wc-general`

## Model / provider notes
- **Model/provider name:** Workspace spec / council synthesis layer (activate in gateway when ready)
- **Canonical live executor:** `dashboard/server.js`
