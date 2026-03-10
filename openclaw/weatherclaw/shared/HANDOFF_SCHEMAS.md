# HANDOFF_SCHEMAS.md

## Consensus status vocabulary
- `APPROVED` — lane supports action with normal confidence and no blocking truth gap.
- `APPROVED_SMALL` — lane supports action only in reduced size or cautious mode.
- `WATCHLIST` — no send-path approval; monitor only.
- `REJECTED` — lane actively opposes the candidate on its own merits.
- `BLOCKED_INFRA` — infra/runtime/auth/executor state prevents trustworthy action.
- `BLOCKED_DATA` — missing, stale, or contradictory data prevents trustworthy action.

## Failure classes
Use one primary failure class when possible:
- `NONE`
- `AUTH_MISSING`
- `BACKEND_UNAVAILABLE`
- `STALE_SCAN`
- `FORECAST_DEGRADED`
- `MISPRICING_WEAK`
- `RISK_VETO`
- `EXECUTION_DISABLED`
- `BANKR_DEGRADED`
- `TRUTH_SPLIT`
- `MISSING_UPSTREAM_PACKET`

## Shared council output contract
All specialist outputs and council summaries must start with this exact block before any extra detail:

```text
ROLE:
STATUS:
AUTHORITATIVE:
FAILURE_CLASS:
STATUS_DETAIL:
INPUTS_USED:
CLAIM:
CONFIDENCE:
RECOMMENDATION:
BLOCKERS:
HANDOFF:
```

Rules:
- `STATUS` is the lane health/status, not a vibe.
- `AUTHORITATIVE` must be `yes`, `no`, or `mixed`.
- `RECOMMENDATION` must be one of: `APPROVED`, `APPROVED_SMALL`, `WATCHLIST`, `REJECTED`, `BLOCKED_INFRA`, `BLOCKED_DATA`.
- `BLOCKERS` must say `none` when empty.
- `HANDOFF` must name the next lane or say `operator` / `none`.
- If auth is missing, say so plainly.
- If stale cache is all you have, `AUTHORITATIVE: no`.
- If Bankr and local truth disagree, `FAILURE_CLASS: TRUTH_SPLIT` and do not smooth it over.

## Source-of-truth hierarchy
### Opportunity finding
1. authenticated `/api/scan-results`
2. local scanner fallback only when backend is unavailable
3. no unsupported market claims

### Execution readiness
1. dashboard governance/runtime state
2. Bankr execution state
3. local config/env only as fallback context

### Open positions / reconciliation
1. Bankr positions when authoritative
2. local positions / decision ledger when Bankr sync is degraded
3. explicitly mark truth splits when they disagree

## Lane packet expectations
### forecast_packet
- Owner: `wc-forecast`
- Main truth: `/api/scan-results` + dashboard freshness
- Main handoff: `wc-mispricing`
- Never rank markets or approve sends.

### mispricing_packet
- Owner: `wc-mispricing`
- Main truth: `/api/scan-results`
- Main handoff: `wc-risk`
- Never pretend forecast certainty or execution readiness.

### risk_gate_packet
- Owner: `wc-risk`
- Main truth: `/api/governance`, `/api/bankr-positions`, `/api/reconciliation-history`, `/api/decision-ledger`
- Main handoff: `wc-execution`
- Risk may veto.

### execution_readiness_packet
- Owner: `wc-execution`
- Main truth: `/api/governance`, `/api/health`, `/api/bankr-positions`, `/api/decision-ledger`
- Main handoff: `wc-position`
- Execution may only approve send-path readiness, never invent live authority.

### position_recon_packet
- Owner: `wc-position`
- Main truth: `/api/bankr-positions`, `/api/reconciliation-history`, `/api/decision-ledger`
- Main handoff: `agent-council`
- Position integrity may force `BLOCKED_DATA` on unresolved truth splits.

### council_decision_packet
- Owner: `agent-council`
- Inputs: freshest specialist packets + dashboard runtime truth
- Main handoff: `wc-general`
- No fake consensus. If required packets are stale or missing, block.

### general_summary_packet
- Owner: `wc-general`
- Inputs: `council_decision_packet` + critical infra state
- Main handoff: `weatherclaw main` / operator
- No new vote. Human-facing synthesis only.
