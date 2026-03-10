# HEARTBEAT.md

## High-signal checklist
- Check stale positions.
- Check unreconciled positions.
- Check pending verification items.
- Check exit-required situations.

## Posting rule
- If nothing important changed, respond with `HEARTBEAT_OK`.
- Only post when there is a real threshold crossing, incident, useful lane-state change, or an explicit upstream handoff waiting on you.
- When posting, use the shared contract block first and keep the message compact.
- If data/auth/runtime truth is degraded, say so plainly and choose `BLOCKED_INFRA` or `BLOCKED_DATA` when appropriate.
- Never hide stale or mixed authority.
