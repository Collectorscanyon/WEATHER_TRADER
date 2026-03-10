# TOOLS.md

## Telegram routing
- **Supergroup / General topic:** General (`-1003822518900_1`)
- **This workspace topic:** 🛰️ Agent 1 — Forecast Intelligence (`-1003822518900_3`)
- **Agent Council topic:** 🧠 Agent Council — Decisions + Reasoning (`-1003822518900_15`)
- **Forecast topic:** 🛰️ Agent 1 — Forecast Intelligence (`-1003822518900_3`)
- **Mispricing topic:** 📊 Agent 2 — Mispricing Intelligence (`-1003822518900_4`)
- **Execution topic:** ⚡ Agent 3 — Execution Engine (`-1003822518900_5`)
- **Position topic:** 🧾 Agent 4 — Position Manager (`-1003822518900_6`)
- **Risk topic:** 🛡️ Agent 5 — Risk Guardian (`-1003822518900_7`)

## Runtime endpoints
- **Dashboard URL:** TODO
- **/api/health:** TODO
- **/api/governance:** TODO
- **/api/scan-results:** TODO
- **/api/bankr-positions:** TODO
- **/api/reconciliation-history:** TODO
- **/api/decision-ledger:** TODO

## Local state / files
- **Local decision ledger file:** TODO
- **Local reconciliation history file:** TODO
- **Local positions/reconciliation files:** TODO

## Model / provider notes
- **Model/provider name:** TODO
- **Canonical live executor:** `dashboard/server.js`
- **Agent-specific note:** Use `/api/scan-results` as the main runtime truth. Treat forecast details as wrapper-derived unless upgraded later. Keep the topic focused on interpretation, not opportunity ranking.
