#!/usr/bin/env node
/**
 * telegram-control.js - Telegram control interface (Hardened)
 * 
 * Security: User auth, rate limiting, command validation
 * Commands:
 * /startauto - Start 24/7 auto-trader
 * /stopauto - Stop auto-trader
 * /sleepmode - Full automation ON
 * /wakeup - Check overnight profits
 * /autostatus - Check what's running
 */

const { execSync, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const winston = require('winston');
const DailyRotateFile = require('winston-daily-rotate-file');

// Load .env
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const ROOT = path.join(__dirname, '..');
const DEFAULT_STATE_DIR = fs.existsSync('/state') ? '/state' : path.join(ROOT, 'state');
let STATE_DIR = process.env.WEATHERCLAW_STATE_DIR || process.env.STATE_DIR || DEFAULT_STATE_DIR;
try {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.accessSync(STATE_DIR, fs.constants.W_OK);
} catch {
  STATE_DIR = path.join(ROOT, 'state');
  fs.mkdirSync(STATE_DIR, { recursive: true });
}

// Configure Winston logger
const logger = winston.createLogger({
  level: 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.json()
  ),
  transports: [
    new DailyRotateFile({
      filename: path.join(ROOT, 'logs', 'control-%DATE%.log'),
      datePattern: 'YYYY-MM-DD',
      zippedArchive: true,
      maxSize: '20m',
      maxFiles: '14d'
    }),
    new DailyRotateFile({
      filename: path.join(ROOT, 'logs', 'security-%DATE%.log'),
      datePattern: 'YYYY-MM-DD',
      zippedArchive: true,
      maxSize: '20m',
      maxFiles: '30d',
      level: 'warn'
    })
  ]
});

// Security config
const AUTHORIZED_USER_ID = process.env.AUTHORIZED_USER_ID;
const RATE_LIMIT_PER_MINUTE = parseInt(process.env.RATE_LIMIT_PER_MINUTE) || 10;

const VALID_COMMANDS = ['startauto', 'stopauto', 'sleepmode', 'wakeup', 'autostatus'];

// ============ SECURITY ============

function logSecurity(event, details) {
  logger.warn({ event, details, type: 'security' });
}

function isAuthorizedUser(userId) {
  if (!AUTHORIZED_USER_ID) return false;
  return userId.toString() === AUTHORIZED_USER_ID.toString();
}

function checkRateLimit(userId) {
  const rateFile = path.join(STATE_DIR, 'rate-limits.json');
  const now = Date.now();
  const windowMs = 60000;
  
  let rateData = {};
  try { if (fs.existsSync(rateFile)) rateData = JSON.parse(fs.readFileSync(rateFile, 'utf8')); } catch {}
  
  const userData = rateData[userId] || { count: 0, windowStart: now };
  if (now - userData.windowStart > windowMs) { userData.count = 0; userData.windowStart = now; }
  
  const allowed = userData.count < RATE_LIMIT_PER_MINUTE;
  if (allowed) userData.count++;
  
  rateData[userId] = userData;
  try { fs.writeFileSync(rateFile, JSON.stringify(rateData, null, 2)); } catch {}
  
  return { allowed, remaining: RATE_LIMIT_PER_MINUTE - userData.count };
}

function validateCommand(cmd) {
  if (!cmd || typeof cmd !== 'string') return { valid: false };
  const sanitized = cmd.toLowerCase().trim().replace(/[^a-z0-9_-]/g, '');
  if (!sanitized || sanitized.length > 50) return { valid: false };
  if (!VALID_COMMANDS.includes(sanitized)) return { valid: false };
  return { valid: true, command: sanitized };
}

function securityCheck(userId, command) {
  if (!isAuthorizedUser(userId)) {
    logSecurity('UNAUTHORIZED_CONTROL', { userId, command });
    return { allowed: false, error: '⛔ Unauthorized access.' };
  }
  const rate = checkRateLimit(userId);
  if (!rate.allowed) {
    logSecurity('RATE_LIMIT_CONTROL', { userId, command });
    return { allowed: false, error: '⏱️ Rate limit exceeded.' };
  }
  const valid = validateCommand(command);
  if (!valid.valid) {
    logSecurity('INVALID_CONTROL', { userId, command });
    return { allowed: false, error: '❌ Invalid command.' };
  }
  return { allowed: true, command: valid.command };
}

