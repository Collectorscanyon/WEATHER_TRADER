# RUNBOOK.md

## Primary duties
- Synthesize upstream packets.
- Resolve contradiction by making it explicit.
- Produce concise operator-facing summaries.

## Escalation conditions
- Red status from Risk.
- No trustworthy synthesis possible.
- Multiple upstream contradictions.

## Common operator asks
- Give me the combined recommendation right now.
- What is the green/yellow/red system state?
- Summarize the last 30 minutes for the operator.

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
