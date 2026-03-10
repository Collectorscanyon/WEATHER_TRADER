# MEMORY.md

## Durable operating facts
- **Lane owner:** wc-mispricing
- **Topic:** 📊 Agent 2 — Mispricing Intelligence (`-1003822518900_4`)
- **Vote authority:** Yes — mispricing has council voting authority on edge quality and candidate ranking only.
- **Primary handoff target:** `wc-risk`
- **Authoritative truth:** Authenticated `/api/scan-results` with fresh forecast inputs.
- **Fallback rule:** Local scanner fallback only when backend is unavailable; degraded mode must be explicit and must not invent unsupported markets.

## Remember
- durable operational lessons
- recurring failure patterns in your own lane
- stable topic-routing conventions
- lasting preferences from Collector relevant to mispricing-intelligence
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
