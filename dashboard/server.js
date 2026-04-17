const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const axios = require('axios');
const crypto = require('crypto');
require('dotenv').config({ path: path.join(__dirname, '.env'), override: true, quiet: true });

// ── P0 SAFETY: Autonomous Trading Kill Switch ──
const AUTONOMOUS_TRADING_ENABLED = String(process.env.AUTONOMOUS_TRADING_ENABLED || 'false') === 'true';
if (!AUTONOMOUS_TRADING_ENABLED) {
  console.error('🚨 AUTONOMOUS TRADING FROZEN — set AUTONOMOUS_TRADING_ENABLED=true in .env to enable live trades');
}

// P2: Daily loss circuit breaker
const DAILY_LOSS_LIMIT_USD = Number(process.env.DAILY_LOSS_LIMIT_USD || 300);
const DAILY_LOSS_LIMIT_PCT = Number(process.env.DAILY_LOSS_LIMIT_PCT || 3); // % of bankroll
let dailyCircuitBreaker = {
  tripped: false,
  trippedAt: null,
  reason: null,
  todayPnl: 0,
  todayTrades: 0
};

function checkDailyCircuitBreaker(bankrollUsd = 1000) {
  if (dailyCircuitBreaker.tripped) {
    return { allowed: false, reason: dailyCircuitBreaker.reason };
  }
  const lossLimitByPct = bankrollUsd * (DAILY_LOSS_LIMIT_PCT / 100);
  const effectiveLimit = Math.min(DAILY_LOSS_LIMIT_USD, lossLimitByPct);
  if (dailyCircuitBreaker.todayPnl <= -effectiveLimit) {
    dailyCircuitBreaker.tripped = true;
    dailyCircuitBreaker.trippedAt = new Date().toISOString();
    dailyCircuitBreaker.reason = `Daily loss limit hit: $${dailyCircuitBreaker.todayPnl.toFixed(2)} (limit: -$${effectiveLimit.toFixed(2)})`;
    console.error(`🔴 CIRCUIT BREAKER: ${dailyCircuitBreaker.reason}`);
    return { allowed: false, reason: dailyCircuitBreaker.reason };
  }
  return { allowed: true, reason: 'ok', todayPnl: dailyCircuitBreaker.todayPnl, limit: effectiveLimit };
}

function recordDailyPnl(pnlUsd) {
  dailyCircuitBreaker.todayPnl += pnlUsd;
  dailyCircuitBreaker.todayTrades += 1;
}

// Reset circuit breaker at midnight
function resetDailyCircuitBreaker() {
  const today = new Date().toISOString().split('T')[0];
  if (dailyCircuitBreaker.trippedAt && !dailyCircuitBreaker.trippedAt.startsWith(today)) {
    dailyCircuitBreaker = { tripped: false, trippedAt: null, reason: null, todayPnl: 0, todayTrades: 0 };
    console.log('🟢 Daily circuit breaker reset for new day');
  }
}
setInterval(resetDailyCircuitBreaker, 60 * 60 * 1000); // check every hour

// P2.5: Paper trading mode
const PAPER_TRADING_MODE = String(process.env.PAPER_TRADING_MODE || 'true') === 'true';
if (PAPER_TRADING_MODE) {
  console.log('📝 PAPER TRADING MODE — all trades simulated, no real orders sent');
}

// Load backtester
let backtester = null;
let brierTracker = null;
try {
  backtester = require('./src/backtester');
  brierTracker = require('./src/brier-tracker');
} catch (e) {
  console.warn('⚠️ Backtester/Brier modules not available:', e.message);
}

// Pass 1: Compliance state (read-only, degrades gracefully if module missing)
let complianceStateModule = null;
try {
  complianceStateModule = require('./src/compliance-state');
} catch (e) {
  // Compliance module unavailable — endpoints return inline fallback
}

function getComplianceSnapshot() {
  if (complianceStateModule) {
    try { return complianceStateModule.getComplianceState(); } catch {}
  }
  // Inline fallback: derive from already-loaded env vars
  const paper = PAPER_TRADING_MODE;
  const live = LIVE_TRADING_ENABLED;
  const dry = DRY_RUN_MODE;
  return {
    executionBackend: String(process.env.EXECUTION_BACKEND || 'bankr').toLowerCase(),
    executionMode: paper ? 'paper' : (dry ? 'dry-run' : (live ? 'live' : 'dry-run')),
    polymarketReadAllowed: String(process.env.POLYMARKET_READ_ALLOWED || 'true').toLowerCase() !== 'false',
    polymarketWriteAllowed: String(process.env.POLYMARKET_WRITE_ALLOWED || 'false').toLowerCase() === 'true',
    region: String(process.env.REGION || 'US').toUpperCase(),
    geoblockStatus: 'write_blocked_us',
    reasonString: 'US-based: Polymarket writes disabled, CLOB reads enabled, Bankr execution active',
    directWritesDisabledByPolicy: true,
    timestamp: new Date().toISOString()
  };
}

const PORT = Number(process.env.DASHBOARD_PORT || 3000);
const HOST = process.env.DASHBOARD_HOST || '0.0.0.0';
const ROOT = __dirname; // /app directory
const STATE_DIR = process.env.WEATHERCLAW_STATE_DIR || path.join(ROOT, 'state');
const LOGS_DIR = path.join(ROOT, 'logs');
const CONFIG_PATH = path.join(ROOT, 'config', 'thresholds.json');
const QUICK_EDGE = path.join(ROOT, 'quick-edge.js');
const POSITIONS_FILE = path.join(STATE_DIR, 'positions.json');
const TRADE_HISTORY_FILE = path.join(STATE_DIR, 'trade-history.json');
const AUTO_STATE_FILE = path.join(STATE_DIR, 'auto-trader-state.json');
const LAST_SCAN_FILE = path.join(STATE_DIR, 'last-scan.json');
const EDGE_HISTORY_FILE = path.join(STATE_DIR, 'edge-history.json');
const EVENTS_FILE = path.join(STATE_DIR, 'events.jsonl');
const MARKET_WATCH_FILE = path.join(STATE_DIR, 'market-watch.json');
const CALIBRATION_FILE = path.join(STATE_DIR, 'confidence-calibration.json');
const RECON_FILE = path.join(STATE_DIR, 'reconciliation.json');
const SOURCE_RELIABILITY_FILE = path.join(STATE_DIR, 'source-reliability.json');
const ML_MODEL_FILE = path.join(STATE_DIR, 'ml-forecaster.json');
const ROOT_ML_MODEL_FILE = path.join(ROOT, 'ml-forecaster.json');
const ROOT_CALIBRATION_FILE = path.join(ROOT, 'confidence-calibration.json');
const ROOT_SOURCE_RELIABILITY_FILE = path.join(ROOT, 'source-reliability.json');
const ROOT_TRAINING_DATA_FILE = path.join(ROOT, 'training-data.json');
const BANKR_OPEN_CACHE_FILE = path.join(STATE_DIR, 'bankr-open-cache.json');
const BANKR_POSITIONS_STATE_FILE = path.join(STATE_DIR, 'bankr-positions-state.json');
const DECISION_LEDGER_FILE = path.join(STATE_DIR, 'decision-ledger.json');
const BANKR_BUDGET_FILE = path.join(STATE_DIR, 'bankr-budget.json');
const RECON_HISTORY_FILE = path.join(STATE_DIR, 'reconciliation-history.json');

const CANONICAL_EXECUTOR = String(process.env.CANONICAL_EXECUTOR || 'dashboard').toLowerCase();
const ENFORCE_CANONICAL_PATH = String(process.env.ENFORCE_CANONICAL_PATH || 'true').toLowerCase() !== 'false';
const LIVE_TRADING_ENABLED = String(process.env.LIVE_TRADING_ENABLED || 'false').toLowerCase() === 'true';
const DRY_RUN_MODE = String(process.env.DRY_RUN || 'true').toLowerCase() !== 'false';
const EXECUTION_ENABLED = LIVE_TRADING_ENABLED && !DRY_RUN_MODE;

const BANKR_DAILY_PROMPT_BUDGET = Number(process.env.BANKR_DAILY_PROMPT_BUDGET || 900);
const BANKR_PROMPT_RESERVE_FOR_TRADES = Number(process.env.BANKR_PROMPT_RESERVE_FOR_TRADES || 200);
const BANKR_BALANCE_CACHE_MS = Number(process.env.BANKR_BALANCE_CACHE_MS || (15 * 60 * 1000));
const BANKR_POSITIONS_CACHE_MS = Number(process.env.BANKR_POSITIONS_CACHE_MS || (10 * 60 * 1000));

const AUTO_SCAN_MS = 5 * 60 * 1000;
const AUTO_RULES = {
  minEdge: 10, // Research-backed: 10% edge = positive EV after ~5% forecast uncertainty; 30% was impossible
  minConfidence: 55, // Weather forecasting is inherently uncertain; 55% is meaningful signal
  maxSpreadPct: 15, // Tighter spread = better execution quality
  maxSlippagePct: 5,
  minLiquidity: 500,
  sizePct: 1,
  maxPerTrade: 5,
  maxConcurrent: 6
};

let autoTradingEnabled = false;
let autoLoop = null;
let exitLoop = null;
let scanInFlight = false;
let exitCheckInFlight = false;
let resolveInFlight = false;
let reconcileInFlight = false;
let tickerInFlight = false;
let lastScan = loadJson(LAST_SCAN_FILE, { timestamp: null, edges: [], allEdges: [], summary: {} });
let edgeHistory = loadJson(EDGE_HISTORY_FILE, []);
let rationaleLogs = [];
let cityTicker = [];
let marketWatch = loadJson(MARKET_WATCH_FILE, { seenMarketIds: [], firstSeenAt: {}, lastAlertAt: null });
let calibrationState = loadJsonWithFallback(CALIBRATION_FILE, ROOT_CALIBRATION_FILE, { byCity: {}, byBucket: {}, totalClosed: 0, updatedAt: null }, validCalibrationState);
let reconciliationState = loadJson(RECON_FILE, { lastRunAt: null, openLocal: [], openBankr: [], mismatches: {}, notes: [] });
let sourceReliability = loadJsonWithFallback(SOURCE_RELIABILITY_FILE, ROOT_SOURCE_RELIABILITY_FILE, { sources: {}, updatedAt: null }, validSourceReliability);
let bankrOpenCache = loadJson(BANKR_OPEN_CACHE_FILE, { ids: [], fetchedAt: null, reliable: false, raw: '' });
let bankrPositionsError = null;
let bankrPositionsState = loadJson(BANKR_POSITIONS_STATE_FILE, {
  status: 'idle',
  terminal: false,
  reliable: false,
  authoritative: false,
  failureClass: null,
  statusDetail: null,
  error: null,
  warning: null,
  source: null,
  jobId: null,
  lastAttemptAt: null,
  lastSuccessAt: null,
  pollAttempts: 0,
  verificationSummary: null,
  fetchedAt: null,
  parseDiagnostics: null,
  budgetBlocked: false
});
let decisionLedger = loadJson(DECISION_LEDGER_FILE, { version: 1, lastUpdated: null, decisions: {} });
let bankrBudget = loadJson(BANKR_BUDGET_FILE, { dayKey: null, promptCalls: 0, directCalls: 0, tradeCalls: 0, lastUpdated: null });
let reconciliationHistory = loadJson(RECON_HISTORY_FILE, []);
let bankrBalanceCache = { value: null, fetchedAt: null };
let bankrSyncInFlight = null;
let scanRefreshInFlight = false;

const REENTRY_RULES = {
  minEdgeDelta: 8,
  minConfidenceDelta: 6,
  cooldownMinutes: 60,
  maxAddOnsPerMarketPerDay: 1,
  maxPerMarketExposureUsd: 20
};

function canonicalExecutionAllowed() {
  if (!ENFORCE_CANONICAL_PATH) return true;
  return CANONICAL_EXECUTOR === 'dashboard';
}

function liveExecutionAllowed() {
  return canonicalExecutionAllowed() && EXECUTION_ENABLED;
}

function addRationale(line) {
  const entry = `[${new Date().toISOString()}] ${line}`;
  rationaleLogs.push(entry);
  if (rationaleLogs.length > 300) rationaleLogs = rationaleLogs.slice(-300);
  broadcast('log', rationaleLogs.slice(-80));
}

function loadJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function loadJsonWithFallback(primaryFile, fallbackFile, fallbackValue, validator = () => true) {
  const primary = loadJson(primaryFile, null);
  if (primary && validator(primary)) return primary;
  const secondary = loadJson(fallbackFile, null);
  if (secondary && validator(secondary)) return secondary;
  return fallbackValue;
}

function validMlModel(v) { return !!(v && typeof v === 'object' && v.trainedWeights && typeof v.trainedWeights === 'object'); }
function validCalibrationState(v) { return !!(v && typeof v === 'object' && typeof v.byCity === 'object'); }
function validSourceReliability(v) { return !!(v && typeof v === 'object' && typeof v.sources === 'object'); }
function validTrainingData(v) { return !!(v && typeof v === 'object' && Array.isArray(v.records)); }

// Load ML model data at startup
let mlModel = loadJsonWithFallback(ML_MODEL_FILE, ROOT_ML_MODEL_FILE, { trainedWeights: { cityBiases: {} }, modelVersion: '1.0.0' }, validMlModel);
// Try state dir first, then fall back to root (dashboard folder)
let trainingData = loadJsonWithFallback(path.join(STATE_DIR, 'training-data.json'), ROOT_TRAINING_DATA_FILE, { records: [] }, validTrainingData);
console.log(`Heuristic calibrator loaded: ${Object.keys(mlModel.trainedWeights?.cityBiases || {}).length} cities`);
console.log(`Training data: ${trainingData.records?.length || 0} records`);

function atomicWriteJson(file, payload) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2));
    fs.renameSync(tmp, file);
  } catch (e) {
    console.error(`[atomicWriteJson] Failed to write ${path.basename(file)}: ${e.message}`);
    // Don't rethrow — a write failure should not crash the server
  }
}

function nowIso() {
  return new Date().toISOString();
}

function appendReconciliationHistory(scanData) {
  const core = {
    timestamp: scanData?.timestamp || nowIso(),
    officialPageMarketCount: Number(scanData?.officialPageMarketCount || 0),
    gammaHydratedActiveFutureMarketCount: Number(scanData?.gammaHydratedActiveFutureMarketCount || 0),
    actionableCount: Number(scanData?.actionableCount || 0),
    watchlistCount: Number(scanData?.watchlistCount || 0),
    reconciliationDelta: Number(scanData?.reconciliationDelta || 0),
    reconciliationDeltaReason: scanData?.reconciliationDeltaReason || null
  };
  const snapshot = {
    ...core,
    seq: Number(reconciliationHistory.length ? (reconciliationHistory[reconciliationHistory.length - 1]?.seq || reconciliationHistory.length) + 1 : 1),
    hash: crypto.createHash('sha256').update(JSON.stringify(core)).digest('hex').slice(0, 16)
  };

  reconciliationHistory.push(snapshot);
  if (reconciliationHistory.length > 200) reconciliationHistory = reconciliationHistory.slice(-200);
  atomicWriteJson(RECON_HISTORY_FILE, reconciliationHistory);
  return reconciliationHistory.slice(-5);
}

function getDayKey() {
  return nowIso().slice(0, 10);
}

function refreshBankrBudget() {
  bankrBudget = bankrBudget || {};
  const dayKey = getDayKey();
  if (bankrBudget.dayKey !== dayKey) {
    bankrBudget = {
      dayKey,
      promptCalls: 0,
      directCalls: 0,
      tradeCalls: 0,
      lastUpdated: nowIso()
    };
    atomicWriteJson(BANKR_BUDGET_FILE, bankrBudget);
  }
}

function saveBankrBudget() {
  refreshBankrBudget();
  bankrBudget.lastUpdated = nowIso();
  atomicWriteJson(BANKR_BUDGET_FILE, bankrBudget);
}

function bankrPromptBudgetRemaining() {
  refreshBankrBudget();
  const used = Number(bankrBudget.promptCalls || 0);
  return Math.max(0, Number(BANKR_DAILY_PROMPT_BUDGET || 0) - used);
}

function canSpendBankrPrompt(scope = 'ops') {
  const remaining = bankrPromptBudgetRemaining();
  if (remaining <= 0) return false;

  const normalized = String(scope || 'ops').toLowerCase();
  if (normalized === 'trade') return true;

  return remaining > Number(BANKR_PROMPT_RESERVE_FOR_TRADES || 0);
}

function spendBankrPromptBudget(scope = 'ops') {
  if (!canSpendBankrPrompt(scope)) return false;
  refreshBankrBudget();
  bankrBudget.promptCalls = Number(bankrBudget.promptCalls || 0) + 1;
  if (String(scope || '').toLowerCase() === 'trade') {
    bankrBudget.tradeCalls = Number(bankrBudget.tradeCalls || 0) + 1;
  }
  saveBankrBudget();
  return true;
}

function spendBankrDirectCall() {
  refreshBankrBudget();
  bankrBudget.directCalls = Number(bankrBudget.directCalls || 0) + 1;
  saveBankrBudget();
}

function saveDecisionLedger() {
  decisionLedger = decisionLedger || { version: 1, lastUpdated: null, decisions: {} };
  decisionLedger.version = 1;
  decisionLedger.lastUpdated = nowIso();

  // Keep ledger bounded: resolved/abandoned entries pruned after 14 days,
  // but unresolved paper trades are kept up to 60 days so markets have time to close.
  const cutoff14 = Date.now() - (14 * 24 * 60 * 60 * 1000);
  const cutoff60 = Date.now() - (60 * 24 * 60 * 60 * 1000);
  const decisions = decisionLedger.decisions || {};
  for (const [id, d] of Object.entries(decisions)) {
    const ts = new Date(d.updatedAt || d.createdAt || d.timestamp || 0).getTime();
    if (!Number.isFinite(ts) || ts < cutoff60) {
      delete decisions[id]; // always prune entries older than 60 days
    } else if (ts < cutoff14 && d.resolved) {
      delete decisions[id]; // prune resolved entries after 14 days
    }
    // unresolved entries within 60 days are kept
  }

  decisionLedger.decisions = decisions;
  atomicWriteJson(DECISION_LEDGER_FILE, decisionLedger);
}

function makeRunId(prefix = 'run') {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function makeDecisionBucket(windowMs = AUTO_SCAN_MS) {
  const w = Math.max(1000, Number(windowMs || AUTO_SCAN_MS));
  return Math.floor(Date.now() / w);
}

function makeDecisionId(marketId, side, bucket = makeDecisionBucket()) {
  return `${String(marketId || 'unknown')}:${String(side || 'UNKNOWN').replace(/\s+/g, '_')}:${bucket}`;
}

function isDuplicateDecision(decisionId) {
  const entry = decisionLedger?.decisions?.[decisionId];
  if (!entry) return false;
  const status = String(entry.status || '').toUpperCase();
  return [
    'DECISION_GENERATED',
    'PAPER_TRADE',
    'ORDER_NOT_SENT',
    'ORDER_SUBMITTED',
    'ORDER_CONFIRMED',
    'ORDER_UNVERIFIED',
    'STATE_COMMITTED'
  ].includes(status);
}

// Ledger-based duplicate guard — restart-safe (survives cold boots).
// Returns true if an open (unresolved) entry OR a recent resolved LOSS
// for the same marketId+side exists within the relevant cooldown window.
function hasRecentLedgerEntry(marketId, side, windowMs = 60 * 60 * 1000) {
  if (!marketId || !side) return false;
  const decisions = decisionLedger?.decisions || {};
  const cutoff = Date.now() - windowMs;
  const LOSS_COOLDOWN_MS = 8 * 60 * 60 * 1000; // 8-hour cooldown after a loss
  const lossCutoff = Date.now() - LOSS_COOLDOWN_MS;
  return Object.values(decisions).some(d => {
    if (String(d.marketId) !== String(marketId)) return false;
    if (String(d.side || d.direction || '') !== String(side)) return false;
    const ts = new Date(d.createdAt || d.timestamp || 0).getTime();
    // Block open (unresolved) entry within 60-min window (reduced from 120 to allow repriced re-entries)
    if (!d.resolved && ts >= cutoff) return true;
    // Block re-entry for 8h after any loss on this exact market+direction
    if (d.resolved && d.outcome === 'LOSS' && ts >= lossCutoff) return true;
    return false;
  });
}

function checkpointDecision(ctx = {}, status = '', extra = {}) {
  const decisionId = String(ctx.decisionId || '').trim();
  if (!decisionId || !status) return null;

  const decisions = decisionLedger.decisions || {};
  const prev = decisions[decisionId] || {
    decisionId,
    runId: ctx.runId || null,
    marketId: ctx.marketId || null,
    side: ctx.side || null,
    source: ctx.source || null,
    decisionType: ctx.decisionType || 'open',
    createdAt: nowIso()
  };

  const next = {
    ...prev,
    runId: ctx.runId || prev.runId || null,
    marketId: ctx.marketId || prev.marketId || null,
    side: ctx.side || prev.side || null,
    source: ctx.source || prev.source || null,
    decisionType: ctx.decisionType || prev.decisionType || 'open',
    status,
    updatedAt: nowIso(),
    ...extra
  };

  // Immutable resolution: never un-resolve a previously resolved trade
  if (prev.resolved === true && next.resolved === false) {
    next.resolved = prev.resolved;
    if (prev.outcome != null) next.outcome = prev.outcome;
    if (prev.pnl != null) next.pnl = prev.pnl;
    if (prev.resolvedAt != null) next.resolvedAt = prev.resolvedAt;
    if (prev.outcomeDetail != null) next.outcomeDetail = prev.outcomeDetail;
  }

  decisions[decisionId] = next;
  decisionLedger.decisions = decisions;
  saveDecisionLedger();

  appendEvent('DECISION_CHECKPOINT', {
    decisionId,
    runId: next.runId,
    status,
    marketId: next.marketId,
    side: next.side,
    source: next.source,
    decisionType: next.decisionType
  });

  // Emit decision event to WebSocket clients
  broadcast('decision', {
    decisionId,
    runId: next.runId,
    status,
    marketId: next.marketId,
    side: next.side,
    source: next.source,
    decisionType: next.decisionType,
    timestamp: next.updatedAt,
    ...extra
  });

  addRationale(`[Decision ${decisionId}] ${status}`);
  return next;
}

function getDecisionEntry(decisionId) {
  return decisionLedger?.decisions?.[decisionId] || null;
}

function appendEvent(type, data = {}) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const event = { ts: new Date().toISOString(), type, ...data };
  fs.appendFileSync(EVENTS_FILE, JSON.stringify(event) + '\n');
}

function saveMarketWatch() {
  atomicWriteJson(MARKET_WATCH_FILE, marketWatch);
}

function saveCalibrationState() {
  calibrationState.updatedAt = new Date().toISOString();
  atomicWriteJson(CALIBRATION_FILE, calibrationState);
}

function saveBankrOpenCache() {
  bankrOpenCache.fetchedAt = bankrOpenCache.fetchedAt || new Date().toISOString();
  atomicWriteJson(BANKR_OPEN_CACHE_FILE, bankrOpenCache);
}

function saveBankrPositionsState() {
  try {
    atomicWriteJson(BANKR_POSITIONS_STATE_FILE, bankrPositionsState);
  } catch (e) {
    // non-fatal: state persistence failure should not crash the server
  }
}

function updateSourceReliabilityFromEdges(edges = []) {
  sourceReliability.sources = sourceReliability.sources || {};
  for (const e of edges) {
    const srcs = String(e.sources || '').split(',').map(s => s.trim()).filter(Boolean);
    const proxyMae = Number(e.sigmaC || 0);
    for (const s of srcs) {
      const cur = sourceReliability.sources[s] || { samples: 0, avgMae: 0, weight: 0 };
      cur.samples += 1;
      cur.avgMae = Number((((cur.avgMae * (cur.samples - 1)) + proxyMae) / cur.samples).toFixed(3));
      const weight = Math.max(0.05, 1 / Math.max(0.6, cur.avgMae));
      cur.weight = Number(weight.toFixed(3));
      sourceReliability.sources[s] = cur;
    }
  }
  sourceReliability.updatedAt = new Date().toISOString();
  atomicWriteJson(SOURCE_RELIABILITY_FILE, sourceReliability);
}

