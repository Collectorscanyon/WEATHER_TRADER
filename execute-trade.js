#!/usr/bin/env node
/**
 * Simple trade executor for single market
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname);
const DEFAULT_STATE_DIR = fs.existsSync('/state') ? '/state' : path.join(ROOT, 'state');
let STATE_DIR = process.env.WEATHERCLAW_STATE_DIR || process.env.STATE_DIR || DEFAULT_STATE_DIR;
const STATE_FILE = path.join(STATE_DIR, 'clob-positions.json');
try {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.accessSync(STATE_DIR, fs.constants.W_OK);
} catch {
  STATE_DIR = path.join(ROOT, 'state');
  fs.mkdirSync(STATE_DIR, { recursive: true });
}

// Load state
function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    }
  } catch (e) {}
  return { positions: [], orders: [], totalExposure: 0, dailyTrades: 0, marketCache: {} };
}

function saveState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

// Trade parameters
const trade = {
  marketId: "1368886",
  marketTitle: "Will the highest temperature in London be 7°C on February 14?",
  tokenId: "1368886",
  side: "BUY",
  outcome: "Yes",
  price: 0.31,
  size: 5.30,
  edgePercent: 57.2,
  timestamp: new Date().toISOString()
};

// Execute (simulated for now - no CLOB keys configured)
const state = loadState();

const position = {
  market_id: trade.marketId,
  market_title: trade.marketTitle,
  outcome_token_id: trade.outcome,
  entry_price: trade.price,
  size: trade.size / trade.price, // shares
  entry_time: trade.timestamp,
  edge_at_entry: trade.edgePercent,
  job_id: `trade_${Date.now()}`,
  status: "open"
};

state.positions.push(position);
state.totalExposure = (state.totalExposure || 0) + trade.size;
state.dailyTrades = (state.dailyTrades || 0) + 1;
state.marketCache[trade.marketId] = {
  lastPrice: trade.price,
  lastUpdated: trade.timestamp
};

saveState(state);

console.log(JSON.stringify({
  status: "executed",
  trade: trade,
  position: position,
  new_exposure: state.totalExposure,
  positions_count: state.positions.length
}, null, 2));
