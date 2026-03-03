const fs = require('fs');
const path = require('path');
const { assertObject, toNumber, nowIso } = require('./contracts');

const DEFAULT_TZ = process.env.RISK_GUARDIAN_TZ || 'America/Phoenix';

const DEFAULTS = {
  hardStopDrawdownPct: Number(process.env.RISK_HARD_STOP_DRAWDOWN_PCT || 15),
  pauseHoursOnStop: Number(process.env.RISK_PAUSE_HOURS_ON_STOP || 24),
  maxTradePctBankroll: Number(process.env.RISK_MAX_TRADE_PCT_BANKROLL || 2),
  minTradeUsd: Number(process.env.RISK_MIN_TRADE_USD || 2),
  maxTradeUsd: Number(process.env.RISK_MAX_TRADE_USD || 0), // 0 => uncapped (other than pct cap)
  targetMonthlyNetUsd: Number(process.env.MONTHLY_NET_TARGET_USD || 1200),
  expectedTradesPerDay: Number(process.env.RISK_EXPECTED_TRADES_PER_DAY || 4),
  expectedNetRoiPerTradePct: Number(process.env.RISK_EXPECTED_NET_ROI_PER_TRADE_PCT || 5),
  tz: DEFAULT_TZ
};

function dayKey(isoOrMs = Date.now(), tz = DEFAULT_TZ) {
  const d = typeof isoOrMs === 'string' ? new Date(isoOrMs) : new Date(isoOrMs);
  // en-CA gives YYYY-MM-DD in most Node builds
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(d);
}

function withDefaults(cfg = {}) {
  return {
    hardStopDrawdownPct: toNumber(cfg.hardStopDrawdownPct, DEFAULTS.hardStopDrawdownPct),
    pauseHoursOnStop: toNumber(cfg.pauseHoursOnStop, DEFAULTS.pauseHoursOnStop),
    maxTradePctBankroll: toNumber(cfg.maxTradePctBankroll, DEFAULTS.maxTradePctBankroll),
    minTradeUsd: toNumber(cfg.minTradeUsd, DEFAULTS.minTradeUsd),
    maxTradeUsd: toNumber(cfg.maxTradeUsd, DEFAULTS.maxTradeUsd),
    targetMonthlyNetUsd: toNumber(cfg.targetMonthlyNetUsd, DEFAULTS.targetMonthlyNetUsd),
    expectedTradesPerDay: Math.max(1, toNumber(cfg.expectedTradesPerDay, DEFAULTS.expectedTradesPerDay)),
    expectedNetRoiPerTradePct: Math.max(0.5, toNumber(cfg.expectedNetRoiPerTradePct, DEFAULTS.expectedNetRoiPerTradePct)),
    tz: String(cfg.tz || DEFAULTS.tz || DEFAULT_TZ)
  };
}

function defaultState(cfg = {}, now = nowIso()) {
  const settings = withDefaults(cfg);
  return {
    dayKey: dayKey(now, settings.tz),
    dailyStartBalanceUsd: null,
    dailyHighBalanceUsd: null,
    pausedUntil: null,
    pauseReason: null,
    hardStopHits: 0,
    lastStopAt: null,
    lastAlertAt: null,
    targetMonthlyNetUsd: settings.targetMonthlyNetUsd,
    maxTradePctBankroll: settings.maxTradePctBankroll,
    updatedAt: nowIso()
  };
}

function computeSizing(balanceUsd, cfg = {}) {
  const settings = withDefaults(cfg);
  const balance = Number(balanceUsd);

  if (!Number.isFinite(balance) || balance <= 0) {
    return {
      recommendedUsd: settings.minTradeUsd,
      capByPctUsd: null,
      targetRequiredUsd: null,
      targetGapUsd: null,
      maxTradePct: settings.maxTradePctBankroll / 100,
      minTradeUsd: settings.minTradeUsd,
      maxTradeUsd: settings.maxTradeUsd > 0 ? settings.maxTradeUsd : null
    };
  }

  const maxTradePct = settings.maxTradePctBankroll / 100;
  const capByPctUsd = balance * maxTradePct;
  const monthlyTrades = settings.expectedTradesPerDay * 30;
  const perTradeReturn = settings.expectedNetRoiPerTradePct / 100;
  const targetRequiredUsd = settings.targetMonthlyNetUsd > 0
    ? (settings.targetMonthlyNetUsd / Math.max(1, monthlyTrades * perTradeReturn))
    : settings.minTradeUsd;

  let recommendedUsd = Math.max(settings.minTradeUsd, targetRequiredUsd);
  if (settings.maxTradeUsd > 0) recommendedUsd = Math.min(recommendedUsd, settings.maxTradeUsd);
  recommendedUsd = Math.min(recommendedUsd, capByPctUsd, balance);

  const projectedMonthlyNet = recommendedUsd * monthlyTrades * perTradeReturn;
  const targetGapUsd = Math.max(0, settings.targetMonthlyNetUsd - projectedMonthlyNet);

  return {
    recommendedUsd: Number(recommendedUsd.toFixed(2)),
    capByPctUsd: Number(capByPctUsd.toFixed(2)),
    targetRequiredUsd: Number(targetRequiredUsd.toFixed(2)),
    projectedMonthlyNetUsd: Number(projectedMonthlyNet.toFixed(2)),
    targetGapUsd: Number(targetGapUsd.toFixed(2)),
    maxTradePct,
    minTradeUsd: settings.minTradeUsd,
    maxTradeUsd: settings.maxTradeUsd > 0 ? settings.maxTradeUsd : null
  };
}