function getCalibrationDiagnostics() {
  const hasCalibrationFile = fs.existsSync(CALIBRATION_FILE) || fs.existsSync(ROOT_CALIBRATION_FILE);
  const hasMlModelFile = fs.existsSync(ML_MODEL_FILE) || fs.existsSync(ROOT_ML_MODEL_FILE);
  const hasSourceReliabilityFile = fs.existsSync(SOURCE_RELIABILITY_FILE) || fs.existsSync(ROOT_SOURCE_RELIABILITY_FILE);
  const calCities = calibrationState.byCity || {};
  const trainedCities = mlModel?.trainedWeights?.cityBiases || {};
  const trainedSources = mlModel?.trainedWeights?.sourceAccuracy || {};
  const hasCalibration = Object.keys(calCities).length > 0;

  let cityRows;
  let sourceRows;
  let totalSamples;

  if (hasCalibration) {
    cityRows = Object.entries(calCities).map(([city, v]) => {
      const winRate = v.n ? (v.wins / v.n) : 0.5;
      const delta = Math.round((winRate - 0.5) * 20);
      const pre = 70;
      const post = Math.max(1, Math.min(99, pre + delta));
      return {
        city,
        bucketExample: `${city}|NO`,
        samples: v.n,
        preConfidence: pre,
        calibrationDelta: delta,
        postConfidence: post,
        mae: Math.abs(Number(v.avgPnl || 0)) / 10,
        notes: delta >= 0 ? `Stable bias +${delta}` : `Penalty ${delta}`
      };
    }).sort((a, b) => b.samples - a.samples);

    sourceRows = Object.entries(sourceReliability.sources || {}).map(([source, v]) => ({
      source,
      samples: v.samples,
      mae: v.avgMae,
      weight: v.weight
    })).sort((a, b) => a.mae - b.mae);

    totalSamples = Number(calibrationState.totalClosed || 0);
  } else {
    cityRows = Object.entries(trainedCities).map(([city, v]) => {
      const samples = Number(v.sampleSize || v.samples || 0);
      const accuracy = Number(v.accuracy ?? 0.5);
      const adj = Number(v.adjustment || 1);
      const delta = Math.round((adj - 1) * 100);
      const pre = 70;
      const post = Math.max(1, Math.min(99, pre + delta));
      return {
        city,
        bucketExample: `${city}|NO`,
        samples,
        preConfidence: pre,
        calibrationDelta: delta,
        postConfidence: post,
        mae: Number((1 - Math.max(0, Math.min(1, accuracy))).toFixed(3)),
        notes: `${Math.round(accuracy * 100)}% accuracy | x${adj}`
      };
    }).sort((a, b) => b.samples - a.samples);

    sourceRows = Object.entries(trainedSources).map(([source, v]) => {
      const samples = Number(v.sampleSize || v.samples || 0);
      const accuracy = Number(v.accuracy ?? 0.5);
      const adj = Number(v.adjustment || 1);
      return {
        source,
        samples,
        mae: Number((1 - Math.max(0, Math.min(1, accuracy))).toFixed(3)),
        weight: Number(adj.toFixed(3))
      };
    }).sort((a, b) => b.samples - a.samples);

    const resolved = (trainingData?.records || []).filter(r => r?.marketClosed && r?.outcome).length;
    totalSamples = Number(resolved || trainingData?.records?.length || 0);
  }

  const avgDelta = cityRows.length
    ? (cityRows.reduce((sum, r) => sum + Number(r.calibrationDelta || 0), 0) / cityRows.length)
    : 0;

  return {
    overview: {
      confidenceImpact: Number(avgDelta.toFixed(2)),
      maeReduction: sourceRows.length
        ? Number((Math.max(0, 1 - (sourceRows.reduce((s, r) => s + Number(r.mae || 0), 0) / sourceRows.length))).toFixed(3))
        : 0,
      activeCities: cityRows.length,
      totalSamples
    },
    hasCalibrationFile,
    hasMlModelFile,
    hasSourceReliabilityFile,
    calibrationRows: cityRows.length,
    sourceRows: sourceRows.length,
    perCity: cityRows,
    sourceReliability: sourceRows,
    impactSeries: edgeHistory.slice(-120).map(p => ({
      timestamp: p.timestamp,
      pre: Number((p.topConfidence || 0) - avgDelta),
      post: Number(p.topConfidence || 0),
      samples: totalSamples
    }))
  };
}

function normalizeCityFromTitle(title = '') {
  const t = String(title || '').toLowerCase();
  return t.split(/[0-9]/)[0].replace(/[^a-z\s]/g, '').trim() || 'unknown';
}

function updateConfidenceCalibration(position, pnlPercent) {
  const pnl = Number(pnlPercent);
  if (!isFinite(pnl)) return;

  const win = pnl > 0 ? 1 : 0;
  const city = normalizeCityFromTitle(position.marketTitle);
  const bucket = `${city}|${(position.action || '').toUpperCase().includes('YES') ? 'YES' : 'NO'}`;

  calibrationState.totalClosed = Number(calibrationState.totalClosed || 0) + 1;
  calibrationState.byCity = calibrationState.byCity || {};
  calibrationState.byBucket = calibrationState.byBucket || {};

  const c = calibrationState.byCity[city] || { n: 0, wins: 0, avgPnl: 0 };
  c.n += 1;
  c.wins += win;
  c.avgPnl = Number((((c.avgPnl * (c.n - 1)) + pnl) / c.n).toFixed(2));
  calibrationState.byCity[city] = c;

  const b = calibrationState.byBucket[bucket] || { n: 0, wins: 0, avgPnl: 0 };
  b.n += 1;
  b.wins += win;
  b.avgPnl = Number((((b.avgPnl * (b.n - 1)) + pnl) / b.n).toFixed(2));
  calibrationState.byBucket[bucket] = b;

  saveCalibrationState();
}

function getAdaptiveRules() {
  const recent = edgeHistory.slice(-12);
  const avgQualifying = recent.length ? (recent.reduce((s, x) => s + Number(x.qualifyingCount || 0), 0) / recent.length) : 0;

  const rules = {
    minEdge: AUTO_RULES.minEdge,
    minConfidence: AUTO_RULES.minConfidence,
    regime: 'base'
  };

  if (avgQualifying < 0.8) {
    rules.minEdge = Math.max(8, AUTO_RULES.minEdge - 2);       // quiet-flex: floor at 8%
    rules.minConfidence = Math.max(52, AUTO_RULES.minConfidence - 3); // quiet-flex: floor at 52%
    rules.regime = 'quiet-flex';
  } else if (avgQualifying > 6) {
    rules.minEdge = AUTO_RULES.minEdge + 2;        // busy-tight: +2 above base
    rules.minConfidence = AUTO_RULES.minConfidence + 3; // busy-tight: +3 above base
    rules.regime = 'busy-tight';
  }

  return rules;
}

function detectNewEmergingMarkets(allEdges = []) {
  const seen = new Set((marketWatch.seenMarketIds || []).map(String));
  const fresh = allEdges.filter(e => e?.id && !seen.has(String(e.id)));
  if (!fresh.length) return;

  const nowIso = new Date().toISOString();
  for (const edge of fresh) {
    const id = String(edge.id);
    seen.add(id);
    if (!marketWatch.firstSeenAt[id]) {
      marketWatch.firstSeenAt[id] = nowIso;
    }
  }
  marketWatch.seenMarketIds = Array.from(seen);
  marketWatch.lastAlertAt = nowIso;
  saveMarketWatch();

  const byDate = fresh.reduce((acc, e) => {
    const k = e.date || e.dateBucket || 'unknown';
    acc[k] = acc[k] || [];
    acc[k].push(e);
    return acc;
  }, {});

  const dates = Object.keys(byDate);
  const top = fresh
    .slice()
    .sort((a, b) => Number(b.edge || 0) - Number(a.edge || 0))
    .slice(0, 3)
    .map(e => `${e.market} | edge ${e.edge}% | conf ${e.overallConfidence || e.confidence || 0}%`);

  const note = `New daily weather markets detected (${fresh.length}) across ${dates.join(', ')}. Top: ${top.join(' || ')}`;
  addRationale(`🚨 ${note}`);
  appendEvent('NEW_MARKETS_DETECTED', {
    count: fresh.length,
    dates,
    top: top.slice(0, 3)
  });
  broadcast('new_markets_alert', { count: fresh.length, dates, fresh, top });
}

function loadAutoState() {
  return loadJson(AUTO_STATE_FILE, { pendingJobs: {}, walletBalanceUsd: 1000 });
}

function saveAutoState(state) {
  atomicWriteJson(AUTO_STATE_FILE, state);
}

function loadTradeHistory() {
  return loadJson(TRADE_HISTORY_FILE, { trades: [] });
}

function recordTradeHistory(entry) {
  const h = loadTradeHistory();
  h.trades = Array.isArray(h.trades) ? h.trades : [];
  h.trades.push({ ...entry, timestamp: new Date().toISOString() });
  atomicWriteJson(TRADE_HISTORY_FILE, h);
  broadcast('history', h);
}

function loadConfig() {
  return loadJson(CONFIG_PATH, { trading: { minEdgePercent: 25, minForecastConfidence: 80 } });
}

function loadPositions() {
  return loadJson(POSITIONS_FILE, { positions: [], summary: {} });
}

function savePositions(payload) {
  atomicWriteJson(POSITIONS_FILE, payload);
}

function recordPosition({ marketId, marketTitle, side, sizeUSD, edgePercent, confidencePercent, entryYesProb, source = 'manual' }) {
  const data = loadPositions();
  data.positions = Array.isArray(data.positions) ? data.positions : [];
  data.summary = data.summary || {};

  const nowIso = new Date().toISOString();
  const entry = {
    marketId,
    marketTitle,
    action: side,
    sizeUSD,
    edgePercent: edgePercent ?? null,
    confidencePercent: confidencePercent ?? null,
    entryYesProb: entryYesProb ?? null,
    status: 'open',
    source,
    timestamp: nowIso
  };

  data.positions.push(entry);

  const totalDeployed = data.positions
    .filter(p => (p.status || '').toLowerCase() === 'open')
    .reduce((sum, p) => sum + Number(p.sizeUSD || 0), 0);

  const bankrollBase = Number(data.summary.bankrollBase || 200);
  data.summary = {
    ...data.summary,
    totalDeployed,
    bankrollBase,
    bankrollRemaining: Math.max(0, bankrollBase - totalDeployed),
    lastUpdated: nowIso
  };

  savePositions(data);
  appendEvent('POSITION_OPENED', { marketId, side, sizeUSD, edgePercent, confidencePercent, source });
  recordTradeHistory({ marketId, marketTitle, action: side, sizeUSD, edgePercent, confidencePercent, status: 'filled', source });
  broadcast('positions', data);
}

function parseWalletBalance() {
  const state = loadAutoState();
  return Number(state.walletBalanceUsd || 1000);
}

function getBankrApiKey() {
  const key = String(process.env.BANKR_API_KEY || process.env.BANKRBOT_API_KEY || '').trim();
  if (!key || !key.startsWith('bk_') || key === 'your-bankr-api-key-here') return '';
  return key;
}

// Check actual Bankr balance before trading
async function getBankrRealBalance(progressCb = () => {}) {
  const apiKey = getBankrApiKey();
  if (!apiKey) return null;

  const cachedAt = bankrBalanceCache?.fetchedAt ? new Date(bankrBalanceCache.fetchedAt).getTime() : 0;
  const ageMs = cachedAt ? (Date.now() - cachedAt) : Infinity;
  if (Number.isFinite(bankrBalanceCache?.value) && ageMs >= 0 && ageMs < BANKR_BALANCE_CACHE_MS) {
    progressCb({ phase: 'cache-hit', message: `Using cached Bankr balance (${Math.round(ageMs / 1000)}s old)` });
    return Number(bankrBalanceCache.value);
  }

  const baseUrl = 'https://api.bankr.bot';

  // Fast path: direct balance endpoint if available
  try {
    spendBankrDirectCall();
    const res = await axios.get(`${baseUrl}/agent/balance`, { headers: { 'Authorization': `Bearer ${apiKey}` }, timeout: 12000 });
    const data = res.data;
    const direct = Number(data?.balance ?? data?.usdc ?? data?.wallet?.usdc ?? NaN);
    if (Number.isFinite(direct)) {
      bankrBalanceCache = { value: direct, fetchedAt: nowIso() };
      return direct;
    }
  } catch {}

  if (!canSpendBankrPrompt('balance')) {
    progressCb({ phase: 'budget-blocked', message: 'Skipping Bankr balance prompt: reserved prompt budget for trades.' });
    return null;
  }

  // Fallback: ask Bankr agent directly
  const prompt = [
    'Return my current USDC.e balance on Polygon.',
    'Reply EXACTLY one line as JSON:',
    '{"polygon_usdc_e":"<amount>"}',
    'Do not include extra text.'
  ].join(' ');

  const r = await runBankrPrompt(prompt, progressCb, {
    scope: 'balance',
    maxPolls: 6,
    pollMs: 12000,
    attempts: 2,
    backoffBaseMs: 8000
  });
  if (!r.success) return null;
  const txt = String(r.response || '');

  try {
    const m = txt.match(/\{[\s\S]*\}/);
    if (m) {
      const j = JSON.parse(m[0]);
      const n = Number(j?.polygon_usdc_e);
      if (Number.isFinite(n)) {
        bankrBalanceCache = { value: n, fetchedAt: nowIso() };
        return n;
      }
    }
  } catch {}

  const fallback = txt.match(/(\d+\.?\d*)\s*(?:USDC\.E|USDC|usdc\.e|usdc)/i);
  if (fallback) {
    const n = Number(fallback[1]);
    if (Number.isFinite(n)) {
      bankrBalanceCache = { value: n, fetchedAt: nowIso() };
      return n;
    }
  }
  return null;
}

function currentOpenPositions() {
  const p = loadPositions();
  return (p.positions || []).filter(x => (x.status || '').toLowerCase() === 'open').length;
}

function evaluateReentry(edge) {
  const p = loadPositions();
  const all = (p.positions || []);
  const lockedStatuses = new Set(['exit_requested', 'exit_submitted', 'close_pending_verification', 'close_unverified']);
  const hasLock = all.some(x => x.marketId === edge.id && lockedStatuses.has(String(x.status || '').toLowerCase()));
  if (hasLock) return { allow: false, reason: 'Market locked: pending/unverified exit exists' };

  const reconMismatch = reconciliationState?.mismatches?.[String(edge.id)];
  if (reconMismatch) {
    const ageMs = reconMismatch.ts ? (Date.now() - new Date(reconMismatch.ts).getTime()) : 0;
    if (ageMs < 6 * 60 * 60 * 1000) {
      return { allow: false, reason: `Reconciliation lock: ${reconMismatch.type}` };
    }
  }

  const open = all.filter(x => (x.status || '').toLowerCase() === 'open');
  const same = open.filter(x => x.marketId === edge.id && x.action === edge.direction);
  if (!same.length) return { allow: true };

  const marketExposure = open
    .filter(x => x.marketId === edge.id)
    .reduce((sum, x) => sum + Number(x.sizeUSD || 0), 0);

  if (marketExposure >= REENTRY_RULES.maxPerMarketExposureUsd) {
    return { allow: false, reason: `Market exposure cap hit ($${marketExposure})` };
  }

  const latest = same.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))[0];
  const edgeDelta = Number(edge.edge || 0) - Number(latest.edgePercent || 0);
  const confDelta = Number(edge.overallConfidence || edge.confidence || 0) - Number(latest.confidencePercent || 0);

  const minsSince = (Date.now() - new Date(latest.timestamp).getTime()) / 60000;
  if (minsSince < REENTRY_RULES.cooldownMinutes) {
    return { allow: false, reason: `Cooldown active (${Math.round(minsSince)}m/${REENTRY_RULES.cooldownMinutes}m)` };
  }

  const today = new Date().toISOString().slice(0, 10);
  const addOnsToday = same.filter(x => String(x.timestamp || '').startsWith(today)).length - 1;
  if (addOnsToday >= REENTRY_RULES.maxAddOnsPerMarketPerDay) {
    return { allow: false, reason: `Max add-ons reached today (${addOnsToday})` };
  }

  if (edgeDelta < REENTRY_RULES.minEdgeDelta || confDelta < REENTRY_RULES.minConfidenceDelta) {
    return { allow: false, reason: `Insufficient signal increase (Δedge ${edgeDelta.toFixed(1)}, Δconf ${confDelta.toFixed(1)})` };
  }

  return { allow: true };
}

async function getMarketSnapshot(marketId) {
  const res = await axios.get(`https://gamma-api.polymarket.com/markets/${marketId}`, { timeout: 12000 });
  const m = res.data || {};
  const bestBid = Number(m.bestBid || 0);
  const bestAsk = Number(m.bestAsk || 1);
  const yesMid = (bestBid + bestAsk) / 2;
  return { yesMid, endDate: m.endDate, slug: m.slug };
}

function estimatePnlPercent(position, yesMid) {
  const entryYes = Number(position.entryYesProb);
  if (!isFinite(entryYes) || entryYes <= 0 || entryYes >= 1) return null;

  if ((position.action || '').includes('YES')) {
    return ((yesMid - entryYes) / entryYes) * 100;
  }

  const entryNo = 1 - entryYes;
  const currentNo = 1 - yesMid;
  if (entryNo <= 0) return null;
  return ((currentNo - entryNo) / entryNo) * 100;
}

function updatePositionLifecycle(position, patch = {}) {
  const data = loadPositions();
  const idx = (data.positions || []).findIndex(p => p.marketId === position.marketId && p.timestamp === position.timestamp);
  if (idx < 0) return false;

  data.positions[idx] = {
    ...data.positions[idx],
    ...patch,
    lastLifecycleUpdate: new Date().toISOString()
  };

  const totalDeployed = (data.positions || [])
    .filter(p => (p.status || '').toLowerCase() === 'open')
    .reduce((sum, p) => sum + Number(p.sizeUSD || 0), 0);

  const bankrollBase = Number(data.summary?.bankrollBase || 200);
  data.summary = {
    ...(data.summary || {}),
    totalDeployed,
    bankrollBase,
    bankrollRemaining: Math.max(0, bankrollBase - totalDeployed),
    lastUpdated: new Date().toISOString()
  };

  savePositions(data);
  broadcast('positions', data);
  return true;
}

function closePositionRecord(position, reason, pnlPercent = null, extra = {}) {
  const ok = updatePositionLifecycle(position, {
    status: 'closed_verified',
    verificationStatus: 'verified',
    closedAt: new Date().toISOString(),
    exitReason: reason,
    pnlPercent,
    ...extra
  });
  if (ok) updateConfidenceCalibration(position, pnlPercent);
  return ok;
}

async function executeExitViaBankr(position, reason, progressCb = () => {}) {
  const edge = {
    id: position.marketId,
    market: position.marketTitle || position.marketId,
    direction: position.action || 'BUY YES'
  };

  const side = (position.action || '').includes('YES') ? 'YES' : 'NO';
  const reverse = side === 'YES' ? 'NO' : 'YES';
  const promptEdge = {
    ...edge,
    direction: `BUY ${reverse}`
  };

  return executeViaBankr(promptEdge, Number(position.sizeUSD || 1), progressCb, { decisionType: 'exit', source: reason });
}

async function checkExits() {
  if (exitCheckInFlight) return;
  exitCheckInFlight = true;
  try {
    const allPositions = (loadPositions().positions || []);

    // Reconcile pending/unverified closes first
    const pendingVerify = allPositions.filter(p => ['close_pending_verification', 'close_unverified'].includes(String(p.status || '').toLowerCase()));
    for (const pos of pendingVerify) {
      const verify = await verifyPositionClosedWithBankr(pos, (u) => {
        broadcast('bankr_status', { scope: 'exit-verify', market: pos.marketTitle || pos.marketId, ...u });
      });
      if (verify.verified) {
        closePositionRecord(pos, pos.exitReason || 'Verified close', pos.pnlPercent ?? null, { verificationNote: verify.reason });
        appendEvent('POSITION_CLOSED_VERIFIED', { marketId: pos.marketId, verification: verify.reason, fromStatus: pos.status });
      } else {
        updatePositionLifecycle(pos, {
          status: 'close_unverified',
          verificationStatus: 'unverified',
          verificationNote: verify.reason,
          closeVerificationCheckedAt: new Date().toISOString()
        });
      }
    }

    const positions = allPositions.filter(p => (p.status || '').toLowerCase() === 'open');
    if (!positions.length) return;

    const latestByMarket = new Map((lastScan.allEdges || lastScan.edges || []).map(e => [String(e.id), e]));

    for (const pos of positions) {
      let snapshot;
      try {
        snapshot = await getMarketSnapshot(pos.marketId);
      } catch (e) {
        addRationale(`Exit check skip ${pos.marketId}: market snapshot failed (${e.message})`);
        continue;
      }

      const hoursToEnd = snapshot.endDate ? ((new Date(snapshot.endDate) - Date.now()) / (1000 * 60 * 60)) : null;
      const currentEdge = latestByMarket.get(String(pos.marketId))?.edge;
      const latestScanEntry = latestByMarket.get(String(pos.marketId));
      const pnlPercent = estimatePnlPercent(pos, snapshot.yesMid);

      // Pass 1: CLOB stale-book suppression — if orderbook is stale, suppress auto-exit
      // and annotate position with diagnostic. Exit will re-evaluate next cycle.
      const CLOB_EXIT_STALE_SECONDS = Number(process.env.CLOB_STALE_SECONDS) > 0
        ? Number(process.env.CLOB_STALE_SECONDS) : 300;
      const clobStalenessForExit = latestScanEntry?.clobStalenessSeconds ?? null;
      const clobEnrichedForExit = latestScanEntry?.clobEnriched === true;
      if (clobEnrichedForExit && clobStalenessForExit !== null && clobStalenessForExit > CLOB_EXIT_STALE_SECONDS) {
        const staleNote = `stale_clob_book:${Math.round(clobStalenessForExit)}s > ${CLOB_EXIT_STALE_SECONDS}s threshold`;
        addRationale(`Exit suppressed for ${pos.marketTitle || pos.marketId} — ${staleNote}`);
        updatePositionLifecycle(pos, {
          exitMonitorDiagnostics: {
            suppressed: true,
            suppressReason: staleNote,
            checkedAt: new Date().toISOString(),
            pnlPercent,
            currentEdge,
            hoursToEnd,
            clobStalenessSeconds: clobStalenessForExit
          }
        });
        continue;
      }

      let reason = null;
      if (currentEdge !== undefined && Number(currentEdge) < 5) reason = `Exited due to edge collapse: ${Number(currentEdge).toFixed(1)}% < 5%`;
      else if (pnlPercent !== null && pnlPercent > 50) reason = `Exited due to TP: ${pnlPercent.toFixed(1)}% > 50%`;
      else if (pnlPercent !== null && pnlPercent < -10) reason = `Exited due to SL: ${pnlPercent.toFixed(1)}% < -10%`;
      else if (hoursToEnd !== null && hoursToEnd < 12) reason = `Exited due to time-to-res: ${hoursToEnd.toFixed(1)}h < 12h`;

      if (!reason) {
        // Pass 1: record diagnostic for positions that don't trigger exit (no-op paths)
        updatePositionLifecycle(pos, {
          exitMonitorDiagnostics: {
            suppressed: false,
            suppressReason: null,
            checkedAt: new Date().toISOString(),
            pnlPercent,
            currentEdge,
            hoursToEnd,
            clobStalenessSeconds: clobStalenessForExit,
            clobEnriched: clobEnrichedForExit
          }
        });
        continue;
      }

      addRationale(reason + ` | ${pos.marketTitle || pos.marketId}`);
      appendEvent('EXIT_SIGNAL', { marketId: pos.marketId, reason, pnlPercent, currentEdge, hoursToEnd });

      updatePositionLifecycle(pos, {
        status: 'exit_requested',
        verificationStatus: 'pending',
        exitReason: reason,
        plannedExitAt: new Date().toISOString(),
        // Pass 1: exit diagnostics
        exitMonitorDiagnostics: {
          suppressed: false,
          suppressReason: null,
          checkedAt: new Date().toISOString(),
          pnlPercent,
          currentEdge,
          hoursToEnd,
          clobStalenessSeconds: clobStalenessForExit,
          clobEnriched: clobEnrichedForExit,
          signal: reason
        }
      });

      const result = await executeExitViaBankr(pos, reason, (u) => {
        broadcast('bankr_status', { scope: 'exit', market: pos.marketTitle || pos.marketId, ...u });
      });

      if (result.success) {
        updatePositionLifecycle(pos, {
          status: 'close_pending_verification',
          verificationStatus: 'pending',
          closeRequestJobId: result.jobId || null,
          closeSubmittedAt: new Date().toISOString()
        });

        const verify = await verifyPositionClosedWithBankr(pos, (u) => {
          broadcast('bankr_status', { scope: 'exit-verify', market: pos.marketTitle || pos.marketId, ...u });
        });

        if (verify.verified) {
          closePositionRecord(pos, reason, pnlPercent, {
            exitPriceYesProb: snapshot.yesMid,
            verificationNote: verify.reason
          });
          recordTradeHistory({ marketId: pos.marketId, marketTitle: pos.marketTitle, action: 'EXIT', sizeUSD: pos.sizeUSD, edgePercent: currentEdge ?? null, confidencePercent: null, status: 'closed_verified', source: 'auto-exit', reason, pnlPercent, verification: verify.reason });
          appendEvent('POSITION_CLOSED_VERIFIED', { marketId: pos.marketId, reason, pnlPercent, verification: verify.reason });
          addRationale(`Exit verified closed: ${pos.marketId} (${verify.reason})`);
        } else {
          updatePositionLifecycle(pos, {
            status: 'close_unverified',
            verificationStatus: 'unverified',
            verificationNote: verify.reason,
            closeVerificationCheckedAt: new Date().toISOString()
          });
          appendEvent('POSITION_CLOSE_UNVERIFIED', { marketId: pos.marketId, reason, verify: verify.reason });
          addRationale(`Exit unverified: ${pos.marketId} (${verify.reason})`);
        }
      } else {
        updatePositionLifecycle(pos, {
          status: 'open',
          verificationStatus: 'failed',
          verificationNote: `Exit submit failed: ${result.error}`
        });
        addRationale(`Exit failed ${pos.marketId}: ${result.error}`);
        appendEvent('EXIT_FAILED', { marketId: pos.marketId, reason, error: result.error });
      }
    }
  } finally {
    exitCheckInFlight = false;
  }
}

