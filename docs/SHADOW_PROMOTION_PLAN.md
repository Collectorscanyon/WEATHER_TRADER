# Shadow Mode Promotion Plan (Phase 0 → Phase 1)

## Goal
Improve prediction quality and system reliability **without introducing regressions**.

## Current Operating Mode
- `CANONICAL_EXECUTOR=dashboard` and `ENFORCE_CANONICAL_PATH=true` (dashboard/server.js remains canonical execution path; quick-edge scanner remains primary)
- Agent pipeline runs in shadow for validation and comparison

## Required Commands
```bash
# 1) Regression safety check (must pass before deploy)
bash scripts/verify-stability.sh

# 2) Frequent light shadow compare (reduced memory pressure)
node scripts/shadow-compare.js --light

# 3) Infrequent deep shadow compare (full fanout sample)
node scripts/shadow-compare.js --full

# 4) KPI summary / watchdog snapshot
node scripts/shadow-kpi-summary.js --hours=24
```

## Suggested Schedule
- `shadow-compare --light`: every 30 minutes
- `shadow-compare --full`: every 6 hours
- `verify:stability`: every 6 hours and before any deploy
- `shadow-kpi-summary --alert-if-missing`: every 15 minutes

## Pass/Fail Gates (Promotion Criteria)
Maintain canonical dashboard execution (`CANONICAL_EXECUTOR=dashboard`) and only continue promotion tuning if all pass for 72h:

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
- keep/restore `CANONICAL_EXECUTOR=dashboard` and `ENFORCE_CANONICAL_PATH=true`
- continue dashboard/server.js canonical execution with quick-edge primary scanner
- fix issue, re-run shadow validation window

## Monitoring Data Files
- `state/shadow-compare.jsonl` (includes success + failure rows)
- `state/shadow-kpi-summary.json`
- `state/shadow-alerts.jsonl`
- `state/last-scan.json`
- `state/reconciliation.json`
- `state/positions.json`
- `state/trade-history.json`

## Deployment Checklist
1. `bash scripts/verify-stability.sh` passes
2. Recent light + full shadow samples are healthy (`state/shadow-compare.jsonl`)
3. KPI watchdog status is `ok` (`state/shadow-kpi-summary.json`)
4. Dashboard `/api/health` + `/api/governance` are healthy and report canonical dashboard execution lock
5. Auto-trading controls confirmed active ($2 size, cooldown, max entry price)
