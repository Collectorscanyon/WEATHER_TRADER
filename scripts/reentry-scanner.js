#!/usr/bin/env node
/**
 * reentry-scanner.js - Scans for re-entry opportunities after profit-taking
 * Watches for market dips where edge re-expands >10%
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DEFAULT_STATE_DIR = fs.existsSync('/state') ? '/state' : path.join(ROOT, 'state');
let STATE_DIR = process.env.WEATHERCLAW_STATE_DIR || process.env.STATE_DIR || DEFAULT_STATE_DIR;
const POSITIONS_FILE = path.join(STATE_DIR, 'positions.json');
const STRATEGY_FILE = path.join(ROOT, 'config', 'weather-swing-strategy.json');
const LOG_FILE = path.join(ROOT, 'logs', 'reentry-scans.log');
try {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.accessSync(STATE_DIR, fs.constants.W_OK);
} catch {
  STATE_DIR = path.join(ROOT, 'state');
  fs.mkdirSync(STATE_DIR, { recursive: true });
}

function log(level, msg, data) {
  const entry = { timestamp: new Date().toISOString(), level, message: msg, data };
  console.log(JSON.stringify(entry));
  fs.appendFileSync(LOG_FILE, JSON.stringify(entry) + '\n');
}

// Watchlist of markets we've exited partially
const WATCHLIST = [
  { marketId: '1299197', name: 'NYC <2" precip', entryPrice: 0.365, lastExitPrice: 0.51 },
  { marketId: '1299205', name: 'Seattle 3-4" precip', entryPrice: 0.266, lastExitPrice: null }
];

function scanForReentry() {
  log('INFO', 'Scanning for re-entry opportunities...', null);
  
  // Would fetch current market prices via Gamma API
  // Compare to last exit price
  // Alert if price dropped >10% (edge re-expanded)
  
  for (const market of WATCHLIST) {
    // Placeholder - would be actual API call
    log('SCAN', `Checking ${market.name}`, {
      marketId: market.marketId,
      lastExitPrice: market.lastExitPrice,
      reentryThreshold: market.lastExitPrice ? market.lastExitPrice * 0.9 : null,
      status: 'monitoring'
    });
  }
}

scanForReentry();