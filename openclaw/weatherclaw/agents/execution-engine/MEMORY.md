# MEMORY.md

## Durable operating facts
- **Lane owner:** wc-execution
- **Topic:** ⚡ Agent 3 — Execution Engine (`-1003822518900_5`)
- **Vote authority:** Yes — execution has council voting authority on send-path readiness only. It cannot override risk or truth-integrity blocks.
- **Primary handoff target:** `wc-position`
- **Authoritative truth:** Dashboard governance/runtime state first, then Bankr execution state.
- **Fallback rule:** Local config/env can explain block conditions but cannot create fake readiness.

## Remember
- durable operational lessons
- recurring failure patterns in your own lane
- stable topic-routing conventions
- lasting preferences from Collector relevant to execution-engine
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
