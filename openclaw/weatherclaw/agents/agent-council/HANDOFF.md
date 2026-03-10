# HANDOFF.md

## Expected inputs
- All upstream packets.

## Expected outputs
- Combined recommendation for General Ops and Collector.

## Output format
- `packet_type`: `council_decision_packet`
- `summary`: short human-readable lead
- `reason_codes`: compact machine-readable why
- `data_missing`: explicit missing dependencies
- `next_consumer`: `general-ops`

## Example
```json
{
  "packet_type": "council_decision_packet",
  "timestamp": "2026-03-09T08:00:40Z",
  "summary": "Short operator-facing summary",
  "reason_codes": ["example_reason"],
  "data_missing": [],
  "next_consumer": "general-ops"
}
```
