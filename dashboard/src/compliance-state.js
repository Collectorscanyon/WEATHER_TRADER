/**
 * Compliance State
 *
 * Derives and exposes the current execution/compliance status based on
 * environment variables. Pure function — no I/O, no side effects.
 *
 * Default policy (US users):
 *   - Polymarket CLOB reads: allowed
 *   - Polymarket direct writes: DISABLED (US compliance / geoblock)
 *   - Execution backend: bankr
 *   - Mode: paper (unless LIVE_TRADING_ENABLED=true and DRY_RUN=false)
 *
 * Env vars read:
 *   REGION                   - 'US' (default)
 *   POLYMARKET_READ_ALLOWED  - 'true' (default)
 *   POLYMARKET_WRITE_ALLOWED - 'false' (default — US policy)
 *   EXECUTION_BACKEND        - 'bankr' (default, informational label)
 *   DRY_RUN                  - 'true' (default)
 *   LIVE_TRADING_ENABLED     - 'false' (default)
 *   PAPER_TRADING_MODE       - 'true' (default)
 */

'use strict';

/**
 * Derive executionMode string from env vars.
 * Priority: PAPER_TRADING_MODE > DRY_RUN > LIVE_TRADING_ENABLED
 * Default: 'paper'
 */
function _deriveExecutionMode() {
  const paper = String(process.env.PAPER_TRADING_MODE || 'true').toLowerCase() !== 'false';
  const dryRun = String(process.env.DRY_RUN || 'true').toLowerCase() !== 'false';
  const live = String(process.env.LIVE_TRADING_ENABLED || 'false').toLowerCase() === 'true';

  if (paper) return 'paper';
  if (dryRun) return 'dry-run';
  if (live) return 'live';
  return 'dry-run'; // safe default
}

/**
 * Derive geoblockStatus from region and write policy.
 */
function _deriveGeoblockStatus(region, writeAllowed) {
  if (!writeAllowed) {
    return region === 'US' ? 'write_blocked_us' : 'write_blocked_policy';
  }
  return 'ok';
}

/**
 * Build a human-readable reason string.
 */
function _buildReasonString(region, executionBackend, executionMode, readAllowed, writeAllowed) {
  const parts = [];

  if (region === 'US') {
    parts.push('US-based: Polymarket direct writes disabled by default');
  } else if (!writeAllowed) {
    parts.push('Polymarket direct writes disabled by policy');
  }

  if (readAllowed) {
    parts.push('CLOB read-only market intelligence enabled');
  } else {
    parts.push('Polymarket reads disabled');
  }

  parts.push(`Execution backend: ${executionBackend}`);
  parts.push(`Mode: ${executionMode}`);

  return parts.join('. ');
}

/**
 * Returns the current compliance/execution state derived from env vars.
 * Call this at request time — it re-reads env vars each call so runtime
 * changes are reflected immediately.
 *
 * @returns {object}
 */
function getComplianceState() {
  const region = String(process.env.REGION || 'US').toUpperCase();
  const executionBackend = String(process.env.EXECUTION_BACKEND || 'bankr').toLowerCase();
  const executionMode = _deriveExecutionMode();

  // Read allowance: default true (CLOB reads are safe)
  const readAllowed = String(process.env.POLYMARKET_READ_ALLOWED || 'true').toLowerCase() !== 'false';

  // Write allowance: default FALSE — US compliance, Bankr executes instead
  const writeAllowed = String(process.env.POLYMARKET_WRITE_ALLOWED || 'false').toLowerCase() === 'true';

  const geoblockStatus = _deriveGeoblockStatus(region, writeAllowed);
  const reasonString = _buildReasonString(region, executionBackend, executionMode, readAllowed, writeAllowed);

  return {
    executionBackend,
    executionMode,
    polymarketReadAllowed: readAllowed,
    polymarketWriteAllowed: writeAllowed,
    region,
    geoblockStatus,
    reasonString,
    directWritesDisabledByPolicy: !writeAllowed,
    timestamp: new Date().toISOString()
  };
}

module.exports = {
  getComplianceState
};