function evaluate(input = {}, cfg = {}, state = null) {
  assertObject(input, 'risk-guardian-agent input');
  const settings = withDefaults(cfg);
  const now = input.now || nowIso();
  const currentDay = dayKey(now, settings.tz);
  const balance = Number(input.balanceUsd);

  const next = state && typeof state === 'object'
    ? { ...defaultState(settings, now), ...state }
    : defaultState(settings, now);

  // New day rollover
  if (next.dayKey !== currentDay) {
    next.dayKey = currentDay;
    next.dailyStartBalanceUsd = Number.isFinite(balance) ? balance : null;
    next.dailyHighBalanceUsd = Number.isFinite(balance) ? balance : null;
    next.pauseReason = null;
  }

  // Resume automatically once pause window ends
  if (next.pausedUntil && new Date(next.pausedUntil).getTime() <= Date.now()) {
    next.pausedUntil = null;
    next.pauseReason = null;
    if (Number.isFinite(balance)) {
      next.dailyStartBalanceUsd = balance;
      next.dailyHighBalanceUsd = balance;
    }
  }

  if (Number.isFinite(balance)) {
    if (!Number.isFinite(next.dailyStartBalanceUsd) || next.dailyStartBalanceUsd <= 0) {
      next.dailyStartBalanceUsd = balance;
    }
    if (!Number.isFinite(next.dailyHighBalanceUsd) || next.dailyHighBalanceUsd <= 0) {
      next.dailyHighBalanceUsd = balance;
    }

    next.dailyHighBalanceUsd = Math.max(Number(next.dailyHighBalanceUsd || 0), balance);
  }

  const start = Number(next.dailyStartBalanceUsd || NaN);
  const high = Number(next.dailyHighBalanceUsd || NaN);

  const drawdownFromStartPct = (Number.isFinite(balance) && Number.isFinite(start) && start > 0)
    ? ((balance - start) / start) * 100
    : null;
  const drawdownFromHighPct = (Number.isFinite(balance) && Number.isFinite(high) && high > 0)
    ? ((balance - high) / high) * 100
    : null;

  let hardStopTriggered = false;
  if (!next.pausedUntil && Number.isFinite(drawdownFromStartPct)) {
    const threshold = -Math.abs(settings.hardStopDrawdownPct);
    if (drawdownFromStartPct <= threshold || (Number.isFinite(drawdownFromHighPct) && drawdownFromHighPct <= threshold)) {
      hardStopTriggered = true;
      const pauseUntil = new Date(Date.now() + settings.pauseHoursOnStop * 60 * 60 * 1000).toISOString();
      next.pausedUntil = pauseUntil;
      next.pauseReason = `Hard stop: daily drawdown ${drawdownFromStartPct.toFixed(2)}% (threshold -${settings.hardStopDrawdownPct}%)`;
      next.hardStopHits = Number(next.hardStopHits || 0) + 1;
      next.lastStopAt = nowIso();
      next.lastAlertAt = nowIso();
    }
  }

  const isPaused = !!(next.pausedUntil && new Date(next.pausedUntil).getTime() > Date.now());
  const sizing = computeSizing(balance, settings);

  next.updatedAt = nowIso();

  return {
    ok: true,
    timestamp: nowIso(),
    allowTrading: !isPaused,
    hardStopTriggered,
    pauseUntil: next.pausedUntil,
    pauseReason: next.pauseReason,
    metrics: {
      balanceUsd: Number.isFinite(balance) ? Number(balance.toFixed(2)) : null,
      dailyStartBalanceUsd: Number.isFinite(start) ? Number(start.toFixed(2)) : null,
      dailyHighBalanceUsd: Number.isFinite(high) ? Number(high.toFixed(2)) : null,
      drawdownFromStartPct: Number.isFinite(drawdownFromStartPct) ? Number(drawdownFromStartPct.toFixed(2)) : null,
      drawdownFromHighPct: Number.isFinite(drawdownFromHighPct) ? Number(drawdownFromHighPct.toFixed(2)) : null,
      hardStopPct: settings.hardStopDrawdownPct
    },
    positionSizing: sizing,
    state: next,
    config: settings
  };
}

function loadState(filePath, cfg = {}) {
  const fallback = defaultState(cfg);
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function saveState(filePath, state) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, filePath);
}

async function run(input = {}, ctx = {}) {
  assertObject(input, 'risk-guardian-agent input');
  const cfg = withDefaults(ctx.config || {});
  const stateFile = ctx.stateFile || null;
  const inState = ctx.state || (stateFile ? loadState(stateFile, cfg) : defaultState(cfg));

  const res = evaluate(input, cfg, inState);
  if (stateFile) saveState(stateFile, res.state);

  return res;
}

module.exports = {
  DEFAULTS,
  dayKey,
  withDefaults,
  computeSizing,
  evaluate,
  loadState,
  saveState,
  run
};
