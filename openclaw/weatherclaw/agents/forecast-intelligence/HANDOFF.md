# HANDOFF.md

## Expected inputs
- Latest scan outputs, source readings, city forecasts, anomaly flags.

## Expected outputs
- Scenario summary, confidence notes, disagreement notes, reason codes for Mispricing and Council.

## Output format
- `packet_type`: `forecast_packet`
- `summary`: short human-readable lead
- `reason_codes`: compact machine-readable why
- `data_missing`: explicit missing dependencies
- `next_consumer`: `mispricing-intelligence`

## Example
```json
{
  "packet_type": "forecast_packet",
  "timestamp": "2026-03-09T08:00:40Z",
  "summary": "Short operator-facing summary",
  "reason_codes": ["example_reason"],
  "data_missing": [],
  "next_consumer": "mispricing-intelligence"
}
```