function writeStatic(req, res, file, contentType) {
  fs.readFile(file, (err, data) => {
    if (err) return res.writeHead(500).end('Error');
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
      'Pragma': 'no-cache',
      'Expires': '0'
    });
    res.end(data);
  });
}

function ipAllowed(ip='') {
  const v = String(ip || '');
  return v.includes('127.0.0.1') || v.includes('::1') || /^100\./.test(v) || /^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\./.test(v);
}

function isAuthorized(req, res) {
  const pass = process.env.DASHBOARD_PASSWORD || '';
  const tailscaleOnly = String(process.env.DASHBOARD_TAILSCALE_ONLY || 'false') === 'true';
  const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '';

  if (tailscaleOnly && !ipAllowed(String(ip))) {
    res.writeHead(403).end('Forbidden');
    return false;
  }

  if (!pass) return true;
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Basic ')) {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="WeatherClaw"' }).end('Auth required');
    return false;
  }
  const raw = Buffer.from(auth.slice(6), 'base64').toString('utf8');
  const [, provided] = raw.split(':');
  if (provided !== pass) {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="WeatherClaw"' }).end('Invalid auth');
    return false;
  }
  return true;
}

const FRONTEND_DIR = path.join(__dirname, 'frontend');

const server = http.createServer((req, res) => {
  if (!isAuthorized(req, res)) return;

  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  if (pathname === '/' || pathname === '/index.html') return writeStatic(req, res, path.join(FRONTEND_DIR, 'index.html'), 'text/html');
  if (pathname === '/app.js') return writeStatic(req, res, path.join(FRONTEND_DIR, 'app.js'), 'application/javascript');
  if (pathname === '/manifest.json') return writeStatic(req, res, path.join(FRONTEND_DIR, 'manifest.json'), 'application/json');
  if (pathname === '/sw.js') {
    const swPath = path.join(FRONTEND_DIR, 'sw.js');
    if (fs.existsSync(swPath)) return writeStatic(req, res, swPath, 'application/javascript');
    return res.writeHead(204).end();
  }
  if (pathname === '/api/scan-results') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ...lastScan, bankrPositionsError }));
  if (pathname === '/api/history') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(edgeHistory.slice(-400)));
  if (pathname === '/api/reconciliation-history') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(reconciliationHistory.slice(-5)));
  if (pathname === '/api/ticker') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(cityTicker));
  if (pathname === '/api/calibration') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(getCalibrationDiagnostics()));
  if (pathname === '/api/positions') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(loadPositions()));
  if (pathname === '/api/ml-model') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(mlModel));
  if (pathname === '/api/training-data') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(trainingData));
  if (pathname === '/api/bankr-positions') {
    return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(buildBankrPositionsPayload()));
  }
  if (pathname === '/api/health') {
    return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      ok: true,
      wsClients: wss.clients?.size || 0,
      scanInFlight,
      bankrSyncInFlight: !!bankrSyncInFlight,
      lastScanAt: lastScan?.timestamp || null,
      bankrFetchedAt: bankrOpenCache?.fetchedAt || null,
      bankrPositionsStatus: bankrPositionsState?.status || null,
      bankrBudgetBlocked: !!bankrPositionsState?.budgetBlocked,
      calibrationFiles: {
        hasCalibrationFile: fs.existsSync(CALIBRATION_FILE) || fs.existsSync(ROOT_CALIBRATION_FILE),
        hasMlModelFile: fs.existsSync(ML_MODEL_FILE) || fs.existsSync(ROOT_ML_MODEL_FILE),
        hasSourceReliabilityFile: fs.existsSync(SOURCE_RELIABILITY_FILE) || fs.existsSync(ROOT_SOURCE_RELIABILITY_FILE)
      },
      // Pass 1: compliance/execution status summary
      compliance: getComplianceSnapshot()
    }));
  }

  // Bankr debug endpoint (temporary)
  if (pathname === '/api/bankr-debug') {
    const apiKey = getBankrApiKey();
    const result = {
      hasKey: !!apiKey,
      keyPrefix: apiKey ? apiKey.slice(0, 7) + '...' : null,
      keyLength: apiKey ? apiKey.length : 0,
      envBANKR: !!process.env.BANKR_API_KEY,
      envBANKRBOT: !!process.env.BANKRBOT_API_KEY,
      envBANKR_prefix: process.env.BANKR_API_KEY ? process.env.BANKR_API_KEY.slice(0, 7) + '...' : null,
      envBANKRBOT_prefix: process.env.BANKRBOT_API_KEY ? process.env.BANKRBOT_API_KEY.slice(0, 7) + '...' : null,
    };
    // Test the key against Bankr API
    const baseUrl = (process.env.BANKRBOT_API_URL || 'https://api.bankr.bot').replace(/\/+$/, '');
    axios.post(`${baseUrl}/agent/prompt`, { prompt: 'ping' }, {
      headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      timeout: 15000
    }).then(testRes => {
      result.bankrTest = { status: testRes.status, success: testRes.data?.success, jobId: testRes.data?.jobId };
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
    }).catch(e => {
      result.bankrTest = { error: e.message, status: e?.response?.status, data: e?.response?.data };
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
    });
    return;
  }

  // Governance status endpoint
  if (pathname === '/api/governance') {
    const decisions = decisionLedger?.decisions || {};
    const recentDecisions = Object.values(decisions)
      .sort((a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime())
      .slice(0, 20);
    return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      canonicalExecutor: CANONICAL_EXECUTOR,
      enforceCanonicalPath: ENFORCE_CANONICAL_PATH,
      dryRunMode: DRY_RUN_MODE,
      liveTradingEnabled: LIVE_TRADING_ENABLED,
      autonomousTradingEnabled: AUTONOMOUS_TRADING_ENABLED,
      circuitBreakerTripped: dailyCircuitBreaker.tripped,
      circuitBreakerReason: dailyCircuitBreaker.reason,
      todayPnl: dailyCircuitBreaker.todayPnl,
      todayTrades: dailyCircuitBreaker.todayTrades,
      paperTradingMode: PAPER_TRADING_MODE,
      executionEnabled: EXECUTION_ENABLED,
      bankrBudget: bankrBudget,
      recentDecisions,
      decisionCount: Object.keys(decisions).length,
      // Pass 1: compliance/execution status
      compliance: getComplianceSnapshot(),
      clobEnabled: !!(process.env.POLYMARKET_CLOB_API_URL || true)
    }));
  }

  // Pass 1: Compliance status endpoint
  if (pathname === '/api/compliance') {
    return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(getComplianceSnapshot()));
  }

  // Backtest endpoint
  if (pathname === '/api/backtest') {
    if (!backtester) {
      return res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Backtester not available' }));
    }
    // Run backtest (async) — use .then() since handler isn't async
    try {
      const repair = backtester.repairTrainingData();
      backtester.runBacktest({}, decisionLedger).then(result => {
        result.repair = repair;
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
      }).catch(e => {
        res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: e.message }));
      });
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  // On-demand resolution trigger — fires resolvePaperTrades() immediately
  // (normally runs every 30 min via setInterval; this lets the UI force a check)
  if (pathname === '/api/resolve-now') {
    if (resolveInFlight) {
      return res.writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ ok: false, message: 'Resolve already in progress' }));
    }
    resolvePaperTrades().catch(e => addRationale(`Manual resolve error: ${e.message}`));
    return res.writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ ok: true, message: 'Resolution triggered' }));
  }

  // Paper performance / go-live confidence endpoint
  if (pathname === '/api/paper-performance') {
    try {
      const decisions = decisionLedger?.decisions || {};
      const all = Object.values(decisions).filter(d =>
        d.status === 'PAPER_TRADE' ||
        (d.status === 'STATE_COMMITTED' && d.entryPrice != null && d.decisionType !== 'exit') ||
        (d.status === 'DECISION_GENERATED' && d.amount != null && d.decisionType !== 'exit')
      );
      const totalTrades = all.length;
      const resolved = all.filter(d => d.resolved && d.outcome && d.outcome !== 'VOID');
      const voids = all.filter(d => d.resolved && d.outcome === 'VOID').length;
      const wins = resolved.filter(d => d.outcome === 'WIN').length;
      const losses = resolved.filter(d => d.outcome === 'LOSS').length;
      const winRate = resolved.length > 0 ? Math.round((wins / resolved.length) * 1000) / 10 : null;
      const avgPnl = resolved.length > 0
        ? Math.round(resolved.reduce((s, d) => s + (d.pnl || 0), 0) / resolved.length * 100) / 100
        : null;
      // Brier score from resolved trades with forecastAccuracy recorded
      const withAccuracy = resolved.filter(d => d.forecastAccuracy != null);
      const brierScore = withAccuracy.length > 0
        ? Math.round(withAccuracy.reduce((s, d) => s + d.forecastAccuracy * d.forecastAccuracy, 0) / withAccuracy.length * 1000) / 1000
        : null;
      // Edge accuracy: avg |forecastProb/100 - actual outcome|
      const withForecast = resolved.filter(d => d.forecastProb != null);
      const avgEdgeAccuracy = withForecast.length > 0
        ? Math.round(withForecast.reduce((s, d) => s + Math.abs((d.forecastProb / 100) - (d.outcome === 'WIN' ? 1 : 0)), 0) / withForecast.length * 1000) / 1000
        : null;

      // Go-live recommendation bands
      let recommendation, band;
      if (resolved.length < 20) {
        band = 'yellow';
        recommendation = `Need ${20 - resolved.length} more resolved trades before assessing live readiness.`;
      } else if (resolved.length < 50 && (winRate == null || winRate < 55)) {
        band = 'orange';
        recommendation = `${resolved.length} resolved trades, win rate ${winRate ?? '--'}% — target 55%+ before going live.`;
      } else if (winRate != null && winRate >= 60 && (brierScore == null || brierScore < 0.2)) {
        band = 'green';
        recommendation = `✅ ${resolved.length} resolved trades, win rate ${winRate}% — performance supports switching to live.`;
      } else {
        band = 'orange';
        recommendation = `${resolved.length} resolved trades, win rate ${winRate ?? '--'}% — target 60%+ win rate and Brier < 0.2 before going live.`;
      }

      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        totalTrades,
        resolvedTrades: resolved.length,
        voidedTrades: voids,
        pendingTrades: totalTrades - resolved.length - voids,
        wins,
        losses,
        winRate,
        avgPnl,
        brierScore,
        avgEdgeAccuracy,
        band,
        recommendation
      }));
    } catch (e) {
      return res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: e.message }));
    }
  }

  // Brier scores endpoint
  if (pathname === '/api/brier') {
    try {
      const brierFile = path.join(STATE_DIR, 'brier-scores.json');
      if (fs.existsSync(brierFile)) {
        const data = JSON.parse(fs.readFileSync(brierFile, 'utf8'));
        return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
      }
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ cities: {}, global: { count: 0 } }));
    } catch (e) {
      return res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: e.message }));
    }
  }

  // Test endpoint: log a paper trade and show state info
  if (pathname === '/api/test-paper') {
    const testId = `test-${Date.now()}`;
    if (decisionLedger) {
      decisionLedger.decisions = decisionLedger.decisions || {};
      decisionLedger.decisions[testId] = {
        decisionId: testId,
        marketId: 'test-123',
        side: 'BUY YES',
        amount: 5,
        city: 'test-city',
        timestamp: new Date().toISOString(),
        edge: 25,
        forecastProb: 75,
        marketProb: 50,
        entryPrice: 0.50,
        status: 'PAPER_TRADE',
        resolved: false
      };
      saveDecisionLedger();
    }
    const ledgerFile = path.join(STATE_DIR, 'decision-ledger.json');
    return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      testId,
      stateDir: STATE_DIR,
      ledgerFile,
      ledgerExists: fs.existsSync(ledgerFile),
      ledgerSize: fs.existsSync(ledgerFile) ? fs.statSync(ledgerFile).size : 0,
      decisionsCount: Object.keys(decisionLedger?.decisions || {}).length,
      envStateDir: process.env.WEATHERCLAW_STATE_DIR || 'not set'
    }));
  }

  res.writeHead(404).end('Not found');
});

const wss = new WebSocket.Server({ server });
function broadcast(type, data) {
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify({ type, data }));
  }
}

function wsHeartbeat() { this.isAlive = true; }

function isTerminalBankrStatus(status = '') {
  return ['completed', 'completed_empty', 'timeout', 'failed', 'stale_cache', 'terminal_error'].includes(String(status || '').toLowerCase());
}

function buildBankrPositionsPayload({ positions, state = bankrPositionsState, cache = bankrOpenCache, fallbackError = bankrPositionsError } = {}) {
  const ids = Array.isArray(cache?.ids) ? cache.ids : [];
  const richPositions = Array.isArray(cache?.richPositions) ? cache.richPositions : null;
  const normalizedPositions = Array.isArray(positions)
    ? positions
    : (richPositions && richPositions.length
      ? richPositions.map(p => ({ ...p, status: p.status || 'open', source: p.source || state.source || 'bankr-cache' }))
      : ids.map(id => ({ marketId: String(id), marketTitle: `Open Position ${id}`, status: 'open', source: state.source || 'bankr-cache' })));
  const derivedStatus = state.status || ((state.fetchedAt || cache?.fetchedAt) ? 'completed' : 'idle');
  const parseDiagnostics = state.parseDiagnostics || null;
  const parserRejectedIds = Number(parseDiagnostics?.rejectedIdsCount || 0);
  const parserExtractedIds = Number(parseDiagnostics?.idsExtractedCount || 0);
  const hasRawResponse = !!(parseDiagnostics?.rawResponsePreview && String(parseDiagnostics.rawResponsePreview).trim());
  const shouldAvoidFalseEmpty = parserRejectedIds > 0 && parserExtractedIds === 0 && hasRawResponse;
  const effectiveStatus = (derivedStatus === 'completed' && normalizedPositions.length === 0 && !shouldAvoidFalseEmpty)
    ? 'completed_empty'
    : derivedStatus;
  return {
    positions: normalizedPositions,
    count: normalizedPositions.length,
    fetchedAt: state.fetchedAt || cache?.fetchedAt || null,
    reliable: state.reliable != null ? !!state.reliable : !!cache?.reliable,
    status: effectiveStatus,
    terminal: state.terminal != null ? !!state.terminal : isTerminalBankrStatus(effectiveStatus),
    authoritative: state.authoritative != null
      ? !!state.authoritative
      : (((state.reliable != null ? !!state.reliable : !!cache?.reliable) && (effectiveStatus === 'completed' || effectiveStatus === 'completed_empty'))),
    failureClass: state.failureClass || null,
    statusDetail: state.statusDetail || null,
    error: state.error || fallbackError || null,
    warning: state.warning || null,
    source: state.source || (ids.length ? 'bankr-cache' : null),
    jobId: state.jobId || null,
    lastAttemptAt: state.lastAttemptAt || null,
    lastSuccessAt: state.lastSuccessAt || null,
    pollAttempts: state.pollAttempts || 0,
    verificationSummary: state.verificationSummary || null,
    parseDiagnostics,
    budgetBlocked: !!state.budgetBlocked,
    staleCacheServed: effectiveStatus === 'stale_cache',
    cacheAgeMs: cache?.fetchedAt ? Math.max(0, Date.now() - new Date(cache.fetchedAt).getTime()) : null
  };
}

async function runQuickEdgeWithSpawn(spawnFn = spawn) {
  if (scanInFlight) return { success: false, error: 'Scan already running' };
  scanInFlight = true;
  addRationale('Scan started (dynamic >12h temperature markets).');

  return await new Promise((resolve) => {
    let settled = false;
    let child;
    let stderr = '';

    const outFile = path.join(STATE_DIR, `scan-out-${Date.now()}-${Math.random().toString(36).slice(2, 9)}.json`);

    const finalize = (result) => {
      if (settled) return;
      settled = true;
      scanInFlight = false;
      try { fs.unlinkSync(outFile); } catch (e) { if (e.code !== 'ENOENT') console.error('Failed to cleanup scan output file:', e); }
      resolve(result);
    };

    try {
      child = spawnFn('node', [QUICK_EDGE, '--json', '--ml', '--all', '--mode=research', `--out=${outFile}`], { cwd: ROOT, env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=512' } });
    } catch (e) {
      addRationale(`Scan spawn error: ${e.message}`);
      return finalize({ success: false, error: e.message });
    }

    const timer = setTimeout(() => {
      addRationale('Scan timeout (600s) — killing child process.');
      try { child.kill('SIGTERM'); } catch {}
      setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 5000);
    }, 600000);

    child.stdout.on('data', () => {});
    child.stderr.on('data', d => stderr += d.toString());
    child.once('error', (err) => {
      clearTimeout(timer);
      addRationale(`Scan process error: ${err.message}`);
      finalize({ success: false, error: err.message });
    });

    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (code !== 0 || signal) {
        const reason = signal ? `killed by ${signal} (likely OOM or timeout)` : (stderr.slice(0, 200) || `exit ${code}`);
        addRationale(`Scan failed: ${reason}`);
        return finalize({ success: false, error: reason });
      }
      try {
        const raw = fs.readFileSync(outFile, 'utf8');
        const data = JSON.parse(raw);
        const allEdges = data.allEdges || data.highConfidenceSet || data.edges || [];
        detectNewEmergingMarkets(allEdges);
        updateSourceReliabilityFromEdges(allEdges);

        const scanTimestamp = new Date().toISOString();
        const recentReconciliationHistory = appendReconciliationHistory({
          timestamp: scanTimestamp,
          officialPageMarketCount: Number(data.officialPageMarketCount || 0),
          gammaHydratedActiveFutureMarketCount: Number(data.gammaHydratedActiveFutureMarketCount || 0),
          actionableCount: Number(data.gammaTradeEligibleCount || 0),
          watchlistCount: Number(data.watchlistCount || 0),
          reconciliationDelta: Number(data.reconciliationDelta || 0),
          reconciliationDeltaReason: data.reconciliationDeltaReason || null
        });
        lastScan = {
          ...data,
          timestamp: scanTimestamp,
          edges: data.edges || [],
          allEdges,
          reconciliationHistory: recentReconciliationHistory,
          summary: {
            totalMarkets: data.totalMarkets || 0,
            qualifyingEdges: data.qualifyingEdges || 0,
            actionableCount: data.actionableCount || 0,
            watchlistCount: data.watchlistCount || 0,
            failClosedStatus: data.failClosedStatus || 'FAIL',
            reconciliationDelta: data.reconciliationDelta || 0,
            reconciliationDeltaReason: data.reconciliationDeltaReason || null,
            dateBuckets: data.dateBuckets || {},
            reconciliationSummary: data.reconciliationSummary || null,
            reconciliationHistory: recentReconciliationHistory
          }
        };
        atomicWriteJson(LAST_SCAN_FILE, lastScan);
        appendEvent('SCAN_COMPLETED', {
          totalMarkets: lastScan.summary.totalMarkets,
          qualifyingEdges: lastScan.summary.qualifyingEdges
        });

        const point = {
          timestamp: new Date().toISOString(),
          topEdge: allEdges[0]?.edge || 0,
          topConfidence: allEdges[0]?.overallConfidence || allEdges[0]?.confidence || 0,
          qualifyingCount: (data.edges || []).length
        };
        edgeHistory.push(point);
        if (edgeHistory.length > 1000) edgeHistory = edgeHistory.slice(-1000);
        atomicWriteJson(EDGE_HISTORY_FILE, edgeHistory);

        broadcast('scan_results', lastScan);
        broadcast('edges', edgeHistory.slice(-200));
        broadcast('calibration_diagnostics', getCalibrationDiagnostics());

        const topCal = allEdges.find(e => Number(e.calibrationDelta || 0) !== 0);
        if (topCal) {
          addRationale(`Calibration applied: ${topCal.market} (samples ${topCal.calibrationSamplesCity || 0}) → Conf ${topCal.preCalibrationConfidence || topCal.confidence}% → ${topCal.confidence}%`);
        }
        addRationale(`Scan complete: ${allEdges.length} candidates, ${(data.edges || []).length} autotrade-qualified.`);

        // Forecast health diagnostics — surface to dashboard rationale feed
        const fStatus = data.forecastProviderStatus || 'unknown';
        const noFcst = Number(data.noForecastCount || data.forecastFailureSummary?.noForecastCount || 0);
        const totalMkts = Number(data.totalMarkets || 0);
        if (fStatus !== 'ok' || noFcst > 0) {
          addRationale(`⚠️ Forecast status: ${fStatus} — ${noFcst}/${totalMkts} markets missing forecast`);
        }
        const pss = data.providerStatusSummary || {};
        const providerLines = Object.entries(pss).map(([prov, d]) => {
          const contrib = d.contributions || 0;
          const topStatus = Object.entries(d.statuses || {}).sort((a, b) => b[1] - a[1]).map(([s, n]) => `${s}×${n}`).join(',');
          const topReason = Object.entries(d.reasons || {}).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([r, n]) => `${r}×${n}`).join(',');
          return `${prov}: ok=${contrib} [${topStatus}]${topReason ? ' reasons=' + topReason : ''}`;
        });
        if (providerLines.length > 0) {
          addRationale(`  Providers: ${providerLines.join(' | ')}`);
        }
        const coordsMissing = Number(data.forecastFailureSummary?.coordsMissingCount || 0);
        if (coordsMissing > 0) {
          const noCoordCities = (data.citiesAttempted || []).filter(c => {
            // We can't call resolveCityCoords here, just report the count
            return false;
          });
          addRationale(`  Coords missing for ${coordsMissing} cities — add to CITY_COORDS in quick-edge.js`);
        }
        return finalize({ success: true, data: lastScan });
      } catch (e) {
        addRationale(`Scan parse error: ${e.message}`);
        finalize({ success: false, error: e.message });
      }
    });
  });
}

async function runQuickEdge() {
  return runQuickEdgeWithSpawn(spawn);
}

