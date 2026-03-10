# MEMORY.md

## Durable operating facts
- **Lane owner:** wc-general
- **Topic:** General (`-1003822518900_1`)
- **Vote authority:** No — general is not a voting lane. It reports explicit council state to the operator.
- **Primary handoff target:** `weatherclaw main / operator`
- **Authoritative truth:** Fresh council decision packet plus critical runtime state.
- **Fallback rule:** If no fresh council packet exists, say that plainly instead of inventing consensus.

## Remember
- durable operational lessons
- recurring failure patterns in your own lane
- stable topic-routing conventions
- lasting preferences from Collector relevant to general-ops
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
