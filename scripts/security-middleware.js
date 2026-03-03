#!/usr/bin/env node
/**
 * security-middleware.js - Authentication, rate limiting, and validation
 * 
 * Usage: Import and wrap command handlers
 * const { authMiddleware, rateLimitMiddleware, validateCommand } = require('./security-middleware');
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DEFAULT_STATE_DIR = fs.existsSync('/state') ? '/state' : path.join(ROOT, 'state');
let STATE_DIR = process.env.WEATHERCLAW_STATE_DIR || process.env.STATE_DIR || DEFAULT_STATE_DIR;
const RATE_LIMIT_FILE = path.join(STATE_DIR, 'rate-limits.json');
try {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.accessSync(STATE_DIR, fs.constants.W_OK);
} catch {
  STATE_DIR = path.join(ROOT, 'state');
  fs.mkdirSync(STATE_DIR, { recursive: true });
}

// Load config from environment
const AUTHORIZED_USER_ID = process.env.AUTHORIZED_USER_ID;
const RATE_LIMIT_PER_MINUTE = parseInt(process.env.RATE_LIMIT_PER_MINUTE) || 10;

// Valid commands
const VALID_COMMANDS = [
  'status', 'positions', 'profit', 'edge', 'help',
  'startbot', 'stopbot', 'scan',
  'startauto', 'stopauto', 'sleepmode', 'wakeup', 'autostatus'
];

/**
 * Check if user is authorized
 */
function isAuthorizedUser(userId) {
  if (!AUTHORIZED_USER_ID) {
    console.error('SECURITY: AUTHORIZED_USER_ID not set in environment');
    return false;
  }
  return userId.toString() === AUTHORIZED_USER_ID.toString();
}

/**
 * Log security events
 */
function logSecurity(event, details) {
  const logFile = path.join(ROOT, 'logs', 'security.log');
  const entry = `[${new Date().toISOString()}] ${event}: ${JSON.stringify(details)}\n`;
  
  // Ensure logs directory exists
  const logDir = path.dirname(logFile);
  if (!fs.existsSync(logDir)) {
    fs.mkdirSync(logDir, { recursive: true });
  }
  
  fs.appendFileSync(logFile, entry);
  console.error(entry.trim());
}

/**
 * Rate limiting check
 * Returns: { allowed: boolean, remaining: number, resetTime: Date }
 */
function checkRateLimit(userId) {
  const now = Date.now();
  const windowMs = 60000; // 1 minute
  
  // Load or initialize rate limit data
  let rateData = {};
  try {
    if (fs.existsSync(RATE_LIMIT_FILE)) {
      rateData = JSON.parse(fs.readFileSync(RATE_LIMIT_FILE, 'utf8'));
    }
  } catch (e) {
    console.error('Rate limit file read error:', e.message);
  }
  
  const userData = rateData[userId] || { count: 0, windowStart: now };
  
  // Reset if window expired
  if (now - userData.windowStart > windowMs) {
    userData.count = 0;
    userData.windowStart = now;
  }
  
  // Check limit
  const allowed = userData.count < RATE_LIMIT_PER_MINUTE;
  const remaining = Math.max(0, RATE_LIMIT_PER_MINUTE - userData.count - 1);
  const resetTime = new Date(userData.windowStart + windowMs);
  
  if (allowed) {
    userData.count++;
  }
  
  // Save updated data
  rateData[userId] = userData;
  try {
    fs.writeFileSync(RATE_LIMIT_FILE, JSON.stringify(rateData, null, 2));
  } catch (e) {
    console.error('Rate limit file write error:', e.message);
  }
  
  return { allowed, remaining, resetTime };
}

/**
 * Validate command input
 * Prevents injection and ensures only known commands run
 */
function validateCommand(cmd) {
  if (!cmd || typeof cmd !== 'string') {
    return { valid: false, error: 'Command must be a string' };
  }
  
  // Sanitize: alphanumeric, hyphen, underscore only
  const sanitized = cmd.toLowerCase().trim().replace(/[^a-z0-9_-]/g, '');
  
  if (sanitized.length === 0 || sanitized.length > 50) {
    return { valid: false, error: 'Invalid command length' };
  }
  
  if (!VALID_COMMANDS.includes(sanitized)) {
    return { valid: false, error: `Unknown command: ${sanitized}` };
  }
  
  return { valid: true, command: sanitized };
}

/**
 * Main security middleware - combines auth + rate limiting + validation
 * Usage: wrap your command handler with this
 */
function securityMiddleware(userId, command) {
  // 1. Authentication
  if (!isAuthorizedUser(userId)) {
    logSecurity('UNAUTHORIZED_ACCESS', { userId, command });
    return {
      allowed: false,
      error: '⛔ Unauthorized. Your user ID is not whitelisted.'
    };
  }
  
  // 2. Rate limiting
  const rateCheck = checkRateLimit(userId);
  if (!rateCheck.allowed) {
    logSecurity('RATE_LIMIT_EXCEEDED', { userId, command });
    return {
      allowed: false,
      error: `⏱️ Rate limit exceeded. Try again at ${rateCheck.resetTime.toLocaleTimeString()}.`
    };
  }
  
  // 3. Input validation
  const validation = validateCommand(command);
  if (!validation.valid) {
    logSecurity('VALIDATION_FAILED', { userId, command, reason: validation.error });
    return {
      allowed: false,
      error: `❌ ${validation.error}`
    };
  }
  
  // All checks passed
  return {
    allowed: true,
    command: validation.command,
    rateRemaining: rateCheck.remaining
  };
}

/**
 * CLI wrapper - extracts user ID from environment and runs security check
 * Use this for OpenClaw integration where user ID is passed via env
 */
function cliSecurityCheck() {
  const userId = process.env.TELEGRAM_USER_ID || process.argv[3];
  const command = process.argv[2];
  
  if (!userId) {
    console.log('❌ Error: User ID required. Set TELEGRAM_USER_ID environment variable.');
    process.exit(1);
  }
  
  const result = securityMiddleware(userId, command);
  
  if (!result.allowed) {
    console.log(result.error);
    process.exit(1);
  }
  
  // Export result for command handler
  return result;
}

module.exports = {
  isAuthorizedUser,
  checkRateLimit,
  validateCommand,
  securityMiddleware,
  cliSecurityCheck,
  logSecurity,
  VALID_COMMANDS
};

// CLI execution
if (require.main === module) {
  cliSecurityCheck();
}