#!/usr/bin/env node
/**
 * telegram-commands.js - Telegram Bot Command Handler (Hardened)
 * 
 * Security features:
 * - User ID authentication (whitelist only)
 * - Rate limiting (10 commands/minute)
 * - Input validation (command whitelist)
 * - Audit logging
 * 
 * Commands:
 * /status - Show portfolio summary
 * /positions - Detailed positions with P&L
 * /startbot - Start dip-buyer monitoring
 * /stopbot - Stop dip-buyer monitoring
 * /scan - Run temperature market scan
 * /profit - Show profit/loss alerts
 * /edge - Check for edge opportunities
 * /help - Show all commands
 */

const { execSync, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const winston = require('winston');
const DailyRotateFile = require('winston-daily-rotate-file');

// Load environment from .env file
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const ROOT = path.join(__dirname, '..');
const DEFAULT_STATE_DIR = fs.existsSync('/state') ? '/state' : path.join(ROOT, 'state');
let STATE_DIR = process.env.WEATHERCLAW_STATE_DIR || process.env.STATE_DIR || DEFAULT_STATE_DIR;
const STATE_FILE = path.join(STATE_DIR, 'positions.json');
try {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.accessSync(STATE_DIR, fs.constants.W_OK);
} catch {
  STATE_DIR = path.join(ROOT, 'state');
  fs.mkdirSync(STATE_DIR, { recursive: true });
}

// Configure Winston logger with rotation
const logger = winston.createLogger({
  level: 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.json()
  ),
  transports: [
    new DailyRotateFile({
      filename: path.join(ROOT, 'logs', 'commands-%DATE%.log'),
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

// Also log to console in development
if (process.env.NODE_ENV !== 'production') {
  logger.add(new winston.transports.Console({
    format: winston.format.simple()
  }));
}

// Security config
const AUTHORIZED_USER_ID = process.env.AUTHORIZED_USER_ID;
const RATE_LIMIT_PER_MINUTE = parseInt(process.env.RATE_LIMIT_PER_MINUTE) || 10;

// Valid commands whitelist
const VALID_COMMANDS = [
  'status', 'positions', 'profit', 'edge', 'help',
  'startbot', 'stopbot', 'scan'
];

// ============ SECURITY FUNCTIONS ============

function isAuthorizedUser(userId) {
  if (!AUTHORIZED_USER_ID) {
    console.error('SECURITY: AUTHORIZED_USER_ID not set');
    return false;
  }
  return userId.toString() === AUTHORIZED_USER_ID.toString();
}

function checkRateLimit(userId) {
  const rateFile = path.join(STATE_DIR, 'rate-limits.json');
  const now = Date.now();
  const windowMs = 60000;
  
  let rateData = {};
  try {
    if (fs.existsSync(rateFile)) rateData = JSON.parse(fs.readFileSync(rateFile, 'utf8'));
  } catch {}
  
  const userData = rateData[userId] || { count: 0, windowStart: now };
  
  if (now - userData.windowStart > windowMs) {
    userData.count = 0;
    userData.windowStart = now;
  }
  
  const allowed = userData.count < RATE_LIMIT_PER_MINUTE;
  if (allowed) userData.count++;
  
  rateData[userId] = userData;
  try {
    fs.writeFileSync(rateFile, JSON.stringify(rateData, null, 2));
  } catch {}
  
  return { allowed, remaining: RATE_LIMIT_PER_MINUTE - userData.count };
}

function validateCommand(cmd) {
  if (!cmd || typeof cmd !== 'string') return { valid: false, error: 'Invalid command type' };
  const sanitized = cmd.toLowerCase().trim().replace(/[^a-z0-9_-]/g, '');
  if (!sanitized || sanitized.length > 50) return { valid: false, error: 'Invalid command' };
  if (!VALID_COMMANDS.includes(sanitized)) return { valid: false, error: `Unknown command: ${sanitized}` };
  return { valid: true, command: sanitized };
}

function securityCheck(userId, command) {
  // Auth check
  if (!isAuthorizedUser(userId)) {
    logSecurity('UNAUTHORIZED', { userId, command });
    return { allowed: false, error: '⛔ Unauthorized. Your user ID is not whitelisted.' };
  }
  
  // Rate limit check
  const rateCheck = checkRateLimit(userId);
  if (!rateCheck.allowed) {
    logSecurity('RATE_LIMIT', { userId, command });
    return { allowed: false, error: '⏱️ Rate limit exceeded. Wait 1 minute.' };
  }
  
  // Validation
  const validation = validateCommand(command);
  if (!validation.valid) {
    logSecurity('VALIDATION_FAIL', { userId, command });
    return { allowed: false, error: `❌ ${validation.error}` };
  }
  
  return { allowed: true, command: validation.command, remaining: rateCheck.remaining };
}

// ============ LOGGING ============

function log(msg) {
  logger.info(msg);
  console.log(`[${new Date().toISOString()}] ${msg}`);
}

function logSecurity(event, details) {
  logger.warn({ event, details, type: 'security' });
}

// ============ COMMAND HANDLERS ============

function loadPositions() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return { positions: [], summary: {} };
  }
}

function formatCurrency(val) {
  return `$${parseFloat(val).toFixed(2)}`;
}

function formatPercent(val) {
  return `${parseFloat(val).toFixed(1)}%`;
}

const commands = {
  status: () => {
    const data = loadPositions();
    const summary = data.summary || {};
    
    return `🌩️ **WeatherClaw Status**

💰 Portfolio Summary:
• Total Deployed: ${formatCurrency(summary.totalDeployed || 0)}
• Realized P&L: ${formatCurrency(summary.totalRealizedPnL || 0)}
• Unrealized P&L: ${formatCurrency(summary.totalUnrealizedPnL || 0)}
• Total Return: ${formatPercent(summary.totalReturnPercent || 0)}
• Bankroll: ${formatCurrency(summary.bankrollRemaining || 200)}

📊 Positions: ${data.positions?.length || 0} open
⏱️ Last Updated: ${summary.lastUpdated?.split('T')[0] || 'N/A'}`;
  },

  positions: () => {
    const data = loadPositions();
    let msg = `🎯 **Open Positions**\n\n`;
    
    for (const pos of data.positions || []) {
      const pnl = pos.unrealizedPnL || 0;
      const ret = pos.returnPercent || 0;
      const emoji = ret >= 0 ? '🟢' : '🔴';
      
      msg += `${emoji} **${pos.marketTitle?.substring(0, 30)}...**\n`;
      msg += `   Size: ${formatCurrency(pos.sizeUSD)} | Entry: ${pos.entryPrice?.toFixed(3)}¢\n`;
      msg += `   Current: ${pos.currentMid?.toFixed(3)}¢ | P&L: ${formatCurrency(pnl)} (${formatPercent(ret)})\n\n`;
    }
    
    return msg;
  },

  startbot: () => {
    try {
      const check = execSync('ps aux | grep dip-buyer-bot.py | grep -v grep', { encoding: 'utf8' });
      if (check) return '⚠️ Dip-buyer bot is already running!';
    } catch {}
    
    try {
      spawn('python3', [path.join(ROOT, 'scripts', 'dip-buyer-bot.py')], {
        detached: true, stdio: 'ignore'
      }).unref();
      
      return `✅ **Dip-Buyer Bot Started**

Monitoring:
• 10s dip detection (-15% threshold)
• 10min profit alerts (+20% / -30%)
• Logs: logs/dip-buyer.log`;
    } catch (err) {
      return `❌ Failed to start bot: ${err.message}`;
    }
  },

  stopbot: () => {
    try {
      execSync('pkill -f dip-buyer-bot.py');
      return '✅ **Dip-Buyer Bot Stopped**\n\nMonitoring paused. Use /startbot to resume.';
    } catch {
      return '⚠️ Bot was not running.';
    }
  },

  scan: () => {
    try {
      execSync(`cd ${ROOT} && python3 scripts/hourly-scan.py`, { timeout: 30000 });
      return '🔍 **Scan Complete**\n\nCheck logs/hourly-scan.log for results.';
    } catch {
      return '⚠️ Scan failed. Check logs for details.';
    }
  },

  profit: () => {
    const data = loadPositions();
    const total = (data.summary?.totalRealizedPnL || 0) + (data.summary?.totalUnrealizedPnL || 0);
    
    return `💰 **Profit Summary**

📈 Realized: ${formatCurrency(data.summary?.totalRealizedPnL || 0)}
📊 Unrealized: ${formatCurrency(data.summary?.totalUnrealizedPnL || 0)}
💵 **Total P&L: ${formatCurrency(total)}**

🎯 Targets:
• +30% → Sell 50%
• +45% → Sell 75%
• -30% → Stop loss`;
  },

  edge: () => {
    return `🎯 **Edge Check**

Current Opportunities:
• Buenos Aires 32°C (Feb 12)
• Atlanta 58-59°F (Feb 12)

Use /scan for fresh edge analysis.

🧠 Entry Rules:
• Min edge: 20%
• Enter on dips (-15% from high)
• Size: $2-5 per trade`;
  },

  help: () => {
    return `🌩️ **WeatherClaw Commands**

/status - Portfolio summary
/positions - Detailed positions
/profit - P&L breakdown
/edge - Edge opportunities

/startbot - Start monitoring
/stopbot - Stop monitoring
/scan - Run market scan

/help - Show this menu

🔒 _Authorized users only. Rate limit: ${RATE_LIMIT_PER_MINUTE}/min_`;
  }
};

// ============ MAIN ENTRY ============

function main() {
  const args = process.argv.slice(2);
  
  // Get user ID from environment (set by OpenClaw) or args
  const userId = process.env.TELEGRAM_USER_ID || args[1];
  const command = args[0];
  
  if (!userId) {
    console.log('❌ Error: User ID not provided');
    process.exit(1);
  }
  
  if (!command) {
    console.log(commands.help());
    process.exit(0);
  }
  
  // Security check
  const security = securityCheck(userId, command);
  if (!security.allowed) {
    console.log(security.error);
    process.exit(1);
  }
  
  // Execute command
  const fn = commands[security.command];
  if (fn) {
    log(`CMD_EXEC: user=${userId} cmd=${security.command}`);
    console.log(fn());
  } else {
    console.log(`❓ Unknown command: /${command}`);
  }
}

main();