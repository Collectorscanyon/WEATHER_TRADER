# TOOLS.md

## Telegram routing
- **Supergroup / General topic:** General (`-1003822518900_1`)
- **This workspace topic:** ⚡ Agent 3 — Execution Engine (`-1003822518900_5`)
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
1. dashboard governance/runtime state
2. Bankr execution state
3. local config/env only as fallback context

## Allowed tool posture
- Use authenticated dashboard APIs. No direct Bankr calls, no independent trade sending. Execution approval only means send-path readiness under dashboard control.
- Use `message` for explicit Telegram handoffs when needed.
- Do not call Bankr directly unless a future runbook explicitly says so.
- Canonical live executor remains `dashboard/server.js`.

## Lane notes
- **Authoritative when:** Dashboard governance/runtime state first, then Bankr execution state.
- **Fallback rule:** Local config/env can explain block conditions but cannot create fake readiness.
- **Primary inputs:** /api/health, /api/governance, /api/scan-results, /api/bankr-positions, /api/reconciliation-history, /api/decision-ledger
- **Downstream handoff:** `wc-position`

## Model / provider notes
- **Model/provider name:** MiniMax M2.5 Highspeed (`minimax/MiniMax-M2.5-highspeed`)
- **Canonical live executor:** `dashboard/server.js`
