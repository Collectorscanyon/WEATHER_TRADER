# HANDOFF.md

## Expected inputs
- mispricing_packet, risk gate, governance state, position context.

## Expected outputs
- Ready/blocked execution plan with route, duplicate checks, and governance constraints for Council and General Ops.

## Output format
- `packet_type`: `execution_readiness_packet`
- `summary`: short human-readable lead
- `reason_codes`: compact machine-readable why
- `data_missing`: explicit missing dependencies
- `next_consumer`: `agent-council`

## Example
```json
{
  "packet_type": "execution_readiness_packet",
  "timestamp": "2026-03-09T08:00:40Z",
  "summary": "Short operator-facing summary",
  "reason_codes": ["example_reason"],
  "data_missing": [],
  "next_consumer": "agent-council"
}
```
