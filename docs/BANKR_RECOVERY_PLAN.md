# Bankr Execution Reliability Recovery Plan (WeatherClaw)

Date: 2026-03-10  
Scope: Bankr execution path audit with `dashboard/server.js` as canonical authority.

## Executive diagnosis

The canonical path in `dashboard/server.js` already has the right control points (single-flight sync, status model, stale-cache fail-closed behavior), but reliability is being degraded by **ambiguous state semantics**, **parsing fragility**, and **duplicate non-canonical Bankr stacks** that can diverge operational behavior.

Highest-likelihood issue cluster:
1. Position loads intermittently fail because direct API response shapes are only partially normalized and prompt fallback requires strict parseability.
2. Trade submit appears flaky because `executeViaBankr` treats neutral completion text as success (unverified), then downstream verification path is indirect and can surface as ambiguous outcomes.
3. Timeout/failed/stale-cache/unknown boundaries are not strictly disambiguated in telemetry and decision surfaces.

## Exact path map

### Read path (load positions)
- Dashboard WS/UI trigger: `cmd.type === 'load_bankr_positions'` → `emitBankrPositions(...)`.  
- `emitBankrPositions(...)` calls `syncBankrOpenPositions(...)` with timeout guard and stale cache fallback.  
- `syncBankrOpenPositions(...)` path:
  1. Cache hit (`bankrOpenCache`) if fresh and not forced.
  2. Direct API attempt (`getBankrDirectPositions`) against `/agent/positions`, `/agent/portfolio`, `/agent/open-positions`.
  3. Prompt fallback via `runBankrPrompt(...)` + `extractMarketIds(...)`.
  4. Persist into `bankrOpenCache` and `bankrPositionsState`.

### Write path (place trades)
- Canonical submit path: `executeViaBankr(edge, amount, ...)`.
- Flow:
  1. Canonical execution guard + dry-run guard.
  2. API key + prompt budget checks.
  3. `POST /agent/prompt` for trade instruction.
  4. Poll `GET /agent/job/{jobId}` (max 30, 10s interval).
  5. Parse completion text via `parseBankrExecutionResult(...)` to map success/failure/unverified.
  6. Decision ledger checkpoints + event log updates.

### Verification / polling
- Trade polling in `executeViaBankr(...)`.
- Generic polling for non-trade prompts in `runBankrPrompt(...)`.
- Post-close verification in `verifyPositionClosedWithBankr(...)` by forced refresh of Bankr open positions and absence check for target market.
- Startup pending-job verification in `reconcilePendingJobsOnStartup(...)`.

## Failure-mode map

### Existing stale-cache / timeout / fallback logic
- Position load has master timeout in `emitBankrPositions(...)` (`TIMEOUT_MS=260000`).
- On timeout + cached ids present: status becomes `stale_cache`, response succeeds with degraded reliability.
- On timeout + no cache: status `timeout`, terminal failure surfaced.
- Prompt fallback failure in sync path maps to `timeout` or `failed`; if cache exists it is converted to stale-cache success.

### Dangerous ambiguity points
1. **"completed" but unverified execution**: neutral completion text becomes success with `unverified=true`; this can blur true execution certainty.
2. **stale-cache returned as success**: call site sees `success:true` but reliability degraded; callers may treat as authoritative.
3. **timeout vs failed vs terminal_error separation**: `runBankrPrompt` can emit `terminal_error` (budget/key) while some callers flatten to generic failure semantics.
4. **empty positions ambiguity**: `completed_empty` is correct but may be conflated with failed parses in UX if warnings are not surfaced consistently.

## Duplicate/divergent Bankr implementations

1. `dashboard/server.js` (canonical, includes direct API + prompt fallback + state/cache semantics).
2. `src/bankr-executor.js` (legacy async-job implementation, no shared state/cache/status model, different timeout/poll defaults).
3. `src/agents/execution-agent.js` imports `placeBankrOrder` from legacy executor and can still run if canonical guard is bypassed.

This divergence increases operational drift risk.

## Top 5 low-blast-radius fixes

1. **Validation move:** tighten outcome classification for trade completion.
   - In `executeViaBankr`, require either explicit success marker OR post-submit open-position delta verification before returning success when parser is neutral.
   - Keep fail-closed: neutral completion without verification should become `unknown`/`unverified_failed` rather than success.

2. **Validation move:** harden `extractMarketIds` parser with strict JSON-first contract + explicit "parse_failed" status.
   - Preserve stale-cache fallback, but differentiate `parse_failed` from transport failure in state and command_result.

3. **Validation move:** enforce reliability gating at consumers.
   - Any path consuming `syncBankrOpenPositions` should branch on `reliable===true` for authoritative decisions; degraded stale-cache should avoid state-closing actions unless explicitly allowed.

4. **Tuning move:** align polling budgets for position sync and verification.
   - Normalize polling constants in one local config block (no rewrite) to reduce accidental divergence between `emitBankrPositions`, `syncBankrOpenPositions`, and `runBankrPrompt` options.

5. **Expansion move (minimal):** deprecate legacy executor path by explicit warning + metric when called.
   - Keep file, but emit strong warning and checkpoint that non-canonical path was invoked; this surfaces hidden drift without breaking compatibility.

## Minimal validation pack

1. Unit tests for status semantics:
   - `completed_empty` vs `failed` vs `timeout` vs `stale_cache` payload outputs.
2. Unit tests for parser reliability:
   - strict JSON success, malformed JSON, noisy text with ids, explicit none.
3. Integration-style test (mock axios):
   - direct API 404 → prompt fallback success.
4. Integration-style test:
   - prompt timeout with stale cache available returns degraded success + status `stale_cache`.
5. Trade execution test:
   - completed-neutral response should require verification path; otherwise not considered fully successful.

## Recommended first patch

Patch 1 should be **status disambiguation + telemetry** in canonical path:
- Add explicit `statusDetail`/`failureClass` fields (e.g., `parse_failed`, `transport_timeout`, `budget_blocked`, `completed_unverified`) in:
  - `runBankrPrompt` return object
  - `syncBankrOpenPositions` state updates
  - `emitBankrPositions` command results
- No architecture change, no API surface break required (additive fields only).
- This unlocks reliable operator understanding immediately and reduces false interpretation of "success".
