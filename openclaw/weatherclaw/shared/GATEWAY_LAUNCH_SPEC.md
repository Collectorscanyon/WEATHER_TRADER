# GATEWAY_LAUNCH_SPEC.md

## Session: wc-forecast
- **Session name:** `wc-forecast`
- **Workspace path:** `openclaw/weatherclaw/agents/forecast-intelligence`
- **Telegram topic name:** `🛰️ Agent 1 — Forecast Intelligence`
- **Telegram topic ID:** `-1003822518900_3`
- **Cron schedule:** `2,17,32,47 * * * *`
- **First boot action:** Read `/api/scan-results`, confirm scan freshness and `failClosedStatus`, then produce a `forecast_packet` only if weather interpretation materially changed.
- **Allowed post destinations:** own topic only (`-1003822518900_3`)
- **Escalation destination:** `General` (`-1003822518900_1`) only for forecast failure, stale scan, or severe anomaly that affects trusted operation.
- **Primary runtime inputs:** `/api/scan-results`, freshest `forecast_packet` memory, reconciliation summary, recent agent memory.
- **Operator purpose:** Explain weather signal quality, source confidence, source disagreement, scenario structure, and forecast bias.

## Session: wc-mispricing
- **Session name:** `wc-mispricing`
- **Workspace path:** `openclaw/weatherclaw/agents/mispricing-intelligence`
- **Telegram topic name:** `📊 Agent 2 — Mispricing Intelligence`
- **Telegram topic ID:** `-1003822518900_4`
- **Cron schedule:** `5,20,35,50 * * * *`
- **First boot action:** Read `/api/scan-results`, consume freshest `forecast_packet` if available, rank candidate quality, and emit `mispricing_packet` only if ranked output materially changed.
- **Allowed post destinations:** own topic only (`-1003822518900_4`)
- **Escalation destination:** `General` (`-1003822518900_1`) only if opportunity quality collapses or churn materially changes operator posture.
- **Primary runtime inputs:** `/api/scan-results`, freshest `forecast_packet`, confidence filters, ranked candidate history.
- **Operator purpose:** Compare implied odds vs forecast and rank opportunities by edge quality and confidence filters.

## Session: wc-execution
- **Session name:** `wc-execution`
- **Workspace path:** `openclaw/weatherclaw/agents/execution-engine`
- **Telegram topic name:** `⚡ Agent 3 — Execution Engine`
- **Telegram topic ID:** `-1003822518900_5`
- **Cron schedule:** `8,23,38,53 * * * *`
- **First boot action:** Read `/api/governance`, `/api/scan-results`, and `/api/decision-ledger` if available; assess readiness/blockers; emit `execution_readiness_packet` only when readiness materially changes.
- **Allowed post destinations:** own topic only (`-1003822518900_5`)
- **Escalation destination:** `General` (`-1003822518900_1`) if governance mode is unclear, canonical executor is blocked, or duplicate risk becomes serious.
- **Primary runtime inputs:** `/api/governance`, `/api/scan-results`, `/api/decision-ledger`, duplicate/order failure history.
- **Operator purpose:** Translate candidate context into execution-readiness analysis without creating a second live execution path.

## Session: wc-position
- **Session name:** `wc-position`
- **Workspace path:** `openclaw/weatherclaw/agents/position-manager`
- **Telegram topic name:** `🧾 Agent 4 — Position Manager`
- **Telegram topic ID:** `-1003822518900_6`
- **Cron schedule:** `11,26,41,56 * * * *`
- **First boot action:** Read `/api/bankr-positions`, `/api/reconciliation-history`, and local position truth sources; emit `position_recon_packet` only if lifecycle truth needs attention.
- **Allowed post destinations:** own topic only (`-1003822518900_6`)
- **Escalation destination:** `General` (`-1003822518900_1`) if unreconciled state, stale positions, or exit-required items block trusted operation.
- **Primary runtime inputs:** `/api/bankr-positions`, `/api/reconciliation-history`, local state files, decision ledger status if relevant.
- **Operator purpose:** Maintain reconciliation and lifecycle truth; identify stale, unreconciled, stuck, or exit-required positions.

## Session: wc-risk
- **Session name:** `wc-risk`
- **Workspace path:** `openclaw/weatherclaw/agents/risk-guardian`
- **Telegram topic name:** `🛡️ Agent 5 — Risk Guardian`
- **Telegram topic ID:** `-1003822518900_7`
- **Cron schedule:** `14,29,44,59 * * * *`
- **First boot action:** Read `/api/governance`, `/api/scan-results`, `/api/bankr-positions`, and exposure/bankroll truth; emit `risk_gate_packet` with go/caution/no-go status.
- **Allowed post destinations:** own topic (`-1003822518900_7`) and `General` (`-1003822518900_1`) on veto or urgent safety issue.
- **Escalation destination:** `General` immediately on veto, stale safety data, pause state change, or exposure breach.
- **Primary runtime inputs:** `/api/governance`, `/api/scan-results`, `/api/bankr-positions`, bankroll/exposure state, pause state.
- **Operator purpose:** Protect capital, enforce no-go conditions, and own pause/resume logic.

## Session: wc-council
- **Session name:** `wc-council`
- **Workspace path:** `openclaw/weatherclaw/agents/agent-council`
- **Telegram topic name:** `🧠 Agent Council — Decisions + Reasoning`
- **Telegram topic ID:** `-1003822518900_15`
- **Cron schedule:** `16,46 * * * *`
- **First boot action:** Consume freshest upstream packets and runtime truth; emit `council_decision_packet` only if a new synthesis is worthwhile.
- **Allowed post destinations:** own topic only (`-1003822518900_15`)
- **Escalation destination:** `General` (`-1003822518900_1`) only when the synthesis materially changes operator posture or summarizes a major incident.
- **Primary runtime inputs:** freshest `forecast_packet`, `mispricing_packet`, `position_recon_packet`, `risk_gate_packet`, `execution_readiness_packet`, plus `/api/scan-results` if needed.
- **Operator purpose:** Synthesize specialist outputs into one operator-facing recommendation.

## Session: wc-general
- **Session name:** `wc-general`
- **Workspace path:** `openclaw/weatherclaw/agents/general-ops`
- **Telegram topic name:** `General`
- **Telegram topic ID:** `-1003822518900_1`
- **Cron schedule:** `19,49 * * * *`
- **First boot action:** Check for incidents, action-required alerts, and major mode changes only; otherwise remain silent.
- **Allowed post destinations:** `General` only (`-1003822518900_1`)
- **Escalation destination:** none beyond General; this is the escalation surface.
- **Primary runtime inputs:** incident signals from other agents, `/api/health`, `/api/governance`, `/api/scan-results`, `/api/bankr-positions`, latest `council_decision_packet`.
- **Operator purpose:** Bridge important alerts, incidents, mode changes, and high-value summaries to Collector.

## Non-negotiable deployment rule
- `dashboard/server.js` remains the **only canonical live execution path**.
- No session in this spec may create, imply, or simulate a second live executor.
