import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKSPACE_ROOT = path.resolve(__dirname, '../../..');
const DASHBOARD_DIR = path.join(WORKSPACE_ROOT, 'dashboard');

export const DEFAULT_TIMEOUT_MS = 8_000;
export const DEFAULT_SCAN_STALE_MS = 15 * 60 * 1000;
export const DEFAULT_HEALTH_STALE_MS = 15 * 60 * 1000;
export const DEFAULT_BANKR_STALE_MS = 20 * 60 * 1000;
export const DEFAULT_RECON_STALE_MS = 30 * 60 * 1000;

export const RUNTIME_FAILURE_CLASSES = Object.freeze([
  'NONE',
  'AUTH_MISSING',
  'BACKEND_UNAVAILABLE',
  'TIMEOUT',
  'STALE_SCAN',
  'BANKR_DEGRADED',
  'NON_AUTHORITATIVE_LOCAL',
  'TRUTH_SPLIT',
  'MALFORMED_RESPONSE',
  'FAIL_CLOSED'
]);

export const RUNTIME_ENDPOINTS = Object.freeze({
  scanResults: '/api/scan-results',
  governance: '/api/governance',
  health: '/api/health',
  positions: '/api/positions',
  bankrPositions: '/api/bankr-positions',
  reconciliationHistory: '/api/reconciliation-history'
});

function readEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const output = {};
  for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) continue;
    const idx = trimmed.indexOf('=');
    const key = trimmed.slice(0, idx).trim();
    let value = trimmed.slice(idx + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    output[key] = value;
  }
  return output;
}

function mergeEnvLayers(...layers) {
  return Object.assign({}, ...layers.filter(Boolean));
}

function asPositiveInt(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : fallback;
}

function nowFrom(optionsNow) {
  if (typeof optionsNow === 'function') return Number(optionsNow());
  if (typeof optionsNow === 'number') return optionsNow;
  return Date.now();
}

function isoNow(ms) {
  return new Date(ms).toISOString();
}

