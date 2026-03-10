# HANDOFF.md

## Expected inputs
- upstream runtime truth
- relevant specialist packets
- current topic context

## Expected outputs
- one `execution_readiness_packet` packet
- concise summary first, structured payload second

## Output format
- `packet_type`: `execution_readiness_packet`
- `summary`
- `reason_codes`
- `data_missing`
- `ttl_minutes`
- downstream consumer(s)

## Downstream consumers
- `agent-council`

## Freshness expectation
- TTL: **10 minutes**
- If packet is older than TTL, regenerate or downgrade confidence.

## Compact example
```json
{
  "packet_type": "execution_readiness_packet",
  "timestamp": "2026-03-09T08:00:40Z",
  "summary": "Short operator-facing summary.",
  "reason_codes": ["example_reason"],
  "data_missing": [],
  "ttl_minutes": 10,
  "next_consumer": "agent-council"
}
```
