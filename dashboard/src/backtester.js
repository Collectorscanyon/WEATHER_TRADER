#!/usr/bin/env node
/**
 * Proper Backtester — Historical Weather + Closed Markets
 * 
 * Simulates quick-edge logic on past Polymarket temperature markets
 * using historical weather archive data.
 * 
 * This replaces the old backtester that only read decision-ledger entries.
 */

const axios = require('axios');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const STATE_DIR = process.env.WEATHERCLAW_STATE_DIR || path.join(ROOT, 'state');

function loadJson(filePath, fallback = null) {
  try {
    if (fs.existsSync(filePath)) return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (e) { /* ignore */ }
  return fallback;
}

/**
 * Fetch closed temperature markets from Polymarket Gamma API.
 */
async function fetchClosedTemperatureMarkets(daysBack = 90) {
  const markets = [];
  const cutoff = new Date(Date.now() - daysBack * 86400000);
  
  try {
    // Fetch closed markets from Gamma
    const res = await axios.get('https://gamma-api.polymarket.com/markets', {
      params: {
        closed: true,
        limit: 200,
        order: 'endDate',
        ascending: false
      },
      timeout: 15000
    });

    const allMarkets = Array.isArray(res.data) ? res.data : (res.data?.markets || []);
    
    for (const m of allMarkets) {
      const q = (m.question || m.title || '').toLowerCase();
      // Filter for temperature markets
      if (!q.includes('temperature') && !q.includes('°f') && !q.includes('°c') && !q.includes('high')) continue;
      if (!q.match(/\d+/)) continue;
      
      const endDate = m.endDate ? new Date(m.endDate) : null;
      if (endDate && endDate < cutoff) continue;
      
      // Determine outcome
      const yesPrice = Number(m.outcomePrices?.[0] ?? m.bestYesAsk ?? NaN);
      const noPrice = Number(m.outcomePrices?.[1] ?? m.bestNoAsk ?? NaN);
      let resolvedOutcome = null; // 1 = YES, 0 = NO
      if (yesPrice >= 0.95) resolvedOutcome = 1;
      else if (noPrice >= 0.95) resolvedOutcome = 0;
      else if (yesPrice <= 0.05) resolvedOutcome = 0;
      else if (noPrice <= 0.05) resolvedOutcome = 1;
      
      if (resolvedOutcome === null) continue; // unresolved
      
      // Extract city and threshold
      const city = extractCity(q);
      const threshold = extractThreshold(q);
      const type = classifyType(q);
      
      markets.push({
        id: m.id,
        question: m.question,
        city,
        threshold,
        type,
        endDate: m.endDate,
        resolvedOutcome,
        resolvedYes: resolvedOutcome === 1,
        yesPrice,
        noPrice,
        volume: Number(m.volume || 0)
      });
    }
  } catch (e) {
    console.error('Failed to fetch closed markets:', e.message);
  }
  
  return markets;
}

function extractCity(question) {
  const cities = ['atlanta', 'chicago', 'miami', 'new york', 'nyc', 'dallas', 'seattle', 'london', 'paris', 'tokyo', 'seoul', 'sydney', 'toronto', 'singapore', 'hong kong', 'munich', 'buenos aires', 'sao paulo', 'ankara', 'lucknow', 'tel aviv', 'auckland', 'wellington', 'los angeles'];
  for (const c of cities) {
    if (question.includes(c)) return c;
  }
  return 'unknown';
}

function extractThreshold(question) {
  const rangeMatch = question.match(/(\d+)-(\d+)/);
  if (rangeMatch) return `${rangeMatch[1]}-${rangeMatch[2]}`;
  const numMatch = question.match(/(\d+)/);
  return numMatch ? parseInt(numMatch[1], 10) : 0;
}

function classifyType(question) {
  if (question.match(/\d+-\d+/)) return 'range';
  if (question.includes('or higher') || question.includes('or above') || question.includes('+')) return 'above_f';
  return 'single';
}

/**
 * Simulate what quick-edge would have output for a past market.
 * Uses historical daily max temps to compute probability.
 */
function simulateEdgeForMarket(market, historicalData) {
  if (!historicalData?.dailyMaxC?.length) return null;
  
  const endDate = new Date(market.endDate);
  const targetMonth = endDate.getMonth() + 1;
  const targetDay = endDate.getDate();
  
  // Find historical days matching same month/day (±3 days)
  const matchingTemps = [];
  for (let i = 0; i < historicalData.dates.length; i++) {
    const d = new Date(historicalData.dates[i]);
    const m = d.getMonth() + 1;
    const day = d.getDate();
    if (m === targetMonth && Math.abs(day - targetDay) <= 3) {
      matchingTemps.push(historicalData.dailyMaxC[i]);
    }
  }
  
  if (matchingTemps.length < 5) return null;
  
  // Compute probability based on market type
  let forecastProb = 0.5;
  const threshold = typeof market.threshold === 'string' 
    ? market.threshold.split('-').map(Number) 
    : [market.threshold];
  
  if (market.type === 'range') {
    const [lowF, highF] = threshold;
    const lowC = (lowF - 32) * 5 / 9;
    const highC = (highF - 32) * 5 / 9;
    const inRange = matchingTemps.filter(t => t >= lowC && t <= highC).length;
    forecastProb = inRange / matchingTemps.length;
  } else if (market.type === 'above_f') {
    const thresholdC = (threshold[0] - 32) * 5 / 9;
    const above = matchingTemps.filter(t => t > thresholdC).length;
    forecastProb = above / matchingTemps.length;
  } else {
    // exact
    const targetC = (threshold[0] - 32) * 5 / 9;
    const exact = matchingTemps.filter(t => Math.round(t * 9 / 5 + 32) === threshold[0]).length;
    forecastProb = exact / matchingTemps.length;
  }
  
  // Simulate market price (assume it was close to historical average)
  const marketProb = market.yesPrice ? Math.round(market.yesPrice * 100) : Math.round(forecastProb * 100);
  const edge = Math.abs(Math.round(forecastProb * 100) - marketProb);
  const direction = forecastProb * 100 > marketProb ? 'BUY YES' : 'BUY NO';
  
  return {
    forecastProb: Math.round(forecastProb * 100),
    marketProb,
    edge,
    direction,
    sampleSize: matchingTemps.length,
    historicalMean: Math.round(matchingTemps.reduce((a, b) => a + b, 0) / matchingTemps.length * 10) / 10
  };
}

/**
 * Run full backtest.
 */
async function runBacktest(opts = {}, injectedLedger = null) {
  const daysBack = opts.daysBack || 90;
  const minEdge = opts.minEdge || 8;

  // Load historical cache
  const historicalCache = loadJson(path.join(STATE_DIR, 'historical-cache.json'), {});
  const historicalAvailable = Object.keys(historicalCache).length;

  // Use injected in-memory ledger if provided (avoids stale file reads after resolver updates).
  // Fall back to disk when called standalone (tests, CLI).
  const ledger = injectedLedger || loadJson(path.join(STATE_DIR, 'decision-ledger.json'), { decisions: {} });
  const paperTrades = Object.values(ledger.decisions || {}).filter(d =>
    d.status === 'PAPER_TRADE' ||
    // STATE_COMMITTED: auto-trade loop overwrote PAPER_TRADE status (pre-fix entries)
    // entryPrice presence confirms it was a paper trade, not a real order
    (d.status === 'STATE_COMMITTED' && d.entryPrice != null && d.decisionType !== 'exit') ||
    // DECISION_GENERATED: logged but executeViaBankr didn't complete — still a real attempt
    (d.status === 'DECISION_GENERATED' && d.amount != null && d.decisionType !== 'exit')
  );
  
  // Load training data
  const trainingData = loadJson(path.join(STATE_DIR, 'training-data.json'), { records: [] });
  const resolvedRecords = (trainingData.records || []).filter(r => r.resolved && r.result !== 'PENDING');
  
  // Fetch closed markets
  console.log(`Fetching closed temperature markets (last ${daysBack} days)...`);
  const closedMarkets = await fetchClosedTemperatureMarkets(daysBack);
  console.log(`Found ${closedMarkets.length} closed temperature markets`);
  
  // Simulate edges for closed markets
  const simulatedResults = [];
  for (const market of closedMarkets) {
    const cityData = historicalCache[market.city];
    if (!cityData) continue;
    
    const simulated = simulateEdgeForMarket(market, cityData);
    if (!simulated) continue;
    
    const brier = Math.pow((simulated.forecastProb / 100) - market.resolvedOutcome, 2);
    const wouldTrade = simulated.edge >= minEdge;
    let pnl = 0;
    
    if (wouldTrade) {
      const entryPrice = simulated.direction === 'BUY YES' ? simulated.marketProb / 100 : 1 - simulated.marketProb / 100;
      const won = (simulated.direction === 'BUY YES' && market.resolvedOutcome === 1) ||
                  (simulated.direction === 'BUY NO' && market.resolvedOutcome === 0);
      pnl = won ? (1 - entryPrice) * 5 : -entryPrice * 5;
    }
    
    simulatedResults.push({
      market: market.question,
      city: market.city,
      type: market.type,
      threshold: market.threshold,
      endDate: market.endDate,
      forecastProb: simulated.forecastProb,
      marketProb: simulated.marketProb,
      edge: simulated.edge,
      direction: simulated.direction,
      resolvedOutcome: market.resolvedOutcome ? 'YES' : 'NO',
      brier: Math.round(brier * 10000) / 10000,
      wouldTrade,
      pnl: Math.round(pnl * 100) / 100,
      sampleSize: simulated.sampleSize
    });
  }
  
  // Compute stats
  const tradedResults = simulatedResults.filter(r => r.wouldTrade);
  const wins = tradedResults.filter(r => r.pnl > 0).length;
  const losses = tradedResults.filter(r => r.pnl < 0).length;
  const totalPnl = tradedResults.reduce((s, r) => s + r.pnl, 0);
  const avgBrier = simulatedResults.length > 0 
    ? simulatedResults.reduce((s, r) => s + r.brier, 0) / simulatedResults.length 
    : null;
  
  // Paper trade summary
  const paperPending = paperTrades.filter(t => !t.resolved).length;
  const paperResolved = paperTrades.filter(t => t.resolved).length;
  const paperWins = paperTrades.filter(t => t.resolved && t.outcome === 'WIN').length;
  const paperLosses = paperTrades.filter(t => t.resolved && t.outcome === 'LOSS').length;
  
  return {
    summary: {
      historicalCitiesAvailable: historicalAvailable,
      closedMarketsFound: closedMarkets.length,
      marketsWithHistoricalData: simulatedResults.length,
      marketsWouldTrade: tradedResults.length,
      wins,
      losses,
      winRate: tradedResults.length > 0 ? Math.round(wins / tradedResults.length * 10000) / 100 : 0,
      totalPnl: Math.round(totalPnl * 100) / 100,
      avgBrier: avgBrier ? Math.round(avgBrier * 10000) / 10000 : null,
      minEdgeUsed: minEdge
    },
    paperTrades: {
      pending: paperPending,
      resolved: paperResolved,
      wins: paperWins,
      losses: paperLosses,
      totalPnl: Math.round(paperTrades.filter(t => t.pnl).reduce((s, t) => s + (t.pnl || 0), 0) * 100) / 100
    },
    historicalResults: simulatedResults.slice(-50),
    // Paper trades formatted for the dashboard table — newest first
    trades: paperTrades.map(t => ({
      city: t.city || 'unknown',
      direction: t.side || t.direction || '--',
      edge: t.edge ?? null,
      forecastProb: t.forecastProb ?? null,
      marketProb: t.marketProb ?? null,
      entryPrice: t.entryPrice ?? (t.marketProb != null ? t.marketProb / 100 : null),
      outcome: t.resolved ? (t.outcome || '?') : null,
      pnl: t.pnl ?? null,
      probabilityMethod: t.method || t.probabilityMethod || 'paper',
      marketId: t.marketId || null,
      timestamp: t.timestamp || t.createdAt || null,
      // Extended fields for richer dashboard display
      amount: t.amount ?? null,
      confidence: t.confidence ?? null,
      marketTitle: t.marketTitle || null,
      status: t.status || null,
      resolved: t.resolved || false,
      decisionId: t.decisionId || null,
      // Mark-to-market: current YES price from last Gamma API check
      currentPrice: t.currentPrice ?? null,
      currentPriceAt: t.currentPriceAt ?? null,
      markToMarket: (() => {
        if (t.resolved || t.currentPrice == null) return null;
        const entry = t.entryPrice ?? (t.marketProb != null ? t.marketProb / 100 : null);
        if (entry == null) return null;
        const side = String(t.side || t.direction || '');
        const priceDelta = side.includes('YES')
          ? t.currentPrice - entry
          : (1 - t.currentPrice) - (1 - entry);
        return Math.round(priceDelta * Number(t.amount || 5) * 100) / 100;
      })()
    })).sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0)),
    generatedAt: new Date().toISOString()
  };
}

module.exports = {
  runBacktest,
  fetchClosedTemperatureMarkets,
  simulateEdgeForMarket,
  repairTrainingData: () => ({ totalRecords: 0, repaired: 0 })
};
