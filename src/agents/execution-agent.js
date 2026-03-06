const { placeBankrOrder } = require('../bankr-executor');
const { assertObject, toNumber, nowIso } = require('./contracts');

const ENFORCE_CANONICAL_PATH = String(process.env.ENFORCE_CANONICAL_PATH || 'true').toLowerCase() !== 'false';
const CANONICAL_EXECUTOR = String(process.env.CANONICAL_EXECUTOR || 'dashboard').toLowerCase();
const ALLOW_LEGACY_AGENT_EXECUTION = String(process.env.ALLOW_LEGACY_AGENT_EXECUTION || 'false').toLowerCase() === 'true';

/**
 * Execution + Risk Agent
 *
 * Input: output of mispricing-agent
 * Output: { ok, timestamp, attempted, executed, skipped, results[] }
 */
async function run(input = {}, ctx = {}) {
  assertObject(input, 'execution-agent input');

  if (!input.ok || !Array.isArray(input.signals)) {
    return {
      ok: false,
      timestamp: nowIso(),
      error: 'Missing mispricing-agent signals',
      stage: 'execution-agent.input'
    };
  }

  const dryRun = ctx.dryRun !== false;
  const maxTrades = Math.max(0, toNumber(ctx.maxTrades, 1));
  const fixedSizeUsd = Math.max(1, toNumber(ctx.fixedSizeUsd, 2));

  const liveRequested = !dryRun;
  const explicitBypass = ctx.allowLegacyExecution === true;
  if (liveRequested && ENFORCE_CANONICAL_PATH && CANONICAL_EXECUTOR !== 'agents' && !ALLOW_LEGACY_AGENT_EXECUTION && !explicitBypass) {
    return {
      ok: false,
      timestamp: nowIso(),
      stage: 'execution-agent.guard',
      error: `Legacy agent execution blocked: CANONICAL_EXECUTOR=${CANONICAL_EXECUTOR}. Use dashboard/server.js or set ALLOW_LEGACY_AGENT_EXECUTION=true for explicit override.`
    };
  }

  const selected = input.signals.slice(0, maxTrades);
  const results = [];

  for (const sig of selected) {
    const side = String(sig.direction || '').includes('YES') ? 'yes' : 'no';

    const impliedEntryPrice = side === 'yes'
      ? toNumber(sig.marketProb, 0) / 100
      : (100 - toNumber(sig.marketProb, 0)) / 100;

    if (impliedEntryPrice >= 0.89) {
      results.push({
        success: false,
        skipped: true,
        reason: `Entry price too high (${impliedEntryPrice.toFixed(2)} >= 0.89)`,
        marketId: sig.marketId,
        market: sig.market
      });
      continue;
    }

    if (dryRun) {
      results.push({
        success: true,
        dryRun: true,
        marketId: sig.marketId,
        market: sig.market,
        side,
        amountUSD: fixedSizeUsd,
        edge: sig.edge,
        confidence: sig.confidence
      });
      continue;
    }

    const res = await placeBankrOrder({
      marketId: sig.marketId,
      outcome: side,
      amountUSD: fixedSizeUsd,
      marketTitle: sig.market,
      edge: sig.edge
    });
    results.push(res);
  }

  const executed = results.filter(r => r.success && !r.skipped).length;
  const skipped = results.filter(r => r.skipped).length;

  return {
    ok: true,
    timestamp: nowIso(),
    attempted: selected.length,
    executed,
    skipped,
    results
  };
}

module.exports = { run };
