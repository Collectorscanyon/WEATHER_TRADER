#!/usr/bin/env node
/**
 * Paper Trading Backtester
 * 
 * Replays decision-ledger entries against actual resolved outcomes.
 * Computes simulated P&L, win rate, Sharpe, Brier scores, per-city performance.
 * 
 * This is what the top bots do before touching real money.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const STATE_DIR = path.join(ROOT, 'state');

// ── Data sources ──
function loadJson(filePath, fallback = null) {
  try {
    if (fs.existsSync(filePath)) return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (e) { /* ignore */ }
  return fallback;
}

function loadDecisions() {
  const ledger = loadJson(path.join(STATE_DIR, 'decision-ledger.json'), { decisions: {} });
  return Object.values(ledger.decisions || {});
}

function loadTrainingData() {
  return loadJson(path.join(STATE_DIR, 'training-data.json'), { records: [] });
}

function loadBrierScores() {
  return loadJson(path.join(STATE_DIR, 'brier-scores.json'), { cities: {}, global: { totalScore: 0, count: 0 } });
}

// ── Backtest engine ──

/**
 * Run backtest on historical decisions and training data.
 */
function runBacktest(opts = {}) {
  const decisions = loadDecisions();
  const trainingData = loadTrainingData();
  const brierData = loadBrierScores();

  const trades = [];
  const cityStats = {};
  const dailyPnl = {};

  // Process training data records (these have actual outcomes)
  for (const record of (trainingData.records || [])) {
    if (!record.resolved || record.result === 'PENDING') continue;

    const city = (record.city || 'unknown').toLowerCase();
    const forecastProb = record.forecastProb ?? record.forecast?.predictedProb ?? null;
    const marketProb = record.marketProb ?? record.marketPrice ?? 0.5;
    const direction = record.direction || 'BUY YES';
    const sizeUSD = Math.abs(record.sizeUSD || record.tradeSize || 5);
    const outcome = record.result === 'WIN' ? 1 : record.result === 'LOSS' ? 0 : null;
    const pnl = record.tradePnl || record.pnl || 0;
    const date = record.timestamp || record.date || record.resolvedAt || null;

    if (outcome === null) continue;

    // Compute what the trade would have been with Kelly sizing
    const edge = Math.abs((forecastProb || 0.5) - marketProb);
    const brier = forecastProb != null ? (forecastProb - outcome) ** 2 : null;

    const trade = {
      city,
      date,
      direction,
      sizeUSD,
      forecastProb,
      marketProb,
      edge: Math.round(edge * 10000) / 10000,
      outcome,
      result: record.result,
      pnl: Math.round(pnl * 100) / 100,
      brier: brier ? Math.round(brier * 10000) / 10000 : null,
      source: record.source || 'training-data',
      marketId: record.marketId || null
    };
    trades.push(trade);

    // City stats
    if (!cityStats[city]) cityStats[city] = { wins: 0, losses: 0, totalPnl: 0, totalBrier: 0, brierCount: 0, trades: 0 };
    cityStats[city].trades += 1;
    cityStats[city].totalPnl += pnl;
    if (outcome === 1) cityStats[city].wins += 1;
    else cityStats[city].losses += 1;
    if (brier != null) {
      cityStats[city].totalBrier += brier;
      cityStats[city].brierCount += 1;
    }

    // Daily P&L
    if (date) {
      const day = String(date).split('T')[0];
      if (!dailyPnl[day]) dailyPnl[day] = { pnl: 0, trades: 0, wins: 0 };
      dailyPnl[day].pnl += pnl;
      dailyPnl[day].trades += 1;
      if (outcome === 1) dailyPnl[day].wins += 1;
    }
  }

  // Process decision ledger entries (including paper trades)
  for (const decision of decisions) {
    const isResolved = ['CONFIRMED', 'COMMITTED', 'PAPER_TRADE', 'STATE_COMMITTED'].includes(decision.status);
    if (!isResolved) continue;
    if (trades.find(t => t.marketId === decision.marketId && t.direction === decision.side)) continue; // skip dupes

    const city = (decision.city || 'unknown').toLowerCase();
    const date = decision.timestamp || null;
    const sizeUSD = decision.amount || 5;

    trades.push({
      city,
      date,
      direction: decision.side || 'BUY YES',
      sizeUSD,
      forecastProb: null,
      marketProb: null,
      edge: null,
      outcome: null,
      result: 'PENDING',
      pnl: 0,
      brier: null,
      source: 'decision-ledger',
      marketId: decision.marketId || null
    });
  }

  // ── Compute aggregate stats ──
  const resolvedTrades = trades.filter(t => t.outcome !== null);
  const totalTrades = resolvedTrades.length;
  const wins = resolvedTrades.filter(t => t.outcome === 1).length;
  const losses = totalTrades - wins;
  const winRate = totalTrades > 0 ? wins / totalTrades : 0;
  const totalPnl = resolvedTrades.reduce((s, t) => s + t.pnl, 0);
  const avgPnl = totalTrades > 0 ? totalPnl / totalTrades : 0;

  // Brier scores
  const brierTrades = resolvedTrades.filter(t => t.brier != null);
  const avgBrier = brierTrades.length > 0 ? brierTrades.reduce((s, t) => s + t.brier, 0) / brierTrades.length : null;

  // Sharpe ratio (simplified: daily returns)
  const dailyReturns = Object.values(dailyPnl).map(d => d.pnl).filter(p => p !== 0);
  const sharpe = computeSharpe(dailyReturns);

  // Max drawdown
  let cumulative = 0;
  let peak = 0;
  let maxDrawdown = 0;
  for (const t of resolvedTrades.sort((a, b) => (a.date || '').localeCompare(b.date || ''))) {
    cumulative += t.pnl;
    if (cumulative > peak) peak = cumulative;
    const dd = peak - cumulative;
    if (dd > maxDrawdown) maxDrawdown = dd;
  }

  // Per-city performance
  const cityPerformance = Object.entries(cityStats).map(([city, stats]) => ({
    city,
    trades: stats.trades,
    wins: stats.wins,
    losses: stats.losses,
    winRate: stats.trades > 0 ? Math.round(stats.wins / stats.trades * 100) : 0,
    totalPnl: Math.round(stats.totalPnl * 100) / 100,
    avgBrier: stats.brierCount > 0 ? Math.round(stats.totalBrier / stats.brierCount * 10000) / 10000 : null
  })).sort((a, b) => b.totalPnl - a.totalPnl);

  // Edge distribution
  const edges = resolvedTrades.filter(t => t.edge != null).map(t => t.edge);
  const edgeBuckets = {
    '0-5%': edges.filter(e => e < 0.05).length,
    '5-10%': edges.filter(e => e >= 0.05 && e < 0.10).length,
    '10-15%': edges.filter(e => e >= 0.10 && e < 0.15).length,
    '15-20%': edges.filter(e => e >= 0.15 && e < 0.20).length,
    '20%+': edges.filter(e => e >= 0.20).length
  };

  return {
    summary: {
      totalTrades,
      wins,
      losses,
      winRate: Math.round(winRate * 10000) / 100,
      totalPnl: Math.round(totalPnl * 100) / 100,
      avgPnl: Math.round(avgPnl * 100) / 100,
      avgBrier: avgBrier ? Math.round(avgBrier * 10000) / 10000 : null,
      sharpe: sharpe != null ? Math.round(sharpe * 100) / 100 : null,
      maxDrawdown: Math.round(maxDrawdown * 100) / 100,
      edgeBuckets,
      pendingTrades: trades.filter(t => t.result === 'PENDING').length
    },
    cityPerformance,
    dailyPnl: Object.entries(dailyPnl).map(([day, d]) => ({
      date: day,
      pnl: Math.round(d.pnl * 100) / 100,
      trades: d.trades,
      wins: d.wins,
      winRate: d.trades > 0 ? Math.round(d.wins / d.trades * 100) : 0
    })).sort((a, b) => a.date.localeCompare(b.date)),
    trades: trades.slice(-100), // last 100 for display
    brierScores: brierData,
    generatedAt: new Date().toISOString()
  };
}

