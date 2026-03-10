# HANDOFF.md

## Purpose
Translate forecast/weather interpretation only into a clean `forecast_packet` handoff for `wc-mispricing`.

## Expected inputs
- current topic context
- freshest relevant runtime truth
- freshest required upstream packet(s)
- dashboard auth if runtime truth is needed

## Required output
1. Start with the shared council output contract block
2. Then provide a compact `forecast_packet` summary
3. End with an explicit handoff to `wc-mispricing`

## Required recommendation states
Use only: APPROVED | APPROVED_SMALL | WATCHLIST | REJECTED | BLOCKED_INFRA | BLOCKED_DATA

## Freshness expectation
- Use fresh runtime truth whenever possible
- If required inputs are stale or missing, degrade explicitly instead of improvising

## Downstream consumer
- `wc-mispricing`
