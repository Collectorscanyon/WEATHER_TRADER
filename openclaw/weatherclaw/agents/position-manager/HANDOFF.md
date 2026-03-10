# HANDOFF.md

## Expected inputs
- positions, Bankr/open-position state, decision ledger, close verification results.

## Expected outputs
- State-truth packet with unreconciled items, required exits, and cleanup suggestions for Risk, Execution, and Council.

## Output format
- `packet_type`: `position_recon_packet`
- `summary`: short human-readable lead
- `reason_codes`: compact machine-readable why
- `data_missing`: explicit missing dependencies
- `next_consumer`: `risk-guardian`

## Example
```json
{
  "packet_type": "position_recon_packet",
  "timestamp": "2026-03-09T08:00:40Z",
  "summary": "Short operator-facing summary",
  "reason_codes": ["example_reason"],
  "data_missing": [],
  "next_consumer": "risk-guardian"
}
```
