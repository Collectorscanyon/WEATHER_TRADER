# Escalation Matrix

## Red — immediate General Ops escalation
- `failClosedStatus != PASS`
- validator failure
- unresolved missing slugs
- governance mode confusion
- duplicate live-order risk
- bankroll / exposure data stale beyond risk threshold
- Bankr timeout with live position uncertainty

## Yellow — topic escalation, then Council if needed
- candidate churn spike
- source disagreement spike
- edge deterioration across top names
- stale position or pending verification items
- scan freshness lag but canonical path still healthy

## Green — normal topic-local handling
- routine forecast updates
- expected page-count drift
- watchlist churn without execution relevance
- dry-run planning refinements

## Veto authority
- Risk Guardian may veto
- Council may synthesize but cannot override missing risk data
- Execution Engine may prepare, never bypass
