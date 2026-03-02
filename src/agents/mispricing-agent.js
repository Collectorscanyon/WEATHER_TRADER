const { assertObject, toNumber, nowIso } = require('./contracts');

/**
 * Mispricing Detector Agent
 *
 * Input:  output of forecast-agent
 * Output: {
 *   ok, timestamp,
 *   candidatesTotal,
 *   candidatesTradeable,
 *   signals[]
 * }
 */
async function run(input = {}, ctx = {}) {
  assertObject(input, 'mispricing-agent input');

  if (!input.ok || !input.rawScan) {
    return {
      ok: false,
      timestamp: nowIso(),
      error: 'Missing forecast-agent scan payload',
      stage: 'mispricing-agent.input'
    };
  }

  const scan = input.rawScan || {};
  const allEdges = Array.isArray(scan.allEdges) ? scan.allEdges : [];

  const cfg = {
    minEdge: toNumber(ctx.minEdge, 25),
    minConfidence: toNumber(ctx.minConfidence, 80),
    maxSpreadPct: toNumber(ctx.maxSpreadPct, 20),
    maxSlippagePct: toNumber(ctx.maxSlippagePct, 5),
    minLiquidity: toNumber(ctx.minLiquidity, 500)
  };

  const seen = new Set();
  const tradeable = [];

  for (const e of allEdges) {
    const marketId = String(e.id || '');
    if (!marketId || seen.has(marketId)) continue;
    seen.add(marketId);

    const edge = toNumber(e.edge);
    const conf = toNumber(e.overallConfidence ?? e.confidence);
    const spread = toNumber(e.spreadPercent, 999);
    const slip = toNumber(e.slippageEstimatePercent, 999);
    const liq = Math.max(toNumber(e.liquidity), toNumber(e.volume));

    const pass = edge >= cfg.minEdge &&
      conf >= cfg.minConfidence &&
      spread <= cfg.maxSpreadPct &&
      slip <= cfg.maxSlippagePct &&
      liq >= cfg.minLiquidity;

    if (!pass) continue;

    tradeable.push({
      marketId,
      market: e.market,
      city: e.city,
      date: e.date,
      edge,
      confidence: conf,
      direction: e.direction,
      marketProb: toNumber(e.marketProb),
      spreadPercent: spread,
      slippageEstimatePercent: slip,
      liquidity: liq,
      sources: e.sources,
      hoursToEnd: toNumber(e.hoursToEnd)
    });
  }

  tradeable.sort((a, b) => (b.edge - a.edge) || (b.confidence - a.confidence));

  return {
    ok: true,
    timestamp: nowIso(),
    candidatesTotal: allEdges.length,
    candidatesTradeable: tradeable.length,
    signals: tradeable
  };
}

module.exports = { run };
