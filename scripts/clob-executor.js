#!/usr/bin/env node
/**
 * clob-executor.js - CLOB-based trade execution
 * 
 * Replaces trade-executor.sh with proper CLOB limit orders
 * Supports: GTC, GTD, dip-buying, batch execution
 * 
 * Usage:
 *   node clob-executor.js --file trade-decisions.json
 *   node clob-executor.js --live (execute real trades)
 *   node clob-executor.js --dry-run (simulate only)
 */

const fs = require('fs');
const path = require('path');
const winston = require('winston');
const {
  placeLimitOrder,
  cancelOrder,
  getOpenOrders,
  OrderType,
  Side
} = require('./clob-client');

require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const ROOT = path.join(__dirname, '..');
const DEFAULT_STATE_DIR = fs.existsSync('/state') ? '/state' : path.join(ROOT, 'state');
let STATE_DIR = process.env.WEATHERCLAW_STATE_DIR || process.env.STATE_DIR || DEFAULT_STATE_DIR;
const statePath = (...parts) => path.join(STATE_DIR, ...parts);
try {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.accessSync(STATE_DIR, fs.constants.W_OK);
} catch {
  STATE_DIR = path.join(ROOT, 'state');
  fs.mkdirSync(STATE_DIR, { recursive: true });
}

// Logger
const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.json()
  ),
  transports: [
    new winston.transports.File({ 
      filename: path.join(ROOT, 'logs', 'clob-executor.log'),
      maxsize: 20000000,
      maxFiles: 14
    }),
    new winston.transports.Console({ format: winston.format.simple() })
  ]
});

// Risk configuration
const RISK_CONFIG = {
  maxExposureUSD: parseInt(process.env.MAX_EXPOSURE_USD) || 60,
  maxTradeSizeUSD: parseInt(process.env.MAX_TRADE_SIZE_USD) || 10,
  maxPositions: parseInt(process.env.MAX_POSITIONS) || 3,
  minEdgePercent: parseInt(process.env.MIN_EDGE_PERCENT) || 20
};

// State file
const STATE_FILE = statePath('clob-positions.json');

function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    }
  } catch (e) {
    logger.error('Failed to load state', { error: e.message });
  }
  return { positions: [], orders: [], totalExposure: 0 };
}

function saveState(state) {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
  } catch (e) {
    logger.error('Failed to save state', { error: e.message });
  }
}

// Check risk limits before executing
function checkRiskLimits(trade, state) {
  const currentExposure = state.totalExposure || 0;
  const openPositions = state.positions?.length || 0;
  
  if (currentExposure + trade.size > RISK_CONFIG.maxExposureUSD) {
    return { 
      allowed: false, 
      reason: `Exposure limit: $${currentExposure} + $${trade.size} > $${RISK_CONFIG.maxExposureUSD}` 
    };
  }
  
  if (trade.size > RISK_CONFIG.maxTradeSizeUSD) {
    return { 
      allowed: false, 
      reason: `Trade size $${trade.size} exceeds max $${RISK_CONFIG.maxTradeSizeUSD}` 
    };
  }
  
  if (openPositions >= RISK_CONFIG.maxPositions) {
    return { 
      allowed: false, 
      reason: `Position limit: ${openPositions} >= ${RISK_CONFIG.maxPositions}` 
    };
  }
  
  if (trade.edgePercent < RISK_CONFIG.minEdgePercent) {
    return { 
      allowed: false, 
      reason: `Edge ${trade.edgePercent}% < min ${RISK_CONFIG.minEdgePercent}%` 
    };
  }
  
  return { allowed: true };
}

/**
 * Execute a single trade via CLOB
 */
async function executeTrade(trade, dryRun = true) {
  const { tokenId, side, price, size, marketId, marketTitle, edgePercent } = trade;
  
  logger.info('Executing trade', { 
    market: marketTitle, 
    side, 
    price, 
    size, 
    edge: edgePercent,
    dryRun 
  });
  
  if (dryRun) {
    return {
      success: true,
      dryRun: true,
      orderId: `SIMULATED_${Date.now()}`,
      hash: `0xSIM_${Math.random().toString(36).substring(2, 10)}`,
      status: 'simulated',
      tokenId,
      side,
      price,
      size,
      marketId,
      marketTitle,
      edgePercent,
      timestamp: new Date().toISOString()
    };
  }
  
  try {
    const result = await placeLimitOrder(
      tokenId,
      side,
      price,
      size,
      OrderType.GTC
    );
    
    return {
      success: true,
      dryRun: false,
      ...result,
      marketId,
      marketTitle,
      edgePercent
    };
  } catch (err) {
    logger.error('Trade execution failed', { 
      market: marketTitle, 
      error: err.message 
    });
    return {
      success: false,
      error: err.message,
      marketId,
      marketTitle,
      timestamp: new Date().toISOString()
    };
  }
}

/**
 * Execute batch of trades (top 3 by edge)
 */
