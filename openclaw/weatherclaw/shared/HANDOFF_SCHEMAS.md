# HANDOFF_SCHEMAS.md

All packet types must include:
- `packet_type`
- `timestamp`
- `summary`
- `reason_codes`
- `data_missing`
- `ttl_minutes`

## forecast_packet
```json
{
  "packet_type": "forecast_packet",
  "timestamp": "2026-03-09T08:00:40Z",
  "summary": "London/Paris remain clean; Seoul disagreement and bias risk elevated.",
  "city_views": [
    {"city": "London", "signal": "stable", "confidence": "high"},
    {"city": "Seoul", "signal": "messy", "confidence": "low"}
  ],
  "source_disagreement": ["Seoul"],
  "reason_codes": ["source_agreement_high", "seoul_disagreement"],
  "data_missing": [],
  "ttl_minutes": 20
}
```

## mispricing_packet
```json
{
  "packet_type": "mispricing_packet",
  "timestamp": "2026-03-09T08:05:00Z",
  "summary": "London and Toronto remain top edge-quality names after confidence filters.",
  "ranked_candidates": [
    {"slug": "highest-temperature-in-london-on-march-9-2026-16c", "edge_band": "high"}
  ],
  "drop_reasons": [
    {"slug": "highest-temperature-in-seoul-on-march-9-2026-5c", "reason": "low forecast confidence"}
  ],
  "reason_codes": ["edge_ranked", "confidence_filter_applied"],
  "data_missing": [],
  "ttl_minutes": 15
}
```

## execution_readiness_packet
```json
{
  "packet_type": "execution_readiness_packet",
  "timestamp": "2026-03-09T08:08:00Z",
  "summary": "Candidate is order-ready in dry-run, but live action remains governed by dashboard/server.js.",
  "candidate_slug": "highest-temperature-in-london-on-march-9-2026-16c",
  "readiness": "ready",
  "canonical_executor": "dashboard/server.js",
  "duplicate_risk": "low",
  "blockers": [],
  "reason_codes": ["canonical_path_available", "no_duplicate_detected"],
  "data_missing": [],
  "ttl_minutes": 10
}
```

## position_recon_packet
```json
{
  "packet_type": "position_recon_packet",
  "timestamp": "2026-03-09T08:11:00Z",
  "summary": "Two positions need verification review; no unreconciled exposure drift detected.",
  "stale_positions": [],
  "unreconciled_items": [],
  "pending_verification": ["job_123", "job_124"],
  "reason_codes": ["verification_backlog"],
  "data_missing": [],
  "ttl_minutes": 15
}
```

## risk_gate_packet
```json
{
  "packet_type": "risk_gate_packet",
  "timestamp": "2026-03-09T08:14:00Z",
  "summary": "Caution only: bankroll freshness is acceptable, but Bankr reliability remains degraded.",
  "gate_status": "caution",
  "veto": false,
  "pause_state": "unchanged",
  "reason_codes": ["bankr_degraded", "exposure_within_limits"],
  "data_missing": [],
  "ttl_minutes": 10
}
```

## council_decision_packet
```json
{
  "packet_type": "council_decision_packet",
  "timestamp": "2026-03-09T08:16:00Z",
  "summary": "Green on scan quality, yellow on operations due to Bankr degradation; no change to governed execution authority.",
  "system_state": "yellow",
  "final_recommendation": "caution",
  "reason_codes": ["gamma_scan_healthy", "bankr_degraded"],
  "data_missing": [],
  "ttl_minutes": 15
}
```
