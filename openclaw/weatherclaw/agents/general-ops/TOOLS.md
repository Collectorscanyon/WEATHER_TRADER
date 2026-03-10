# TOOLS.md

## Telegram routing
- **Supergroup / General topic:** General (`-1003822518900_1`)
- **This workspace topic:** General (`-1003822518900_1`)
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
1. fresh council decision packet
2. dashboard runtime/governance state for operator context
3. no invented consensus

## Allowed tool posture
- Use dashboard APIs only as supporting context. Do not create a second vote; summarize the actual explicit state.
- Use `message` for explicit Telegram handoffs when needed.
- Do not call Bankr directly unless a future runbook explicitly says so.
- Canonical live executor remains `dashboard/server.js`.

## Lane notes
- **Authoritative when:** Fresh council decision packet plus critical runtime state.
- **Fallback rule:** If no fresh council packet exists, say that plainly instead of inventing consensus.
- **Primary inputs:** freshest council decision packet, /api/health, /api/governance when needed for operator-facing context
- **Downstream handoff:** `weatherclaw main / operator`

## Model / provider notes
- **Model/provider name:** MiniMax M2.5 Highspeed (`minimax/MiniMax-M2.5-highspeed`)
- **Canonical live executor:** `dashboard/server.js`
