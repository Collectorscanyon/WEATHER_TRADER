# HANDOFF.md

## Expected inputs
- upstream runtime truth
- relevant specialist packets
- current topic context

## Expected outputs
- one `position_recon_packet` packet
- concise summary first, structured payload second

## Output format
- `packet_type`: `position_recon_packet`
- `summary`
- `reason_codes`
- `data_missing`
- `ttl_minutes`
- downstream consumer(s)

## Downstream consumers
- `risk-guardian`

## Freshness expectation
- TTL: **15 minutes**
- If packet is older than TTL, regenerate or downgrade confidence.

## Compact example
```json
{
  "packet_type": "position_recon_packet",
  "timestamp": "2026-03-09T08:00:40Z",
  "summary": "Short operator-facing summary.",
  "reason_codes": ["example_reason"],
  "data_missing": [],
  "ttl_minutes": 15,
  "next_consumer": "risk-guardian"
}
```
