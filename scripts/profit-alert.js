#!/usr/bin/env node
/**
 * profit-alert.js - Automated profit-taking alerts
 * Monitors positions and alerts at +30%, +45%, and stop-loss levels
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DEFAULT_STATE_DIR = fs.existsSync('/state') ? '/state' : path.join(ROOT, 'state');
let STATE_DIR = process.env.WEATHERCLAW_STATE_DIR || process.env.STATE_DIR || DEFAULT_STATE_DIR;
const POSITIONS_FILE = path.join(STATE_DIR, 'positions.json');
const STRATEGY_FILE = path.join(ROOT, 'config', 'weather-swing-strategy.json');
const LOG_FILE = path.join(ROOT, 'logs', 'profit-alerts.log');
try {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.accessSync(STATE_DIR, fs.constants.W_OK);
} catch {
  STATE_DIR = path.join(ROOT, 'state');
  fs.mkdirSync(STATE_DIR, { recursive: true });
}

// Ensure log directory
const logDir = path.dirname(LOG_FILE);
if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });

function log(level, msg, data) {
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    message: msg,
    data
  };
  console.log(JSON.stringify(entry));
  fs.appendFileSync(LOG_FILE, JSON.stringify(entry) + '\n');
}

function checkAlerts() {
  try {
    const positions = JSON.parse(fs.readFileSync(POSITIONS_FILE, 'utf8'));
    const strategy = JSON.parse(fs.readFileSync(STRATEGY_FILE, 'utf8'));
    
    for (const pos of positions.positions) {
      const returnPct = pos.returnPercent;
      const pnl = pos.unrealizedPnL;
      
      // Alert levels
      if (returnPct >= 45) {
        log('ALERT', `🎯 +45% TARGET HIT: ${pos.marketTitle}`, {
          marketId: pos.marketId,
          returnPercent: returnPct,
          unrealizedPnL: pnl,
          action: 'Sell 75% per strategy',
          urgency: 'HIGH'
        });
      } else if (returnPct >= 30) {
        log('ALERT', `📈 +30% LEVEL: ${pos.marketTitle}`, {
          marketId: pos.marketId,
          returnPercent: returnPct,
          unrealizedPnL: pnl,
          action: 'Sell 50% per strategy',
          urgency: 'MEDIUM'
        });
      } else if (returnPct <= -10) {
        log('ALERT', `🛑 STOP LOSS: ${pos.marketTitle}`, {
          marketId: pos.marketId,
          returnPercent: returnPct,
          unrealizedPnL: pnl,
          action: 'Check forecast - exit if shifted >10%',
          urgency: 'HIGH'
        });
      }
    }
    
    log('INFO', 'Alert check complete', { positionsChecked: positions.positions.length });
  } catch (err) {
    log('ERROR', 'Failed to check alerts', err.message);
  }
}

// Run immediately
checkAlerts();

// Run every 10 minutes if --watch flag
if (process.argv.includes('--watch')) {
  setInterval(checkAlerts, 10 * 60 * 1000);
  log('INFO', 'Profit alert watcher started', { interval: '10 minutes' });
}