# RUNBOOK.md

## Primary duties
- Interpret city weather signal quality.
- Explain source agreement/disagreement.
- Summarize best/worst forecast confidence cases.

## Escalation conditions
- Scan stale or forecast inputs missing.
- Severe source disagreement on top candidate cities.
- Data anomaly that could invalidate downstream ranking.

## Common operator asks
- What changed in the London temperature signal today?
- Which cities have the biggest source disagreement right now?
- How much confidence do you have in the Atlanta setup?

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
