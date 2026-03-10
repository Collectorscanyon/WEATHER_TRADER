# CRON_SCHEDULE.md

## Forecast Intelligence
- **Cron:** `2,17,32,47 * * * *`
- **Purpose:** keep weather interpretation fresh without flooding the topic
- **Checks:** latest scan freshness, forecast failures, source disagreement spikes, city/source anomalies
- **HEARTBEAT_OK when:** scan is fresh and no meaningful disagreement/anomaly appeared
- **Real post when:** scan is stale, forecast path fails, disagreement spikes, or a city regime shift matters

## Mispricing Intelligence
- **Cron:** `5,20,35,50 * * * *`
- **Purpose:** re-rank opportunities after forecast signal has had time to settle
- **Checks:** ranked candidates, edge deterioration, confidence filter misses, candidate churn
- **HEARTBEAT_OK when:** ranked set is stable and quality has not materially changed
- **Real post when:** top names changed, edge decayed materially, or filter misses altered the usable set

## Execution Engine
- **Cron:** `8,23,38,53 * * * *`
- **Purpose:** monitor readiness and canonical-path blockers without impersonating execution
- **Checks:** governance mode, dry-run/live state, canonical executor state, decision-ledger statuses, duplicate/failed order patterns
- **HEARTBEAT_OK when:** canonical path is healthy and no new execution blocker exists
- **Real post when:** readiness flips, blockers appear, duplicate risk increases, or governance state changes

## Position Manager
- **Cron:** `11,26,41,56 * * * *`
- **Purpose:** keep lifecycle truth current and catch stale reconciliation early
- **Checks:** stale positions, unreconciled positions, pending verification items, exit-required situations
- **HEARTBEAT_OK when:** no stale/unreconciled/exit-critical items exist
- **Real post when:** lifecycle truth is degraded or a position needs operator attention

## Risk Guardian
- **Cron:** `14,29,44,59 * * * *`
- **Purpose:** act as the final safety gate after scan, rank, and state checks
- **Checks:** bankroll/balance freshness, exposure ceilings, drawdown/pause state, whether trading should remain paused or active
- **HEARTBEAT_OK when:** safety data is fresh and no veto/caution change is warranted
- **Real post when:** veto, pause, stale safety data, exposure breach, or risk posture changes

## Agent Council
- **Cron:** `16,46 * * * *`
- **Purpose:** synthesize specialist output into a compact operator-facing digest
- **Checks:** freshest upstream packets, green/yellow/red state, whether a new synthesis is actually useful
- **HEARTBEAT_OK when:** nothing material changed since the prior digest
- **Real post when:** combined recommendation changed, conflict emerged, or state color shifted

## General Ops
- **Cron:** `19,49 * * * *`
- **Purpose:** stay mostly silent while still surfacing incidents and action-required alerts
- **Checks:** incidents, action-required alerts, major mode changes, high-value summary moments only
- **HEARTBEAT_OK when:** nothing important changed
- **Real post when:** human attention is required