async function executeBatch(trades, dryRun = true) {
  const state = loadState();
  
  // Sort by edge, take top 3
  const sorted = trades
    .sort((a, b) => b.edgePercent - a.edgePercent)
    .slice(0, 3);
  
  logger.info('Batch execution', { 
    total: trades.length, 
    executing: sorted.length, 
    dryRun 
  });
  
  const results = {
    executed: [],
    skipped: [],
    errors: [],
    totalExposure: state.totalExposure,
    dryRun,
    timestamp: new Date().toISOString()
  };
  
  for (const trade of sorted) {
    // Risk check
    const riskCheck = checkRiskLimits(trade, state);
    if (!riskCheck.allowed) {
      logger.warn('Trade skipped - risk limit', { 
        market: trade.marketTitle, 
        reason: riskCheck.reason 
      });
      results.skipped.push({ ...trade, skipReason: riskCheck.reason });
      continue;
    }
    
    // Execute
    const result = await executeTrade(trade, dryRun);
    
    if (result.success) {
      results.executed.push(result);
      
      if (!dryRun) {
        // Update state
        state.positions.push({
          orderId: result.orderId,
          marketId: trade.marketId,
          marketTitle: trade.marketTitle,
          tokenId: trade.tokenId,
          side: trade.side,
          price: trade.price,
          size: trade.size,
          status: 'open',
          entryTime: new Date().toISOString(),
          edgePercent: trade.edgePercent
        });
        state.totalExposure = (state.totalExposure || 0) + trade.size;
      }
    } else {
      results.errors.push(result);
    }
  }
  
  if (!dryRun) {
    saveState(state);
    results.totalExposure = state.totalExposure;
  }
  
  return results;
}

/**
 * Place dip-buy limit orders (resting orders below current price)
 */
async function placeDipBuyOrders(opportunities, dipPercent = 15, dryRun = true) {
  const results = [];
  
  for (const opp of opportunities) {
    const currentPrice = opp.currentPrice || 50; // Default to 50 cents
    const targetPrice = currentPrice * (1 - dipPercent / 100);
    const maxSpend = Math.min(opp.suggestedSizeUSD || 10, RISK_CONFIG.maxTradeSizeUSD);
    const shares = Math.floor(maxSpend / (targetPrice / 100));
    
    logger.info('Placing dip-buy order', {
      market: opp.marketTitle,
      currentPrice,
      targetPrice,
      dipPercent,
      shares
    });
    
    if (dryRun) {
      results.push({
        success: true,
        dryRun: true,
        marketId: opp.marketId,
        marketTitle: opp.marketTitle,
        tokenId: opp.tokenId,
        side: 'BUY',
        price: targetPrice.toFixed(2),
        size: shares,
        orderType: 'GTC',
        status: 'simulated'
      });
    } else {
      try {
        const result = await placeLimitOrder(
          opp.tokenId,
          'BUY',
          targetPrice,
          shares,
          OrderType.GTC
        );
        results.push({ success: true, ...result });
      } catch (err) {
        results.push({ 
          success: false, 
          error: err.message,
          marketId: opp.marketId 
        });
      }
    }
  }
  
  return results;
}

/**
 * Cancel all open orders (emergency stop)
 */
async function cancelAllOrders() {
  try {
    const orders = await getOpenOrders();
    const results = [];
    
    for (const order of orders) {
      try {
        await cancelOrder(order.id);
        results.push({ orderId: order.id, status: 'cancelled' });
      } catch (err) {
        results.push({ orderId: order.id, status: 'error', error: err.message });
      }
    }
    
    // Clear state
    saveState({ positions: [], orders: [], totalExposure: 0 });
    
    return { success: true, cancelled: results.length, details: results };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

// ============ CLI ============

async function main() {
  const args = process.argv.slice(2);
  const dryRun = !args.includes('--live');
  const fileIndex = args.indexOf('--file');
  const inputFile = fileIndex >= 0 ? args[fileIndex + 1] : null;
  
  // Check execution provider
  const provider = process.env.EXECUTION_PROVIDER || 'clob';
  if (provider !== 'clob') {
    console.error('Warning: EXECUTION_PROVIDER is not set to "clob". Using CLOB anyway.');
  }
  
  try {
    if (args.includes('--cancel-all')) {
      console.log('Cancelling all orders...');
      const result = await cancelAllOrders();
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    
    if (args.includes('--dip-buy')) {
      // Load opportunities from file or stdin
      let opportunities = [];
      if (inputFile) {
        const data = JSON.parse(fs.readFileSync(inputFile, 'utf8'));
        opportunities = data.opportunities || data;
      } else {
        const stdin = fs.readFileSync(0, 'utf8');
        const data = JSON.parse(stdin);
        opportunities = data.opportunities || data;
      }
      
      const results = await placeDipBuyOrders(opportunities, 15, dryRun);
      console.log(JSON.stringify({ 
        mode: dryRun ? 'DRY_RUN' : 'LIVE',
        orders: results 
      }, null, 2));
      return;
    }
    
    // Default: batch execution
    let trades = [];
    if (inputFile) {
      const data = JSON.parse(fs.readFileSync(inputFile, 'utf8'));
      trades = data.opportunities || data.trades || data;
    } else if (!process.stdin.isTTY) {
      const stdin = fs.readFileSync(0, 'utf8');
      const data = JSON.parse(stdin);
      trades = data.opportunities || data.trades || data;
    }
    
    if (trades.length === 0) {
      console.log(JSON.stringify({ 
        status: 'no_trades', 
        message: 'No trades to execute' 
      }));
      return;
    }
    
    const results = await executeBatch(trades, dryRun);
    console.log(JSON.stringify(results, null, 2));
    
  } catch (err) {
    logger.error('Execution failed', { error: err.message });
    console.error(JSON.stringify({ 
      error: err.message,
      timestamp: new Date().toISOString()
    }, null, 2));
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  executeTrade,
  executeBatch,
  placeDipBuyOrders,
  cancelAllOrders,
  checkRiskLimits,
  loadState,
  saveState
};