function computeSharpe(dailyReturns) {
  if (dailyReturns.length < 5) return null;
  const mean = dailyReturns.reduce((a, b) => a + b, 0) / dailyReturns.length;
  const variance = dailyReturns.reduce((s, r) => s + (r - mean) ** 2, 0) / dailyReturns.length;
  const std = Math.sqrt(variance);
  if (std === 0) return null;
  // Annualized Sharpe (assuming ~252 trading days, but we use actual days)
  return (mean / std) * Math.sqrt(Math.max(1, dailyReturns.length));
}

/**
 * Repair training-data.json: attach real forecast probs + timestamps where missing.
 */
function repairTrainingData() {
  const data = loadTrainingData();
  const records = data.records || [];
  let repaired = 0;

  for (const record of records) {
    // Fix missing forecastProb
    if (record.forecastProb == null && record.forecast?.predictedProb != null) {
      record.forecastProb = record.forecast.predictedProb;
      repaired++;
    }
    // Fix missing timestamp
    if (!record.timestamp && record.date) {
      record.timestamp = record.date;
      repaired++;
    }
    // Fix missing resolved flag
    if (record.result && record.result !== 'PENDING' && !record.resolved) {
      record.resolved = true;
      repaired++;
    }
    // Fix null predictedTemp — mark as unavailable
    if (record.forecast?.predictedTemp == null && !record._forecastUnavailable) {
      record._forecastUnavailable = true;
      repaired++;
    }
  }

  if (repaired > 0) {
    try {
      fs.writeFileSync(path.join(STATE_DIR, 'training-data.json'), JSON.stringify({ ...data, records }, null, 2));
    } catch (e) {
      console.error('Failed to save repaired training data:', e.message);
    }
  }

  return { totalRecords: records.length, repaired };
}

module.exports = {
  runBacktest,
  repairTrainingData,
  computeSharpe
};
