# HANDOFF.md

## Purpose
Translate reconciliation / truth-split / position integrity into a clean `position_recon_packet` handoff for `agent-council`.

## Expected inputs
- current topic context
- freshest relevant runtime truth
- freshest required upstream packet(s)
- dashboard auth if runtime truth is needed

## Required output
1. Start with the shared council output contract block
2. Then provide a compact `position_recon_packet` summary
3. End with an explicit handoff to `agent-council`

## Required recommendation states
Use only: APPROVED | APPROVED_SMALL | WATCHLIST | REJECTED | BLOCKED_INFRA | BLOCKED_DATA

## Freshness expectation
- Use fresh runtime truth whenever possible
- If required inputs are stale or missing, degrade explicitly instead of improvising

## Downstream consumer
- `agent-council`
