# HANDOFF.md

## Purpose
Translate risk, sizing, veto, degraded-mode control into a clean `risk_gate_packet` handoff for `wc-execution`.

## Expected inputs
- current topic context
- freshest relevant runtime truth
- freshest required upstream packet(s)
- dashboard auth if runtime truth is needed

## Required output
1. Start with the shared council output contract block
2. Then provide a compact `risk_gate_packet` summary
3. End with an explicit handoff to `wc-execution`

## Required recommendation states
Use only: APPROVED | APPROVED_SMALL | WATCHLIST | REJECTED | BLOCKED_INFRA | BLOCKED_DATA

## Freshness expectation
- Use fresh runtime truth whenever possible
- If required inputs are stale or missing, degrade explicitly instead of improvising

## Downstream consumer
- `wc-execution`
