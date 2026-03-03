#!/usr/bin/env node
/**
 * wealth-dashboard.js - Daily/Weekly wealth report
 * Shows cumulative profits from autonomous trading
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DEFAULT_STATE_DIR = fs.existsSync('/state') ? '/state' : path.join(ROOT, 'state');
let STATE_DIR = process.env.WEATHERCLAW_STATE_DIR || process.env.STATE_DIR || DEFAULT_STATE_DIR;
const STATE_FILE = path.join(STATE_DIR, 'autonomous-state.json');
const LOG_FILE = path.join(ROOT, 'logs', 'autonomous.log');
try {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.accessSync(STATE_DIR, fs.constants.W_OK);
} catch {
  STATE_DIR = path.join(ROOT, 'state');
  fs.mkdirSync(STATE_DIR, { recursive: true });
}

function loadState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return { positions: [], total_trades: 0, total_pnl: 0 };
  }
}

function generateDashboard() {
  const state = loadState();
  const positions = state.positions || [];
  
  // Calculate stats
  const totalDeployed = positions.reduce((sum, p) => sum + (p.size || 0), 0);
  const totalTrades = state.total_trades || 0;
  const daysRunning = state.started_at ? 
    Math.floor((Date.now() - new Date(state.started_at)) / (1000 * 60 * 60 * 24)) : 0;
  
  // Read last 24h of log for activity
  let recentTrades = 0;
  try {
    const log = fs.readFileSync(LOG_FILE, 'utf8');
    const lines = log.split('\n').filter(l => l.includes('EXECUTING'));
    recentTrades = lines.length;
  } catch {}
  
  const dashboard = `
╔══════════════════════════════════════════════════════════╗
║          🌩️ WEATHERCLAW WEALTH DASHBOARD 🌩️             ║
╚══════════════════════════════════════════════════════════╝

📅 Report: ${new Date().toLocaleDateString()}
⏱️  Running: ${daysRunning} days

💰 PERFORMANCE:
   Total Trades: ${totalTrades}
   Active Positions: ${positions.length}
   Capital Deployed: $${totalDeployed.toFixed(2)}
   Recent Activity (24h): ${recentTrades} trades

📊 POSITIONS:
${positions.map(p => `   • ${p.question?.substring(0, 40)}... $${p.size} @ ${p.entry_price?.toFixed(3)}¢`).join('\n') || '   None active'}

🤖 STATUS: ${positions.length > 0 ? '✅ TRADING' : '⏳ SCANNING'}

💡 Next Update: Daily at 8am
   Logs: tail -f logs/autonomous.log

═══════════════════════════════════════════════════════════
💤 Set and Forget Mode: ACTIVE
   Making money while you sleep...
═══════════════════════════════════════════════════════════
`;
  
  console.log(dashboard);
  
  // Save to file for Telegram bot to read
  fs.writeFileSync(path.join(ROOT, 'logs', 'dashboard.txt'), dashboard);
}

generateDashboard();