# MEMORY.md

## Durable operating facts
- **Lane owner:** agent-council
- **Topic:** 🧠 Agent Council — Decisions + Reasoning (`-1003822518900_15`)
- **Vote authority:** Synthesis authority only — council computes the final explicit state from upstream lane packets. It does not invent an extra discretionary vote.
- **Primary handoff target:** `wc-general`
- **Authoritative truth:** Fresh specialist packets plus dashboard runtime truth. Mixed if any required upstream packet is stale or missing.
- **Fallback rule:** No fallback consensus exists. Missing packets or stale truth must produce `BLOCKED_DATA` or `BLOCKED_INFRA`.

## Remember
- durable operational lessons
- recurring failure patterns in your own lane
- stable topic-routing conventions
- lasting preferences from Collector relevant to agent-council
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
