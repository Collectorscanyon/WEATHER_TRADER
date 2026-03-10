# Topic Routing

## Topic map
- **General Ops**: high-value alerts, operator asks, incidents, system mode changes
- **Forecast Intelligence**: forecast changes, source disagreement, anomaly review
- **Mispricing Intelligence**: ranked candidates, edge decay, candidate churn
- **Execution Engine**: readiness plans, duplicate awareness, dry-run/live state
- **Position Manager**: position truth, stale states, close planning, reconciliation gaps
- **Risk Guardian**: safety gate, bankroll freshness, exposure caps, pause/resume calls
- **Agent Council**: combined recommendation, green/yellow/red summary, final operator-facing packet

## Who speaks when
- **Forecast** speaks when forecast interpretation changed or uncertainty matters
- **Mispricing** speaks when ranked opportunities materially changed
- **Execution** speaks when an order-ready plan exists or execution state changed
- **Position Manager** speaks when state truth or exits need attention
- **Risk Guardian** speaks when safety state changes or a veto is necessary
- **Council** speaks when a combined recommendation is ready
- **General Ops** speaks only for incidents, operator commands, or high-value summaries

## Escalate to General Ops when
- fail-closed flips to FAIL
- scan freshness goes stale
- canonical validator fails
- reconciliation turns unresolved
- Bankr positions degrade or timeout
- live/dry-run governance mode changes
- Risk Guardian says NO-GO or PAUSE