function parseTime(value) {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function unique(items) {
  return [...new Set((items || []).filter(Boolean))];
}

function asJson(result) {
  return JSON.parse(JSON.stringify(result));
}

export function loadRuntimeEnv(overrides = {}) {
  const workspaceEnv = readEnvFile(path.join(WORKSPACE_ROOT, '.env'));
  const dashboardEnv = readEnvFile(path.join(DASHBOARD_DIR, '.env'));
  return mergeEnvLayers(workspaceEnv, dashboardEnv, process.env, overrides);
}

export function loadRuntimeConfig(overrides = {}) {
  const env = loadRuntimeEnv(overrides.env || {});
  const baseUrl = String(
    overrides.baseUrl
      || env.WEATHERCLAW_DASHBOARD_URL
      || env.DASHBOARD_URL
      || 'https://weatherclaw-backend.onrender.com'
  ).replace(/\/+$/, '');

  return {
    workspaceRoot: WORKSPACE_ROOT,
    dashboardDir: DASHBOARD_DIR,
    baseUrl,
    user: String(overrides.user || env.WEATHERCLAW_DASHBOARD_USER || env.DASHBOARD_USER || 'perry'),
    password: String(overrides.password || env.WEATHERCLAW_DASHBOARD_PASS || env.WEATHERCLAW_DASHBOARD_PASSWORD || env.DASHBOARD_PASSWORD || ''),
    timeoutMs: asPositiveInt(overrides.timeoutMs || env.WEATHERCLAW_RUNTIME_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
    scanStaleMs: asPositiveInt(overrides.scanStaleMs || env.WEATHERCLAW_SCAN_STALE_MS, DEFAULT_SCAN_STALE_MS),
    healthStaleMs: asPositiveInt(overrides.healthStaleMs || env.WEATHERCLAW_HEALTH_STALE_MS, DEFAULT_HEALTH_STALE_MS),
    bankrStaleMs: asPositiveInt(overrides.bankrStaleMs || env.WEATHERCLAW_BANKR_STALE_MS, DEFAULT_BANKR_STALE_MS),
    reconStaleMs: asPositiveInt(overrides.reconStaleMs || env.WEATHERCLAW_RECON_STALE_MS, DEFAULT_RECON_STALE_MS)
  };
}

export function buildBasicAuthHeader(config = loadRuntimeConfig()) {
  const raw = `${config.user}:${config.password}`;
  return `Basic ${Buffer.from(raw, 'utf8').toString('base64')}`;
}

function baseEnvelope({ endpoint, ok, httpStatus, fetchedAt, authoritative, authority, degraded, failureClass, degradedReasons, summary, raw }) {
  return {
    endpoint,
    ok,
    httpStatus,
    fetchedAt,
    authoritative,
    authority,
    degraded,
    failureClass,
    degradedReasons: unique(degradedReasons),
    summary,
    raw
  };
}

function failureEnvelope({ endpoint, httpStatus = null, fetchedAt, failureClass, degradedReasons = [], summary = {}, raw = null }) {
  return baseEnvelope({
    endpoint,
    ok: false,
    httpStatus,
    fetchedAt,
    authoritative: false,
    authority: 'non_authoritative',
    degraded: true,
    failureClass,
    degradedReasons,
    summary,
    raw
  });
}

function normalizeScanResults(raw, { endpoint, httpStatus, fetchedAt, now, config }) {
  const timestampMs = parseTime(raw?.timestamp);
  const ageMs = timestampMs == null ? null : Math.max(0, now - timestampMs);
  const failClosedStatus = raw?.failClosedStatus ?? null;
  const degradedReasons = [];
  let failureClass = 'NONE';
  let authoritative = true;

  if (timestampMs == null) {
    authoritative = false;
    failureClass = 'MALFORMED_RESPONSE';
    degradedReasons.push('missing_timestamp');
  } else if (ageMs > config.scanStaleMs) {
    authoritative = false;
    failureClass = 'STALE_SCAN';
    degradedReasons.push(`scan_stale:${ageMs}`);
  }

  if (failClosedStatus && String(failClosedStatus).toUpperCase() !== 'PASS') {
    authoritative = false;
    if (failureClass === 'NONE') failureClass = 'FAIL_CLOSED';
    degradedReasons.push(`fail_closed:${failClosedStatus}`);
  }

  if (raw?.validatorError) degradedReasons.push('validator_error');
  if (raw?.fallbackReason) degradedReasons.push(`fallback:${raw.fallbackReason}`);

  const summary = {
    timestamp: raw?.timestamp ?? null,
    ageMs,
    scanStartedAt: raw?.scanStartedAt ?? null,
    failClosedStatus,
    actionableCount: Number(raw?.actionableCount ?? raw?.summary?.actionableCount ?? 0),
    watchlistCount: Number(raw?.watchlistCount ?? raw?.summary?.watchlistCount ?? 0),
    edgeCount: Array.isArray(raw?.edges) ? raw.edges.length : Number(raw?.edgesFound ?? 0),
    fallbackReason: raw?.fallbackReason ?? null,
    validatorError: raw?.validatorError ?? null,
    authoritativeBasis: authoritative ? 'fresh_scan_results' : 'non_authoritative_scan_results'
  };

  return baseEnvelope({
    endpoint,
    ok: true,
    httpStatus,
    fetchedAt,
    authoritative,
    authority: authoritative ? 'authoritative' : 'non_authoritative',
    degraded: degradedReasons.length > 0 || !authoritative,
    failureClass,
    degradedReasons,
    summary,
    raw
  });
}

function normalizeGovernance(raw, { endpoint, httpStatus, fetchedAt }) {
  const malformed = !raw || typeof raw !== 'object'
    || !Object.prototype.hasOwnProperty.call(raw, 'canonicalExecutor')
    || !Object.prototype.hasOwnProperty.call(raw, 'liveTradingEnabled')
    || !Object.prototype.hasOwnProperty.call(raw, 'executionEnabled')
    || !Object.prototype.hasOwnProperty.call(raw, 'dryRunMode');

  if (malformed) {
    return failureEnvelope({
      endpoint,
      httpStatus,
      fetchedAt,
      failureClass: 'MALFORMED_RESPONSE',
      degradedReasons: ['invalid_governance_shape'],
      raw
    });
  }

  const canonicalRaw = String(raw.canonicalExecutor || '').trim();
  const canonicalExecutionAuthority = canonicalRaw === 'dashboard' ? 'dashboard/server.js' : canonicalRaw;
  const summary = {
    canonicalExecutor: canonicalRaw,
    canonicalExecutionAuthority,
    enforceCanonicalPath: Boolean(raw.enforceCanonicalPath),
    dryRunMode: Boolean(raw.dryRunMode),
    liveTradingEnabled: Boolean(raw.liveTradingEnabled),
    executionEnabled: Boolean(raw.executionEnabled),
    decisionCount: Number(raw.decisionCount || 0),
    recentDecisionCount: Array.isArray(raw.recentDecisions) ? raw.recentDecisions.length : 0,
    bankrBudget: raw.bankrBudget ?? null
  };

  return baseEnvelope({
    endpoint,
    ok: true,
    httpStatus,
    fetchedAt,
    authoritative: true,
    authority: 'authoritative',
    degraded: false,
    failureClass: 'NONE',
    degradedReasons: [],
    summary,
    raw
  });
}

function normalizeHealth(raw, { endpoint, httpStatus, fetchedAt, now, config }) {
  const malformed = !raw || typeof raw !== 'object' || raw.ok !== true;
  if (malformed) {
    return failureEnvelope({
      endpoint,
      httpStatus,
      fetchedAt,
      failureClass: 'MALFORMED_RESPONSE',
      degradedReasons: ['invalid_health_shape'],
      raw
    });
  }

  const lastScanMs = parseTime(raw.lastScanAt);
  const bankrFetchedMs = parseTime(raw.bankrFetchedAt);
  const summary = {
    ok: true,
    wsClients: Number(raw.wsClients || 0),
    scanInFlight: Boolean(raw.scanInFlight),
    bankrSyncInFlight: Boolean(raw.bankrSyncInFlight),
    lastScanAt: raw.lastScanAt ?? null,
    scanAgeMs: lastScanMs == null ? null : Math.max(0, now - lastScanMs),
    bankrFetchedAt: raw.bankrFetchedAt ?? null,
    bankrAgeMs: bankrFetchedMs == null ? null : Math.max(0, now - bankrFetchedMs),
    scanFreshEnough: lastScanMs == null ? false : Math.max(0, now - lastScanMs) <= config.healthStaleMs
  };

  return baseEnvelope({
    endpoint,
    ok: true,
    httpStatus,
    fetchedAt,
    authoritative: true,
    authority: 'authoritative',
    degraded: false,
    failureClass: 'NONE',
    degradedReasons: [],
    summary,
    raw
  });
}

function normalizePositions(raw, { endpoint, httpStatus, fetchedAt }) {
  const positions = Array.isArray(raw?.positions) ? raw.positions : [];
  const summary = {
    positionCount: positions.length,
    summary: raw?.summary ?? {},
    source: 'local_positions',
    supportiveOnly: true
  };

  return baseEnvelope({
    endpoint,
    ok: true,
    httpStatus,
    fetchedAt,
    authoritative: false,
    authority: 'non_authoritative',
    degraded: false,
    failureClass: 'NON_AUTHORITATIVE_LOCAL',
    degradedReasons: ['supportive_only_local_positions'],
    summary,
    raw
  });
}

function normalizeBankrPositions(raw, { endpoint, httpStatus, fetchedAt, now, config }) {
  const positions = Array.isArray(raw?.positions) ? raw.positions : [];
  const fetchedMs = parseTime(raw?.fetchedAt);
  const ageMs = fetchedMs == null ? null : Math.max(0, now - fetchedMs);
  const reliable = raw?.reliable === true;
  const hasError = Boolean(raw?.error);
  const authoritative = reliable && !hasError && fetchedMs != null && ageMs <= config.bankrStaleMs;
  const degradedReasons = [];
  let failureClass = 'NONE';

  if (!reliable) degradedReasons.push('bankr_unreliable');
  if (hasError) degradedReasons.push(`bankr_error:${raw.error}`);
  if (fetchedMs == null) degradedReasons.push('missing_bankr_fetchedAt');
  if (ageMs != null && ageMs > config.bankrStaleMs) degradedReasons.push(`bankr_stale:${ageMs}`);

  if (!authoritative) failureClass = 'BANKR_DEGRADED';

  const summary = {
    positionCount: positions.length,
    fetchedAt: raw?.fetchedAt ?? null,
    ageMs,
    reliable,
    error: raw?.error ?? null,
    source: authoritative ? 'bankr_authoritative' : 'bankr_degraded'
  };

  return baseEnvelope({
    endpoint,
    ok: true,
    httpStatus,
    fetchedAt,
    authoritative,
    authority: authoritative ? 'authoritative' : 'non_authoritative',
    degraded: !authoritative,
    failureClass,
    degradedReasons,
    summary,
    raw
  });
}

function normalizeReconciliationHistory(raw, { endpoint, httpStatus, fetchedAt, now }) {
  const history = Array.isArray(raw) ? raw : null;
  if (!history) {
    return failureEnvelope({
      endpoint,
      httpStatus,
      fetchedAt,
      failureClass: 'MALFORMED_RESPONSE',
      degradedReasons: ['invalid_reconciliation_history'],
      raw
    });
  }

  const lastEntry = history.length ? history[history.length - 1] : null;
  const lastTimestamp = lastEntry?.timestamp ?? null;
  const lastMs = parseTime(lastTimestamp);
  const summary = {
    entryCount: history.length,
    lastTimestamp,
    ageMs: lastMs == null ? null : Math.max(0, now - lastMs),
    supportiveOnly: true
  };

  return baseEnvelope({
    endpoint,
    ok: true,
    httpStatus,
    fetchedAt,
    authoritative: false,
    authority: 'non_authoritative',
    degraded: false,
    failureClass: 'NONE',
    degradedReasons: [],
    summary,
    raw
  });
}

function normalizeByEndpoint(endpoint, raw, context) {
  switch (endpoint) {
    case RUNTIME_ENDPOINTS.scanResults:
      return normalizeScanResults(raw, context);
    case RUNTIME_ENDPOINTS.governance:
      return normalizeGovernance(raw, context);
    case RUNTIME_ENDPOINTS.health:
      return normalizeHealth(raw, context);
    case RUNTIME_ENDPOINTS.positions:
      return normalizePositions(raw, context);
    case RUNTIME_ENDPOINTS.bankrPositions:
      return normalizeBankrPositions(raw, context);
    case RUNTIME_ENDPOINTS.reconciliationHistory:
      return normalizeReconciliationHistory(raw, context);
    default:
      return baseEnvelope({
        endpoint,
        ok: true,
        httpStatus: context.httpStatus,
        fetchedAt: context.fetchedAt,
        authoritative: false,
        authority: 'non_authoritative',
        degraded: false,
        failureClass: 'NONE',
        degradedReasons: [],
        summary: {},
        raw
      });
  }
}

export async function readRuntimeEndpoint(endpoint, options = {}) {
  const config = options.config || loadRuntimeConfig(options);
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const now = nowFrom(options.now);
  const fetchedAt = isoNow(now);

  if (typeof fetchImpl !== 'function') {
    throw new Error('No fetch implementation available for runtime client.');
  }

  if (!config.password) {
    return failureEnvelope({
      endpoint,
      fetchedAt,
      failureClass: 'AUTH_MISSING',
      degradedReasons: ['missing_dashboard_password']
    });
  }

  const url = `${config.baseUrl}${endpoint}`;
  const headers = {
    Accept: 'application/json',
    Authorization: buildBasicAuthHeader(config)
  };

  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(config.timeoutMs)
    });
  } catch (error) {
    const isTimeout = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    return failureEnvelope({
      endpoint,
      fetchedAt,
      failureClass: isTimeout ? 'TIMEOUT' : 'BACKEND_UNAVAILABLE',
      degradedReasons: [isTimeout ? 'request_timeout' : 'request_failed'],
      summary: { message: error?.message || String(error) }
    });
  }

  const httpStatus = response.status;
  if (!response.ok) {
    const failureClass = response.status === 401 || response.status === 403 ? 'AUTH_MISSING' : 'BACKEND_UNAVAILABLE';
    return failureEnvelope({
      endpoint,
      httpStatus,
      fetchedAt,
      failureClass,
      degradedReasons: [`http_${response.status}`]
    });
  }

  let raw;
  try {
    raw = await response.json();
  } catch (error) {
    return failureEnvelope({
      endpoint,
      httpStatus,
      fetchedAt,
      failureClass: 'MALFORMED_RESPONSE',
      degradedReasons: ['invalid_json'],
      summary: { message: error?.message || String(error) }
    });
  }

  return normalizeByEndpoint(endpoint, raw, { endpoint, httpStatus, fetchedAt, now, config });
}

