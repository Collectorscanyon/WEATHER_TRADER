# RUNBOOK.md

## Primary duties
- Bridge key alerts to the human.
- Route commands to the right topic.
- Keep group noise low.

## Escalation conditions
- Incident
- Operator action required
- Mode change
- Risk veto requiring attention

## Common operator asks
- Summarize what matters right now.
- What changed that I actually need to care about?
- Is anything blocked or on fire?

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
