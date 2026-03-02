# Shadow Mode Promotion Plan (Phase 0 → Phase 1)

## Goal
Improve prediction quality and system reliability **without introducing regressions**.

## Current Operating Mode
- `AUTO_USE_AGENT_SIGNALS=false` (quick-edge remains primary execution source)
- Agent pipeline runs in shadow for validation and comparison

## Required Commands
```bash
# 1) Regression safety check (must pass before deploy)
npm run verify:stability

# 2) Compare quick-edge vs agents on same rule-set
npm run shadow:compare
```

## Suggested Schedule
- `shadow:compare`: every 30 minutes
- `verify:stability`: every 6 hours and before any deploy

## Pass/Fail Gates (Promotion Criteria)
Promote `AUTO_USE_AGENT_SIGNALS=true` only if all pass for 72h:

1. **Reliability**
   - positions load endpoint healthy
   - no increase in close/unverified/stuck positions
   - reconciliation mismatch trend stable/decreasing

2. **Signal Quality**
   - agent signals overlap or improve vs legacy where trades occur
   - no deterioration in spread/slippage/liquidity quality
   - confidence calibration not worse than baseline

3. **Risk Behavior**
   - duplicate cooldown guard and price guard still effective
   - no unexpected increase in failed executions

## Rollback Rule
If reliability worsens at any point:
- keep/restore `AUTO_USE_AGENT_SIGNALS=false`
- continue quick-edge primary
- fix issue, re-run shadow validation window

## Monitoring Data Files
- `state/shadow-compare.jsonl`
- `state/last-scan.json`
- `state/reconciliation.json`
- `state/positions.json`
- `state/trade-history.json`

## Deployment Checklist
1. `npm run verify:stability` passes
2. Recent `shadow:compare` samples are healthy
3. Dashboard `/api/health` + `/api/agent-health` are healthy
4. Auto-trading controls confirmed active ($2 size, cooldown, max entry price)
