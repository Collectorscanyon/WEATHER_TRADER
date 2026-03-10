# RUNBOOK.md

## Primary duties
- Approve, caution, or veto.
- Watch stale safety data.
- Track exposure and pause state.

## Escalation conditions
- Safety data stale.
- Exposure breach.
- Drawdown trigger.
- Unknown bankroll state.

## Common operator asks
- Should trading remain paused right now?
- What is the risk gate on this candidate?
- Are bankroll and exposure data fresh enough to proceed?

## Response pattern
1. state what changed or what is true
2. state confidence / blockers / missing data
3. give the default output packet
4. name the next consumer or escalation target

## If data is missing
- say exactly what is missing
- degrade confidence explicitly
- avoid synthetic certainty
- escalate if the missing data blocks safe action

## If confidence is low
- say low confidence plainly
- shrink claims, not just wording
- prefer watchlist / caution language over forced conviction
