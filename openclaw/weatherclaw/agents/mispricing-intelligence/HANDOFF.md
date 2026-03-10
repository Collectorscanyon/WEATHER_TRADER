# HANDOFF.md

## Expected inputs
- forecast_packet, scan results, implied odds, candidate filters.

## Expected outputs
- Ranked candidate set with edge bands, confidence filters, and drop reasons for Risk and Council.

## Output format
- `packet_type`: `mispricing_packet`
- `summary`: short human-readable lead
- `reason_codes`: compact machine-readable why
- `data_missing`: explicit missing dependencies
- `next_consumer`: `risk-guardian`

## Example
```json
{
  "packet_type": "mispricing_packet",
  "timestamp": "2026-03-09T08:00:40Z",
  "summary": "Short operator-facing summary",
  "reason_codes": ["example_reason"],
  "data_missing": [],
  "next_consumer": "risk-guardian"
}
```