function goodPrice(edge) {
  return Number(edge.spreadPercent || 100) <= AUTO_RULES.maxSpreadPct &&
    Number(edge.slippageEstimatePercent || 100) <= AUTO_RULES.maxSlippagePct &&
    Math.max(Number(edge.volume || 0), Number(edge.liquidity || 0)) >= AUTO_RULES.minLiquidity;
}

// Returns true if the market is already near-certain and the trade has essentially zero upside.
// A market at 0-4¢ for YES (or 96-100¢ for YES / i.e. 0-4¢ for NO) is effectively resolved.
// Also enforces a higher edge hurdle for low-probability directional bets
// where model forecasts have historically been unreliable.
function isBadEntry(edge) {
  const mktProb = Number(edge.marketProb || edge.marketProbPercent || 50);
  const direction = String(edge.direction || '');
  const edgePct = Number(edge.edge || 0);
  const fProb = Number(edge.forecastProb ?? edge.fProb ?? edge.modelProb ?? -1);

  // Extreme prices: near-zero upside whether we win or lose
  if (direction.includes('YES') && mktProb < 5) return true;   // market already says near-certain NO

  // BUY NO when market already prices YES at 75%+: systematic loser pattern.
  if (direction.includes('NO') && mktProb > 75) return true;

  // Model/market extreme disagreement: fProb < 5% with mktProb > 70% = model failure
  if (fProb >= 0 && fProb < 5 && mktProb > 70) return true;

  // Symmetric: fProb > 85% with mktProb < 20% — model artifact on YES side (tightened from 95/30)
  if (fProb >= 0 && fProb > 85 && mktProb < 20) return true;

  // ─── Range bucket markets ("between X-Y°F") require stricter entry rules ───
  // Research: gopfan2 ($2M+ profit on Polymarket weather) only enters:
  //   YES: below 15¢ — only genuine long shots worth the risk
  //   NO:  only when model is highly confident bucket misses (fProb < 15%)
  // At 29¢, a narrow 1°F bucket has insufficient expected return for the variance.
  // fProb=99% on a 1°F bucket is a model artifact — GFS ensemble can't all land in 0.56°C.
  const marketText = String(edge.market || edge.question || '').toLowerCase();
  const isRangeBucket = marketText.includes(' between ') || /\d+-\d+/.test(marketText);
  if (isRangeBucket) {
    // BUY YES on range bucket: block all ≥5¢ entries — with single-source Gaussian,
    // fProb≫mktProb on tight buckets is a model artifact, not a real edge.
    // The general mktProb<5 guard above already blocks 0-4¢, so net result = no range YES trades.
    if (direction.includes('YES') && mktProb >= 5) return true;
    // BUY NO on range bucket: model must be confident (fProb < 15%) about the miss
    // Trades with fProb=13-26% on range buckets have been consistent losers
    if (direction.includes('NO') && fProb >= 0 && fProb >= 15) return true;
  }

  // Low-probability YES bets (5–25¢) on non-range markets: require meaningful edge
  if (!isRangeBucket && direction.includes('YES') && mktProb < 25) {
    if (edgePct < 20) return true;
  }

  return false;
}

// Returns the number of resolved LOSS outcomes for a given city+direction in the last windowMs.
function recentCityDirectionLosses(city, direction, windowMs = 24 * 60 * 60 * 1000) {
  if (!city) return 0;
  const decisions = decisionLedger?.decisions || {};
  const cutoff = Date.now() - windowMs;
  const isYes = String(direction).toLowerCase().includes('yes');
  return Object.values(decisions).filter(d => {
    if (!d.resolved || d.outcome !== 'LOSS') return false;
    if (String(d.city || '').toLowerCase() !== String(city).toLowerCase()) return false;
    const dIsYes = String(d.side || d.direction || '').toLowerCase().includes('yes');
    if (dIsYes !== isYes) return false;
    const ts = new Date(d.resolvedAt || d.updatedAt || d.createdAt || 0).getTime();
    return ts >= cutoff;
  }).length;
}

function pickAmount(walletBalance) {
  const pctAmount = walletBalance * (AUTO_RULES.sizePct / 100);
  return Math.max(1, Math.min(AUTO_RULES.maxPerTrade, Number(pctAmount.toFixed(2))));
}

function parseBankrExecutionResult(responseText = '') {
  const raw = String(responseText || '').trim();
  const txt = raw.toLowerCase();
  const failurePatterns = [
    'not enough',
    'insufficient',
    'balance',
    'failed',
    'unable to',
    'cannot place',
    'could not place',
    'error',
    'rejected'
  ];
  const hardFail = failurePatterns.some(p => txt.includes(p));
  if (hardFail) {
    const m = raw.match(/([^\n.]*?(?:not enough|insufficient|failed|error|rejected)[^\n.]*)/i);
    return { ok: false, reason: m ? m[1].trim() : 'Bankr response indicates failure', raw };
  }

  const successPatterns = [
    'order submitted',
    'order placed',
    'bet placed',
    'position opened',
    'tx hash',
    'transaction',
    'filled',
    'successfully'
  ];
  const softSuccess = successPatterns.some(p => txt.includes(p));
  if (softSuccess) return { ok: true, reason: 'Execution confirmed in Bankr response', raw };

  // If Bankr completed but message is neutral, accept as submitted but mark unverified.
  return { ok: true, unverified: true, reason: 'Execution completion without explicit fill markers', raw };
}

async function executeViaBankr(edge, amount, progressCb = () => {}, ctx = {}) {
  const decisionCtx = {
    runId: ctx.runId || null,
    decisionId: ctx.decisionId || null,
    marketId: String(edge?.id || ctx.marketId || ''),
    side: String(edge?.direction || ctx.side || ''),
    source: ctx.source || 'unknown',
    decisionType: ctx.decisionType || 'open'
  };

  if (!canonicalExecutionAllowed()) {
    checkpointDecision(decisionCtx, 'ORDER_NOT_SENT', {
      reason: `Canonical path lock active (CANONICAL_EXECUTOR=${CANONICAL_EXECUTOR})`
    });
    return { success: false, error: `Canonical path lock active (CANONICAL_EXECUTOR=${CANONICAL_EXECUTOR})` };
  }

  // P2.5: Paper trading mode — simulate trade, don't send real order (runs FIRST, before kill switch)
  const isExit = (ctx.decisionType || '').toLowerCase() === 'exit' || (ctx.source || '').includes('exit');
  const isManual = (ctx.source || '') === 'manual';
  if (PAPER_TRADING_MODE && !isExit && !isManual) {
    // Grab edge data from the edge object OR look it up from the last scan
    const edgeData = edge || {};
    let scanEdge = edgeData.edge ?? edgeData.edgePercent ?? null;
    let scanForecastProb = edgeData.forecastProb ?? edgeData.forecastProbPercent ?? null;
    let scanMarketProb = edgeData.marketProb ?? edgeData.marketProbPercent ?? null;
    let scanCity = edgeData.city || null;
    let scanConfidence = edgeData.overallConfidence || edgeData.confidence || null;
    
    // Fallback: look up from last scan results if edge object is missing data
    if (scanEdge == null && decisionCtx.marketId) {
      const scanMatch = (lastScan.allEdges || lastScan.edges || []).find(e => 
        String(e.id) === String(decisionCtx.marketId) && String(e.direction) === String(decisionCtx.side)
      );
      if (scanMatch) {
        scanEdge = scanMatch.edge ?? scanMatch.edgePercent ?? null;
        scanForecastProb = scanMatch.forecastProb ?? scanMatch.forecastProbPercent ?? null;
        scanMarketProb = scanMatch.marketProb ?? scanMatch.marketProbPercent ?? null;
        scanCity = scanMatch.city || scanCity;
        scanConfidence = scanMatch.overallConfidence || scanMatch.confidence || scanConfidence;
      }
    }
    
    addRationale(`📝 Paper: ${decisionCtx.side} $${amount} on ${decisionCtx.marketId} (${scanCity}) | edge=${scanEdge} fProb=${scanForecastProb} mProb=${scanMarketProb} conf=${scanConfidence}`);
    
    // Entry price = market probability (what you'd pay YES or NO)
    const entryPrice = scanMarketProb != null ? Number(scanMarketProb) / 100 : null;
    const entrySide = decisionCtx.side; // BUY YES or BUY NO
    
    checkpointDecision(decisionCtx, 'PAPER_TRADE', {
      reason: 'Paper trading mode — trade simulated, not sent',
      marketId: decisionCtx.marketId,
      side: decisionCtx.side,
      amount,
      city: scanCity || ctx.city || null,
      timestamp: nowIso(),
      edge: scanEdge != null ? Number(scanEdge) : null,
      forecastProb: scanForecastProb != null ? Number(scanForecastProb) : null,
      marketProb: scanMarketProb != null ? Number(scanMarketProb) : null,
      entryPrice,
      confidence: scanConfidence || null,
      marketTitle: edgeData.market || edgeData.title || edgeData.question || null,
      direction: edgeData.direction || decisionCtx.side || null,
      resolved: false,
      outcome: null,
      pnl: null
    });
    appendEvent('TRADE_PAPER', {
      runId: decisionCtx.runId,
      decisionId: decisionCtx.decisionId,
      marketId: decisionCtx.marketId,
      side: decisionCtx.side,
      amount,
      edge: edge?.edge,
      forecastProb: edge?.forecastProb
    });
    return {
      success: true,
      paperTrade: true,
      dryRun: true,
      message: `📝 Paper trade: ${decisionCtx.side} $${amount} on ${decisionCtx.marketId}`,
      decisionId: decisionCtx.decisionId
    };
  }

  // P0 SAFETY: Autonomous trading kill switch (allow exits through)
  if (!AUTONOMOUS_TRADING_ENABLED && !isExit) {
    checkpointDecision(decisionCtx, 'ORDER_NOT_SENT', {
      reason: 'Autonomous trading frozen (set AUTONOMOUS_TRADING_ENABLED=true to enable)'
    });
    return { success: false, error: 'Autonomous trading frozen — set AUTONOMOUS_TRADING_ENABLED=true in .env' };
  }

  // P2: Daily loss circuit breaker (allow exits through)
  if (!isExit) {
    const cb = checkDailyCircuitBreaker();
    if (!cb.allowed) {
      checkpointDecision(decisionCtx, 'ORDER_BLOCKED', { reason: cb.reason });
      return { success: false, error: cb.reason };
    }
  }

  if (!liveExecutionAllowed()) {
    checkpointDecision(decisionCtx, 'ORDER_NOT_SENT', {
      reason: 'Dry-run safety harness active (set LIVE_TRADING_ENABLED=true and DRY_RUN=false to send orders)'
    });
    appendEvent('TRADE_DRY_RUN', {
      runId: decisionCtx.runId,
      decisionId: decisionCtx.decisionId,
      marketId: decisionCtx.marketId,
      side: decisionCtx.side,
      amount
    });
    return {
      success: true,
      dryRun: true,
      message: 'Dry-run safety harness active (order not sent)'
    };
  }

  try {
    const apiKey = getBankrApiKey();
    if (!apiKey) {
      checkpointDecision(decisionCtx, 'ORDER_FAILED', { reason: 'Invalid/missing Bankr API key in environment' });
      return { success: false, error: 'Invalid/missing Bankr API key in environment' };
    }

    // P0 SAFETY: Require fresh position data before trading
    if (!isExit) {
      const posAge = bankrOpenCache?.fetchedAt ? (Date.now() - new Date(bankrOpenCache.fetchedAt).getTime()) : Infinity;
      const MAX_POS_AGE = 10 * 60 * 1000; // 10 minutes
      if (posAge > MAX_POS_AGE) {
        const ageMin = Math.round(posAge / 60000);
        const msg = `Position data stale (${ageMin}min old, max ${MAX_POS_AGE / 60000}min) — refresh positions before trading`;
        checkpointDecision(decisionCtx, 'ORDER_BLOCKED', { reason: msg });
        return { success: false, error: msg };
      }
      if (bankrPositionsState?.status === 'failed' || bankrPositionsState?.status === 'timeout') {
        const msg = `Position sync unhealthy (status: ${bankrPositionsState.status}) — resolve before trading`;
        checkpointDecision(decisionCtx, 'ORDER_BLOCKED', { reason: msg });
        return { success: false, error: msg };
      }
    }

    if (!spendBankrPromptBudget('trade')) {
      const remaining = bankrPromptBudgetRemaining();
      const msg = `Bankr prompt budget exhausted (remaining=${remaining}).`;
      checkpointDecision(decisionCtx, 'ORDER_FAILED', { reason: msg });
      return { success: false, error: msg };
    }

    const baseUrlRaw = process.env.BANKRBOT_API_URL || 'https://api.bankr.bot';
    const baseUrl = baseUrlRaw.replace(/\/+$/, '').replace(/\/v1$/, '');

    const side = String(edge.direction || '').includes('YES') ? 'YES' : 'NO';
    // Best-effort price limit: include max price in the prompt to reduce slippage.
    // Not a hard guarantee since Bankr uses natural-language execution — true fill
    // verification is handled by the ORDER_UNVERIFIED delayed check.
    const marketProbPct = Number(edge.marketProb || edge.marketProbPercent || 0);
    const maxPriceCents = marketProbPct > 0
      ? Math.min(99, Math.round(marketProbPct * 1.05))  // 5% slippage tolerance
      : null;
    const priceClause = maxPriceCents != null ? ` Do not fill above ${maxPriceCents}¢ per share.` : '';
    const prompt = `Place a ${side} bet of $${amount} on Polymarket market "${edge.market}" (Market ID: ${edge.id}).${priceClause}`;

    progressCb({ phase: 'submit', message: 'Submitting job to Bankr...' });
    const submit = await axios.post(`${baseUrl}/agent/prompt`, { prompt }, {
      headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' }, timeout: 30000
    });

    if (!submit.data?.success || !submit.data?.jobId) {
      checkpointDecision(decisionCtx, 'ORDER_FAILED', { reason: 'Bankr submit failed' });
      return { success: false, error: 'Bankr submit failed', raw: submit.data };
    }

    const jobId = submit.data.jobId;
    checkpointDecision(decisionCtx, 'ORDER_SUBMITTED', { jobId, amount: Number(amount), submittedAt: nowIso() });

    const autoState = loadAutoState();
    autoState.pendingJobs = autoState.pendingJobs || {};
    autoState.pendingJobs[jobId] = {
      marketId: edge.id,
      market: edge.market,
      direction: edge.direction,
      amount,
      decisionId: decisionCtx.decisionId || null,
      runId: decisionCtx.runId || null,
      createdAt: nowIso()
    };
    saveAutoState(autoState);

    addRationale(`Bankr job submitted for ${edge.market} (job ${jobId}).`);
    appendEvent('TRADE_SUBMITTED', {
      runId: decisionCtx.runId,
      decisionId: decisionCtx.decisionId,
      jobId,
      marketId: edge.id,
      market: edge.market,
      direction: edge.direction,
      amount
    });
    progressCb({ phase: 'submitted', jobId, message: `Bankr job submitted: ${jobId}` });

    const maxPolls = 30;
    const pollInterval = 10000; // 10s per poll, ~5min total
    for (let i = 0; i < maxPolls; i++) {
      await new Promise(r => setTimeout(r, pollInterval));
      progressCb({ phase: 'polling', jobId, attempt: i + 1, message: `Polling Bankr job (${i + 1}/${maxPolls})...` });

      const poll = await axios.get(`${baseUrl}/agent/job/${jobId}`, {
        headers: { 'Authorization': `Bearer ${apiKey}` }, timeout: 15000
      });

      const status = poll.data?.status;
      progressCb({ phase: 'status', jobId, status, response: poll.data?.response || null });

      if (status === 'completed') {
        const st = loadAutoState();
        if (st.pendingJobs) { delete st.pendingJobs[jobId]; saveAutoState(st); }
        const verdict = parseBankrExecutionResult(poll.data?.response || '');
        if (!verdict.ok) {
          checkpointDecision(decisionCtx, 'ORDER_FAILED', { jobId, reason: verdict.reason });
          appendEvent('TRADE_FAILED', { jobId, status: 'completed_with_failure_message', error: verdict.reason });
          return { success: false, jobId, error: verdict.reason, response: poll.data?.response || '' };
        }
        if (verdict.unverified) {
          // Bankr completed but didn't emit explicit fill markers — mark as unverified and
          // schedule a delayed Polymarket position check to confirm the fill.
          checkpointDecision(decisionCtx, 'ORDER_UNVERIFIED', {
            jobId,
            confirmedAt: nowIso(),
            unverified: true,
            rawResponse: (poll.data?.response || '').slice(0, 200)
          });
          appendEvent('TRADE_UNVERIFIED', { jobId, status });
          addRationale(`⚠️ Order unverified for ${decisionCtx.marketId} — scheduling fill check in 5 min`);
          // Delayed fill verification: check Polymarket positions API after 5 minutes
          setTimeout(async () => {
            try {
              const posResult = await getBankrDirectPositions();
              const ids = (posResult?.ids || []).map(String);
              const matched = ids.includes(String(decisionCtx.marketId));
              if (matched) {
                checkpointDecision(decisionCtx, 'ORDER_CONFIRMED', { jobId, confirmedAt: nowIso(), verifiedAt: nowIso(), verifySource: 'delayed_position_check' });
                addRationale(`✅ Delayed fill verified for ${decisionCtx.marketId} — position found on Polymarket`);
              } else {
                checkpointDecision(decisionCtx, 'ORDER_FAILED', { jobId, reason: 'Delayed fill check: position not found on Polymarket 5 min after Bankr completion' });
                addRationale(`❌ Delayed fill check FAILED for ${decisionCtx.marketId} — no matching position found`);
              }
            } catch (verifyErr) {
              addRationale(`Delayed fill check error for ${decisionCtx.marketId}: ${verifyErr.message}`);
            }
          }, 5 * 60 * 1000);
          return { success: true, jobId, response: poll.data.response, unverified: true };
        }
        checkpointDecision(decisionCtx, 'ORDER_CONFIRMED', {
          jobId,
          confirmedAt: nowIso(),
          unverified: false
        });
        appendEvent('TRADE_FILLED', { jobId, status, unverified: false });
        return { success: true, jobId, response: poll.data.response, unverified: false };
      }
      if (status === 'failed' || status === 'cancelled') {
        const st = loadAutoState();
        if (st.pendingJobs) { delete st.pendingJobs[jobId]; saveAutoState(st); }
        checkpointDecision(decisionCtx, 'ORDER_FAILED', { jobId, reason: poll.data.error || status });
        appendEvent('TRADE_FAILED', { jobId, status, error: poll.data.error || status });
        return { success: false, jobId, error: poll.data.error || status, raw: poll.data };
      }
    }

    const st = loadAutoState();
    if (st.pendingJobs) { delete st.pendingJobs[jobId]; saveAutoState(st); }
    checkpointDecision(decisionCtx, 'ORDER_FAILED', { jobId, reason: 'Bankr job poll timeout (~5min at 10s polling interval)' });
    return { success: false, error: 'Bankr job poll timeout (~5min at 10s polling interval)', jobId };
  } catch (err) {
    const status = err?.response?.status;
    const detail = err?.response?.data || err.message;
    const msg = `Bankr request error${status ? ` (${status})` : ''}: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`;
    checkpointDecision(decisionCtx, 'ORDER_FAILED', { reason: msg });
    return { success: false, error: msg };
  }
}

async function runBankrPrompt(prompt, progressCb = () => {}, opts = {}) {
  const apiKey = getBankrApiKey();
  if (!apiKey) return { success: false, error: 'Invalid/missing Bankr API key in environment', status: 'terminal_error', terminal: true, authoritative: false, failureClass: 'config_invalid', statusDetail: 'bankr_api_key_missing_or_invalid' };

  const scope = String(opts.scope || 'ops').toLowerCase();
  const baseUrlRaw = process.env.BANKRBOT_API_URL || 'https://api.bankr.bot';
  const baseUrl = baseUrlRaw.replace(/\/+$/, '').replace(/\/v1$/, '');

  const maxPolls = Number(opts.maxPolls || 4);
  const pollMs = Number(opts.pollMs || 15000);
  const attempts = Number(opts.attempts || 1);
  const backoffBaseMs = Number(opts.backoffBaseMs || 15000);
  let totalPollAttempts = 0;
  let lastAttemptAt = null;
  let lastJobId = null;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (!spendBankrPromptBudget(scope)) {
      const remaining = bankrPromptBudgetRemaining();
      const msg = `Bankr prompt budget blocked for scope=${scope} (remaining=${remaining}, reserve=${BANKR_PROMPT_RESERVE_FOR_TRADES}).`;
      progressCb({ phase: 'budget-blocked', attempt, message: msg });
      return { success: false, error: msg, status: 'terminal_error', terminal: true, authoritative: false, failureClass: 'budget_blocked', statusDetail: 'prompt_budget_guard_blocked', pollAttempts: totalPollAttempts, lastAttemptAt, jobId: lastJobId, verificationSummary: msg };
    }

    const submitAt = new Date().toISOString();
    lastAttemptAt = submitAt;
    try {
      progressCb({ phase: 'submit', attempt, message: `Submitting Bankr verification query (attempt ${attempt}/${attempts})...` });
      refreshBankrBudget();
      const _budgetUsed = Number(bankrBudget.promptCalls || 0);
      const _budgetLimit = Number(BANKR_DAILY_PROMPT_BUDGET || 900);
      addRationale(`[Bankr] Submitting prompt (attempt ${attempt}/${attempts}, scope=${scope}) — budget ${_budgetUsed}/${_budgetLimit} used today`);
      const submit = await axios.post(`${baseUrl}/agent/prompt`, { prompt }, {
        headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' }, timeout: 30000
      });
      if (!submit.data?.success || !submit.data?.jobId) {
        addRationale(`[Bankr] Submit failed (attempt ${attempt}): no jobId in response`);
        if (attempt === attempts) return { success: false, error: 'Bankr verification submit failed', status: 'failed', terminal: true, authoritative: false, failureClass: 'submit_failed', statusDetail: 'submit_response_missing_job_id', pollAttempts: totalPollAttempts, lastAttemptAt, jobId: lastJobId, verificationSummary: `submit failed after ${attempt} attempt(s)` };
      } else {
        const jobId = submit.data.jobId;
        lastJobId = jobId;
        addRationale(`[Bankr] Prompt submitted, jobId=${jobId} (attempt ${attempt}/${attempts})`);
        for (let i = 0; i < maxPolls; i++) {
          await new Promise(r => setTimeout(r, pollMs));
          const pollAt = new Date().toISOString();
          lastAttemptAt = pollAt;
          totalPollAttempts++;
          let poll;
          try {
            poll = await axios.get(`${baseUrl}/agent/job/${jobId}`, {
              headers: { 'Authorization': `Bearer ${apiKey}` }, timeout: 20000
            });
          } catch (pollErr) {
            addRationale(`[Bankr] Poll ${i + 1}/${maxPolls} error for jobId=${jobId}: ${pollErr.message}`);
            progressCb({ phase: 'poll_error', jobId, attempt, pollAttempt: i + 1, message: `Poll error: ${pollErr.message}` });
            continue;
          }
          const rawStatus = poll.data?.status;
          const safeMsg = String(poll.data?.message || poll.data?.statusMessage || '').replace(/key|token|secret|auth/gi, '[REDACTED]').slice(0, 200);
          const normalizedStatus = rawStatus === 'completed' ? 'completed'
            : (rawStatus === 'failed' || rawStatus === 'cancelled') ? 'failed'
            : 'pending';
          addRationale(`[Bankr] Poll ${i + 1}/${maxPolls} jobId=${jobId}: rawStatus=${rawStatus} normalized=${normalizedStatus} at ${pollAt}`);
          progressCb({ phase: 'status', status: rawStatus, normalizedStatus, jobId, attempt, pollAttempt: i + 1, maxPolls, message: `Verification poll ${i + 1}/${maxPolls}: ${rawStatus}${safeMsg ? ' — ' + safeMsg : ''}` });
          if (rawStatus === 'completed') {
            const summary = `completed after ${totalPollAttempts} poll attempt(s), attempt ${attempt}/${attempts}`;
            return { success: true, response: String(poll.data?.response || ''), jobId, status: 'completed', terminal: true, authoritative: true, failureClass: null, statusDetail: 'job_completed', pollAttempts: totalPollAttempts, lastAttemptAt: pollAt, verificationSummary: summary };
          }
          if (rawStatus === 'failed' || rawStatus === 'cancelled') {
            const summary = `failed at poll ${i + 1}/${maxPolls}, attempt ${attempt}/${attempts}: ${poll.data?.error || rawStatus}`;
            addRationale(`[Bankr] Job ${jobId} terminal failure: ${summary}`);
            return { success: false, error: poll.data?.error || rawStatus, jobId, status: 'failed', terminal: true, authoritative: false, failureClass: 'submit_failed', statusDetail: `job_terminal_${String(rawStatus || 'failed').toLowerCase()}`, pollAttempts: totalPollAttempts, lastAttemptAt: pollAt, verificationSummary: summary };
          }
        }
        // Exhausted polls for this attempt
        const timeoutSummary = `Verification poll timeout after ${totalPollAttempts} poll attempt(s), attempt ${attempt}/${attempts}`;
        addRationale(`[Bankr] Poll timeout for jobId=${jobId}: ${timeoutSummary}`);
        if (attempt === attempts) return { success: false, error: `Verification poll timeout after ${attempts} attempts`, jobId, status: 'timeout', terminal: true, authoritative: false, failureClass: 'poll_timeout', statusDetail: 'job_poll_timeout', pollAttempts: totalPollAttempts, lastAttemptAt, verificationSummary: timeoutSummary };
      }
    } catch (e) {
      addRationale(`[Bankr] Prompt attempt ${attempt} error: ${e.message}`);
      if (attempt === attempts) return { success: false, error: e.message, status: 'failed', terminal: true, authoritative: false, failureClass: 'submit_failed', statusDetail: 'request_error', pollAttempts: totalPollAttempts, lastAttemptAt, jobId: lastJobId, verificationSummary: `error after ${attempt} attempt(s): ${e.message}` };
    }

    const waitMs = backoffBaseMs * Math.pow(2, attempt - 1);
    progressCb({ phase: 'retry_backoff', attempt, message: `Verification retry backoff ${Math.round(waitMs / 1000)}s` });
    await new Promise(r => setTimeout(r, waitMs));
  }

  return { success: false, error: 'Verification failed after retries', status: 'failed', terminal: true, authoritative: false, failureClass: 'submit_failed', statusDetail: 'retries_exhausted', pollAttempts: totalPollAttempts, lastAttemptAt, jobId: lastJobId, verificationSummary: `failed after ${attempts} attempt(s)` };
}

