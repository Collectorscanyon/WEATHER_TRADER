# HANDOFF.md

## Expected inputs
- upstream runtime truth
- relevant specialist packets
- current topic context

## Expected outputs
- one `forecast_packet` packet
- concise summary first, structured payload second

## Output format
- `packet_type`: `forecast_packet`
- `summary`
- `reason_codes`
- `data_missing`
- `ttl_minutes`
- downstream consumer(s)

## Downstream consumers
- `mispricing-intelligence`

## Freshness expectation
- TTL: **20 minutes**
- If packet is older than TTL, regenerate or downgrade confidence.

## Compact example
```json
{
  "packet_type": "forecast_packet",
  "timestamp": "2026-03-09T08:00:40Z",
  "summary": "Short operator-facing summary.",
  "reason_codes": ["example_reason"],
  "data_missing": [],
  "ttl_minutes": 20,
  "next_consumer": "mispricing-intelligence"
}
```