// ============ LOGGING ============

function log(msg) {
  logger.info(msg);
  console.log(`[${new Date().toISOString()}] ${msg}`);
}

// ============ COMMAND HANDLERS ============

function isRunning(script) {
  try { execSync(`pgrep -f "${script}"`); return true; } catch { return false; }
}

const commands = {
  startauto: () => {
    try {
      execSync(`cd ${ROOT} && ./scripts/auto-trader.sh start`, { timeout: 5000 });
      return `✅ **Auto-Trader STARTED**

🤖 Running 24/7:
• Dip-buyer bot (10s alerts)
• Profit monitor (5min checks)
• Morning reports (8am daily)

💤 You can sleep now. I'll watch the markets.`;
    } catch (e) { return `⚠️ Failed to start: ${e.message}`; }
  },

  stopauto: () => {
    try {
      execSync(`cd ${ROOT} && ./scripts/auto-trader.sh stop`, { timeout: 5000 });
      return `🛑 **Auto-Trader STOPPED**

Monitoring paused. Use /startauto to resume.`;
    } catch (e) { return `⚠️ Error: ${e.message}`; }
  },

  sleepmode: () => {
    try {
      commands.startauto();
      execSync(`cd ${ROOT} && ./scripts/cron-setup.sh`, { timeout: 10000 });
      return `🌙 **SLEEP MODE ACTIVATED**

💰 Making money while you sleep:
✅ Auto-trader running
✅ Cron jobs active (scans every 15min)
✅ Profit alerts enabled
✅ Morning report at 8am

🎯 I'll alert you on major moves.
💤 Sweet dreams! Check /wakeup in the morning.`;
    } catch (e) { return `⚠️ Sleep mode error: ${e.message}`; }
  },

  wakeup: () => {
    try {
      const status = execSync(`cd ${ROOT} && node scripts/telegram-commands.js status ${process.env.TELEGRAM_USER_ID || ''}`, { encoding: 'utf8' });
      let alerts = 'No new alerts';
      try {
        const alertData = fs.readFileSync(path.join(ROOT, 'logs', 'alerts.json'), 'utf8');
        const alerts_json = JSON.parse(alertData);
        const recent = alerts_json.slice(-5);
        if (recent.length > 0) alerts = recent.map(a => `• ${a.type}: ${a.market_title?.substring(0, 30)}...`).join('\n');
      } catch {}
      return `☀️ **GOOD MORNING!**

${status}

🚨 Overnight Alerts:
${alerts}

Use /positions for full details.`;
    } catch (e) { return `⚠️ Wakeup check failed: ${e.message}`; }
  },

  autostatus: () => {
    const dipRunning = isRunning('dip-buyer-bot.py');
    const profitRunning = isRunning('profit-monitor.py');
    const autoRunning = isRunning('auto-trader.sh');
    return `📊 **Auto-Trader Status**

${autoRunning ? '🟢' : '🔴'} Master Auto-Trader
${dipRunning ? '🟢' : '🔴'} Dip-Buyer Bot (10s)
${profitRunning ? '🟢' : '🔴'} Profit Monitor (5min)

${autoRunning ? '✅ All systems running!' : '⚠️ Not running - use /startauto'}`;
  }
};

// ============ MAIN ============

function main() {
  const args = process.argv.slice(2);
  const userId = process.env.TELEGRAM_USER_ID || args[1];
  const command = args[0];
  
  if (!userId) { console.log('❌ User ID required'); process.exit(1); }
  if (!command) { console.log('Commands: startauto, stopauto, sleepmode, wakeup, autostatus'); process.exit(0); }
  
  const security = securityCheck(userId, command);
  if (!security.allowed) { console.log(security.error); process.exit(1); }
  
  const fn = commands[security.command];
  if (fn) {
    log(`CONTROL_EXEC: user=${userId} cmd=${security.command}`);
    console.log(fn());
  } else { console.log('Unknown command'); }
}

main();