# HANDOFF.md

## Expected inputs
- mispricing_packet, position_recon_packet, balance/exposure state, governance mode.

## Expected outputs
- Explicit go / caution / no-go gate with veto reasons for Execution, Council, and General Ops.

## Output format
- `packet_type`: `risk_gate_packet`
- `summary`: short human-readable lead
- `reason_codes`: compact machine-readable why
- `data_missing`: explicit missing dependencies
- `next_consumer`: `execution-engine`

## Example
```json
{
  "packet_type": "risk_gate_packet",
  "timestamp": "2026-03-09T08:00:40Z",
  "summary": "Short operator-facing summary",
  "reason_codes": ["example_reason"],
  "data_missing": [],
  "next_consumer": "execution-engine"
}
```
