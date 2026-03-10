# SUPERGROUP_SETUP.md

## Supergroup
- **General topic / root topic ID:** `-1003822518900_1`
- Purpose: operational collaboration surface for WeatherClaw agents and Collector

## Topic registry

### General
- **Name:** General
- **Topic ID:** `-1003822518900_1`
- **Purpose:** incidents, operator asks, action-required alerts, major mode changes, high-value summaries

### Agent Council
- **Name:** 🧠 Agent Council — Decisions + Reasoning
- **Topic ID:** `-1003822518900_15`
- **Purpose:** synthesized recommendation, green/yellow/red system state, combined reasoning

### Forecast Intelligence
- **Name:** 🛰️ Agent 1 — Forecast Intelligence
- **Topic ID:** `-1003822518900_3`
- **Purpose:** weather signal interpretation, source disagreement, uncertainty framing, scenario analysis

### Mispricing Intelligence
- **Name:** 📊 Agent 2 — Mispricing Intelligence
- **Topic ID:** `-1003822518900_4`
- **Purpose:** implied-odds vs forecast mismatch, edge ranking, confidence-filter review, candidate churn

### Execution Engine
- **Name:** ⚡ Agent 3 — Execution Engine
- **Topic ID:** `-1003822518900_5`
- **Purpose:** readiness planning, duplicate awareness, canonical-path readiness, dry-run/live blockers

### Position Manager
- **Name:** 🧾 Agent 4 — Position Manager
- **Topic ID:** `-1003822518900_6`
- **Purpose:** reconciliation, stale positions, pending verification, exit-required review, state truth

### Risk Guardian
- **Name:** 🛡️ Agent 5 — Risk Guardian
- **Topic ID:** `-1003822518900_7`
- **Purpose:** go/caution/no-go gate, pause state, bankroll sanity, exposure ceilings, veto authority

## What belongs where
- **General:** operator-facing alerts that actually matter now
- **Forecast:** weather interpretation only
- **Mispricing:** ranked opportunities and why they qualify or drop
- **Execution:** readiness and blockers, not execution itself
- **Position Manager:** current truth of open/recent lifecycle state
- **Risk:** safety gate and vetoes
- **Council:** one combined recommendation after specialist review

## What escalates to General
Escalate to General if any of the following happen:
- `failClosedStatus != PASS`
- validator failure or reconciliation failure
- canonical executor unavailable
- risk veto / pause / drawdown trigger
- Bankr degradation that blocks trusted position truth
- operator action required
- major governance mode change
