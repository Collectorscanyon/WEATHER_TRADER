const { assertObject, toNumber, nowIso } = require('./contracts');

const DEFAULTS = {
  edgeCollapsePct: Number(process.env.AUTO_EXIT_EDGE_COLLAPSE_PCT || 5),
  takeProfitPct: Number(process.env.AUTO_EXIT_TAKE_PROFIT_PCT || 50),
  stopLossPct: Number(process.env.AUTO_EXIT_STOP_LOSS_PCT || -10),
  timeToResolutionHours: Number(process.env.AUTO_EXIT_TIME_TO_RES_HOURS || 12),
  minHoldMinutes: Number(process.env.AUTO_EXIT_MIN_HOLD_MINUTES || 45),
  fallbackHoldHours: Number(process.env.AUTO_EXIT_FALLBACK_HOLD_HOURS || 18),
  fallbackMinPnlPct: Number(process.env.AUTO_EXIT_FALLBACK_MIN_PNL_PCT || 4),
  hardMaxHoldHours: Number(process.env.AUTO_EXIT_HARD_MAX_HOLD_HOURS || 30)
};

function withDefaults(cfg = {}) {
  return {
    edgeCollapsePct: toNumber(cfg.edgeCollapsePct, DEFAULTS.edgeCollapsePct),
    takeProfitPct: toNumber(cfg.takeProfitPct, DEFAULTS.takeProfitPct),
    stopLossPct: toNumber(cfg.stopLossPct, DEFAULTS.stopLossPct),
    timeToResolutionHours: toNumber(cfg.timeToResolutionHours, DEFAULTS.timeToResolutionHours),
    minHoldMinutes: toNumber(cfg.minHoldMinutes, DEFAULTS.minHoldMinutes),
    fallbackHoldHours: toNumber(cfg.fallbackHoldHours, DEFAULTS.fallbackHoldHours),
    fallbackMinPnlPct: toNumber(cfg.fallbackMinPnlPct, DEFAULTS.fallbackMinPnlPct),
    hardMaxHoldHours: toNumber(cfg.hardMaxHoldHours, DEFAULTS.hardMaxHoldHours)
  };
}

function decideExit(position = {}, metrics = {}, cfg = {}) {
  const rules = withDefaults(cfg);

  const edge = metrics.currentEdge != null ? Number(metrics.currentEdge) : null;
  const pnlPercent = metrics.pnlPercent != null ? Number(metrics.pnlPercent) : null;
  const hoursToEnd = metrics.hoursToEnd != null ? Number(metrics.hoursToEnd) : null;
  const heldHours = metrics.heldHours != null ? Number(metrics.heldHours) : null;
  const heldMinutes = Number.isFinite(heldHours) ? heldHours * 60 : null;

  if (Number.isFinite(heldMinutes) && heldMinutes < rules.minHoldMinutes) {
    return {
      exit: false,
      reason: `Min hold active (${Math.round(heldMinutes)}m/${Math.round(rules.minHoldMinutes)}m)`,
      rule: 'min-hold'
    };
  }

  if (edge != null && edge < rules.edgeCollapsePct) {
    return {
      exit: true,
      reason: `Exited due to edge collapse: ${edge.toFixed(1)}% < ${rules.edgeCollapsePct}%`,
      rule: 'edge-collapse',
      priority: 100
    };
  }

  if (pnlPercent != null && pnlPercent >= rules.takeProfitPct) {
    return {
      exit: true,
      reason: `Exited due to TP: ${pnlPercent.toFixed(1)}% >= ${rules.takeProfitPct}%`,
      rule: 'take-profit',
      priority: 95
    };
  }

  if (pnlPercent != null && pnlPercent <= rules.stopLossPct) {
    return {
      exit: true,
      reason: `Exited due to SL: ${pnlPercent.toFixed(1)}% <= ${rules.stopLossPct}%`,
      rule: 'stop-loss',
      priority: 90
    };
  }

  if (hoursToEnd != null && hoursToEnd <= rules.timeToResolutionHours) {
    return {
      exit: true,
      reason: `Exited due to time-to-res: ${hoursToEnd.toFixed(1)}h <= ${rules.timeToResolutionHours}h`,
      rule: 'time-to-res',
      priority: 80
    };
  }

  if (heldHours != null && heldHours >= rules.hardMaxHoldHours) {
    return {
      exit: true,
      reason: `Exited due to hard max hold: ${heldHours.toFixed(1)}h >= ${rules.hardMaxHoldHours}h`,
      rule: 'hard-max-hold',
      priority: 75
    };
  }

  if (heldHours != null && pnlPercent != null && heldHours >= rules.fallbackHoldHours && pnlPercent >= rules.fallbackMinPnlPct) {
    return {
      exit: true,
      reason: `Exited due to hold fallback: held ${heldHours.toFixed(1)}h with pnl ${pnlPercent.toFixed(1)}%`,
      rule: 'time-fallback-profit',
      priority: 70
    };
  }

  return {
    exit: false,
    reason: 'No exit condition met',
    rule: 'hold'
  };
}

async function run(input = {}, ctx = {}) {
  assertObject(input, 'position-manager-agent input');

  const cfg = withDefaults(ctx.rules || {});
  const positions = Array.isArray(input.positions) ? input.positions : [];
  const metricsById = input.metricsById || {};

  const decisions = [];
  for (const p of positions) {
    const id = String(p.marketId || '');
    const metrics = metricsById[id] || {};
    const decision = decideExit(p, metrics, cfg);
    decisions.push({
      marketId: id,
      marketTitle: p.marketTitle || p.market || id,
      decision
    });
  }

  return {
    ok: true,
    timestamp: nowIso(),
    rules: cfg,
    positionsEvaluated: positions.length,
    exitsProposed: decisions.filter(d => d.decision?.exit).length,
    decisions
  };
}

module.exports = {
  DEFAULTS,
  decideExit,
  run
};
