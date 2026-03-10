# ESCALATION_MATRIX.md

## Severity classes

### SEV-1 — immediate human attention
- fail-closed failure
- canonical validator failure
- unresolved reconciliation gap
- live governance ambiguity
- risk veto with active exposure concern
- duplicate live-order risk

### SEV-2 — urgent specialist escalation
- stale safety data
- stale scan freshness
- unreconciled position truth
- Bankr degradation blocking trusted lifecycle state
- large candidate churn or severe source disagreement

### SEV-3 — topic-local handling
- routine forecast shift
- normal edge churn
- expected page-count drift
- non-urgent watchlist reshuffle

## Who escalates to General
- **Risk Guardian**: veto, pause, stale safety data, exposure breach
- **Position Manager**: stale/unreconciled state that blocks trust
- **Execution Engine**: canonical path unavailable or conflicting governance mode
- **Forecast/Mispricing**: only when operator posture should change
- **Agent Council**: final summary of a major change or combined caution/no-go

## Risk override rule
Risk Guardian overrides everyone when:
- safety data is stale,
- bankroll/exposure state is untrustworthy,
- drawdown guardrails trigger,
- or execution safety cannot be established.

In those cases:
- Risk Guardian posts in its own topic,
- escalates to General,
- and Council may summarize afterward but not weaken the veto.

## Human attention required when
- General Ops posts an incident
- Council changes green/yellow/red state materially
- Risk Guardian says no-go or pause
- canonical execution authority becomes uncertain
