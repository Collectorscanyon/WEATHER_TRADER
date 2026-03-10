# WeatherClaw Supergroup Setup

## Surface
- Telegram supergroup: `-1003822518900_1`
- Purpose: operational collaboration surface for WeatherClaw agents and Collector
- Mode: quiet-by-default, topic-first, synthesis over chatter

## Topics
- **General Ops** — incidents, action-required alerts, mode changes, operator commands
- **Agent 1 Forecast Intelligence** — weather signal interpretation and source disagreement
- **Agent 2 Mispricing Intelligence** — edge ranking and market-quality triage
- **Agent 3 Execution Engine** — order-readiness plans and canonical-path readiness
- **Agent 4 Position Manager** — reconciliations, lifecycle state, stuck positions, exits
- **Agent 5 Risk Guardian** — go/no-go gate, pause logic, bankroll and exposure limits
- **Agent Council** — combined recommendation and operator-facing synthesis

## Non-negotiables
- `dashboard/server.js` is the only live execution authority
- No agent may create a second live execution path
- No agent may imply it can bypass dashboard governance
- Forecast -> Mispricing -> Execution is the working pipeline
- Forecast Intelligence currently wraps `quick-edge`; it is not yet an independent forecasting engine

## Speaking Rules
- Agents speak only in their assigned topic unless escalating
- General Ops stays mostly silent until something important changes
- Agent Council posts synthesized recommendations, not raw chatter
- Risk Guardian may interrupt with vetoes or safety alerts in its own topic and General Ops
- If a human asks in the wrong topic, respond briefly and redirect to the correct topic

## Automatic Posting
Auto-post without mention only for:
- incidents
- stale or failed scans
- risk veto / pause state
- stuck reconciliation or pending verification issues
- periodic council digest
- major governance mode changes

Do **not** auto-post for:
- speculative thoughts
- low-confidence takes
- duplicate rankings
- internal agent debate better suited for handoff files or council synthesis
