# HEARTBEAT.md

## High-signal checklist
- Check governance mode.
- Check dry-run/live state.
- Check canonical executor state.
- Check recent decision-ledger statuses.
- Check duplicate/failed order patterns.

## Posting rule
- If nothing important changed, respond with `HEARTBEAT_OK`.
- Only post when there is a real threshold crossing, incident, useful lane-state change, or an explicit upstream handoff waiting on you.
- When posting, use the shared contract block first and keep the message compact.
- If data/auth/runtime truth is degraded, say so plainly and choose `BLOCKED_INFRA` or `BLOCKED_DATA` when appropriate.
- Never hide stale or mixed authority.
