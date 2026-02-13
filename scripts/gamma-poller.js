#!/usr/bin/env node
/**
 * gamma-poller.js - Gamma API Polling for Real-Time Pricing
 * 
 * Strategy: Poll every 10s (5s hot mode), compute signals, execute via Bankr
 * No CLOB WebSocket auth needed - works with Bankr limitations
 */

const https = require('https');
const fs = require('fs');
const path = require('path');

// Configuration
const CONFIG = {
  pollIntervalMs: 10000,      // 10s default
  hotModeIntervalMs: 5000,    // 5s hot mode
  errorBackoff: [10000, 20000, 40000],  // 10s → 20s → 40s
  maxErrorsBeforePause: 5,
  midMoveThreshold: 0.05,     // 5% mid price move
  spreadTightenThreshold: 0.02,  // 2% spread
  minLiquidity: 1000,         // $1000 min liquidity
  logDir: path.join(__dirname, '..', 'logs', 'polling')
};

// Ensure log directory
if (!fs.existsSync(CONFIG.logDir)) {
  fs.mkdirSync(CONFIG.logDir, { recursive: true });
}

const logFile = path.join(CONFIG.logDir, `${new Date().toISOString().split('T')[0]}-poll.log`);

function log(level, msg, data = null) {
  const ts = new Date().toISOString();
  const entry = { timestamp: ts, level, message: msg, data };
  console.log(JSON.stringify(entry));
  fs.appendFileSync(logFile, JSON.stringify(entry) + '\n');
}

// Gamma API fetch - individual market endpoints for accuracy
async function fetchGammaMarkets(marketIds) {
  return new Promise(async (resolve, reject) => {
    const markets = [];
    
    for (const id of marketIds) {
      try {
        const market = await fetchSingleMarket(id);
        if (market) markets.push(market);
      } catch (e) {
        console.error(`Failed to fetch market ${id}:`, e.message);
      }
    }
    
    resolve(markets);
  });
}

async function fetchSingleMarket(marketId) {
  return new Promise((resolve, reject) => {
    const url = `https://gamma-api.polymarket.com/markets/${marketId}`;
    
    https.get(url, {
      headers: { 'Accept': 'application/json' },
      timeout: 10000
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          resolve(parsed);
        } catch (e) {
          reject(new Error('Invalid JSON from Gamma'));
        }
      });
    }).on('error', reject).on('timeout', () => reject(new Error('Timeout')));
  });
}

// Compute trading signal
function computeSignal(prev, curr) {
  if (!prev || !curr) return { signal: 'HOLD', reason: 'No previous data' };
  
  const prevMid = (prev.bestBid + prev.bestAsk) / 2;
  const currMid = (curr.bestBid + curr.bestAsk) / 2;
  const midMove = Math.abs(currMid - prevMid) / prevMid;
  
  const prevSpread = prev.bestAsk - prev.bestBid;
  const currSpread = curr.bestAsk - curr.bestBid;
  const spreadTightened = (prevSpread - currSpread) / prevSpread;
  
  const liquidity = curr.volume || 0;
  
  // Signal logic
  if (midMove > CONFIG.midMoveThreshold && liquidity > CONFIG.minLiquidity) {
    return {
      signal: currMid > prevMid ? 'SELL' : 'BUY',
      reason: `Mid moved ${(midMove * 100).toFixed(2)}%`,
      midMove,
      spreadTightened,
      liquidity
    };
  }
  
  if (spreadTightened > CONFIG.spreadTightenThreshold && liquidity > CONFIG.minLiquidity) {
    return {
      signal: 'GO',
      reason: `Spread tightened ${(spreadTightened * 100).toFixed(2)}%`,
      midMove,
      spreadTightened,
      liquidity
    };
  }
  
  return { signal: 'HOLD', reason: 'No signal', midMove, spreadTightened, liquidity };
}

// Format tick for logging
function formatTick(market, signal, actionTaken = null) {
  return {
    timestamp: new Date().toISOString(),
    marketId: market.id,
    tokenId: market.tokens?.[0]?.token_id || null,
    question: market.question?.substring(0, 50) + '...',
    bestBid: parseFloat(market.bestBid || 0),
    bestAsk: parseFloat(market.bestAsk || 0),
    mid: (parseFloat(market.bestBid || 0) + parseFloat(market.bestAsk || 0)) / 2,
    spread: parseFloat(market.bestAsk || 0) - parseFloat(market.bestBid || 0),
    spreadPercent: market.bestBid > 0 ? 
      ((market.bestAsk - market.bestBid) / market.bestBid * 100).toFixed(2) : 'N/A',
    volume: parseFloat(market.volume || 0),
    liquidity: parseFloat(market.liquidity || 0),
    signal: signal.signal,
    signalReason: signal.reason,
    actionTaken: actionTaken || 'none'
  };
}