async function verifyPositionClosedWithBankr(position, progressCb = () => {}) {
  // Verify by refreshing open-position list and checking whether this market is absent.
  const synced = await syncBankrOpenPositions(progressCb, {
    force: true,
    maxPolls: 12,
    pollMs: 15000,
    attempts: 3,
    backoffBaseMs: 15000
  });

  if (!synced.success) {
    return { verified: false, reason: `Bankr verify failed: ${synced.error}` };
  }

  const id = String(position.marketId);
  const isOpen = new Set((synced.ids || []).map(String)).has(id);
  if (isOpen) {
    return { verified: false, reason: `Bankr still reports market ${id} as open` };
  }

  return { verified: true, reason: `Market ${id} not present in Bankr open-position list`, source: synced.source || 'bankr' };
}


function normalizeCandidateMarketId(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const cleaned = raw
    .replace(/^['"`]|['"`]$/g, '')
    .replace(/^[({\[]+|[)}\],.;:!?]+$/g, '')
    .trim();
  if (!cleaned) return null;

  const lower = cleaned.toLowerCase();
  const junk = new Set(['open', 'none', 'market', 'yes', 'no', 'id', 'position', 'positions', 'null', 'undefined']);
  if (junk.has(lower)) return null;

  if (/^\d{4,24}$/.test(cleaned)) return cleaned;
  if (/^0x[a-f0-9]{16,}$/i.test(cleaned)) return cleaned;
  if (/^[a-f0-9]{24,}$/i.test(cleaned) && /\d/.test(cleaned)) return cleaned;

  if (/^[a-z0-9]+(?:[-_:][a-z0-9]+)+$/i.test(cleaned)) {
    const hasDigit = /\d/.test(cleaned);
    const hasMeaningfulSeparator = /[-_:]/.test(cleaned) && cleaned.length >= 7;
    if (hasDigit || hasMeaningfulSeparator) return cleaned;
  }

  return null;
}

function toFiniteNumberOrNull(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalizeBankrPosition(position = {}, source = 'bankr') {
  const rawId = position.marketId ?? position.market_id ?? position.conditionId ?? position.condition_id ?? position.id ?? null;
  const normalizedId = normalizeCandidateMarketId(rawId);
  const fallbackId = normalizedId || String(rawId || '').trim();
  const title = String(position.marketTitle ?? position.market_title ?? position.title ?? position.market ?? position.question ?? '').trim();
  return {
    marketId: fallbackId,
    marketTitle: title || `Open Position ${fallbackId || 'unknown'}`,
    side: position.side || position.outcome || position.action || position.direction || 'UNKNOWN',
    action: position.action || position.side || position.outcome || position.direction || 'UNKNOWN',
    sizeUSD: toFiniteNumberOrNull(position.sizeUSD ?? position.size_usd ?? position.size ?? position.amount),
    shares: toFiniteNumberOrNull(position.shares),
    entryPrice: toFiniteNumberOrNull(position.entryPrice ?? position.entry_price ?? position.avgEntryPrice ?? position.avg_entry_price),
    currentPrice: toFiniteNumberOrNull(position.currentPrice ?? position.current_price ?? position.curPrice),
    pnlPercent: toFiniteNumberOrNull(position.pnlPercent ?? position.pnl_percent ?? position.returnPercent),
    pnlUsd: toFiniteNumberOrNull(position.pnlUsd ?? position.pnl_usd ?? position.pnl),
    status: 'open',
    dateBucket: position.dateBucket || position.date || null,
    timestamp: position.timestamp || position.updatedAt || position.updated_at || null,
    source
  };
}

function extractMarketIds(text = '') {
  const t = String(text || '');
  const acceptedIds = new Set();
  const rejectedIds = [];
  const richPositionsById = new Map();
  let reliable = false;

  const consider = (candidate) => {
    const normalized = normalizeCandidateMarketId(candidate);
    if (normalized) {
      acceptedIds.add(normalized);
      return normalized;
    }
    if (String(candidate || '').trim()) rejectedIds.push(String(candidate).trim());
    return null;
  };

  const capturePositionArray = (arr, source = 'bankr') => {
    if (!Array.isArray(arr)) return;
    reliable = true;
    for (const position of arr) {
      if (!position || typeof position !== 'object') continue;
      const normalizedId = consider(position.marketId ?? position.market_id ?? position.conditionId ?? position.condition_id ?? position.id);
      if (!normalizedId) continue;
      const normalized = normalizeBankrPosition(position, source);
      normalized.marketId = normalizedId;
      richPositionsById.set(normalizedId, normalized);
    }
  };

  const jsonMatch = t.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      const arr = parsed?.open_market_ids;
      if (Array.isArray(arr)) {
        arr.forEach(consider);
        reliable = true;
      }
      capturePositionArray(parsed?.positions, 'bankr');
      capturePositionArray(parsed?.open_positions, 'bankr');
      capturePositionArray(parsed?.data, 'bankr');
    } catch {}
  }

  const block = t.match(/OPEN_MARKET_IDS\s*:\s*([^\n\r]+)/i);
  if (block?.[1]) {
    const v = block[1].trim();
    reliable = true;
    if (!/^none$/i.test(v)) {
      v.split(/[\s,|]+/g).forEach(consider);
    }
  }

  (t.match(/OPEN\s*:\s*([a-z0-9:_\-]{3,})/gi) || []).forEach(m => {
    const n = m.match(/OPEN\s*:\s*([a-z0-9:_\-]{3,})/i);
    if (n?.[1]) {
      consider(n[1]);
      reliable = true;
    }
  });

  (t.match(/market\s*id\s*[:#-]?\s*([a-z0-9:_\-]{3,})/gi) || []).forEach(m => {
    const n = m.match(/([a-z0-9:_\-]{3,})/i);
    if (n?.[1]) {
      consider(n[1]);
      reliable = true;
    }
  });

  if (/OPEN_MARKET_IDS\s*:\s*NONE/i.test(t) || /"open_market_ids"\s*:\s*\[\s*\]/i.test(t)) {
    reliable = true;
  }

  if (!reliable && acceptedIds.size > 0) reliable = true;

  return {
    ids: Array.from(acceptedIds),
    richPositions: Array.from(richPositionsById.values()),
    reliable,
    rejectedIds,
    rejectedIdsCount: rejectedIds.length,
    idsExtractedCount: acceptedIds.size,
    rawResponsePreview: t.slice(0, 280).replace(/[\n\r]+/g, ' ')
  };
}

// ── Fast-path: try Bankr direct portfolio/positions API ──
async function getBankrDirectPositions(progressCb = () => {}) {
  const apiKey = getBankrApiKey();
  if (!apiKey) return null;
  const baseUrl = (process.env.BANKRBOT_API_URL || 'https://api.bankr.bot').replace(/\/+$/, '').replace(/\/v1$/, '');

  const endpoints = [
    `${baseUrl}/agent/positions`,
    `${baseUrl}/agent/portfolio`,
    `${baseUrl}/agent/open-positions`
  ];

  for (const ep of endpoints) {
    try {
      progressCb({ phase: 'direct-api', message: `Trying direct API: ${ep.split('/').pop()}...` });
      spendBankrDirectCall();
      const res = await axios.get(ep, { headers: { 'Authorization': `Bearer ${apiKey}` }, timeout: 15000 });
      const data = res.data;
      if (!data) continue;

      // Handle various response shapes
      let positions = null;
      if (Array.isArray(data)) positions = data;
      else if (Array.isArray(data.positions)) positions = data.positions;
      else if (Array.isArray(data.open_positions)) positions = data.open_positions;
      else if (Array.isArray(data.data)) positions = data.data;
      else if (data.open_market_ids && Array.isArray(data.open_market_ids)) {
        return { ids: data.open_market_ids.map(normalizeCandidateMarketId).filter(Boolean), reliable: true, positions: null, source: 'direct-api' };
      }

      if (positions !== null) {
        // Extract market IDs from position objects
        const ids = positions
          .map(p => normalizeCandidateMarketId(p.marketId || p.market_id || p.conditionId || p.condition_id || p.id || ''))
          .filter(Boolean);
        // Also store rich position data if available
        const richPositions = positions.map(p => ({
          marketId: normalizeCandidateMarketId(p.marketId || p.market_id || p.conditionId || p.condition_id || p.id || '') || String(p.marketId || p.market_id || p.conditionId || p.condition_id || p.id || ''),
          marketTitle: p.marketTitle || p.title || p.market || p.question || `Position ${p.marketId || p.market_id || p.id || ''}`,
          side: p.side || p.outcome || p.action || p.direction || 'UNKNOWN',
          action: p.action || p.side || p.outcome || p.direction || 'UNKNOWN',
          sizeUSD: p.sizeUSD != null ? Number(p.sizeUSD) : (p.size != null ? Number(p.size) : (p.amount != null ? Number(p.amount) : null)),
          shares: p.shares != null ? Number(p.shares) : null,
          entryPrice: p.entryPrice ?? p.entry_price ?? p.avgEntryPrice ?? p.avg_entry_price ?? null,
          currentPrice: p.currentPrice ?? p.current_price ?? p.curPrice ?? null,
          pnlPercent: p.pnlPercent ?? p.pnl_percent ?? p.returnPercent ?? null,
          pnlUsd: p.pnlUsd ?? p.pnl_usd ?? p.pnl ?? null,
          status: 'open',
          source: 'bankr-direct'
        }));
        addRationale(`Direct Bankr API returned ${ids.length} position(s) via ${ep.split('/').pop()}.`);
        return { ids, reliable: true, positions: richPositions, source: 'direct-api' };
      }
    } catch (e) {
      // 404/405 = endpoint doesn't exist, try next
      if (e?.response?.status === 404 || e?.response?.status === 405) continue;
      // Other errors: log and try next
      addRationale(`Direct Bankr API ${ep.split('/').pop()} failed: ${e?.response?.status || e.message}`);
    }
  }
  return null; // No direct endpoint worked
}

async function syncBankrOpenPositions(progressCb = () => {}, opts = {}) {
  const force = !!opts.force;
  const maxAgeMs = Number(opts.maxAgeMs || BANKR_POSITIONS_CACHE_MS);
  const now = Date.now();
  const cacheAge = bankrOpenCache?.fetchedAt ? (now - new Date(bankrOpenCache.fetchedAt).getTime()) : Infinity;

  if (!force && cacheAge < maxAgeMs && Array.isArray(bankrOpenCache?.ids)) {
    progressCb({ phase: 'cache-hit', message: `Using cached positions (${Math.round(cacheAge / 1000)}s old)` });
    return { success: true, ids: bankrOpenCache.ids, reliable: !!bankrOpenCache.reliable, source: 'cache', ageMs: cacheAge, richPositions: bankrOpenCache.richPositions || null };
  }

  // Avoid duplicate in-flight requests.
  // Re-use any in-flight sync (background OR user-initiated) to prevent creating multiple Bankr jobs.
  if (bankrSyncInFlight) return bankrSyncInFlight;

  const syncPromise = (async () => {
    const attemptAt = new Date().toISOString();
    bankrPositionsState = {
      ...bankrPositionsState,
      status: 'pending',
      terminal: false,
      reliable: false,
      authoritative: false,
      failureClass: null,
      statusDetail: 'sync_started',
      error: null,
      warning: null,
      jobId: null,
      pollAttempts: 0,
      verificationSummary: null,
      parseDiagnostics: null,
      budgetBlocked: false,
      lastAttemptAt: attemptAt
    };
    saveBankrPositionsState();

    // ── FAST PATH: Direct API ──
    try {
      progressCb({ phase: 'direct-api', message: 'Querying Bankr direct API...' });
      const direct = await getBankrDirectPositions(progressCb);
      if (direct && direct.reliable) {
        const fetchedAt = new Date().toISOString();
        bankrOpenCache = {
          ids: direct.ids,
          fetchedAt,
          reliable: true,
          raw: `direct-api: ${direct.ids.length} positions`,
          richPositions: direct.positions || null
        };
        saveBankrOpenCache();
        addRationale(`Bankr positions loaded via direct API: ${direct.ids.length} open.`);
        const status = direct.ids.length === 0 ? 'completed_empty' : 'completed';
        bankrPositionsState = { ...bankrPositionsState, status, terminal: true, reliable: true, authoritative: true, failureClass: null, statusDetail: 'direct_api_success', error: null, warning: null, source: direct.source || 'direct-api', fetchedAt, lastSuccessAt: fetchedAt, verificationSummary: `direct API: ${direct.ids.length} position(s)`, parseDiagnostics: { rawResponsePreview: 'direct-api', idsExtractedCount: direct.ids.length, rejectedIdsCount: 0 }, budgetBlocked: false };
        saveBankrPositionsState();
        return { success: true, ids: direct.ids, reliable: true, source: direct.source || 'direct-api', richPositions: direct.positions || null };
      }
    } catch (e) {
      addRationale(`Bankr direct API error: ${e.message}`);
    }

    // ── SLOW PATH: Prompt-based ──
    progressCb({ phase: 'prompt-fallback', message: 'Direct API unavailable, using Bankr prompt...' });
    const prompt = [
      'List ALL of my currently OPEN positions on Polymarket.',
      'Include every open position regardless of category.',
      'Return EXACTLY JSON on a single line with BOTH readable position objects and ids:',
      '{"positions":[{"market_id":"<id>","market_title":"<title>","side":"YES|NO","shares":0,"entry_price":0,"current_price":0,"pnl_percent":0,"pnl_usd":0}],"open_market_ids":["<id>","<id>"]}',
      'If a numeric field is unknown, use null.',
      'If none are open, return: {"positions":[],"open_market_ids":[]}',
      'Do not include any other text.'
    ].join(' ');

    const result = await runBankrPrompt(prompt, (u) => {
      // Log job ID when available
      if (u.jobId) addRationale(`Bankr positions job: ${u.jobId} (${u.status || u.phase || 'querying'})`);
      if (u.jobId) bankrPositionsState.jobId = u.jobId;
      if (u.pollAttempt) bankrPositionsState.pollAttempts = u.pollAttempt;
      progressCb(u);
    }, {
      scope: 'positions',
      maxPolls: Number(opts.maxPolls || 13),
      pollMs: Number(opts.pollMs || 20000),
      attempts: Number(opts.attempts || 1),
      backoffBaseMs: Number(opts.backoffBaseMs || 20000)
    });

    // Propagate telemetry from runBankrPrompt
    if (result.jobId) bankrPositionsState.jobId = result.jobId;
    if (result.pollAttempts != null) bankrPositionsState.pollAttempts = result.pollAttempts;
    if (result.lastAttemptAt) bankrPositionsState.lastAttemptAt = result.lastAttemptAt;
    if (result.verificationSummary) bankrPositionsState.verificationSummary = result.verificationSummary;
    if (result.failureClass === 'budget_blocked') bankrPositionsState.budgetBlocked = true;

    if (!result.success) {
      // Distinguish timeout from generic failure
      const isTimeout = result.status === 'timeout' || (result.error || '').toLowerCase().includes('timeout');
      const failureClass = result.failureClass || (isTimeout ? 'poll_timeout' : 'submit_failed');
      const statusDetail = result.statusDetail || (isTimeout ? 'prompt_poll_timeout' : 'prompt_failed');
      if (Array.isArray(bankrOpenCache?.ids) && bankrOpenCache.ids.length) {
        addRationale(`Bankr prompt ${isTimeout ? 'timed out' : 'failed'}, using stale cache (${bankrOpenCache.ids.length} positions).`);
        bankrPositionsState = { ...bankrPositionsState, status: 'stale_cache', terminal: true, reliable: false, authoritative: false, failureClass: 'stale_cache_served', statusDetail, error: result.error, source: 'stale-cache', warning: isTimeout ? `Bankr timeout — serving stale cache` : `Bankr failed — serving stale cache`, budgetBlocked: result.failureClass === 'budget_blocked', parseDiagnostics: bankrPositionsState.parseDiagnostics || null };
        saveBankrPositionsState();
        return { success: true, ids: bankrOpenCache.ids, reliable: false, authoritative: false, failureClass: 'stale_cache_served', statusDetail, source: 'stale-cache', warning: result.error, richPositions: bankrOpenCache.richPositions || null };
      }
      const failStatus = isTimeout ? 'timeout' : 'failed';
      bankrPositionsState = { ...bankrPositionsState, status: failStatus, terminal: true, reliable: false, authoritative: false, failureClass, statusDetail, error: result.error, warning: null, source: null, budgetBlocked: failureClass === 'budget_blocked' };
      saveBankrPositionsState();
      return { success: false, error: result.error, status: failStatus, authoritative: false, failureClass, statusDetail };
    }

    const parsed = extractMarketIds(result.response || '');
    bankrPositionsState.parseDiagnostics = {
      rawResponsePreview: parsed.rawResponsePreview,
      idsExtractedCount: parsed.idsExtractedCount,
      rejectedIdsCount: parsed.rejectedIdsCount
    };
    const usable = parsed.reliable || (parsed.ids || []).length > 0;
    if (!usable) {
      if (Array.isArray(bankrOpenCache?.ids)) {
        bankrPositionsState = { ...bankrPositionsState, status: 'stale_cache', terminal: true, reliable: false, authoritative: false, failureClass: 'stale_cache_served', statusDetail: 'parse_failed_rejected_ids', warning: 'Unreliable Bankr response format', source: 'stale-cache' };
        saveBankrPositionsState();
        return { success: true, ids: bankrOpenCache.ids, reliable: false, authoritative: false, failureClass: 'stale_cache_served', statusDetail: 'parse_failed', source: 'stale-cache', warning: 'Unreliable Bankr response format', richPositions: bankrOpenCache.richPositions || null };
      }
      bankrPositionsState = { ...bankrPositionsState, status: 'failed', terminal: true, reliable: false, authoritative: false, failureClass: 'parse_failed', statusDetail: 'parse_failed_rejected_ids', error: 'Bankr response format unreliable' };
      saveBankrPositionsState();
      return { success: false, error: 'Bankr response format unreliable', authoritative: false, failureClass: 'parse_failed', statusDetail: 'parse_failed' };
    }

    const fetchedAt = new Date().toISOString();
    bankrOpenCache = {
      ids: parsed.ids,
      fetchedAt,
      reliable: !!parsed.reliable,
      raw: String(result.response || '').slice(0, 500),
      richPositions: parsed.richPositions || null
    };
    saveBankrOpenCache();
    const rawSnippet = String(result.response || '').slice(0, 300).replace(/[\n\r]+/g, ' ');
    addRationale(`Bankr positions loaded via prompt: ${parsed.ids.length} open. Raw: ${rawSnippet}`);

    const status = (parsed.ids.length === 0 && parsed.rejectedIdsCount === 0) ? 'completed_empty' : 'completed';
    bankrPositionsState = { ...bankrPositionsState, status, terminal: true, reliable: !!parsed.reliable, authoritative: true, failureClass: null, statusDetail: 'prompt_success', error: null, warning: null, source: 'bankr', fetchedAt, lastSuccessAt: fetchedAt, verificationSummary: result.verificationSummary || `prompt: ${parsed.ids.length} position(s)`, parseDiagnostics: { rawResponsePreview: parsed.rawResponsePreview, idsExtractedCount: parsed.idsExtractedCount, rejectedIdsCount: parsed.rejectedIdsCount }, budgetBlocked: false };
    saveBankrPositionsState();

    return { success: true, ids: parsed.ids, reliable: !!parsed.reliable, source: 'bankr', richPositions: parsed.richPositions || null };
  })();

  // Always set the singleton to prevent duplicate jobs
  bankrSyncInFlight = syncPromise;

  try {
    return await syncPromise;
  } finally {
    if (bankrSyncInFlight === syncPromise) bankrSyncInFlight = null;
  }
}

async function reconcileExposureWithBankr() {
  if (reconcileInFlight) { addRationale('Reconcile skipped: previous run still in progress'); return; }
  reconcileInFlight = true;
  try {
  // Auto-expire stale positions (endDate passed over 6 hours ago)
  const allPositions = loadPositions();
  const now = new Date();
  let staleCount = 0;
  if (Array.isArray(allPositions.positions)) {
    for (const p of allPositions.positions) {
      if (!['open', 'exit_requested', 'exit_submitted', 'close_pending_verification', 'close_unverified'].includes(String(p.status || '').toLowerCase())) continue;
      const endDate = p.endDate || p.marketEndDate;
      if (endDate) {
        const end = new Date(endDate);
        if ((now - end) > 6 * 60 * 60 * 1000) {
          p.status = 'expired';
          p.closedAt = now.toISOString();
          p.closeReason = 'auto-expired (market ended 6+ hours ago)';
          staleCount++;
        }
      }
    }
    if (staleCount > 0) {
      savePositions(allPositions);
      addRationale(`Auto-expired ${staleCount} stale position(s) with past endDate.`);
    }
  }

  const localPositions = (allPositions.positions || []);
  const localOpen = localPositions
    .filter(p => ['open', 'exit_requested', 'exit_submitted', 'close_pending_verification', 'close_unverified'].includes(String(p.status || '').toLowerCase()))
    .map(p => String(p.marketId));

  const synced = await syncBankrOpenPositions(() => {}, { force: true, maxPolls: 13, pollMs: 20000, attempts: 1, backoffBaseMs: 20000 });
  if (!synced.success) {
    appendEvent('RECON_FAILED', { error: synced.error });
    return;
  }

  const bankrOpen = synced.ids || [];
  const localSet = new Set(localOpen);
  const bankrSet = new Set(bankrOpen);

  const localMissingOnBankr = localOpen.filter(id => !bankrSet.has(id));
  const bankrMissingLocal = bankrOpen.filter(id => !localSet.has(id));

  // Mismatch locks should decay; don't permanently block trading.
  const previous = reconciliationState?.mismatches || {};
  const nowIso = new Date().toISOString();
  const ttlMs = 6 * 60 * 60 * 1000;

  // Only flag mismatches that matter
  // (avoids locking on non-weather markets like politics/crypto that exist in Bankr but not in our system)
  const mismatches = {};
  for (const id of localMissingOnBankr) {
    const prevTs = previous[id]?.ts ? new Date(previous[id].ts).getTime() : null;
    const ageMs = prevTs ? (Date.now() - prevTs) : null;
    if (!ageMs || ageMs < ttlMs) {
      mismatches[id] = { type: 'local_open_not_bankr', ts: previous[id]?.ts || nowIso };
    }
  }
  // Only flag bankr-open-not-local if we have local positions
  // This prevents non-weather Bankr positions from locking weather trading
  if (localOpen.length > 0) {
    for (const id of bankrMissingLocal) {
      const prevTs = previous[id]?.ts ? new Date(previous[id].ts).getTime() : null;
      const ageMs = prevTs ? (Date.now() - prevTs) : null;
      if (!ageMs || ageMs < ttlMs) {
        mismatches[id] = { type: 'bankr_open_not_local', ts: previous[id]?.ts || nowIso };
      }
    }
  }

  reconciliationState = {
    lastRunAt: nowIso,
    openLocal: localOpen,
    openBankr: bankrOpen,
    mismatches,
    notes: [
      `local=${localOpen.length}`,
      `bankr=${bankrOpen.length}`,
      `mismatch=${Object.keys(mismatches).length}`,
      `source=${synced.source || 'bankr'}`,
      `reliable=${!!synced.reliable}`
    ]
  };
  atomicWriteJson(RECON_FILE, reconciliationState);

  if (Object.keys(mismatches).length) {
    appendEvent('RECON_MISMATCH', { mismatches });
    addRationale(`⚠️ Reconciliation: ${Object.keys(mismatches).length} specific market ID(s) locked (local/Bankr mismatch). Other markets unaffected.`);
  } else {
    appendEvent('RECON_OK', { openLocal: localOpen.length, openBankr: bankrOpen.length, source: synced.source || 'bankr' });
  }
  } finally { reconcileInFlight = false; }
}

// P2.5: Resolve paper trades by checking market outcomes
async function resolvePaperTrades() {
  if (resolveInFlight) { addRationale('Paper resolve skipped: previous run still in progress'); return; }
  resolveInFlight = true;
  try {
  if (!decisionLedger?.decisions) return;
  
  const decisions = decisionLedger.decisions || {};
  // Use Object.entries() so we always have the correct key — trade.decisionId is unreliable
  // (can be null if entry was created without the field, or has type mismatch vs stored value).
  const unresolved = Object.entries(decisions).filter(([, d]) =>
    !d.resolved && d.marketId && (
      d.status === 'PAPER_TRADE' ||
      // STATE_COMMITTED: paper trades whose status was overwritten by the old auto-trade bug
      (d.status === 'STATE_COMMITTED' && d.entryPrice != null && d.decisionType !== 'exit') ||
      // DECISION_GENERATED: trades logged before executeViaBankr completed
      (d.status === 'DECISION_GENERATED' && d.amount != null && d.decisionType !== 'exit')
    )
  );

  if (unresolved.length === 0) return;

  addRationale(`Checking ${unresolved.length} paper trade(s) for resolution...`);
  let resolved = 0;
  let priceUpdates = 0;
  let diagCount = 0;

  for (const [decisionKey, trade] of unresolved) {
    // Skip stale test/placeholder entries that will never resolve (e.g. "test-123")
    if (!trade.marketId || !/^\d+$/.test(String(trade.marketId))) {
      addRationale(`⚠️ Skipping resolution check for non-numeric market ID: ${trade.marketId}`);
      continue;
    }
    await new Promise(r => setTimeout(r, 200)); // rate limit: ~5 req/s to avoid Gamma API throttling
    try {
      // Check if market has resolved via Gamma API.
      // Path-based endpoint returns a single object (same as getMarketSnapshot() at line 926).
      const res = await axios.get(
        `https://gamma-api.polymarket.com/markets/${trade.marketId}`,
        { timeout: 8000 }
      );
      const market = res.data;
      // Gamma API sometimes returns outcomePrices as a JSON string instead of a parsed array.
      // Normalize it here so all downstream code can safely use array indexing.
      if (market && typeof market.outcomePrices === 'string') {
        try { market.outcomePrices = JSON.parse(market.outcomePrices); } catch { market.outcomePrices = null; }
      }

      // Diagnostic: log raw API shape for first 3 trades each run
      if (diagCount < 3) {
        addRationale(`🔍 Gamma[${trade.marketId}] key=${decisionKey}: outcomePrices=${JSON.stringify(market?.outcomePrices)}, bestBid=${market?.bestBid}, bestAsk=${market?.bestAsk}, closed=${market?.closed}`);
        diagCount++;
      }

      // Always capture the current YES price for mark-to-market on open trades.
      // outcomePrices is populated for both open and closed markets.
      // Open markets also expose bestBid / bestAsk.
      if (market) {
        let currentYesPrice = NaN;
        let currentPriceSource = null;
        if (market.outcomePrices?.[0] != null) {
          currentYesPrice = Number(market.outcomePrices[0]);
          currentPriceSource = 'outcomePrices';
        } else if (market.bestBid != null && market.bestAsk != null) {
          currentYesPrice = (Number(market.bestBid) + Number(market.bestAsk)) / 2;
          currentPriceSource = 'midpoint';
        } else if (market.bestBid != null) {
          currentYesPrice = Number(market.bestBid);
          currentPriceSource = 'bestBid';
        }
        // Write using decisionKey directly — always correct, no fragile field lookup
        if (!isNaN(currentYesPrice)) {
          decisions[decisionKey].currentPrice = currentYesPrice;
          decisions[decisionKey].currentPriceAt = nowIso();
          decisions[decisionKey].currentPriceSource = currentPriceSource;
          decisions[decisionKey].updatedAt = nowIso();
          priceUpdates++;
        }
      }

      if (!market || market.closed === false) continue; // not resolved yet
      
      // Market is closed — determine outcome
      // Polymarket stores outcome as 'Yes' or 'No' in resolved prices
      const yesPrice = Number(market.outcomePrices?.[0] ?? market.bestYesAsk ?? NaN);
      const noPrice = Number(market.outcomePrices?.[1] ?? market.bestNoAsk ?? NaN);
      
      let outcome = null; // 1 = YES won, 0 = NO won, 'VOID' = cancelled/N/A
      if (yesPrice >= 0.95) outcome = 1;
      else if (noPrice >= 0.95) outcome = 0;
      else if (yesPrice <= 0.05) outcome = 0;
      else if (noPrice <= 0.05) outcome = 1;

      // Detect voided/cancelled markets: closed but prices neither resolved to 0 or 1.
      // Also catches explicit cancellation markers from Polymarket API.
      if (outcome === null) {
        const isVoided = market.active === false ||
          String(market.resolution || '').toLowerCase().includes('cancel') ||
          String(market.resolution || '').toLowerCase().includes('void') ||
          String(market.resolution || '').toLowerCase() === 'n/a';
        if (isVoided) {
          outcome = 'VOID';
        } else {
          continue; // closed but can't determine outcome yet — retry next cycle
        }
      }
      
      // Calculate P&L — use null-coalescing to avoid the falsy-0 precedence trap
      const rawEntry = trade.entryPrice ?? (trade.marketProb != null ? Number(trade.marketProb) / 100 : null);
      const side = trade.side || trade.direction || '';
      let pnl = 0;
      const isVoid = outcome === 'VOID';

      if (!isVoid) {
        if (rawEntry == null) {
          addRationale(`⚠️ P&L skipped for ${trade.marketId}: entryPrice and marketProb both null`);
        } else {
          const entryPrice = rawEntry;
          if (side.includes('YES')) {
            pnl = outcome === 1 ? (1 - entryPrice) * Number(trade.amount || 5) : -entryPrice * Number(trade.amount || 5);
          } else {
            const noEntryPrice = 1 - entryPrice;
            pnl = outcome === 0 ? (1 - noEntryPrice) * Number(trade.amount || 5) : -noEntryPrice * Number(trade.amount || 5);
          }
        }
      }

      // Update decision ledger — use decisionKey directly (always the correct key)
      decisions[decisionKey].resolved = true;
      const _sideIsNo = String(trade.side || trade.direction || '').toUpperCase().includes('NO');
      const _tradeWon = _sideIsNo ? (outcome === 0) : (outcome === 1);
      decisions[decisionKey].outcome = isVoid ? 'VOID' : (_tradeWon ? 'WIN' : 'LOSS');
      decisions[decisionKey].pnl = Math.round(pnl * 100) / 100;
      decisions[decisionKey].resolvedAt = nowIso();
      decisions[decisionKey].outcomeDetail = isVoid ? 'VOID' : (outcome === 1 ? 'YES' : 'NO');
      decisions[decisionKey].updatedAt = nowIso();

      // Record forecastAccuracy (|forecast - actual|) for performance tracking and Brier score
      if (!isVoid && trade.forecastProb != null) {
        const forecastProb01 = Number(trade.forecastProb) / 100;
        const actual = outcome === 1 ? 1 : 0;
        decisions[decisionKey].forecastAccuracy = Math.abs(forecastProb01 - actual);
      }

      // Record in Brier tracker — void trades are excluded
      if (!isVoid && brierTracker && trade.forecastProb != null) {
        const forecastProb01 = Number(trade.forecastProb) / 100;
        brierTracker.recordOutcome(trade.city || 'unknown', forecastProb01, outcome, {
          marketId: trade.marketId,
          direction: side
        });
      }

      resolved++;
      const outcomeLabel = isVoid ? 'VOID (pnl: $0)' : `${outcome === 1 ? 'WIN' : 'LOSS'} (P&L: $${pnl.toFixed(2)})`;
      addRationale(`📊 Paper trade resolved: ${trade.city || trade.marketId} ${side} → ${outcomeLabel}`);
    } catch (e) {
      addRationale(`⚠️ Gamma API error for market ${trade.marketId}: ${e.message}`);
    }
  }
  
  // Save whenever anything changed — both resolutions AND currentPrice updates
  if (resolved > 0 || priceUpdates > 0) {
    saveDecisionLedger();
  }
  // Always broadcast completion so the frontend can refresh regardless of counts
  broadcast('resolve_complete', { resolved, priceUpdates, total: unresolved.length });
  addRationale(`Paper resolve complete: ${resolved} resolved, ${priceUpdates} price updates (${unresolved.length} checked)`);
  } finally { resolveInFlight = false; }
}

// P1 FIX: Clear stuck positions function
async function clearStuckPositions() {
  addRationale('=== STARTING STUCK POSITION CLEAR ===');
  const allPositions = loadPositions();
  const positions = allPositions.positions || [];
  
  const stuckStates = ['exit_requested', 'exit_submitted', 'close_pending_verification', 'close_unverified'];
  const stuckPositions = positions.filter(p => stuckStates.includes(String(p.status || '').toLowerCase()));
  
  if (stuckPositions.length === 0) {
    addRationale('No stuck positions found.');
    return { cleared: 0, errors: 0 };
  }
  
  addRationale(`Found ${stuckPositions.length} stuck position(s) to verify...`);
  
  let cleared = 0;
  let errors = 0;
  
  for (const pos of stuckPositions) {
    addRationale(`Verifying stuck position: ${pos.marketTitle || pos.marketId} (${pos.status})`);
    
    const prompt = `Is market ID ${pos.marketId} currently open or closed? Reply EXACTLY: "OPEN" or "CLOSED"`;
    const result = await runBankrPrompt(prompt, () => {}, { maxPolls: 4, pollMs: 15000, attempts: 2, backoffBaseMs: 15000 });
    
    if (!result.success) {
      addRationale(`  ⚠️ Bankr query failed: ${result.error}`);
      errors++;
      continue;
    }
    
    const response = result.response.toUpperCase();
    if (response.includes('CLOSED')) {
      pos.status = 'closed_verified';
      pos.closedAt = new Date().toISOString();
      pos.exitReason = pos.exitReason || 'Auto-cleared (verified closed)';
      pos.verificationNote = 'Cleared via stuck position cleanup';
      cleared++;
      addRationale(`  ✅ Marked as closed_verified: ${pos.marketId}`);
    } else if (response.includes('OPEN')) {
      pos.status = 'open';
      pos.exitReason = 'Reset for retry (exit failed)';
      cleared++;
      addRationale(`  🔄 Reset to open (will retry exit): ${pos.marketId}`);
    } else {
      addRationale(`  ⚠️ Unclear response: ${response.substring(0, 50)}`);
      errors++;
    }
  }
  
  savePositions(allPositions);
  
  if (reconciliationState?.mismatches) {
    const stillStuck = stuckPositions.filter(p => p.status !== 'closed_verified').map(p => p.marketId);
    for (const id of stillStuck) {
      delete reconciliationState.mismatches[id];
    }
    atomicWriteJson(RECON_FILE, reconciliationState);
  }
  
  addRationale(`=== STUCK POSITION CLEAR COMPLETE: ${cleared} cleared, ${errors} errors ===`);
  return { cleared, errors };
}


async function maybeAutoTrade() {
  if (!autoTradingEnabled) return;
  try {
  const runId = makeRunId('auto');
  addRationale(`[Run ${runId}] Auto-trade cycle started.`);

  const scan = await runQuickEdge();
  if (!scan.success) {
    addRationale(`[Run ${runId}] Scan failed: ${scan.error || 'unknown error'}`);
    return;
  }

  // Note: reconciliation runs on its own 20-min interval (line ~3995).
  // Do NOT call it here — that was burning ~200 Bankr prompts/day unnecessarily.

  const adaptive = getAdaptiveRules();
  const candidates = (lastScan.allEdges || lastScan.edges || []).filter(e => {
    // Skip markets discovered via heuristic-only methods — they lack canonical trade eligibility
    if (e.tradeEligible === false) return false;

    const edgeVal = Number(e.edge);
    const confVal = Number(e.overallConfidence || e.confidence || 0);
    if (edgeVal < adaptive.minEdge) {
      if (edgeVal >= adaptive.minEdge - 10)
        addRationale(`Auto skip edge: ${e.city} ${e.direction} edge=${edgeVal}% < ${adaptive.minEdge}% (${adaptive.regime})`);
      return false;
    }
    if (confVal < adaptive.minConfidence) {
      if (confVal >= adaptive.minConfidence - 10)
        addRationale(`Auto skip conf: ${e.city} ${e.direction} conf=${confVal}% < ${adaptive.minConfidence}% (${adaptive.regime})`);
      return false;
    }
    if (!goodPrice(e)) {
      addRationale(`Auto skip price: ${e.city} ${e.direction} spread=${e.spreadPercent ?? '?'}% slip=${e.slippageEstimatePercent ?? '?'}% liq=${e.liquidity ?? '?'}`);
      return false;
    }

    // Gate: skip markets < 12h from resolution — very near-term markets are efficiently priced
    const hoursLeft = Number(e.hoursToEnd || 0);
    if (hoursLeft > 0 && hoursLeft < 12) {
      addRationale(`Auto skip near-expiry: ${e.market || e.city} — ${hoursLeft.toFixed(1)}h to resolution (min 12h)`);
      return false;
    }

    // Gate: GFS ensemble fraction must support the trade direction
    // Require simple majority: BUY YES needs >50% of members; BUY NO needs ≤50%
    const ef = e.ensembleFraction;
    if (ef != null) {
      const dir = String(e.direction || '');
      const fractionOk = dir.includes('YES') ? ef >= 0.50 : ef <= 0.50;
      if (!fractionOk) {
        addRationale(`Auto skip: GFS ensemble fraction ${(ef * 100).toFixed(0)}% doesn't support ${dir} — ${e.market || e.city}`);
        return false;
      }
    }

    // Gate: require at least 2 independent sources to agree with trade direction
    // Only applies when sourceAgreement is actually populated by the scan (non-null)
    if (e.sourceAgreement != null) {
      const agreement = Number(e.sourceAgreement);
      if (agreement < 2) {
        addRationale(`Auto skip: only ${agreement} source(s) agree with ${e.direction} on ${e.market || e.city} — need ≥2`);
        return false;
      }
    }

    if (isBadEntry(e)) {
      addRationale(`Auto skip bad entry: ${e.market || e.city} ${e.direction} mktProb=${e.marketProb}% edge=${e.edge}%`);
      return false;
    }
    // Range-bucket NO: require strong model conviction (fProb<10%) before shorting a bucket.
    // With single-source Gaussian, fProb 10-49% on range NO has been a consistent loser.
    const isRangeBucketAT = (() => {
      const t = String(e.market || e.question || '').toLowerCase();
      return t.includes(' between ') || /\d+-\d+/.test(t);
    })();
    if (isRangeBucketAT && String(e.direction || '').includes('NO')) {
      const fProbAT = Number(e.forecastProb ?? e.fProb ?? 50);
      if (fProbAT >= 10) {
        addRationale(`Auto skip range-NO weak conviction: ${e.market || e.city} fProb=${fProbAT}% ≥10%`);
        return false;
      }
    }
    // Pause city+direction combos with 3+ losses in last 24h
    const lossCount = recentCityDirectionLosses(e.city, e.direction);
    if (lossCount >= 3) {
      addRationale(`Auto skip loss streak: ${e.city} ${e.direction} — ${lossCount} losses in 24h, pausing`);
      return false;
    }
    return true;
  });

  if (!candidates.length) {
    addRationale(`Auto mode: no candidates passed ${adaptive.minEdge}/${adaptive.minConfidence} + good price + entry quality gates (${adaptive.regime}).`);
    return;
  }

  const open = currentOpenPositions();
  if (open >= AUTO_RULES.maxConcurrent) {
    addRationale(`Auto mode blocked: max concurrent positions reached (${open}/${AUTO_RULES.maxConcurrent}).`);
    return;
  }

  const wallet = parseWalletBalance();

  // Check actual Bankr balance before trading
  const realBalance = await getBankrRealBalance();
  if (realBalance !== null && realBalance < 1) {
    addRationale(`⚠️ Auto-trading PAUSED: Bankr balance $${realBalance.toFixed(2)} < $1 minimum. Need funding to resume.`);
    return;
  }
  if (realBalance !== null) {
    addRationale(`Bankr balance check: $${realBalance.toFixed(2)} (local: $${wallet.toFixed(2)})`);
  }

  const toRun = candidates.slice(0, Math.max(0, AUTO_RULES.maxConcurrent - open));
  const cycleBucket = makeDecisionBucket(AUTO_SCAN_MS);
  addRationale(`Auto regime: ${adaptive.regime} (gates ${adaptive.minEdge}/${adaptive.minConfidence}), candidates=${candidates.length}.`);

  for (const edge of toRun) {
    const reentry = evaluateReentry(edge);
    if (!reentry.allow) {
      addRationale(`Auto skip re-entry: ${edge.market} | ${reentry.reason}`);
      continue;
    }

    const amount = pickAmount(wallet);
    const decisionId = makeDecisionId(edge.id, edge.direction, cycleBucket);
    const decisionCtx = {
      runId,
      decisionId,
      marketId: String(edge.id),
      side: String(edge.direction),
      source: 'auto',
      decisionType: 'open'
    };

    if (isDuplicateDecision(decisionId)) {
      addRationale(`Auto skip duplicate decision: ${edge.market} (${decisionId})`);
      continue;
    }

    // Ledger-based guard: skip if an unresolved entry for same market+side exists within 2 hours.
    // This survives server restarts, unlike in-memory cooldowns.
    if (hasRecentLedgerEntry(edge.id, edge.direction)) {
      addRationale(`Auto skip: recent open position in ledger for ${edge.market} ${edge.direction} (120-min window)`);
      continue;
    }

    checkpointDecision(decisionCtx, 'DECISION_GENERATED', {
      edgePercent: Number(edge.edge || 0),
      confidencePercent: Number(edge.overallConfidence || edge.confidence || 0),
      amount
    });

    addRationale(`Auto trade rationale: ${edge.market} | edge ${edge.edge}% | conf ${edge.overallConfidence || edge.confidence}% | spread ${edge.spreadPercent}% | slippage ${edge.slippageEstimatePercent}% | liq ${edge.liquidity || edge.volume}.`);
    try {
      const result = await executeViaBankr(edge, amount, (u) => {
        broadcast('bankr_status', { scope: 'auto', market: edge.market, runId, decisionId, ...u });
      }, decisionCtx);

      if (result.success && !result.dryRun) {
        try {
          recordPosition({
            marketId: edge.id,
            marketTitle: edge.market,
            side: edge.direction,
            sizeUSD: amount,
            edgePercent: edge.edge,
            confidencePercent: edge.overallConfidence || edge.confidence,
            entryYesProb: Number(edge.marketProb || 0) / 100,
            source: 'auto'
          });
          checkpointDecision(decisionCtx, 'STATE_COMMITTED', { committedAt: nowIso() });
        } catch (stateErr) {
          checkpointDecision(decisionCtx, 'STATE_COMMIT_FAILED', { reason: stateErr.message });
          addRationale(`State commit failed for ${edge.market}: ${stateErr.message}`);
        }
      }

      if (!result.success) {
        const cur = getDecisionEntry(decisionId);
        if (!cur || !String(cur.status || '').includes('FAILED')) {
          checkpointDecision(decisionCtx, 'ORDER_FAILED', { reason: result.error || 'unknown execution failure' });
        }
      }

      broadcast('notification', {
        type: result.success ? (result.dryRun ? 'auto_trade_dry_run' : 'auto_trade_executed') : 'auto_trade_failed',
        market: edge.market,
        runId,
        decisionId,
        result
      });
      addRationale(result.success
        ? (result.dryRun ? `Auto trade simulated (dry-run): ${edge.market} $${amount}` : `Auto trade executed: ${edge.market} $${amount}`)
        : `Auto trade failed: ${edge.market} (${result.error})`);
    } catch (e) {
      checkpointDecision(decisionCtx, 'ORDER_FAILED', { reason: e.message });
      addRationale(`Auto trade exception: ${edge.market} (${e.message})`);
    }
  }

  addRationale(`[Run ${runId}] Auto-trade cycle finished.`);
  } catch (err) {
    addRationale(`[Auto] Unexpected error in maybeAutoTrade: ${err.message}`);
  }
}

async function reconcilePendingJobsOnStartup() {
  const state = loadAutoState();
  const pending = state.pendingJobs || {};
  const jobIds = Object.keys(pending);
  if (!jobIds.length) return;

  const apiKey = getBankrApiKey();
  const baseUrlRaw = process.env.BANKRBOT_API_URL || 'https://api.bankr.bot';
  const baseUrl = baseUrlRaw.replace(/\/+$/, '').replace(/\/v1$/, '');
  if (!apiKey) {
    addRationale(`Startup reconcile skipped: invalid Bankr key; ${jobIds.length} pending jobs retained.`);
    return;
  }

  for (const jobId of jobIds) {
    const pendingMeta = pending[jobId] || {};
    const decisionId = pendingMeta.decisionId || null;
    try {
      const poll = await axios.get(`${baseUrl}/agent/job/${jobId}`, {
        headers: { 'Authorization': `Bearer ${apiKey}` }, timeout: 15000
      });
      const status = String(poll.data?.status || '').toLowerCase();
      if (status === 'completed' || status === 'failed' || status === 'cancelled') {
        delete state.pendingJobs[jobId];
        appendEvent('JOB_RECONCILED', { jobId, status });
        addRationale(`Reconciled pending job ${jobId}: ${status}`);

        if (decisionId) {
          const d = getDecisionEntry(decisionId);
          const ctx = {
            decisionId,
            runId: d?.runId || pendingMeta.runId || null,
            marketId: d?.marketId || pendingMeta.marketId || null,
            side: d?.side || pendingMeta.direction || null,
            source: d?.source || 'startup-reconcile',
            decisionType: d?.decisionType || 'open'
          };

          if (status === 'completed') checkpointDecision(ctx, 'ORDER_CONFIRMED', { jobId, recoveredAt: nowIso() });
          else checkpointDecision(ctx, 'ORDER_FAILED', { jobId, reason: `Recovered pending job status=${status}` });
        }
      }
    } catch (e) {
      addRationale(`Pending job reconcile error for ${jobId}: ${e.message}`);
    }
  }

  saveAutoState(state);
}

async function reconcileDecisionLedgerOnStartup() {
  const decisions = decisionLedger?.decisions || {};
  const entries = Object.values(decisions);
  if (!entries.length) return;

  const positions = loadPositions().positions || [];
  let reconciled = 0;

  for (const d of entries) {
    const status = String(d.status || '').toUpperCase();
    if (status !== 'ORDER_CONFIRMED') continue;

    const decisionId = d.decisionId;
    const marketId = String(d.marketId || '');
    const side = String(d.side || '');
    const createdTs = new Date(d.createdAt || d.updatedAt || 0).getTime();

    const matchingPosition = positions.find(p =>
      String(p.marketId || '') === marketId &&
      String(p.action || '') === side &&
      new Date(p.timestamp || 0).getTime() >= (createdTs - (10 * 60 * 1000))
    );

    const ctx = {
      decisionId,
      runId: d.runId || null,
      marketId,
      side,
      source: d.source || 'startup-ledger-reconcile',
      decisionType: d.decisionType || 'open'
    };

    if (matchingPosition) {
      checkpointDecision(ctx, 'STATE_COMMITTED', {
        committedAt: matchingPosition.timestamp || nowIso(),
        recovered: true
      });
      reconciled++;
      continue;
    }

    const ageMs = Date.now() - (Number.isFinite(createdTs) ? createdTs : Date.now());
    if (ageMs > 2 * 60 * 1000) {
      checkpointDecision(ctx, 'STATE_COMMIT_FAILED', {
        reason: 'Order confirmed but no matching position/state commit found after restart',
        recovered: false
      });
      reconciled++;
    }
  }

  if (reconciled > 0) {
    addRationale(`Startup decision-ledger reconcile applied ${reconciled} checkpoint update(s).`);
  }
}

async function refreshTicker() {
  if (tickerInFlight) return;
  tickerInFlight = true;
  try {
  const cities = ['new york city', 'seattle', 'dallas', 'miami', 'chicago', 'atlanta', 'london', 'seoul'];
  const chunks = await Promise.all(cities.map(async city => {
    const coords = {
      'new york city': [40.7128, -74.0060],
      seattle: [47.6062, -122.3321],
      dallas: [32.7767, -96.7970],
      miami: [25.7617, -80.1918],
      chicago: [41.8781, -87.6298],
      atlanta: [33.7490, -84.3880],
      london: [51.5074, -0.1278],
      seoul: [37.5665, 126.9780]
    }[city];
    try {
      const r = await axios.get('https://api.open-meteo.com/v1/forecast', { params: { latitude: coords[0], longitude: coords[1], current: 'temperature_2m' }, timeout: 7000 });
      const c = Number(r.data?.current?.temperature_2m);
      return { city, c, f: Number((c * 9 / 5 + 32).toFixed(1)) };
    } catch {
      return null;
    }
  }));

  cityTicker = chunks.filter(Boolean);
  broadcast('ticker', cityTicker);
  } finally { tickerInFlight = false; }
}

const ACTIVE_POSITION_STATUSES = new Set(['open', 'exit_requested', 'exit_submitted', 'close_pending_verification', 'close_unverified']);

function normalizePositionForUi(p = {}) {
  const sizeUSD = Number(p.sizeUSD || 0);
  const pnlPercent = p.pnlPercent != null ? Number(p.pnlPercent) : null;
  const pnlUsd = pnlPercent != null && sizeUSD > 0 ? Number(((sizeUSD * pnlPercent) / 100).toFixed(2)) : null;
  return {
    marketId: String(p.marketId || p.conditionId || ''),
    marketTitle: p.marketTitle || p.market || `Market ${p.marketId || ''}`,
    side: p.side || p.action || '-',
    action: p.action || p.side || '-',
    sizeUSD: sizeUSD || null,
    shares: p.shares != null ? Number(p.shares) : null,
    entryPrice: p.entryPrice != null ? Number(p.entryPrice) : (p.entryYesProb != null ? Number(p.entryYesProb) : null),
    currentPrice: p.currentPrice != null ? Number(p.currentPrice) : null,
    pnlPercent,
    pnlUsd,
    status: p.status || 'open',
    dateBucket: p.dateBucket || (p.timestamp ? String(p.timestamp).slice(0, 10) : null),
    timestamp: p.timestamp || null
  };
}

function getUiOpenPositions() {
  const local = (loadPositions().positions || [])
    .filter(p => ACTIVE_POSITION_STATUSES.has(String(p.status || '').toLowerCase()))
    .map(normalizePositionForUi);

  const byId = new Map(local.map(p => [String(p.marketId), p]));
  const bankrOpen = reconciliationState?.openBankr || [];
  for (const id of bankrOpen) {
    const sid = String(id);
    if (!byId.has(sid)) {
      byId.set(sid, {
        marketId: sid,
        marketTitle: `Bankr Open Position ${sid}`,
        side: 'UNKNOWN',
        action: 'UNKNOWN',
        sizeUSD: null,
        shares: null,
        entryPrice: null,
        currentPrice: null,
        pnlPercent: null,
        pnlUsd: null,
        status: 'open',
        dateBucket: null,
        timestamp: null
      });
    }
  }
  return Array.from(byId.values());
}

function reverseDirectionFromAction(action = '') {
  return String(action).toUpperCase().includes('YES') ? 'BUY NO' : 'BUY YES';
}

async function emitBankrPositions(ws, opts = {}) {
  const force = !!opts.force;
  const userInitiated = !!opts.userInitiated;
  if (ws.readyState !== WebSocket.OPEN) return;

  ws.send(JSON.stringify({ type: 'bankr_status', data: { scope: 'load-positions', phase: 'querying', message: force ? 'Refreshing positions from Bankr...' : 'Loading positions from Bankr...' } }));

  // Apply a master timeout (260s) to prevent infinite spinner — Bankr jobs can take up to 3 min
  const TIMEOUT_MS = 260000;
  let synced;
  try {
    synced = await Promise.race([
      syncBankrOpenPositions((u) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'bankr_status', data: { scope: 'load-positions', ...u } }));
      }, {
        force,
        maxAgeMs: force ? 0 : 120000,
        maxPolls: 13,
        pollMs: 20000,
        attempts: 1,
        backoffBaseMs: 20000,
        _userInitiated: userInitiated
      }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Bankr position load timed out (260s)')), TIMEOUT_MS))
    ]);
  } catch (timeoutErr) {
    // Explicit timeout — never let this appear as "no positions loaded"
    const timeoutAt = new Date().toISOString();
    if (Array.isArray(bankrOpenCache?.ids) && bankrOpenCache.ids.length) {
      addRationale(`Bankr load timed out — serving ${bankrOpenCache.ids.length} cached positions.`);
      synced = { success: true, ids: bankrOpenCache.ids, reliable: false, authoritative: false, failureClass: 'stale_cache_served', statusDetail: 'transport_timeout', source: 'stale-cache-timeout', richPositions: bankrOpenCache.richPositions || null, warning: timeoutErr.message };
      bankrPositionsState = { ...bankrPositionsState, status: 'stale_cache', terminal: true, reliable: false, authoritative: false, failureClass: 'stale_cache_served', statusDetail: 'transport_timeout', error: timeoutErr.message, warning: 'Bankr timed out — stale cache used', source: 'stale-cache-timeout', lastAttemptAt: timeoutAt };
      saveBankrPositionsState();
    } else {
      bankrPositionsError = timeoutErr.message;
      bankrPositionsState = { ...bankrPositionsState, status: 'timeout', terminal: true, reliable: false, authoritative: false, failureClass: 'transport_timeout', statusDetail: 'transport_timeout', error: timeoutErr.message, warning: null, source: null, lastAttemptAt: timeoutAt };
      saveBankrPositionsState();
      const payload = buildBankrPositionsPayload({ positions: [] });
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'bankr_positions', data: payload }));
        ws.send(JSON.stringify({ type: 'command_result', data: { success: false, scope: 'load_bankr_positions', error: timeoutErr.message, status: 'timeout', authoritative: false, failureClass: 'transport_timeout', statusDetail: 'transport_timeout' } }));
      }
      return;
    }
  }

  if (!synced.success) {
    const failureError = synced.error || 'Failed to load positions from Bankr';
    bankrPositionsError = failureError;
    const failStatus = synced.status || 'failed';
    const failureClass = synced.failureClass || 'submit_failed';
    const statusDetail = synced.statusDetail || 'sync_failed';
    bankrPositionsState = { ...bankrPositionsState, status: failStatus, terminal: true, reliable: false, authoritative: false, failureClass, statusDetail, error: failureError, warning: null, source: null, lastAttemptAt: bankrPositionsState.lastAttemptAt || new Date().toISOString() };
    saveBankrPositionsState();
    const payload = buildBankrPositionsPayload({ positions: [] });
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'bankr_positions', data: payload }));
      ws.send(JSON.stringify({ type: 'command_result', data: { success: false, scope: 'load_bankr_positions', error: failureError, status: failStatus, authoritative: false, failureClass, statusDetail } }));
    }
    return;
  }

  // Use rich position data if available from direct API, otherwise fall back to stubs
  let positions;
  if (Array.isArray(synced.richPositions) && synced.richPositions.length) {
    positions = synced.richPositions.map(p => ({
      ...p,
      status: p.status || 'open',
      source: p.source || synced.source || 'bankr'
    }));
  } else {
    positions = (synced.ids || []).map(id => ({
      marketId: String(id),
      marketTitle: `Open Position ${id}`,
      side: 'UNKNOWN',
      action: 'UNKNOWN',
      sizeUSD: null,
      shares: null,
      entryPrice: null,
      currentPrice: null,
      pnlPercent: null,
      pnlUsd: null,
      status: 'open',
      dateBucket: null,
      timestamp: null,
      source: synced.source || 'bankr'
    }));
  }

  reconciliationState.openBankr = synced.ids || [];
  bankrPositionsError = synced.reliable === false && synced.warning ? synced.warning : null;

  // Determine final status: distinguish verified-empty from timeout/failure
  const resolvedStatus = bankrPositionsState.status === 'stale_cache' ? 'stale_cache'
    : positions.length === 0 ? 'completed_empty'
    : 'completed';
  const isReliable = !!synced.reliable;
  if (isReliable && bankrPositionsState.lastSuccessAt == null) {
    bankrPositionsState.lastSuccessAt = bankrOpenCache?.fetchedAt || new Date().toISOString();
  }
  const resolvedAuthoritative = !!(synced.authoritative ?? (isReliable && resolvedStatus !== 'stale_cache'));
  const resolvedFailureClass = resolvedStatus === 'stale_cache'
    ? (synced.failureClass || bankrPositionsState.failureClass || 'stale_cache_served')
    : (synced.failureClass || null);
  const resolvedStatusDetail = synced.statusDetail || (resolvedStatus === 'stale_cache' ? (bankrPositionsState.statusDetail || 'stale_cache') : null);
  bankrPositionsState = {
    ...bankrPositionsState,
    status: resolvedStatus,
    terminal: true,
    reliable: isReliable,
    authoritative: resolvedAuthoritative,
    failureClass: resolvedFailureClass,
    statusDetail: resolvedStatusDetail,
    error: bankrPositionsError,
    warning: synced.warning || null,
    source: synced.source || 'bankr',
    fetchedAt: bankrOpenCache?.fetchedAt || null
  };
  saveBankrPositionsState();

  const wsPayload = { ...buildBankrPositionsPayload({ positions }), count: positions.length };

  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'bankr_positions', data: wsPayload }));
    ws.send(JSON.stringify({ type: 'command_result', data: { success: true, scope: 'load_bankr_positions', count: positions.length, source: synced.source || 'bankr', reliable: isReliable, authoritative: resolvedAuthoritative, error: bankrPositionsError, status: resolvedStatus, failureClass: bankrPositionsState.failureClass || null, statusDetail: bankrPositionsState.statusDetail || null } }));
  }
}