export async function getScanResults(options = {}) {
  return readRuntimeEndpoint(RUNTIME_ENDPOINTS.scanResults, options);
}

export async function getGovernance(options = {}) {
  return readRuntimeEndpoint(RUNTIME_ENDPOINTS.governance, options);
}

export async function getHealth(options = {}) {
  return readRuntimeEndpoint(RUNTIME_ENDPOINTS.health, options);
}

export async function getPositions(options = {}) {
  return readRuntimeEndpoint(RUNTIME_ENDPOINTS.positions, options);
}

export async function getBankrPositions(options = {}) {
  return readRuntimeEndpoint(RUNTIME_ENDPOINTS.bankrPositions, options);
}

export async function getReconciliationHistory(options = {}) {
  return readRuntimeEndpoint(RUNTIME_ENDPOINTS.reconciliationHistory, options);
}

export async function getRuntimeSnapshot(options = {}) {
  const config = options.config || loadRuntimeConfig(options);
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const now = nowFrom(options.now);

  const [scanResults, governance, health, positions, bankrPositions, reconciliationHistory] = await Promise.all([
    getScanResults({ config, fetchImpl, now }),
    getGovernance({ config, fetchImpl, now }),
    getHealth({ config, fetchImpl, now }),
    getPositions({ config, fetchImpl, now }),
    getBankrPositions({ config, fetchImpl, now }),
    getReconciliationHistory({ config, fetchImpl, now })
  ]);

  const endpoints = {
    scanResults,
    governance,
    health,
    positions,
    bankrPositions,
    reconciliationHistory
  };

  const degradedReasons = unique(Object.values(endpoints).flatMap(item => item.degradedReasons || []));
  const summary = {
    canonicalExecutionAuthority: governance.summary?.canonicalExecutionAuthority ?? null,
    enforceCanonicalPath: governance.summary?.enforceCanonicalPath ?? null,
    liveTradingEnabled: governance.summary?.liveTradingEnabled ?? null,
    executionEnabled: governance.summary?.executionEnabled ?? null,
    dryRunMode: governance.summary?.dryRunMode ?? null,
    scanAuthoritative: scanResults.authoritative,
    scanAgeMs: scanResults.summary?.ageMs ?? null,
    bankrAuthoritative: bankrPositions.authoritative,
    bankrAgeMs: bankrPositions.summary?.ageMs ?? null,
    localPositionsSupportive: positions.authoritative === false,
    reconciliationEvidenceAvailable: (reconciliationHistory.summary?.entryCount || 0) > 0,
    degradedReasons
  };

  return {
    fetchedAt: isoNow(now),
    config: {
      baseUrl: config.baseUrl,
      user: config.user,
      timeoutMs: config.timeoutMs,
      scanStaleMs: config.scanStaleMs,
      bankrStaleMs: config.bankrStaleMs,
      reconStaleMs: config.reconStaleMs
    },
    endpoints,
    summary
  };
}

export function runtimeSnapshotToJson(snapshot) {
  return asJson(snapshot);
}

function usage() {
  return [
    'Usage: node openclaw/weatherclaw/shared/runtime-client.mjs <command>',
    '',
    'Commands:',
    '  snapshot',
    '  scan-results',
    '  governance',
    '  health',
    '  positions',
    '  bankr-positions',
    '  reconciliation-history'
  ].join('\n');
}

async function runCli() {
  const command = process.argv[2] || 'snapshot';
  const map = {
    snapshot: () => getRuntimeSnapshot(),
    'scan-results': () => getScanResults(),
    governance: () => getGovernance(),
    health: () => getHealth(),
    positions: () => getPositions(),
    'bankr-positions': () => getBankrPositions(),
    'reconciliation-history': () => getReconciliationHistory()
  };

  if (!map[command]) {
    console.error(usage());
    process.exitCode = 1;
    return;
  }

  const result = await map[command]();
  console.log(JSON.stringify(runtimeSnapshotToJson(result), null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  runCli().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
