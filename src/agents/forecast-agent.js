const { spawnSync } = require('child_process');
const path = require('path');
const { assertObject, nowIso } = require('./contracts');

/**
 * Forecast Ingestion Agent (Phase 1 scaffold)
 *
 * Input:  { mode?: 'research'|'live' }
 * Output: {
 *   ok: boolean,
 *   timestamp,
 *   marketsFetched,
 *   temperatureCandidates,
 *   weatherCandidates,
 *   firstTemperatureMarkets,
 *   rawScan
 * }
 */
async function run(input = {}, ctx = {}) {
  assertObject(input, 'forecast-agent input');

  const root = ctx.root || path.join(__dirname, '..', '..');
  const quickEdge = path.join(root, 'quick-edge.js');
  const mode = input.mode || 'research';
  const includeAll = input.all !== false;

  const args = [quickEdge, '--json', `--mode=${mode}`];
  if (includeAll) args.push('--all');

  const requestedMb = Number(process.env.AGENT_SCAN_MAX_OLD_SPACE_MB || (includeAll ? 192 : 160));
  const maxOldMb = Number.isFinite(requestedMb) && requestedMb > 96 ? Math.floor(requestedMb) : 192;
  const requestedTimeoutMs = Number(process.env.AGENT_SCAN_TIMEOUT_MS || (includeAll ? 360000 : 300000));
  const timeoutMs = Number.isFinite(requestedTimeoutMs) && requestedTimeoutMs >= 60000 ? Math.floor(requestedTimeoutMs) : (includeAll ? 360000 : 300000);
  const existingNodeOptions = String(process.env.NODE_OPTIONS || '').trim();
  const nodeOptions = existingNodeOptions.includes('--max-old-space-size')
    ? existingNodeOptions
    : `--max-old-space-size=${maxOldMb}${existingNodeOptions ? ' ' + existingNodeOptions : ''}`;

  const proc = spawnSync('node', args, {
    cwd: root,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 10 * 1024 * 1024,
    env: { ...process.env, NODE_OPTIONS: nodeOptions }
  });

  if (proc.error) {
    return {
      ok: false,
      timestamp: nowIso(),
      error: proc.error.message,
      stage: 'forecast-agent.spawn'
    };
  }

  if (proc.status !== 0) {
    return {
      ok: false,
      timestamp: nowIso(),
      error: `quick-edge exit ${proc.status}: ${String(proc.stderr || '').trim().slice(0, 400)}`,
      stage: 'forecast-agent.quick-edge',
      timeoutMs
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(String(proc.stdout || '').trim() || '{}');
  } catch (e) {
    return {
      ok: false,
      timestamp: nowIso(),
      error: `Unable to parse quick-edge JSON: ${e.message}`,
      stage: 'forecast-agent.parse',
      raw: String(proc.stdout || '').slice(0, 1500)
    };
  }

  const diagnostics = parsed.diagnostics || {};

  return {
    ok: true,
    timestamp: nowIso(),
    mode,
    marketsFetched: Number(diagnostics.totalFetched || 0),
    weatherCandidates: Number(diagnostics.weatherFilterPassed || 0),
    temperatureCandidates: Number(diagnostics.temperatureFilterPassed || 0),
    firstTemperatureMarkets: diagnostics.firstTemperatureMarkets || [],
    rawScan: parsed
  };
}

module.exports = { run };