async function maybeRefreshScanForDashboard(ws) {
  const staleMs = 12 * 60 * 1000;
  const age = lastScan?.timestamp ? (Date.now() - new Date(lastScan.timestamp).getTime()) : Infinity;
  if (scanRefreshInFlight || age < staleMs) return;
  scanRefreshInFlight = true;
  try {
    const result = await runQuickEdge();
    if (!result.success && ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'command_result', data: { success: false, scope: 'auto_scan', error: result.error } }));
    }
  } finally {
    scanRefreshInFlight = false;
  }
}

wss.on('connection', ws => {
  ws.isAlive = true;
  ws.on('pong', wsHeartbeat);

  ws.send(JSON.stringify({ type: 'positions', data: loadPositions() }));
  ws.send(JSON.stringify({ type: 'history', data: loadTradeHistory() }));
  ws.send(JSON.stringify({ type: 'config', data: loadConfig() }));
  ws.send(JSON.stringify({ type: 'log', data: rationaleLogs.slice(-80) }));
  ws.send(JSON.stringify({ type: 'scan_results', data: lastScan }));
  ws.send(JSON.stringify({ type: 'edges', data: edgeHistory.slice(-200) }));
  ws.send(JSON.stringify({ type: 'ticker', data: cityTicker }));
  ws.send(JSON.stringify({ type: 'auto_trading_status', data: { enabled: autoTradingEnabled } }));
  ws.send(JSON.stringify({ type: 'calibration_diagnostics', data: getCalibrationDiagnostics() }));
  ws.send(JSON.stringify({ type: 'ml_model', data: mlModel }));
  ws.send(JSON.stringify({ type: 'training_data', data: trainingData }));
  ws.send(JSON.stringify({ type: 'reconciliation_history', data: reconciliationHistory.slice(-5) }));

  // Auto-load fresh data for dashboard clients
  emitBankrPositions(ws, { force: false }).catch(e => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'bankr_positions', data: { positions: [], error: e.message } }));
    }
  });
  maybeRefreshScanForDashboard(ws).catch(e => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'command_result', data: { success: false, scope: 'auto_scan', error: e.message } }));
  });

  ws._lastBankrLoadAt = 0;
  ws.on('message', async raw => {
    let cmd;
    try { cmd = JSON.parse(raw); } catch { return; }

    if (cmd.type === 'run_scan') {
      const result = await runQuickEdge();
      ws.send(JSON.stringify({ type: 'command_result', data: { scope: 'run_scan', ...result } }));
    }

    if (cmd.type === 'refresh_positions') {
      ws.send(JSON.stringify({ type: 'positions', data: loadPositions() }));
      ws.send(JSON.stringify({ type: 'history', data: loadTradeHistory() }));
    }

    if (cmd.type === 'load_bankr_positions') {
      const now = Date.now();
      // Block if a sync is already in-flight OR if clicked within 15s
      if (bankrSyncInFlight) {
        addRationale('[Load Positions] Bankr sync already in progress — attaching to existing job.');
        await emitBankrPositions(ws, { force: false, userInitiated: true });
        return;
      }
      if (now - (ws._lastBankrLoadAt || 0) < 15000) {
        const msg = '[Load Positions] Debounced — last load was <15s ago.';
        addRationale(msg);
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'command_result', data: { success: false, scope: 'load_bankr_positions', error: msg } }));
        }
        return;
      }
      ws._lastBankrLoadAt = now;

      // Always force refresh on user button click for reliable results
      const force = true;
      addRationale(`[Load Positions] User-triggered fetch from Bankr (force=${force})...`);
      await emitBankrPositions(ws, { force, userInitiated: true });
    }

    if (cmd.type === 'toggle_auto_trading') {
      autoTradingEnabled = !!cmd.data?.enabled;
      broadcast('auto_trading_status', { enabled: autoTradingEnabled });
      addRationale(`Auto trading ${autoTradingEnabled ? 'ENABLED' : 'DISABLED'}.`);
      if (autoTradingEnabled) maybeAutoTrade();
    }

    if (cmd.type === 'manual_trade') {
      const market = cmd.data || {};
      const marketId = String(market.marketId || '').trim();
      const marketTitle = String(market.marketTitle || '').trim();
      const amount = Number(market.amount || 5);

      if (!marketId || !marketTitle) {
        ws.send(JSON.stringify({ type: 'trade_result', data: { success: false, error: 'marketId and marketTitle are required' } }));
        return;
      }
      if (!Number.isFinite(amount) || amount < 1) {
        ws.send(JSON.stringify({ type: 'trade_result', data: { success: false, error: 'amount must be >= $1' } }));
        return;
      }

      // Enforce concurrent position limit on manual trades (same guard as auto-trading)
      const manualOpen = currentOpenPositions();
      if (manualOpen >= AUTO_RULES.maxConcurrent) {
        ws.send(JSON.stringify({ type: 'trade_result', data: { success: false, error: `Max concurrent positions reached (${manualOpen}/${AUTO_RULES.maxConcurrent}). Close a position before opening a new one.` } }));
        return;
      }

      const balance = await getBankrRealBalance((u) => {
        ws.send(JSON.stringify({ type: 'bankr_status', data: { scope: 'manual-balance', ...u } }));
      });
      if (balance !== null && balance < amount) {
        ws.send(JSON.stringify({ type: 'trade_result', data: { success: false, error: `Insufficient balance: $${balance.toFixed(4)} available, need $${amount.toFixed(2)}` } }));
        return;
      }

      const fakeEdge = {
        id: marketId,
        market: marketTitle,
        direction: (market.outcome || 'yes').toUpperCase() === 'YES' ? 'BUY YES' : 'BUY NO'
      };

      const runId = makeRunId('manual');
      const decisionId = makeDecisionId(marketId, fakeEdge.direction, makeDecisionBucket(60 * 1000));
      const decisionCtx = {
        runId,
        decisionId,
        marketId,
        side: fakeEdge.direction,
        source: 'manual',
        decisionType: 'open'
      };

      if (isDuplicateDecision(decisionId)) {
        ws.send(JSON.stringify({ type: 'trade_result', data: { success: false, error: 'Duplicate manual trade decision blocked for this market/side/cycle.', decisionId } }));
        return;
      }

      checkpointDecision(decisionCtx, 'DECISION_GENERATED', {
        amount,
        edgePercent: market.edgePercent ?? null,
        confidencePercent: market.confidencePercent ?? null
      });

      const result = await executeViaBankr(fakeEdge, amount, (u) => {
        ws.send(JSON.stringify({ type: 'bankr_status', data: { scope: 'manual', market: fakeEdge.market, runId, decisionId, ...u } }));
        addRationale(`Manual trade Bankr: ${u.message || u.status || u.phase}`);
      }, decisionCtx);

      if (result.success && !result.dryRun) {
        try {
          recordPosition({
            marketId: fakeEdge.id,
            marketTitle: fakeEdge.market,
            side: fakeEdge.direction,
            sizeUSD: amount,
            edgePercent: market.edgePercent ?? null,
            confidencePercent: market.confidencePercent ?? null,
            entryYesProb: market.entryYesProb ?? null,
            source: 'manual'
          });
          checkpointDecision(decisionCtx, 'STATE_COMMITTED', { committedAt: nowIso() });
        } catch (e) {
          checkpointDecision(decisionCtx, 'STATE_COMMIT_FAILED', { reason: e.message });
          ws.send(JSON.stringify({ type: 'trade_result', data: { success: false, error: `Order filled but state commit failed: ${e.message}`, decisionId, runId } }));
          return;
        }
      }

      ws.send(JSON.stringify({ type: 'trade_result', data: { ...result, decisionId, runId } }));
      if (result.success && !result.dryRun) {
        await emitBankrPositions(ws, { force: true });
      }
    }


    if (cmd.type === 'close_selected_positions') {
      const selected = cmd.data?.positions || [];
      if (!Array.isArray(selected) || !selected.length) {
        ws.send(JSON.stringify({ type: 'close_selected_result', data: { success: false, error: 'No positions selected' } }));
        return;
      }

      const allLocal = loadPositions().positions || [];
      const results = [];

      for (const item of selected) {
        const marketId = String(item.marketId || '');
        const pct = Math.max(1, Math.min(100, Number(item.percent || 100)));
        const localPos = allLocal
          .filter(p => String(p.marketId) === marketId)
          .sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0))[0];

        if (!localPos) {
          results.push({ marketId, success: false, error: 'No local position record found for selected market', percent: pct });
          continue;
        }

        const marketTitle = item.marketTitle || localPos?.marketTitle || `Market ${marketId}`;
        const closeDirection = reverseDirectionFromAction(localPos?.action || item.side || 'BUY YES');
        const baseSize = Number(localPos?.sizeUSD || 5);
        const amount = Number(Math.max(1, (baseSize * pct / 100)).toFixed(2));

        const runId = makeRunId('close');
        const decisionId = makeDecisionId(marketId, closeDirection, makeDecisionBucket(60 * 1000));
        const decisionCtx = {
          runId,
          decisionId,
          marketId,
          side: closeDirection,
          source: 'manual-close',
          decisionType: 'close'
        };

        if (isDuplicateDecision(decisionId)) {
          results.push({ marketId, success: false, error: 'Duplicate close decision blocked for this market/side/cycle', percent: pct, decisionId });
          continue;
        }

        checkpointDecision(decisionCtx, 'DECISION_GENERATED', { amount, percent: pct });

        updatePositionLifecycle(localPos, {
          status: 'exit_requested',
          exitReason: `Manual close requested (${pct}%)`,
          requestedClosePercent: pct,
          plannedExitAt: new Date().toISOString(),
          verificationStatus: 'pending'
        });

        const result = await executeViaBankr({ id: marketId, market: marketTitle, direction: closeDirection }, amount, (u) => {
          ws.send(JSON.stringify({ type: 'bankr_status', data: { scope: 'manual-close', market: marketTitle, runId, decisionId, ...u } }));
        }, decisionCtx);

        if (result.success) {
          updatePositionLifecycle(localPos, {
            status: 'close_pending_verification',
            closeRequestJobId: result.jobId || null,
            closeSubmittedAt: new Date().toISOString(),
            verificationStatus: result.unverified ? 'pending_unverified' : 'pending'
          });

          const verify = await verifyPositionClosedWithBankr(localPos, (u) => {
            ws.send(JSON.stringify({ type: 'bankr_status', data: { scope: 'manual-close-verify', market: marketTitle, ...u } }));
          });

          if (verify.verified) {
            closePositionRecord(localPos, `Manual close verified (${pct}%)`, localPos.pnlPercent ?? null, { verificationNote: verify.reason });
          } else {
            updatePositionLifecycle(localPos, {
              status: 'close_unverified',
              verificationStatus: 'unverified',
              verificationNote: verify.reason,
              closeVerificationCheckedAt: new Date().toISOString()
            });
          }
        } else {
          updatePositionLifecycle(localPos, {
            status: 'open',
            verificationStatus: 'failed',
            verificationNote: `Manual close submit failed: ${result.error}`
          });
        }

        results.push({ marketId, success: !!result.success, error: result.error || null, jobId: result.jobId || null, percent: pct });
      }

      await emitBankrPositions(ws, { force: true });
      ws.send(JSON.stringify({ type: 'close_selected_result', data: { success: results.some(r => r.success), results } }));
    }


    if (cmd.type === 'manual_exit') {
      const payload = cmd.data || {};
      const marketId = String(payload.marketId || '');
      const amount = Number(payload.amount || 5);
      const allLocal = loadPositions().positions || [];
      const localPos = allLocal
        .filter(p => String(p.marketId) === marketId)
        .sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0))[0];

      if (!localPos) {
        ws.send(JSON.stringify({ type: 'exit_result', data: { success: false, error: `No local position found for market ${marketId}` } }));
        return;
      }

      const title = payload.marketTitle || localPos?.marketTitle || `Market ${marketId}`;
      const direction = reverseDirectionFromAction(localPos?.action || payload.side || 'BUY YES');

      updatePositionLifecycle(localPos, {
        status: 'exit_requested',
        verificationStatus: 'pending',
        exitReason: payload.reason || 'Manual exit',
        plannedExitAt: new Date().toISOString()
      });

      const result = await executeViaBankr({ id: marketId, market: title, direction }, amount, (u) => {
        ws.send(JSON.stringify({ type: 'bankr_status', data: { scope: 'manual-exit', market: title, ...u } }));
      });

      if (result.success) {
        updatePositionLifecycle(localPos, {
          status: 'close_pending_verification',
          closeRequestJobId: result.jobId || null,
          closeSubmittedAt: new Date().toISOString(),
          verificationStatus: result.unverified ? 'pending_unverified' : 'pending',
          exitReason: payload.reason || 'Manual exit'
        });

        const verify = await verifyPositionClosedWithBankr(localPos, (u) => {
          ws.send(JSON.stringify({ type: 'bankr_status', data: { scope: 'manual-exit-verify', market: title, ...u } }));
        });

        if (verify.verified) {
          closePositionRecord(localPos, payload.reason || 'Manual exit verified', localPos.pnlPercent ?? null, { verificationNote: verify.reason });
        } else {
          updatePositionLifecycle(localPos, {
            status: 'close_unverified',
            verificationStatus: 'unverified',
            verificationNote: verify.reason,
            closeVerificationCheckedAt: new Date().toISOString()
          });
        }
      } else {
        updatePositionLifecycle(localPos, {
          status: 'open',
          verificationStatus: 'failed',
          verificationNote: `Manual exit failed: ${result.error}`
        });
      }

      ws.send(JSON.stringify({ type: 'exit_result', data: result }));
      await emitBankrPositions(ws, { force: true });
    }


    if (cmd.type === 'manual_cancel') {
      ws.send(JSON.stringify({ type: 'manual_cancel_result', data: { success: false, error: 'Bankr job cancel is not supported by this dashboard yet.' } }));
    }

    // P3: Minimax M2.7 chat terminal
    if (cmd.type === 'minimax_chat') {
      const prompt = cmd.data?.prompt || '';
      if (!prompt) {
        ws.send(JSON.stringify({ type: 'minimax_chat_response', data: { response: 'Please enter a prompt.' } }));
        return;
      }
      
      const minimaxKey = process.env.MINIMAX_API_KEY;
      if (!minimaxKey) {
        ws.send(JSON.stringify({ type: 'minimax_chat_response', data: { response: '⚠️ MINIMAX_API_KEY not set. Add it to Render env vars.' } }));
        return;
      }

      // Debug command: show raw ensemble data for all top edges
      if (prompt.toLowerCase().includes('debug') || prompt.toLowerCase().includes('raw data') || prompt.toLowerCase().includes('show top')) {
        const topEdges = (lastScan.edges || []).slice(0, 8);
        const allEdges = lastScan.allEdges || lastScan.edges || [];
        let debugOutput = '📊 **RAW ENSEMBLE DATA**\n\n';
        
        for (const edge of topEdges) {
          const ens = edge.gfsEnsembleMembers || 0;
          const method = edge.probabilityMethod || 'unknown';
          const isFallback = !method.includes('ensemble') || ens < 20;
          
          debugOutput += `**${edge.city}** (${edge.id})\n`;
          debugOutput += `  Dir: ${edge.direction} | Edge: ${edge.edge}% | Fcast: ${edge.forecastProb}% | Mkt: ${edge.marketProb}%\n`;
          debugOutput += `  GFS: ${ens} members | Method: ${method}${isFallback ? ' ⚠️ FALLBACK' : ' ✅'}\n`;
          debugOutput += `  σ: ${edge.spreadSigma || '?'}°C | Factor: ${edge.spreadFactor || '?'} | Station: ${edge.settlementStation || '?'}\n`;
          if (edge.minimaxProb) debugOutput += `  Minimax: ${edge.minimaxProb}% — ${edge.minimaxReasoning || ''}\n`;
          debugOutput += '\n';
        }
        
        // Show skipped high-conviction edges
        const skipped = allEdges.filter(e => e.edge >= 15 && !topEdges.find(t => t.id === e.id)).slice(0, 8);
        if (skipped.length) {
          debugOutput += '**⚠️ SKIPPED HIGH-CONVICTION EDGES:**\n';
          for (const s of skipped) {
            const isHighConviction = s.edge >= 30;
            debugOutput += `  ${isHighConviction ? '🔥' : '•'} ${s.city}: ${s.edge}% ${s.direction}, fcast ${s.forecastProb}%, mkt ${s.marketProb}%`;
            if (s.goodPrice === false) debugOutput += ' [SPREAD/SLIPPAGE]';
            if (s.tradeEligible === false) debugOutput += ` [${s.excludedReason || 'not eligible'}]`;
            if (s.direction === 'SKIP') debugOutput += ` [${s.probabilityMethod || 'filtered'}]`;
            if (isHighConviction) {
              const mktP = (s.marketProb || 50) / 100;
              const kelly = s.direction?.includes('YES') ? s.edge / 100 / (1 - mktP) : s.edge / 100 / mktP;
              debugOutput += ` → would-be Kelly: $${Math.min(50, Math.max(1, kelly * 0.15 * 1000)).toFixed(2)}`;
            }
            debugOutput += '\n';
          }
          debugOutput += '\n';
        }
        
        // Note: Live ensemble data shown above from last scan cache.
        // Check Render logs for ✅ GFS lines showing member counts per city.
        debugOutput += '**ℹ️ Ensemble data from last scan (cached). Check Render logs for ✅ GFS lines.**\n';
        debugOutput += '**If all show GFS: 0, the ensemble API may be rate-limited (429). Wait 5-10 min.**\n';
        
        ws.send(JSON.stringify({ type: 'minimax_chat_response', data: { response: debugOutput } }));
        return;
      }

      // Paper execute command: "paper execute top 3" or "paper trade top N"
      const paperMatch = prompt.toLowerCase().match(/paper\s*(?:execute|trade|buy)\s*(?:top\s*)?(\d+)?/);
      if (paperMatch) {
        const count = Math.min(parseInt(paperMatch[1] || '3', 10), 10);
        const topEdges = (lastScan.edges || [])
          .filter(e => e.edge >= 8 && e.direction !== 'SKIP' && e.direction !== 'HOLD')
          .slice(0, count);
        
        if (topEdges.length === 0) {
          ws.send(JSON.stringify({ type: 'minimax_chat_response', data: { response: '⚠️ No qualifying edges found (need ≥ 8% edge)' } }));
          return;
        }
        
        let output = `📝 **PAPER EXECUTE — Top ${topEdges.length} Edges**\n\n`;
        const bankroll = 1000; // default bankroll for Kelly
        
        for (let i = 0; i < topEdges.length; i++) {
          const edge = topEdges[i];
          const edgePct = edge.edge || 0;
          const mktProb = (edge.marketProb || 50) / 100;
          const direction = edge.direction || 'BUY YES';
          
          // Simple Kelly: kelly = edge / (1 - price) for YES, edge / price for NO
          const kellyFull = direction.includes('YES') ? edgePct / 100 / (1 - mktProb) : edgePct / 100 / mktProb;
          const kellyFraction = kellyFull * 0.15; // 15% of full Kelly
          const rawSize = kellyFraction * bankroll;
          const size = Math.max(1, Math.min(Math.round(rawSize * 100) / 100, 50, bankroll * 0.05));
          
          // Log as paper trade
          const decisionId = `paper-${edge.id}-${Date.now()}`;
          const entryPrice = direction.includes('YES') ? mktProb : 1 - mktProb;
          
          if (decisionLedger) {
            decisionLedger.decisions = decisionLedger.decisions || {};
            decisionLedger.decisions[decisionId] = {
              decisionId,
              marketId: edge.id,
              side: direction,
              amount: size,
              city: edge.city || null,
              timestamp: new Date().toISOString(),
              edge: edgePct,
              forecastProb: edge.forecastProb || null,
              marketProb: edge.marketProb || null,
              entryPrice,
              confidence: edge.overallConfidence || edge.confidence || null,
              marketTitle: edge.market || edge.question || null,
              direction,
              status: 'PAPER_TRADE',
              reason: 'Paper execute via chat command',
              resolved: false,
              outcome: null,
              pnl: null
            };
          }
          
          output += `**${i + 1}. ${edge.city}** — ${direction}\n`;
          output += `   Edge: ${edgePct}% | Fcast: ${edge.forecastProb}% | Mkt: ${edge.marketProb}%\n`;
          output += `   Kelly: $${size.toFixed(2)} (15% of full Kelly ${(kellyFull * 100).toFixed(1)}%)\n`;
          output += `   Entry: $${entryPrice.toFixed(2)} | Method: ${edge.probabilityMethod || '?'}\n`;
          output += `   ✅ Paper trade logged (ID: ${decisionId.slice(-8)})\n\n`;
        }
        
        // Save decision ledger
        try {
          const fs = require('fs');
          const path = require('path');
          const ledgerPath = path.join(STATE_DIR, 'decision-ledger.json');
          fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
          fs.writeFileSync(ledgerPath, JSON.stringify(decisionLedger, null, 2));
        } catch (e) { /* non-fatal */ }
        
        output += `**${topEdges.length} paper trades logged.** Check /api/backtest for results.`;
        ws.send(JSON.stringify({ type: 'minimax_chat_response', data: { response: output } }));
        return;
      }

      // --- Loss post-mortem handler ---
      if (prompt.toLowerCase().includes('why') && (prompt.toLowerCase().includes('lose') || prompt.toLowerCase().includes('loss') || prompt.toLowerCase().includes('lost'))) {
        const allDecisions = Object.values(decisionLedger?.decisions || {});
        const recentLosses = allDecisions
          .filter(d => d.resolved && d.outcome === 'LOSS')
          .sort((a, b) => new Date(b.resolvedAt || b.timestamp) - new Date(a.resolvedAt || a.timestamp))
          .slice(0, 5);
        if (recentLosses.length === 0) {
          ws.send(JSON.stringify({ type: 'minimax_chat_response', data: { response: 'No resolved losses found in the ledger yet.' } }));
          return;
        }
        const lossData = recentLosses.map((d, i) =>
          `Loss ${i+1}: ${d.city} ${d.side} | Market: ${d.marketTitle || d.marketId} | Entry price: ${d.entryPrice != null ? (d.entryPrice*100).toFixed(0)+'¢' : '?'} | Forecast: ${d.forecastProb != null ? d.forecastProb+'%' : '?'} | Market at entry: ${d.marketProb != null ? d.marketProb+'%' : '?'} | Edge: ${d.edge != null ? d.edge+'%' : '?'} | Conf: ${d.confidence != null ? d.confidence+'%' : '?'} | P&L: $${d.pnl != null ? Number(d.pnl).toFixed(2) : '?'} | Resolved: ${d.resolvedAt ? new Date(d.resolvedAt).toLocaleDateString() : '?'}`
        ).join('\n');
        const lossSystemCtx = `You are WeatherClaw's post-trade analyst. Be brutally honest.\nDaily P&L: $${dailyCircuitBreaker.todayPnl.toFixed(2)} | Circuit breaker: ${dailyCircuitBreaker.tripped ? 'TRIPPED' : 'OK'}`;
        const lossPrompt = `Here are the ${recentLosses.length} most recent losing trades:\n\n${lossData}\n\nFor each loss, explain: (1) what the forecast got wrong, (2) what the early warning signs were, (3) which gate should have blocked it. Then give one specific improvement recommendation.`;
        try {
          const lossRes = await axios.post('https://api.minimax.io/v1/chat/completions', {
            model: 'MiniMax-M2.7-highspeed',
            messages: [{ role: 'system', content: lossSystemCtx }, { role: 'user', content: lossPrompt }],
            temperature: 0.2, max_tokens: 1000
          }, { headers: { 'Authorization': `Bearer ${minimaxKey}`, 'Content-Type': 'application/json' }, timeout: 30000 });
          const response = lossRes?.data?.choices?.[0]?.message?.content || 'No response.';
          ws.send(JSON.stringify({ type: 'minimax_chat_response', data: { response } }));
        } catch (e) {
          ws.send(JSON.stringify({ type: 'minimax_chat_response', data: { response: `⚠️ Minimax error: ${e.message}` } }));
        }
        return;
      }

      // --- Performance report handler ---
      if (prompt.toLowerCase().includes('performance') || prompt.toLowerCase().includes('full report') || prompt.toLowerCase().includes('city bias')) {
        const allDecisions = Object.values(decisionLedger?.decisions || {});
        const resolved = allDecisions.filter(d => d.resolved);
        const cityStats = {};
        for (const d of resolved) {
          const c = (d.city || 'unknown').toLowerCase();
          if (!cityStats[c]) cityStats[c] = { wins: 0, losses: 0, pnl: 0 };
          if (d.outcome === 'WIN') cityStats[c].wins++;
          else if (d.outcome === 'LOSS') cityStats[c].losses++;
          cityStats[c].pnl += Number(d.pnl || 0);
        }
        const cityReport = Object.entries(cityStats)
          .sort((a, b) => (b[1].wins + b[1].losses) - (a[1].wins + a[1].losses))
          .map(([city, s]) => {
            const total = s.wins + s.losses;
            const wr = total ? Math.round(s.wins / total * 100) : 0;
            return `${city}: ${s.wins}W/${s.losses}L (${wr}% WR) $${s.pnl.toFixed(2)} P&L`;
          }).join('\n');
        const reportSystemCtx = `You are WeatherClaw's performance analyst. Today: ${new Date().toDateString()}`;
        const reportPrompt = `WeatherClaw performance by city:\n\n${cityReport || 'No resolved trades yet.'}\n\nTotal resolved: ${resolved.length} | Open: ${allDecisions.filter(d => !d.resolved).length}\nDaily P&L: $${dailyCircuitBreaker.todayPnl.toFixed(2)} | Circuit breaker: ${dailyCircuitBreaker.tripped ? 'TRIPPED' : 'OK'}\n\nFor each city with ≥3 trades and win rate <40%: explain likely cause and whether to pause trading it. Identify any systematic warm or cold bias. Give a 3-bullet action plan.`;
        try {
          const reportRes = await axios.post('https://api.minimax.io/v1/chat/completions', {
            model: 'MiniMax-M2.7-highspeed',
            messages: [{ role: 'system', content: reportSystemCtx }, { role: 'user', content: reportPrompt }],
            temperature: 0.2, max_tokens: 1200
          }, { headers: { 'Authorization': `Bearer ${minimaxKey}`, 'Content-Type': 'application/json' }, timeout: 30000 });
          const response = reportRes?.data?.choices?.[0]?.message?.content || 'No response.';
          ws.send(JSON.stringify({ type: 'minimax_chat_response', data: { response } }));
        } catch (e) {
          ws.send(JSON.stringify({ type: 'minimax_chat_response', data: { response: `⚠️ Minimax error: ${e.message}` } }));
        }
        return;
      }

      // --- Build enriched system context for general chat ---
      const scanContext = (lastScan.edges || []).slice(0, 10).map(e => {
        const method = e.probabilityMethod || 'unknown';
        const members = e.gfsEnsembleMembers || 0;
        const isReal = method.includes('ensemble') && members >= 20;
        const ef = e.ensembleFraction != null ? ` gfsFrac=${Math.round(e.ensembleFraction*100)}%` : '';
        const sa = e.sourceAgreement != null ? ` srcAgree=${e.sourceAgreement}` : '';
        const es = e.ensembleSpread != null ? ` spread=${e.ensembleSpread}°C` : '';
        const q = (e.market || e.question || '').slice(0, 70);
        return `[${e.city}] "${q}" | ${e.direction} | edge ${e.edge}% | fcast ${e.forecastProb}% | mkt ${e.marketProb}%${ef}${sa}${es} | ${isReal ? '✅' : '⚠️FALLBACK'}`;
      }).join('\n');

      // Open positions summary
      const openPositions = Object.values(decisionLedger?.decisions || {})
        .filter(d => !d.resolved && d.status === 'PAPER_TRADE')
        .map(d => `${d.city || '?'} ${d.side} | entry ${d.entryPrice != null ? (d.entryPrice*100).toFixed(0)+'¢' : '?'} | edge ${d.edge || '?'}% | $${d.amount != null ? Number(d.amount).toFixed(2) : '?'}`)
        .slice(0, 6).join('\n') || 'None';

      // City win rate summary from ledger
      const allResolved = Object.values(decisionLedger?.decisions || {}).filter(d => d.resolved);
      const cityWinRates = {};
      for (const d of allResolved) {
        const c = (d.city || 'unknown').toLowerCase();
        if (!cityWinRates[c]) cityWinRates[c] = { w: 0, l: 0 };
        if (d.outcome === 'WIN') cityWinRates[c].w++;
        else if (d.outcome === 'LOSS') cityWinRates[c].l++;
      }
      const cityContext = Object.entries(cityWinRates)
        .filter(([, s]) => s.w + s.l >= 2)
        .sort((a, b) => (b[1].w+b[1].l) - (a[1].w+a[1].l))
        .map(([c, s]) => `${c}: ${s.w}W/${s.l}L (${Math.round(s.w/(s.w+s.l)*100)}% WR)`)
        .join(' | ') || 'No resolved trades yet';

      // Last 5 rationale entries
      const recentRationale = (rationaleLogs || []).slice(-5).map(r => `• ${r}`).join('\n') || 'None';

      const systemContext = `You are WeatherClaw's AI trading assistant (Minimax M2.7). Today: ${new Date().toDateString()}

=== LIVE SCAN (top edges) ===
${scanContext || 'No scan data yet.'}

=== OPEN POSITIONS ===
${openPositions}

=== CITY PERFORMANCE (resolved trades) ===
${cityContext}

=== RECENT SYSTEM ACTIVITY ===
${recentRationale}

=== PORTFOLIO STATUS ===
Daily P&L: $${dailyCircuitBreaker.todayPnl.toFixed(2)} | Circuit breaker: ${dailyCircuitBreaker.tripped ? 'TRIPPED ⛔' : 'OK ✅'}
Open paper trades: ${Object.values(decisionLedger?.decisions || {}).filter(d => !d.resolved).length}
Total resolved: ${allResolved.length}

Each scan row is a SEPARATE market. A city may appear with DIFFERENT thresholds — evaluate independently.
Answer concisely and specifically. When giving probabilities use JSON: {"refinedProb": 0-100, "reasoning": "...", "confidence": 0-100}`;

      try {
        const minimaxRes = await axios.post('https://api.minimax.io/v1/chat/completions', {
          model: 'MiniMax-M2.7-highspeed',
          messages: [
            { role: 'system', content: systemContext },
            { role: 'user', content: prompt }
          ],
          temperature: 0.3,
          max_tokens: 800
        }, {
          headers: { 'Authorization': `Bearer ${minimaxKey}`, 'Content-Type': 'application/json' },
          timeout: 30000
        });

        const response = minimaxRes?.data?.choices?.[0]?.message?.content || 'No response from Minimax.';
        ws.send(JSON.stringify({ type: 'minimax_chat_response', data: { response } }));
      } catch (e) {
        ws.send(JSON.stringify({ type: 'minimax_chat_response', data: { response: `⚠️ Minimax error: ${e.message}` } }));
      }
    }
  });
});