// Main polling loop
class GammaPoller {
  constructor(watchlist) {
    this.watchlist = watchlist;  // Array of market IDs
    this.previousData = new Map();
    this.errorCount = 0;
    this.backoffIndex = 0;
    this.isRunning = false;
    this.hotMode = false;
  }
  
  async poll() {
    try {
      const markets = await fetchGammaMarkets(this.watchlist);
      this.errorCount = 0;
      this.backoffIndex = 0;
      
      for (const market of markets) {
        const prev = this.previousData.get(market.id);
        const signal = computeSignal(prev, market);
        
        // Log tick
        const tick = formatTick(market, signal);
        log('TICK', `Market ${market.id}`, tick);
        
        // Store for next comparison
        this.previousData.set(market.id, {
          id: market.id,
          bestBid: parseFloat(market.bestBid || 0),
          bestAsk: parseFloat(market.bestAsk || 0),
          volume: parseFloat(market.volume || 0),
          timestamp: Date.now()
        });
        
        // Execute if signal is GO/BUY/SELL
        if (signal.signal !== 'HOLD') {
          log('SIGNAL', `${signal.signal} triggered for ${market.id}`, signal);
          // Would call Bankr execution here
          // await executeViaBankr(market, signal);
        }
      }
    } catch (err) {
      this.errorCount++;
      log('ERROR', `Poll failed (error ${this.errorCount}/${CONFIG.maxErrorsBeforePause})`, err.message);
      
      if (this.errorCount >= CONFIG.maxErrorsBeforePause) {
        log('CRITICAL', 'Max errors reached - pausing execution', null);
        this.pause();
        return;
      }
      
      // Increase backoff
      if (this.backoffIndex < CONFIG.errorBackoff.length - 1) {
        this.backoffIndex++;
      }
    }
    
    // Schedule next poll
    const interval = this.hotMode ? 
      CONFIG.hotModeIntervalMs : 
      CONFIG.errorBackoff[this.backoffIndex];
    
    if (this.isRunning) {
      setTimeout(() => this.poll(), interval);
    }
  }
  
  start() {
    this.isRunning = true;
    log('INFO', 'Gamma poller started', { 
      watchlistSize: this.watchlist.length,
      interval: CONFIG.pollIntervalMs 
    });
    this.poll();
  }
  
  pause() {
    this.isRunning = false;
    log('INFO', 'Gamma poller paused', null);
  }
  
  setHotMode(enabled) {
    this.hotMode = enabled;
    log('INFO', `Hot mode ${enabled ? 'enabled' : 'disabled'}`, null);
  }
}

// CLI
const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log(`
Gamma Poller - Real-time pricing via API polling

Usage:
  node gamma-poller.js <market_id_1> <market_id_2> ...
  node gamma-poller.js --watchlist-file path/to/watchlist.json
  
Options:
  --hot-mode    Poll every 5s instead of 10s
  --help        Show this help

Example:
  node gamma-poller.js 1299197 1299204
`);
  process.exit(0);
}

// Parse watchlist
let watchlist = [];
if (args.includes('--watchlist-file')) {
  const fileIndex = args.indexOf('--watchlist-file') + 1;
  const filePath = args[fileIndex];
  try {
    const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    watchlist = data.marketIds || data;
  } catch (e) {
    console.error('Failed to load watchlist:', e.message);
    process.exit(1);
  }
} else {
  watchlist = args.filter(a => !a.startsWith('--'));
}

if (watchlist.length === 0) {
  console.error('No market IDs provided. Use --help for usage.');
  process.exit(1);
}

// Start poller
const poller = new GammaPoller(watchlist);
if (args.includes('--hot-mode')) {
  poller.setHotMode(true);
}
poller.start();

// Graceful shutdown
process.on('SIGINT', () => {
  log('INFO', 'Shutting down poller...', null);
  poller.pause();
  process.exit(0);
});