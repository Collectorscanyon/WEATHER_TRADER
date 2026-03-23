#!/usr/bin/env node
/**
 * Fractional Kelly Position Sizer
 * 
 * Used by top-performing Polymarket weather bots.
 * 15-25% of full Kelly, capped per trade and per day.
 */

/**
 * Full Kelly fraction for a binary market.
 * kelly = edge / (1 - marketPrice)  [for YES bets]
 * kelly = edge / marketPrice         [for NO bets]
 */
function fullKelly(edge, marketPrice, direction) {
  if (edge <= 0) return 0;
  if (direction === 'BUY YES') {
    const denom = 1 - marketPrice;
    return denom > 0.01 ? edge / denom : 0;
  }
  // BUY NO
  return marketPrice > 0.01 ? edge / marketPrice : 0;
}

/**
 * Fractional Kelly with caps.
 * 
 * @param {number} edge - modelProb - marketPrice (absolute)
 * @param {number} marketPrice - current midprice (0-1)
 * @param {string} direction - 'BUY YES' or 'BUY NO'
 * @param {number} bankroll - available bankroll in USD
 * @param {object} opts - overrides
 * @returns {object} - { sizeUSD, kellyFraction, capped, reason }
 */
function kellyPosition(edge, marketPrice, direction, bankroll, opts = {}) {
  const fraction = opts.fraction || 0.15;         // 15% of full Kelly (conservative)
  const maxPerTrade = opts.maxPerTrade || 50;      // hard cap per trade
  const maxPctBankroll = opts.maxPctBankroll || 0.05; // 5% of bankroll max
  const minEdge = opts.minEdge || 0.08;            // 8% minimum edge to trade
  const minEV = opts.minEV || 0.05;                // minimum expected value

  // Gate: minimum edge
  if (edge < minEdge) {
    return { sizeUSD: 0, kellyFraction: 0, capped: false, reason: `edge ${ (edge * 100).toFixed(1)}% < min ${(minEdge * 100).toFixed(0)}%` };
  }

  // Gate: minimum EV
  const ev = edge; // simplified EV for binary = edge (actual EV = edge * payout)
  if (ev < minEV) {
    return { sizeUSD: 0, kellyFraction: 0, capped: false, reason: `EV ${(ev * 100).toFixed(1)}% < min ${(minEV * 100).toFixed(0)}%` };
  }

  const kelly = fullKelly(edge, marketPrice, direction);
  const fractionalKelly = kelly * fraction;
  const rawSize = fractionalKelly * bankroll;

  // Apply caps
  const bankrollCap = bankroll * maxPctBankroll;
  const finalSize = Math.max(0, Math.min(rawSize, bankrollCap, maxPerTrade));

  const capped = rawSize > finalSize;

  return {
    sizeUSD: Math.round(finalSize * 100) / 100,
    kellyFraction: fractionalKelly,
    fullKelly: kelly,
    capped,
    reason: capped ? `capped at $${finalSize.toFixed(2)}` : 'ok',
    ev,
    edge
  };
}

/**
 * Daily risk limits.
 */
function dailyRiskCheck(todayStats, opts = {}) {
  const maxDailyLoss = opts.maxDailyLoss || 50;          // $50 max daily loss
  const maxDailyTrades = opts.maxDailyTrades || 10;       // max 10 trades per day
  const maxDailyExposure = opts.maxDailyExposure || 200;  // $200 max daily exposure

  if (todayStats.realizedLoss >= maxDailyLoss) {
    return { allowed: false, reason: `daily loss limit hit ($${todayStats.realizedLoss.toFixed(2)} >= $${maxDailyLoss})` };
  }
  if (todayStats.tradeCount >= maxDailyTrades) {
    return { allowed: false, reason: `daily trade limit hit (${todayStats.tradeCount} >= ${maxDailyTrades})` };
  }
  if (todayStats.totalExposure >= maxDailyExposure) {
    return { allowed: false, reason: `daily exposure limit hit ($${todayStats.totalExposure.toFixed(2)} >= $${maxDailyExposure})` };
  }
  return { allowed: true, reason: 'ok' };
}

module.exports = {
  fullKelly,
  kellyPosition,
  dailyRiskCheck
};