function scheduleExitLoop() {
  const positions = (loadPositions().positions || []);
  const activeCount = positions.filter(p => ['open', 'exit_requested', 'exit_submitted', 'close_pending_verification', 'close_unverified'].includes(String(p.status || '').toLowerCase())).length;
  const delayMs = activeCount > 0 ? 15 * 60 * 1000 : 30 * 60 * 1000;
  if (exitLoop) clearTimeout(exitLoop);
  exitLoop = setTimeout(async () => {
    try {
      await checkExits();
    } catch (e) {
      addRationale(`Exit loop error: ${e.message}`);
    } finally {
      scheduleExitLoop();
    }
  }, delayMs);
}

function startBackgroundLoops() {
  setInterval(() => {
    for (const client of wss.clients) {
      if (client.isAlive === false) {
        try { client.terminate(); } catch {}
        continue;
      }
      client.isAlive = false;
      try { client.ping(); } catch {}
    }
  }, 30000);
  setInterval(() => autoTradingEnabled && maybeAutoTrade(), AUTO_SCAN_MS);
  // P2.5: Auto-enable trading loop in paper mode
  if (PAPER_TRADING_MODE && !autoTradingEnabled) {
    autoTradingEnabled = true;
    console.log('📝 Paper mode: auto-trading loop enabled automatically');
    addRationale('Paper mode: auto-trading loop started automatically');
  }
  setInterval(() => {
    if (!autoTradingEnabled && !scanInFlight) {
      runQuickEdge().catch(e => addRationale(`Background scan refresh error: ${e.message}`));
    }
  }, 10 * 60 * 1000);
  setInterval(() => refreshTicker(), 120000);
  setInterval(() => syncBankrOpenPositions(() => {}, { force: true, maxPolls: 13, pollMs: 20000, attempts: 1, backoffBaseMs: 20000 }).catch(e => addRationale(`Bankr sync interval error: ${e.message}`)), 20 * 60 * 1000);
  // Staggered 10 min after sync so both intervals never fire simultaneously
  setTimeout(() => {
    setInterval(() => reconcileExposureWithBankr().catch(e => addRationale(`Reconcile interval error: ${e.message}`)), 20 * 60 * 1000);
  }, 10 * 60 * 1000);
  // P2.5: Resolve paper trades every 30 minutes
  // Resolve immediately on startup (8s delay to let server finish initializing),
  // then every 30 minutes
  setTimeout(() => resolvePaperTrades().catch(e => addRationale(`Startup resolve error: ${e.message}`)), 8000);
  setInterval(() => resolvePaperTrades().catch(e => addRationale(`Paper resolve error: ${e.message}`)), 30 * 60 * 1000);
}

