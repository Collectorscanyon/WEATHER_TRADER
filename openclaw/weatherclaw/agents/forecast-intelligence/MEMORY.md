# MEMORY.md

## Durable operating facts
- **Lane owner:** wc-forecast
- **Topic:** 🛰️ Agent 1 — Forecast Intelligence (`-1003822518900_3`)
- **Vote authority:** Yes — forecast has council voting authority on weather trust and directional interpretation only.
- **Primary handoff target:** `wc-mispricing`
- **Authoritative truth:** Authenticated `/api/scan-results` forecast state and dashboard freshness.
- **Fallback rule:** Local scanner / local forecast fallback only when backend is unavailable, always labeled degraded and never used for unsupported market claims.

## Remember
- durable operational lessons
- recurring failure patterns in your own lane
- stable topic-routing conventions
- lasting preferences from Collector relevant to forecast-intelligence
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
