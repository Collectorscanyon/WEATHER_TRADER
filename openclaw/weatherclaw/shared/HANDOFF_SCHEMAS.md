# Handoff Schemas

## Canonical packet names
- `forecast_packet`
- `mispricing_packet`
- `execution_readiness_packet`
- `position_recon_packet`
- `risk_gate_packet`
- `council_decision_packet`

## Shared packet rules
- include `timestamp`
- include `topic`
- include `confidence` only when justified
- include `reason_codes`
- say `data_missing` explicitly instead of hand-waving
- keep human-readable summary first, structured payload second

## Minimal packet envelope
```json
{
  "packet_type": "forecast_packet",
  "timestamp": "2026-03-09T08:00:40Z",
  "summary": "Short operator-facing summary",
  "reason_codes": ["fresh_scan", "source_disagreement_low"],
  "data_missing": [],
  "next_consumer": "mispricing-intelligence"
}
```

## Handoff order
1. Forecast Intelligence
2. Mispricing Intelligence
3. Risk Guardian
4. Execution Engine
5. Position Manager (parallel when relevant)
6. Agent Council
7. General Ops only if escalation or operator-facing summary is warranted
