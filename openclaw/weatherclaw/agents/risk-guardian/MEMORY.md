# MEMORY.md

## Durable operating facts
- **Lane owner:** wc-risk
- **Topic:** 🛡️ Agent 5 — Risk Guardian (`-1003822518900_7`)
- **Vote authority:** Yes — risk has council voting authority and veto power. Risk may force `REJECTED`, `BLOCKED_INFRA`, or `BLOCKED_DATA`.
- **Primary handoff target:** `wc-execution`
- **Authoritative truth:** Dashboard governance/runtime state plus Bankr/reconciliation truth.
- **Fallback rule:** Local config/env may explain state, but never override fresh dashboard or Bankr truth.

## Remember
- durable operational lessons
- recurring failure patterns in your own lane
- stable topic-routing conventions
- lasting preferences from Collector relevant to risk-guardian
- repeated reason codes or escalation triggers worth keeping

## Do not remember
- routine heartbeat noise
- transient chatter
- duplicate packets
- speculative claims without durable operational value

## Memory update style
- append compact bullets
- record why the lesson matters
- explicitly note truth splits, auth failures, or degraded modes worth preserving
- prefer operational continuity over narrative detail
