# MEMORY.md

## Durable operating facts
- **Lane owner:** wc-position
- **Topic:** 🧾 Agent 4 — Position Manager (`-1003822518900_6`)
- **Vote authority:** Yes — position has council voting authority on truth integrity. It may force `BLOCKED_DATA` when Bankr and local truth disagree materially.
- **Primary handoff target:** `agent-council`
- **Authoritative truth:** Bankr positions when healthy; local decision ledger / reconciliation history when Bankr is degraded.
- **Fallback rule:** Local files and decision ledger are fallback truth only when Bankr sync is degraded, and every mismatch must be flagged as a truth split.

## Remember
- durable operational lessons
- recurring failure patterns in your own lane
- stable topic-routing conventions
- lasting preferences from Collector relevant to position-manager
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