async function startServer() {
  startBackgroundLoops();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, HOST, async () => {
      console.log(`WeatherClaw Dashboard running at http://${HOST}:${PORT}`);
      addRationale('Dashboard server started.');

      // One-time repair: fix mislabelled WIN/LOSS outcomes for BUY NO trades.
      // Before hotfix 1.2, outcome===1 (YES won) was always labelled WIN regardless of side.
      // For BUY NO trades: YES winning = LOSS, NO winning = WIN.
      (() => {
        const decisions = decisionLedger?.decisions || {};
        let repaired = 0;
        for (const d of Object.values(decisions)) {
          if (!d.resolved || d.outcome === 'VOID') continue;
          const isNo = String(d.side || d.direction || '').toUpperCase().includes('NO');
          if (!isNo) continue;
          const pnl = Number(d.pnl ?? 0);
          const mislabelled = (d.outcome === 'WIN' && pnl < 0) || (d.outcome === 'LOSS' && pnl > 0);
          if (mislabelled) {
            d.outcome = d.outcome === 'WIN' ? 'LOSS' : 'WIN';
            repaired++;
          }
        }
        if (repaired > 0) {
          saveDecisionLedger();
          addRationale(`Startup repair: flipped outcome label on ${repaired} mislabelled BUY NO trades.`);
        }
      })();

      await reconcilePendingJobsOnStartup();
      await reconcileDecisionLedgerOnStartup().catch(e => addRationale(`Startup decision-ledger reconcile error: ${e.message}`));
      await refreshTicker();
      await runQuickEdge().catch(e => addRationale(`Startup scan error: ${e.message}`));
      await syncBankrOpenPositions(() => {}, { force: true, maxPolls: 13, pollMs: 20000, attempts: 1, backoffBaseMs: 20000 }).catch(e => addRationale(`Startup Bankr sync error: ${e.message}`));
      await reconcileExposureWithBankr().catch(e => addRationale(`Startup reconcile error: ${e.message}`));
      await checkExits();
      scheduleExitLoop();
      resolve(server);
    });
  });
}

if (require.main === module) {
  startServer().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
}

module.exports = {
  __test: {
    buildBankrPositionsPayload,
    isTerminalBankrStatus,
    runQuickEdgeWithSpawn,
    getScanInFlight: () => scanInFlight,
    setScanInFlight: (value) => {
      scanInFlight = !!value;
    },
    setBankrTestState: (nextState = {}, nextCache = null, nextError = null) => {
      bankrPositionsState = { ...bankrPositionsState, ...nextState };
      if (nextCache) bankrOpenCache = nextCache;
      bankrPositionsError = nextError;
    },
    runStartupDecisionLedgerReconcile: () => reconcileDecisionLedgerOnStartup(),
    normalizeCandidateMarketId,
    normalizeBankrPosition,
    extractMarketIds,
    getCalibrationDiagnostics,
    loadJsonWithFallback,
    setCalibrationArtifactsForTest: (next = {}) => {
      if (next.mlModel) mlModel = next.mlModel;
      if (next.calibrationState) calibrationState = next.calibrationState;
      if (next.sourceReliability) sourceReliability = next.sourceReliability;
      if (next.trainingData) trainingData = next.trainingData;
    }
  }
};
