const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const axios = require('axios');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), override: true, quiet: true });

let agentsPipeline = null;
try {
  agentsPipeline = require('../src/agents');
} catch (e) {
  console.warn(`[AgentPipeline] Optional module unavailable: ${e.message}`);
}

const AUTO_USE_AGENT_SIGNALS = String(process.env.AUTO_USE_AGENT_SIGNALS || '').toLowerCase() === 'true';
const SKIP_STARTUP_SCAN = String(process.env.SKIP_STARTUP_SCAN || '').toLowerCase() === 'true';

const PORT = Number(process.env.DASHBOARD_PORT || 3000);
const HOST = process.env.DASHBOARD_HOST || '0.0.0.0';
const ROOT = path.join(__dirname, '..');
const DEFAULT_STATE_DIR = fs.existsSync('/state') ? '/state' : path.join(ROOT, 'state');
let STATE_DIR = process.env.WEATHERCLAW_STATE_DIR || process.env.STATE_DIR || DEFAULT_STATE_DIR;
const LOGS_DIR = process.env.WEATHERCLAW_LOG_DIR || process.env.LOG_DIR || path.join(ROOT, 'logs');
try {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.accessSync(STATE_DIR, fs.constants.W_OK);
} catch {
  STATE_DIR = path.join(ROOT, 'state');
  fs.mkdirSync(STATE_DIR, { recursive: true });
}
fs.mkdirSync(LOGS_DIR, { recursive: true });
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
const BANKR_OPEN_CACHE_FILE = path.join(STATE_DIR, 'bankr-open-cache.json');
const RISK_GUARD_FILE = path.join(STATE_DIR, 'risk-guardian.json');

const AUTO_SCAN_MS = Number(process.env.AUTO_SCAN_MS || (5 * 60 * 1000));
const AUTO_RULES = {
  minEdge: 25,
  minConfidence: 80,
  maxSpreadPct: 20,
  maxSlippagePct: 5,
  minLiquidity: 500,
  sizePct: 1,
  maxPerTrade: 5,
  maxConcurrent: 6
};

const EXPECTED_WEATHER_SOURCES = ['ECMWF', 'Open-Meteo', 'NOAA', 'NOAA NWS', 'NOAA (GFS)', 'Xweather', 'wttr.in'];
const WEATHER_MARKET_RE = /(temperature|°c|°f|precip|rain|snow|inches|weather|humidity|wind|storm|heat|cold|freez|airport)/i;

function isWeatherMarketTitle(title = '') {
  return WEATHER_MARKET_RE.test(String(title || ''));
}

function isGenericPositionTitle(title = '') {
  return /^open\s+position\s+\d{4,}$/i.test(String(title || '').trim()) || /^position\s+\d{4,}$/i.test(String(title || '').trim());
}

function parseNumeric(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const n = Number(String(value).replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? n : null;
}

function normalizeBankrPosition(pos = {}, source = 'bankr') {
  const marketId = String(
    pos.marketId ?? pos.market_id ?? pos.id ?? pos.conditionId ?? pos.condition_id ?? pos.market ?? ''
  ).trim();
  const marketTitle = String(pos.marketTitle ?? pos.title ?? pos.question ?? pos.market ?? `Open Position ${marketId}`).trim();
  return {
    marketId,
    marketTitle,
    side: String(pos.side ?? pos.outcome ?? pos.direction ?? pos.action ?? 'UNKNOWN').toUpperCase(),
    action: String(pos.action ?? pos.side ?? pos.outcome ?? pos.direction ?? 'UNKNOWN').toUpperCase(),
    sizeUSD: parseNumeric(pos.sizeUSD ?? pos.size_usd ?? pos.size ?? pos.amount ?? pos.position_value),
    shares: parseNumeric(pos.shares ?? pos.qty),
    entryPrice: parseNumeric(pos.entryPrice ?? pos.entry_price ?? pos.avgEntryPrice ?? pos.avg_entry_price ?? pos.avg_buy_price),
    currentPrice: parseNumeric(pos.currentPrice ?? pos.current_price ?? pos.curPrice ?? pos.mark_price),
    pnlPercent: parseNumeric(pos.pnlPercent ?? pos.pnl_percent ?? pos.returnPercent ?? pos.pnl_pct),
    pnlUsd: parseNumeric(pos.pnlUsd ?? pos.pnl_usd ?? pos.pnl ?? pos.pnl_dollars),
    endDate: pos.endDate ?? pos.end_date ?? null,
    redeemable: Boolean(pos.redeemable),
    status: 'open',
    source
  };
}

function syntheticMarketId(title = '', side = '') {
  const base = `${String(title || '').toLowerCase().trim()}|${String(side || '').toLowerCase().trim()}`;
  let h = 0;
  for (let i = 0; i < base.length; i++) h = ((h << 5) - h) + base.charCodeAt(i);
  return `syn_${Math.abs(h)}`;
}


let autoTradingEnabled = false;
let autoLoop = null;
let exitLoop = null;
let scanInFlight = false;
let exitCheckInFlight = false;
let lastScan = loadJson(LAST_SCAN_FILE, { timestamp: null, edges: [], allEdges: [], summary: {} });
let edgeHistory = loadJson(EDGE_HISTORY_FILE, []);
let rationaleLogs = [];
let cityTicker = [];
let marketWatch = loadJson(MARKET_WATCH_FILE, { seenMarketIds: [], firstSeenAt: {}, lastAlertAt: null });
let calibrationState = loadJson(CALIBRATION_FILE, { byCity: {}, byBucket: {}, totalClosed: 0, updatedAt: null });
let reconciliationState = loadJson(RECON_FILE, { lastRunAt: null, openLocal: [], openBankr: [], mismatches: {}, notes: [] });
let sourceReliability = loadJson(SOURCE_RELIABILITY_FILE, { sources: {}, updatedAt: null });
let bankrOpenCache = loadJson(BANKR_OPEN_CACHE_FILE, { ids: [], fetchedAt: null, reliable: false, raw: '' });
let riskGuardianState = loadJson(RISK_GUARD_FILE, null);
let bankrSyncInFlight = null;
let scanRefreshInFlight = false;

const REENTRY_RULES = {
  minEdgeDelta: 8,
  minConfidenceDelta: 6,
  cooldownMinutes: 60,
  maxAddOnsPerMarketPerDay: 1,
  maxPerMarketExposureUsd: 20
};

const AUTO_RISK_ENGINE = {
  baseTradeUsd: 2,
  duplicateCooldownMinutes: 180,
  minEdgeImprovement: 12,
  minConfidenceImprovement: 8,
  minPriceImprovementPct: 3,
  extremeEdgeThreshold: 45,
  extremeConfidenceThreshold: 92,
  minYesProb: 3,
  maxYesProb: 97,
  maxAutoEntryPrice: 0.89
};

const POSITION_MANAGER_RULES = {
  edgeCollapsePct: Number(process.env.AUTO_EXIT_EDGE_COLLAPSE_PCT || 5),
  takeProfitPct: Number(process.env.AUTO_EXIT_TAKE_PROFIT_PCT || 50),
  stopLossPct: Number(process.env.AUTO_EXIT_STOP_LOSS_PCT || -10),
  timeToResolutionHours: Number(process.env.AUTO_EXIT_TIME_TO_RES_HOURS || 12),
  minHoldMinutes: Number(process.env.AUTO_EXIT_MIN_HOLD_MINUTES || 45),
  fallbackHoldHours: Number(process.env.AUTO_EXIT_FALLBACK_HOLD_HOURS || 18),
  fallbackMinPnlPct: Number(process.env.AUTO_EXIT_FALLBACK_MIN_PNL_PCT || 4),
  hardMaxHoldHours: Number(process.env.AUTO_EXIT_HARD_MAX_HOLD_HOURS || 30)
};

const RISK_GUARDIAN_CONFIG = {
  hardStopDrawdownPct: Number(process.env.RISK_HARD_STOP_DRAWDOWN_PCT || 15),
  pauseHoursOnStop: Number(process.env.RISK_PAUSE_HOURS_ON_STOP || 24),
  maxTradePctBankroll: Number(process.env.RISK_MAX_TRADE_PCT_BANKROLL || 2),
  minTradeUsd: Number(process.env.RISK_MIN_TRADE_USD || 2),
  maxTradeUsd: Number(process.env.RISK_MAX_TRADE_USD || 0),
  targetMonthlyNetUsd: Number(process.env.MONTHLY_NET_TARGET_USD || 1200),
  expectedTradesPerDay: Number(process.env.RISK_EXPECTED_TRADES_PER_DAY || 4),
  expectedNetRoiPerTradePct: Number(process.env.RISK_EXPECTED_NET_ROI_PER_TRADE_PCT || 5),
  tz: process.env.RISK_GUARDIAN_TZ || 'America/Phoenix'
};

function addRationale(line) {
  const entry = `[${new Date().toISOString()}] ${line}`;
  rationaleLogs.push(entry);
  if (rationaleLogs.length > 300) rationaleLogs = rationaleLogs.slice(-300);
  broadcast('log', rationaleLogs.slice(-80));
}

function loadJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

// Load ML model data at startup
let mlModel = loadJson(path.join(STATE_DIR, 'ml-forecaster.json'), { trainedWeights: { cityBiases: {} }, modelVersion: '1.0.0' });
let trainingData = loadJson(path.join(STATE_DIR, 'training-data.json'), { records: [] });
console.log(`ML Model loaded: ${Object.keys(mlModel.trainedWeights?.cityBiases || {}).length} cities`);
console.log(`Training data: ${trainingData.records?.length || 0} records`);

function atomicWriteJson(file, payload) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2));
  fs.renameSync(tmp, file);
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

function saveRiskGuardianState() {
  if (!riskGuardianState || typeof riskGuardianState !== 'object') return;
  riskGuardianState.updatedAt = new Date().toISOString();
  atomicWriteJson(RISK_GUARD_FILE, riskGuardianState);
}

function updateSourceReliabilityFromEdges(edges = []) {
  sourceReliability.sources = sourceReliability.sources || {};
  for (const src of EXPECTED_WEATHER_SOURCES) {
    if (!sourceReliability.sources[src]) {
      sourceReliability.sources[src] = { samples: 0, avgMae: 0, weight: 0 };
    }
  }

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
      const wins = Number(v.wins || 0);
      const losses = Number(v.n || 0) - wins;
      return {
        city,
        bucketExample: `${city}|NO`,
        samples: v.n,
        wins,
        losses,
        accuracy: v.n > 0 ? Math.round(winRate * 100) : null,
        preConfidence: pre,
        calibrationDelta: delta,
        postConfidence: post,
        mae: Math.abs(Number(v.avgPnl || 0)) / 10,
        notes: delta >= 0 ? `Stable bias +${delta}` : `Penalty ${delta}`
      };
    }).sort((a, b) => b.samples - a.samples);

    const mergedSources = { ...(sourceReliability.sources || {}) };
    for (const src of EXPECTED_WEATHER_SOURCES) {
      if (!mergedSources[src]) mergedSources[src] = { samples: 0, avgMae: 0, weight: 0 };
    }
    sourceRows = Object.entries(mergedSources).map(([source, v]) => ({
      source,
      samples: Number(v.samples || 0),
      mae: Number(v.avgMae || 0),
      weight: Number(v.weight || 0)
    })).sort((a, b) => (Number(b.samples || 0) - Number(a.samples || 0)) || (Number(a.mae || 0) - Number(b.mae || 0)));

    totalSamples = Number(calibrationState.totalClosed || 0);
  } else {
    cityRows = Object.entries(trainedCities).map(([city, v]) => {
      const samples = Number(v.sampleSize || v.samples || 0);
      const accuracy = Number(v.accuracy ?? 0.5);
      const adj = Number(v.adjustment || 1);
      const delta = Math.round((adj - 1) * 100);
      const pre = 70;
      const post = Math.max(1, Math.min(99, pre + delta));
      // Estimate wins from accuracy proportion; losses derived as remainder to keep wins+losses===samples
      const wins = Math.min(samples, Math.round(samples * accuracy));
      const losses = samples - wins;
      return {
        city,
        bucketExample: `${city}|NO`,
        samples,
        wins,
        losses,
        accuracy: samples > 0 ? Math.round(accuracy * 100) : null,
        preConfidence: pre,
        calibrationDelta: delta,
        postConfidence: post,
        mae: Number((1 - Math.max(0, Math.min(1, accuracy))).toFixed(3)),
        notes: `${Math.round(accuracy * 100)}% accuracy | x${adj}`
      };
    }).sort((a, b) => b.samples - a.samples);

    const mergedTrained = { ...trainedSources };
    for (const src of EXPECTED_WEATHER_SOURCES) {
      if (!mergedTrained[src]) mergedTrained[src] = { samples: 0, accuracy: 0.5, adjustment: 1 };
    }
    sourceRows = Object.entries(mergedTrained).map(([source, v]) => {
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

  const totalWins = cityRows.reduce((s, r) => s + Number(r.wins || 0), 0);
  const totalLosses = cityRows.reduce((s, r) => s + Number(r.losses || 0), 0);
  const totalTrades = totalWins + totalLosses;

  return {
    overview: {
      wins: totalWins,
      losses: totalLosses,
      total: totalTrades,
      accuracy: totalTrades > 0 ? Math.round(totalWins / totalTrades * 100) : 0,
      confidenceImpact: Number(avgDelta.toFixed(2)),
      maeReduction: sourceRows.length
        ? Number((Math.max(0, 1 - (sourceRows.reduce((s, r) => s + Number(r.mae || 0), 0) / sourceRows.length))).toFixed(3))
        : 0,
      activeCities: cityRows.length,
      totalSamples
    },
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
    rules.minEdge = Math.max(22, AUTO_RULES.minEdge - 3);
    rules.minConfidence = Math.max(78, AUTO_RULES.minConfidence - 2);
    rules.regime = 'quiet-flex';
  } else if (avgQualifying > 2.5) {
    rules.minEdge = AUTO_RULES.minEdge + 2;
    rules.minConfidence = AUTO_RULES.minConfidence + 2;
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
  return loadJson(AUTO_STATE_FILE, { pendingJobs: {}, walletBalanceUsd: 1000, recentAutoEntries: {} });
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

// Check actual Bankr balance before trading
async function getBankrRealBalance(progressCb = () => {}) {
  const rawKey = process.env.BANKRBOT_API_KEY || process.env.BANKR_API_KEY || '';
  const apiKey = rawKey.trim();
  if (!apiKey || !apiKey.startsWith('bk_')) return null;
  const baseUrl = 'https://api.bankr.bot';

  // Fast path: direct balance endpoint if available
  try {
    const res = await axios.get(`${baseUrl}/agent/balance`, { headers: { 'x-api-key': apiKey }, timeout: 12000 });
    const data = res.data;
    const direct = Number(data?.balance ?? data?.usdc ?? data?.wallet?.usdc ?? NaN);
    if (Number.isFinite(direct)) return direct;
  } catch {}

  // Fallback: ask Bankr agent directly
  const prompt = [
    'Return my current USDC.e balance on Polygon.',
    'Reply EXACTLY one line as JSON:',
    '{"polygon_usdc_e":"<amount>"}',
    'Do not include extra text.'
  ].join(' ');

  const r = await runBankrPrompt(prompt, progressCb, { maxPolls: 6, pollMs: 12000, attempts: 2, backoffBaseMs: 8000 });
  if (!r.success) return null;
  const txt = String(r.response || '');

  try {
    const m = txt.match(/\{[\s\S]*\}/);
    if (m) {
      const j = JSON.parse(m[0]);
      const n = Number(j?.polygon_usdc_e);
      if (Number.isFinite(n)) return n;
    }
  } catch {}

  const fallback = txt.match(/(\d+\.?\d*)\s*(?:USDC\.E|USDC|usdc\.e|usdc)/i);
  if (fallback) return Number(fallback[1]);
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

function evaluateAutoDuplicateRisk(edge, autoState = {}, openPositions = []) {
  const marketId = String(edge.id || '');
  const direction = String(edge.direction || '').toUpperCase();
  const yesProb = Number(edge.marketProb || 0);

  // Price guard: do not auto-enter at $0.89 or higher on either side
  const impliedEntryPrice = direction.includes('YES')
    ? yesProb / 100
    : (100 - yesProb) / 100;
  if (Number.isFinite(impliedEntryPrice) && impliedEntryPrice >= AUTO_RISK_ENGINE.maxAutoEntryPrice) {
    return { allow: false, reason: `Entry price too high (${impliedEntryPrice.toFixed(2)} >= ${AUTO_RISK_ENGINE.maxAutoEntryPrice.toFixed(2)})` };
  }

  const sameMarket = openPositions.filter(p => String(p.marketId || '') === marketId);
  if (!sameMarket.length) {
    // Fresh entry extreme-odds guard
    if ((yesProb <= AUTO_RISK_ENGINE.minYesProb || yesProb >= AUTO_RISK_ENGINE.maxYesProb) &&
        !(Number(edge.edge || 0) >= AUTO_RISK_ENGINE.extremeEdgeThreshold && Number(edge.overallConfidence || edge.confidence || 0) >= AUTO_RISK_ENGINE.extremeConfidenceThreshold)) {
      return { allow: false, reason: `Odds extreme (${yesProb}%) without extreme conviction` };
    }
    return { allow: true, reason: 'fresh-entry' };
  }

  // Block duplicate side by default; only allow extreme improved add-on after cooldown
  const sameSideOpen = sameMarket.find(p => String(p.action || p.side || '').toUpperCase() === direction);
  if (!sameSideOpen) {
    return { allow: false, reason: 'Market already open with opposite side' };
  }

  const recent = autoState?.recentAutoEntries?.[marketId] || {};
  const lastTs = recent.ts ? new Date(recent.ts).getTime() : (sameSideOpen.timestamp ? new Date(sameSideOpen.timestamp).getTime() : 0);
  const minsSince = lastTs ? ((Date.now() - lastTs) / 60000) : Infinity;
  if (minsSince < AUTO_RISK_ENGINE.duplicateCooldownMinutes) {
    return { allow: false, reason: `Duplicate cooldown (${Math.round(minsSince)}m/${AUTO_RISK_ENGINE.duplicateCooldownMinutes}m)` };
  }

  const prevEdge = Number(recent.edge || sameSideOpen.edgePercent || 0);
  const prevConf = Number(recent.confidence || sameSideOpen.confidencePercent || 0);
  const prevYesProb = Number(recent.marketProb ?? ((sameSideOpen.entryYesProb != null) ? Number(sameSideOpen.entryYesProb) * 100 : NaN));

  const edgeNow = Number(edge.edge || 0);
  const confNow = Number(edge.overallConfidence || edge.confidence || 0);
  const edgeDelta = edgeNow - prevEdge;
  const confDelta = confNow - prevConf;

  // Better-price check (side-aware)
  let betterPrice = true;
  if (Number.isFinite(prevYesProb)) {
    if (direction.includes('YES')) {
      betterPrice = yesProb <= (prevYesProb - AUTO_RISK_ENGINE.minPriceImprovementPct);
    } else {
      betterPrice = yesProb >= (prevYesProb + AUTO_RISK_ENGINE.minPriceImprovementPct);
    }
  }

  const extreme = edgeNow >= AUTO_RISK_ENGINE.extremeEdgeThreshold && confNow >= AUTO_RISK_ENGINE.extremeConfidenceThreshold;
  if (!extreme) return { allow: false, reason: `Duplicate blocked: not extreme (edge ${edgeNow}%, conf ${confNow}%)` };
  if (edgeDelta < AUTO_RISK_ENGINE.minEdgeImprovement || confDelta < AUTO_RISK_ENGINE.minConfidenceImprovement) {
    return { allow: false, reason: `Duplicate blocked: weak improvement (Δedge ${edgeDelta.toFixed(1)}, Δconf ${confDelta.toFixed(1)})` };
  }
  if (!betterPrice) {
    return { allow: false, reason: `Duplicate blocked: no better entry (yesProb ${yesProb}%, prev ${prevYesProb}%)` };
  }

  return { allow: true, reason: 'extreme-add-on-approved' };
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

  return executeViaBankr(promptEdge, Number(position.sizeUSD || 1), progressCb);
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
      const pnlPercent = estimatePnlPercent(pos, snapshot.yesMid);

      const heldHours = pos.timestamp ? ((Date.now() - new Date(pos.timestamp).getTime()) / (1000 * 60 * 60)) : null;
      let decision = null;
      if (agentsPipeline?.positionManagerAgent?.decideExit) {
        decision = agentsPipeline.positionManagerAgent.decideExit(pos, {
          currentEdge,
          pnlPercent,
          hoursToEnd,
          heldHours
        }, POSITION_MANAGER_RULES);
      } else {
        let reason = null;
        if (currentEdge !== undefined && Number(currentEdge) < Number(POSITION_MANAGER_RULES.edgeCollapsePct || 5)) reason = `Exited due to edge collapse: ${Number(currentEdge).toFixed(1)}% < ${Number(POSITION_MANAGER_RULES.edgeCollapsePct || 5)}%`;
        else if (pnlPercent !== null && pnlPercent >= Number(POSITION_MANAGER_RULES.takeProfitPct || 50)) reason = `Exited due to TP: ${pnlPercent.toFixed(1)}% >= ${Number(POSITION_MANAGER_RULES.takeProfitPct || 50)}%`;
        else if (pnlPercent !== null && pnlPercent <= Number(POSITION_MANAGER_RULES.stopLossPct || -10)) reason = `Exited due to SL: ${pnlPercent.toFixed(1)}% <= ${Number(POSITION_MANAGER_RULES.stopLossPct || -10)}%`;
        else if (hoursToEnd !== null && hoursToEnd <= Number(POSITION_MANAGER_RULES.timeToResolutionHours || 12)) reason = `Exited due to time-to-res: ${hoursToEnd.toFixed(1)}h <= ${Number(POSITION_MANAGER_RULES.timeToResolutionHours || 12)}h`;
        decision = { exit: !!reason, reason: reason || 'No exit', rule: reason ? 'legacy' : 'hold' };
      }

      if (!decision?.exit) continue;
      const reason = decision.reason || 'Exit condition met';

      addRationale(reason + ` | ${pos.marketTitle || pos.marketId}`);
  broadcastAgentThought('04', 'Position Manager', `EXIT: ${pos.marketTitle || pos.marketId} — ${reason}`);
      appendEvent('EXIT_SIGNAL', { marketId: pos.marketId, reason, rule: decision?.rule || null, pnlPercent, currentEdge, hoursToEnd, heldHours });

      updatePositionLifecycle(pos, {
        status: 'exit_requested',
        verificationStatus: 'pending',
        exitReason: reason,
        plannedExitAt: new Date().toISOString()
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
          recordTradeHistory({ marketId: pos.marketId, marketTitle: pos.marketTitle, action: 'EXIT', sizeUSD: pos.sizeUSD, edgePercent: currentEdge ?? null, confidencePercent: null, status: 'closed_verified', source: 'auto-exit', reason, exitRule: decision?.rule || null, pnlPercent, verification: verify.reason });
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
  if (pathname === '/sw.js') return writeStatic(req, res, path.join(FRONTEND_DIR, 'sw.js'), 'application/javascript');
  if (pathname === '/api/scan-results') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(lastScan));
  if (pathname === '/api/edge-opportunities') {
    const opportunities = (lastScan?.edges || []).map((e, i) => ({
      id: (e.id || e.slug || 'unknown_' + e.city || 'unknown'),
      title: e.market || e.title || 'Unknown Market',
      recommendedSide: e.direction?.replace('BUY ', '') || 'NO',
      edgePct: Number(e.edge) || 0,
      confidencePct: Math.min(100, Math.round(Number(e.confidence || e.overallConfidence || 0))),
      currentOdds: Number(e.marketProb || 0),
      spread: Number(e.spreadPercent || 0),
      liquidity: Number(e.liquidity || e.volume || 0),
      city: e.city || '',
      dateBucket: e.dateBucket || '',
      hoursToEnd: e.hoursToEnd || 0,
      isBestPick: i === 0,
      isFire: Number(e.edge || 0) > 35,
      isWatch: Number(e.edge || 0) > 20 && Number(e.edge || 0) <= 35
    }));
    return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(opportunities));
  }
  if (pathname === '/api/history') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(edgeHistory.slice(-400)));
  if (pathname === '/api/ticker') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(cityTicker));
  if (pathname === '/api/calibration') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(getCalibrationDiagnostics()));
    return;
  }
  if (pathname === '/api/positions') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(loadPositions()));
  if (pathname === '/api/ml-model') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(mlModel));
  if (pathname === '/api/training-data') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(trainingData));
  if (pathname === '/api/risk-guardian') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ state: riskGuardianState || null, config: RISK_GUARDIAN_CONFIG }));
  if (pathname === '/api/bankr-positions') {
    const ids = bankrOpenCache?.ids || [];
    const richPositions = bankrOpenCache?.richPositions || [];
    let positions = [];
    if (richPositions.length > 0) {
      positions = richPositions.map(p => ({
        marketId: String(p.marketId || p.market_id || p.id || ''),
        marketTitle: p.marketTitle || p.title || p.question || `Position ${p.marketId || ''}`,
        side: p.side || p.outcome || p.action || 'UNKNOWN',
        shares: p.shares || p.qty || null,
        sizeUSD: p.sizeUSD || p.size_usd || p.size || null,
        currentPrice: p.currentPrice || p.current_price || null,
        pnlPercent: p.pnlPercent || p.pnl_percent || null,
        pnlUsd: p.pnlUsd || p.pnl_usd || null,
        status: p.status || 'open',
        source: p.source || 'bankr'
      }));
    } else if (ids.length > 0) {
      positions = ids.map(id => ({ marketId: String(id), marketTitle: `Open Position ${id}`, status: 'open', source: 'bankr-cache' }));
    }
    return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ positions, fetchedAt: bankrOpenCache?.fetchedAt || null, reliable: !!bankrOpenCache?.reliable, source: richPositions.length > 0 ? 'bankr-table' : (ids.length > 0 ? 'bankr' : null) }));
  }
  if (pathname === '/api/health') {
    return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, wsClients: wss.clients?.size || 0, scanInFlight, bankrSyncInFlight: !!bankrSyncInFlight, lastScanAt: lastScan?.timestamp || null, bankrFetchedAt: bankrOpenCache?.fetchedAt || null, stateDir: STATE_DIR, logsDir: LOGS_DIR }));
  }
  if (pathname === '/api/agent-health') {
    return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      ok: true,
      available: !!(agentsPipeline?.forecastAgent?.run && agentsPipeline?.mispricingAgent?.run),
      autoUsesAgentSignals: AUTO_USE_AGENT_SIGNALS,
      lastScanSource: lastScan?.diagnostics?.source || 'quick-edge'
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

// Agent thought broadcast helper
function broadcastAgentThought(agentNum, agentName, message) {
  const ts = new Date().toISOString().slice(11,19);
  const formatted = `[${ts}] Agent ${agentNum} (${agentName}): ${message}`;
  broadcast('agent-thought', { agent: agentNum, name: agentName, message: formatted, ts: ts });
}


function wsHeartbeat() { this.isAlive = true; }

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

async function runQuickEdge(opts = {}) {
  if (scanInFlight) return { success: false, error: 'Scan already running' };
  scanInFlight = true;
  addRationale('Scan started (dynamic >12h temperature markets).');

  return await new Promise((resolve) => {
    const args = [QUICK_EDGE, '--json', '--ml', '--mode=research'];
    if (!opts.light) args.push('--all');

    // Memory safety: keep child scan below instance OOM threshold.
    const requestedMb = Number(process.env.QUICK_EDGE_MAX_OLD_SPACE_MB || (opts.light ? 160 : 192));
    const maxOldMb = Number.isFinite(requestedMb) && requestedMb > 96 ? Math.floor(requestedMb) : 192;
    const existingNodeOptions = String(process.env.NODE_OPTIONS || '').trim();
    const childNodeOptions = existingNodeOptions.includes('--max-old-space-size')
      ? existingNodeOptions
      : `--max-old-space-size=${maxOldMb}${existingNodeOptions ? ' ' + existingNodeOptions : ''}`;

    const child = spawn('node', args, { cwd: ROOT, env: { ...process.env, NODE_OPTIONS: childNodeOptions } });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { addRationale('Scan timeout (600s) — killing child process.'); child.kill('SIGTERM'); setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 5000); }, 600000);

    child.stdout.on('data', d => stdout += d.toString());
    child.stderr.on('data', d => stderr += d.toString());

    child.on('close', (code, signal) => {
      clearTimeout(timer);
      scanInFlight = false;
      if (code !== 0 || signal) {
        const reason = signal ? `killed by ${signal} (likely OOM or timeout)` : (stderr.slice(0, 200) || `exit ${code}`);
        addRationale(`Scan failed: ${reason}`);
        return resolve({ success: false, error: reason, output: stdout });
      }
      try {
        const data = JSON.parse(stdout);
        const allEdges = data.allEdges || data.highConfidenceSet || data.edges || [];
        detectNewEmergingMarkets(allEdges);
        updateSourceReliabilityFromEdges(allEdges);

        lastScan = {
          timestamp: new Date().toISOString(),
          edges: data.edges || [],
          allEdges,
          summary: {
            totalMarkets: data.totalMarkets || 0,
            qualifyingEdges: data.qualifyingEdges || 0,
            dateBuckets: data.dateBuckets || {}
          },
          diagnostics: data.diagnostics || null,
          message: data.message || null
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
        if (data?.message) {
          addRationale(`Scan note: ${data.message}`);
        }
        addRationale(`Scan complete: ${allEdges.length} candidates, ${(data.edges || []).length} autotrade-qualified.`);
        broadcastAgentThought('02', 'Mispricing', `${(data.edges || []).length} edges detected, ${allEdges.length} total candidates`);
        return resolve({ success: true, data: lastScan });
      } catch (e) {
        addRationale(`Scan parse error: ${e.message}`);
        resolve({ success: false, error: e.message, output: stdout });
      }
    });
  });
}


function normalizeAgentSignalAsEdge(sig = {}) {
  const confidence = Number(sig.confidence || 0);
  const spreadPct = Number(sig.spreadPercent || 0);
  const slippagePct = Number(sig.slippageEstimatePercent || 0);
  const liquidity = Number(sig.liquidity || 0);
  return {
    id: String(sig.marketId || ''),
    market: sig.market || sig.marketTitle || `Market ${sig.marketId || ''}`,
    city: sig.city || null,
    date: sig.date || null,
    edge: Number(sig.edge || 0),
    confidence,
    overallConfidence: confidence,
    direction: sig.direction || 'BUY YES',
    marketProb: Number(sig.marketProb || 0),
    spreadPercent: spreadPct,
    slippageEstimatePercent: slippagePct,
    liquidity,
    volume: liquidity,
    sources: sig.sources || null,
    hoursToEnd: Number(sig.hoursToEnd || 0)
  };
}

async function runAgentSignalPipeline(adaptive = AUTO_RULES) {
  if (!agentsPipeline?.forecastAgent?.run || !agentsPipeline?.mispricingAgent?.run) {
    return { success: false, error: 'Agent pipeline modules unavailable' };
  }

  try {
    const forecast = await agentsPipeline.forecastAgent.run({ mode: 'research' }, { root: ROOT });
    if (!forecast?.ok) {
      return { success: false, error: forecast?.error || 'Forecast agent failed', forecast };
    }

    const mispricing = await agentsPipeline.mispricingAgent.run(forecast, {
      minEdge: Number(adaptive.minEdge || AUTO_RULES.minEdge),
      minConfidence: Number(adaptive.minConfidence || AUTO_RULES.minConfidence),
      maxSpreadPct: Number(AUTO_RULES.maxSpreadPct),
      maxSlippagePct: Number(AUTO_RULES.maxSlippagePct),
      minLiquidity: Number(AUTO_RULES.minLiquidity)
    });

    if (!mispricing?.ok) {
      return { success: false, error: mispricing?.error || 'Mispricing agent failed', forecast, mispricing };
    }

    const edges = (mispricing.signals || []).map(normalizeAgentSignalAsEdge);
    return {
      success: true,
      edges,
      summary: {
        marketsFetched: Number(forecast.marketsFetched || 0),
        weatherCandidates: Number(forecast.weatherCandidates || 0),
        temperatureCandidates: Number(forecast.temperatureCandidates || 0),
        candidatesTotal: Number(mispricing.candidatesTotal || 0),
        candidatesTradeable: Number(mispricing.candidatesTradeable || 0)
      }
    };
  } catch (e) {
    return { success: false, error: `Agent pipeline error: ${e.message}` };
  }
}

function goodPrice(edge) {
  return Number(edge.spreadPercent || 100) <= AUTO_RULES.maxSpreadPct &&
    Number(edge.slippageEstimatePercent || 100) <= AUTO_RULES.maxSlippagePct &&
    Math.max(Number(edge.volume || 0), Number(edge.liquidity || 0)) >= AUTO_RULES.minLiquidity;
}

function evaluateRiskGuardianGate(balanceUsd) {
  const fallback = {
    ok: true,
    allowTrading: true,
    hardStopTriggered: false,
    pauseUntil: null,
    pauseReason: null,
    metrics: {
      balanceUsd: Number.isFinite(Number(balanceUsd)) ? Number(Number(balanceUsd).toFixed(2)) : null,
      drawdownFromStartPct: null,
      drawdownFromHighPct: null
    },
    positionSizing: {
      recommendedUsd: Number(AUTO_RISK_ENGINE.baseTradeUsd || 2),
      maxTradePct: Number(RISK_GUARDIAN_CONFIG.maxTradePctBankroll || 2) / 100,
      minTradeUsd: Number(RISK_GUARDIAN_CONFIG.minTradeUsd || 2),
      maxTradeUsd: Number(RISK_GUARDIAN_CONFIG.maxTradeUsd || 0) || null
    },
    state: riskGuardianState || null
  };

  if (!agentsPipeline?.riskGuardianAgent?.evaluate) return fallback;

  try {
    const result = agentsPipeline.riskGuardianAgent.evaluate(
      { balanceUsd, now: new Date().toISOString(), autoTradingEnabled },
      RISK_GUARDIAN_CONFIG,
      riskGuardianState
    );

    if (result?.state) {
      riskGuardianState = result.state;
      saveRiskGuardianState();
    }

    if (result?.hardStopTriggered) {
      const dd = result?.metrics?.drawdownFromStartPct;
      const reason = result.pauseReason || `Daily drawdown hard stop (${dd}%)`;
      addRationale(`🛑 Risk Guardian hard stop triggered: ${reason}. Trading paused until ${result.pauseUntil}.`);
  broadcastAgentThought('05', 'Risk Guardian', `HARD STOP TRIGGERED: ${reason} — auto-trading paused`);
      appendEvent('RISK_HARD_STOP', {
        reason,
        pauseUntil: result.pauseUntil,
        drawdownFromStartPct: result?.metrics?.drawdownFromStartPct,
        drawdownFromHighPct: result?.metrics?.drawdownFromHighPct,
        balanceUsd: result?.metrics?.balanceUsd
      });
    }

    broadcast('risk_guardian', {
      allowTrading: !!result?.allowTrading,
      pauseUntil: result?.pauseUntil || null,
      pauseReason: result?.pauseReason || null,
      metrics: result?.metrics || null,
      positionSizing: result?.positionSizing || null
    });

    return result || fallback;
  } catch (e) {
    addRationale(`Risk Guardian evaluation failed: ${e.message}`);
    return fallback;
  }
}

function pickAmount(walletBalance, sizingHint = {}) {
  const balance = Number(walletBalance);
  const baseTarget = Number(AUTO_RISK_ENGINE.baseTradeUsd || 2);

  const minTradeUsd = Number(sizingHint.minTradeUsd || RISK_GUARDIAN_CONFIG.minTradeUsd || 2);
  const maxTradePct = Number(sizingHint.maxTradePct || (Number(RISK_GUARDIAN_CONFIG.maxTradePctBankroll || 2) / 100));
  const capByPctUsd = Number.isFinite(balance) && balance > 0 ? balance * maxTradePct : Infinity;

  const configuredMaxUsd = Number(RISK_GUARDIAN_CONFIG.maxTradeUsd || 0);
  const hintMaxUsd = Number(sizingHint.maxTradeUsd || 0);
  const hardCapUsd = hintMaxUsd > 0
    ? hintMaxUsd
    : (configuredMaxUsd > 0 ? configuredMaxUsd : Infinity);

  const recommendedUsd = Number(sizingHint.recommendedUsd || baseTarget);
  let amount = Math.max(baseTarget, recommendedUsd);
  amount = Math.min(amount, capByPctUsd, hardCapUsd);

  if (Number.isFinite(balance) && balance > 0) {
    amount = Math.min(amount, balance);
  }

  amount = Math.max(minTradeUsd, amount);

  if (Number.isFinite(balance) && balance > 0) {
    amount = Math.min(amount, balance);
  }

  if (!Number.isFinite(amount) || amount <= 0) return 0;
  return Number(amount.toFixed(2));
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

async function executeViaBankr(edge, amount, progressCb = () => {}) {
  try {
    const rawKey = process.env.BANKRBOT_API_KEY || process.env.BANKR_API_KEY || '';
    const apiKey = rawKey.trim();
    if (!apiKey || apiKey === 'your-bankr-api-key-here' || !apiKey.startsWith('bk_')) {
      return { success: false, error: 'Invalid/missing Bankr API key in environment' };
    }

    const baseUrlRaw = process.env.BANKRBOT_API_URL || 'https://api.bankr.bot';
    const baseUrl = baseUrlRaw.replace(/\/+$/, '').replace(/\/v1$/, '');

    const side = edge.direction.includes('YES') ? 'YES' : 'NO';
    const id = String(edge.id || '').trim();
    const hasNumericId = /^\d{4,12}$/.test(id);
    const prompt = hasNumericId
      ? `Place a ${side} bet of $${amount} on Polymarket market "${edge.market}" (Market ID: ${id}).`
      : `Place a ${side} bet of $${amount} on the currently open Polymarket WEATHER market "${edge.market}".`;

    progressCb({ phase: 'submit', message: 'Submitting job to Bankr...' });
    const submit = await axios.post(`${baseUrl}/agent/prompt`, { prompt }, {
      headers: { 'X-API-Key': apiKey, 'Content-Type': 'application/json' }, timeout: 30000
    });

    if (!submit.data?.success || !submit.data?.jobId) {
      return { success: false, error: 'Bankr submit failed', raw: submit.data };
    }

    const jobId = submit.data.jobId;
    const autoState = loadAutoState();
    autoState.pendingJobs = autoState.pendingJobs || {};
    autoState.pendingJobs[jobId] = {
      marketId: edge.id,
      market: edge.market,
      direction: edge.direction,
      amount,
      createdAt: new Date().toISOString()
    };
    saveAutoState(autoState);

    addRationale(`Bankr job submitted for ${edge.market} (job ${jobId}).`);
  broadcastAgentThought('03', 'Execution', `BUY ${edge.side || 'YES'} $${edge.sizeUsd || 2} on ${edge.market} — order submitted`);
    appendEvent('TRADE_SUBMITTED', { jobId, marketId: edge.id, market: edge.market, direction: edge.direction, amount });
    progressCb({ phase: 'submitted', jobId, message: `Bankr job submitted: ${jobId}` });

    const maxPolls = 30;
    const pollInterval = 10000; // 10s per poll, ~5min total
    for (let i = 0; i < maxPolls; i++) {
      await new Promise(r => setTimeout(r, pollInterval));
      progressCb({ phase: 'polling', jobId, attempt: i + 1, message: `Polling Bankr job (${i + 1}/${maxPolls})...` });

      const poll = await axios.get(`${baseUrl}/agent/job/${jobId}`, {
        headers: { 'X-API-Key': apiKey }, timeout: 15000
      });

      const status = poll.data?.status;
      progressCb({ phase: 'status', jobId, status, response: poll.data?.response || null });

      if (status === 'completed') {
        const st = loadAutoState();
        if (st.pendingJobs) { delete st.pendingJobs[jobId]; saveAutoState(st); }
        const verdict = parseBankrExecutionResult(poll.data?.response || '');
        if (!verdict.ok) {
          appendEvent('TRADE_FAILED', { jobId, status: 'completed_with_failure_message', error: verdict.reason });
          return { success: false, jobId, error: verdict.reason, response: poll.data?.response || '' };
        }
        appendEvent('TRADE_FILLED', { jobId, status, unverified: !!verdict.unverified });
        return { success: true, jobId, response: poll.data.response, unverified: !!verdict.unverified };
      }
      if (status === 'failed' || status === 'cancelled') {
        const st = loadAutoState();
        if (st.pendingJobs) { delete st.pendingJobs[jobId]; saveAutoState(st); }
        appendEvent('TRADE_FAILED', { jobId, status, error: poll.data.error || status });
        return { success: false, jobId, error: poll.data.error || status, raw: poll.data };
      }
    }

    const st = loadAutoState();
    if (st.pendingJobs) { delete st.pendingJobs[jobId]; saveAutoState(st); }
    return { success: false, error: 'Bankr job poll timeout (~5min at 10s polling interval)', jobId };
  } catch (err) {
    const status = err?.response?.status;
    const detail = err?.response?.data || err.message;
    return { success: false, error: `Bankr request error${status ? ` (${status})` : ''}: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` };
  }
}

async function runBankrPrompt(prompt, progressCb = () => {}, opts = {}) {
  const rawKey = process.env.BANKRBOT_API_KEY || process.env.BANKR_API_KEY || '';
  const apiKey = rawKey.trim();
  if (!apiKey || !apiKey.startsWith('bk_')) return { success: false, error: 'Invalid/missing Bankr API key in environment' };

  const baseUrlRaw = process.env.BANKRBOT_API_URL || 'https://api.bankr.bot';
  const baseUrl = baseUrlRaw.replace(/\/+$/, '').replace(/\/v1$/, '');

  const maxPolls = Number(opts.maxPolls || 4);
  const pollMs = Number(opts.pollMs || 15000);
  const attempts = Number(opts.attempts || 1);
  const backoffBaseMs = Number(opts.backoffBaseMs || 15000);

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      progressCb({ phase: 'submit', attempt, message: `Submitting Bankr verification query (attempt ${attempt}/${attempts})...` });
      const submit = await axios.post(`${baseUrl}/agent/prompt`, { prompt }, {
        headers: { 'X-API-Key': apiKey, 'Content-Type': 'application/json' }, timeout: 30000
      });
      if (!submit.data?.success || !submit.data?.jobId) {
        if (attempt === attempts) return { success: false, error: 'Bankr verification submit failed' };
      } else {
        const jobId = submit.data.jobId;
        for (let i = 0; i < maxPolls; i++) {
          await new Promise(r => setTimeout(r, pollMs));
          const poll = await axios.get(`${baseUrl}/agent/job/${jobId}`, {
            headers: { 'X-API-Key': apiKey }, timeout: 20000
          });
          const status = poll.data?.status;
          progressCb({ phase: 'status', status, jobId, attempt, message: `Verification poll ${i + 1}/${maxPolls}: ${status}` });
          if (status === 'completed') return { success: true, response: String(poll.data?.response || '') };
          if (status === 'failed' || status === 'cancelled') return { success: false, error: poll.data?.error || status };
        }
        if (attempt === attempts) return { success: false, error: `Verification poll timeout after ${attempts} attempts` };
      }
    } catch (e) {
      if (attempt === attempts) return { success: false, error: e.message };
    }

    const waitMs = backoffBaseMs * Math.pow(2, attempt - 1);
    progressCb({ phase: 'retry_backoff', attempt, message: `Verification retry backoff ${Math.round(waitMs / 1000)}s` });
    await new Promise(r => setTimeout(r, waitMs));
  }

  return { success: false, error: 'Verification failed after retries' };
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


function extractBankrOpenPayload(text = '') {
  const t = String(text || '');
  const ids = new Set();
  let reliable = false;
  let positions = [];

  const jsonMatch = t.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]);

      const arr = parsed?.open_market_ids;
      if (Array.isArray(arr)) {
        arr.map(x => String(x)).forEach(x => {
          if (/^\d{4,12}$/.test(x)) ids.add(x);
        });
        reliable = true;
      }

      const rich = parsed?.open_weather_positions || parsed?.open_positions || parsed?.positions;
      if (Array.isArray(rich)) {
        positions = rich
          .map(p => normalizeBankrPosition(p, 'bankr'))
          .filter(p => isWeatherMarketTitle(p.marketTitle) || isGenericPositionTitle(p.marketTitle))
          .map(p => {
            if (!/^\d{4,12}$/.test(String(p.marketId || ''))) p.marketId = syntheticMarketId(p.marketTitle, p.side || p.action);
            return p;
          });
        for (const p of positions) {
          if (/^\d{4,12}$/.test(String(p.marketId))) ids.add(String(p.marketId));
        }
        reliable = true;
      }
    } catch {}
  }

  // Markdown table fallback from conversational Bankr responses
  try {
    const lines = t.split(/\r?\n/).map(l => l.trim());
    const tableRows = lines.filter(l => l.startsWith('|') && l.endsWith('|'));
    if (tableRows.length >= 3) {
      const parsedRows = [];
      for (const line of tableRows) {
        if (/^\|\s*:?-{2,}/.test(line)) continue;
        const cols = line.split('|').map(c => c.trim());
        // leading/trailing empties
        const cells = cols.slice(1, -1);
        if (cells.length < 6) continue;
        const first = String(cells[0] || '').toLowerCase();
        if (first === 'polymarket' || first.includes('weather positions summary')) continue;

        const title = String(cells[0] || '').trim();
        const outcome = String(cells[1] || '').trim().toUpperCase();
        const shares = parseNumeric(cells[2]);
        const avgBuyPrice = parseNumeric(cells[3]);
        const currentPrice = parseNumeric(cells[4]);
        const positionValue = parseNumeric(cells[5]);
        const pnlUsd = parseNumeric(cells[6]);
        const pnlPercent = parseNumeric(cells[7]);
        const redeemableCol = String(cells[8] || '').trim();
        const endDate = String(cells[9] || '').trim();
        const redeemable = /✅|yes|true/i.test(redeemableCol);

        if (!isWeatherMarketTitle(title)) continue;
        if (redeemable) continue; // only open/manageable positions

        const idFromTitle = title.match(/(\d{4,12})/);
        const marketId = idFromTitle ? idFromTitle[1] : syntheticMarketId(title, outcome);
        const pos = {
          marketId,
          marketTitle: title,
          side: outcome || 'UNKNOWN',
          action: outcome === 'NO' ? 'BUY NO' : (outcome === 'YES' ? 'BUY YES' : 'UNKNOWN'),
          shares,
          entryPrice: avgBuyPrice,
          currentPrice,
          sizeUSD: positionValue,
          pnlUsd,
          pnlPercent,
          endDate: endDate || null,
          redeemable,
          status: 'open',
          source: 'bankr-table'
        };
        parsedRows.push(pos);
        if (/^\d{4,12}$/.test(String(marketId))) ids.add(String(marketId));
      }

      if (parsedRows.length) {
        positions = parsedRows;
        reliable = true;
      }
    }
  } catch {}

  const block = t.match(/OPEN_MARKET_IDS\s*:\s*([^\n\r]+)/i);
  if (block?.[1]) {
    const v = block[1].trim();
    reliable = true;
    if (!/^none$/i.test(v)) {
      (v.match(/\d{4,12}/g) || []).forEach(x => ids.add(String(x)));
    }
  }

  (t.match(/OPEN\s*:\s*(\d{4,12})/gi) || []).forEach(m => {
    const n = m.match(/(\d{4,12})/);
    if (n) {
      ids.add(String(n[1]));
      reliable = true;
    }
  });

  (t.match(/market\s*id\s*[:#-]?\s*(\d{4,12})/gi) || []).forEach(m => {
    const n = m.match(/(\d{4,12})/);
    if (n) {
      ids.add(String(n[1]));
      reliable = true;
    }
  });

  if (/OPEN_MARKET_IDS\s*:\s*NONE/i.test(t) || /"open_market_ids"\s*:\s*\[\s*\]/i.test(t)) {
    reliable = true;
  }

  if (!reliable && (ids.size > 0 || positions.length > 0)) reliable = true;

  return { ids: Array.from(ids), positions, reliable };
}

// ── Fast-path: try Bankr direct portfolio/positions API ──
async function getBankrDirectPositions(progressCb = () => {}) {
  const rawKey = process.env.BANKRBOT_API_KEY || process.env.BANKR_API_KEY || '';
  const apiKey = rawKey.trim();
  if (!apiKey || !apiKey.startsWith('bk_')) return null;
  const baseUrl = (process.env.BANKRBOT_API_URL || 'https://api.bankr.bot').replace(/\/+$/, '').replace(/\/v1$/, '');

  const endpoints = [
    `${baseUrl}/agent/positions`,
    `${baseUrl}/agent/portfolio`,
    `${baseUrl}/agent/open-positions`
  ];

  for (const ep of endpoints) {
    try {
      progressCb({ phase: 'direct-api', message: `Trying direct API: ${ep.split('/').pop()}...` });
      const res = await axios.get(ep, { headers: { 'x-api-key': apiKey, 'X-API-Key': apiKey }, timeout: 15000 });
      const data = res.data;
      if (!data) continue;

      // Handle various response shapes
      let positions = null;
      if (Array.isArray(data)) positions = data;
      else if (Array.isArray(data.positions)) positions = data.positions;
      else if (Array.isArray(data.open_positions)) positions = data.open_positions;
      else if (Array.isArray(data.data)) positions = data.data;
      else if (data.open_market_ids && Array.isArray(data.open_market_ids)) {
        return { ids: data.open_market_ids.map(String), reliable: true, positions: null, source: 'direct-api' };
      }

      if (positions !== null) {
        const richPositions = positions
          .map(p => normalizeBankrPosition(p, 'bankr-direct'))
          .filter(p => /^\d{4,}$/.test(String(p.marketId || '')))
          .filter(p => isWeatherMarketTitle(p.marketTitle) || isGenericPositionTitle(p.marketTitle));

        const ids = richPositions.map(p => String(p.marketId));
        addRationale(`Direct Bankr API returned ${ids.length} weather position(s) via ${ep.split('/').pop()}.`);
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
  const maxAgeMs = Number(opts.maxAgeMs || 120000);
  const now = Date.now();
  const cacheAge = bankrOpenCache?.fetchedAt ? (now - new Date(bankrOpenCache.fetchedAt).getTime()) : Infinity;

  if (!force && cacheAge < maxAgeMs && Array.isArray(bankrOpenCache?.ids)) {
    progressCb({ phase: 'cache-hit', message: `Using cached positions (${Math.round(cacheAge / 1000)}s old)` });
    return { success: true, ids: bankrOpenCache.ids, reliable: !!bankrOpenCache.reliable, source: 'cache', ageMs: cacheAge, richPositions: bankrOpenCache.richPositions || null };
  }

  // Avoid duplicate in-flight requests.
  // Re-use any in-flight sync (background OR user-initiated) to prevent creating multiple Bankr jobs.
  if (bankrSyncInFlight && !opts._userInitiated) return bankrSyncInFlight;

  const syncPromise = (async () => {
    // ── FAST PATH: Direct API ──
    try {
      progressCb({ phase: 'direct-api', message: 'Querying Bankr direct API...' });
      const direct = await getBankrDirectPositions(progressCb);
      if (direct && direct.reliable) {
        bankrOpenCache = {
          ids: direct.ids,
          fetchedAt: new Date().toISOString(),
          reliable: true,
          raw: `direct-api: ${direct.ids.length} positions`,
          richPositions: direct.positions || null
        };
        saveBankrOpenCache();
        addRationale(`Bankr positions loaded via direct API: ${direct.ids.length} open.`);
        return { success: true, ids: direct.ids, reliable: true, source: direct.source || 'direct-api', richPositions: direct.positions || null };
      }
    } catch (e) {
      addRationale(`Bankr direct API error: ${e.message}`);
    }

    // ── SLOW PATH: Prompt-based ──
    progressCb({ phase: 'prompt-fallback', message: 'Direct API unavailable, using Bankr prompt...' });
    const prompt = [
      'List ONLY my currently OPEN WEATHER positions on Polymarket.',
      'Exclude sports, politics, crypto, and any non-weather markets.',
      'Return EXACTLY this JSON on one line with no extra text:',
      '{"open_market_ids":["<id>"],"open_weather_positions":[{"market_id":"<id>","title":"<title>","side":"YES|NO","shares":0,"avg_buy_price":0,"current_price":0,"position_value":0,"pnl_usd":0,"pnl_percent":0,"redeemable":false,"end_date":"YYYY-MM-DD"}]}',
      'If none are open return: {"open_market_ids":[],"open_weather_positions":[]}'
    ].join(' ');

    const result = await runBankrPrompt(prompt, (u) => {
      // Log job ID when available
      if (u.jobId) addRationale(`Bankr positions job: ${u.jobId} (${u.status || u.phase || 'querying'})`);
      progressCb(u);
    }, {
      maxPolls: Number(opts.maxPolls || 10),
      pollMs: Number(opts.pollMs || 12000),
      attempts: Number(opts.attempts || 2),
      backoffBaseMs: Number(opts.backoffBaseMs || 8000)
    });

    if (!result.success) {
      if (Array.isArray(bankrOpenCache?.ids) && bankrOpenCache.ids.length) {
        addRationale(`Bankr prompt failed, using stale cache (${bankrOpenCache.ids.length} positions).`);
        return { success: true, ids: bankrOpenCache.ids, reliable: false, source: 'stale-cache', warning: result.error, richPositions: bankrOpenCache.richPositions || null };
      }
      return { success: false, error: result.error };
    }

    const parsed = extractBankrOpenPayload(result.response || '');
    const hasNumeric = (parsed.ids || []).length > 0;
    const hasRich = (parsed.positions || []).length > 0;
    const allowTitleOnly = !!opts._userInitiated && hasRich;
    const usable = parsed.reliable || hasNumeric || allowTitleOnly;
    if (!usable) {
      if (Array.isArray(bankrOpenCache?.ids)) {
        return { success: true, ids: bankrOpenCache.ids, reliable: false, source: 'stale-cache', warning: 'Unreliable Bankr response format', richPositions: bankrOpenCache.richPositions || null };
      }
      return { success: false, error: 'Bankr response format unreliable' };
    }

    bankrOpenCache = {
      ids: (hasNumeric ? parsed.ids : (Array.isArray(bankrOpenCache?.ids) ? bankrOpenCache.ids : [])),
      fetchedAt: new Date().toISOString(),
      reliable: !!parsed.reliable && hasNumeric,
      raw: String(result.response || '').slice(0, 500),
      richPositions: parsed.positions || []
    };
    saveBankrOpenCache();
    const rawSnippet = String(result.response || '').slice(0, 300).replace(/[\n\r]+/g, ' ');
    addRationale(`Bankr positions loaded via prompt: ids=${parsed.ids.length}, rows=${(parsed.positions || []).length}. Raw: ${rawSnippet}`);

    return { success: true, ids: (hasNumeric ? parsed.ids : (Array.isArray(bankrOpenCache?.ids) ? bankrOpenCache.ids : [])), reliable: !!parsed.reliable && hasNumeric, source: (hasNumeric ? 'bankr' : 'bankr-table'), richPositions: parsed.positions || [] };
  })();

  // Always set the singleton to prevent duplicate jobs
  bankrSyncInFlight = syncPromise;

  try {
    return await syncPromise;
  } finally {
    if (bankrSyncInFlight === syncPromise) bankrSyncInFlight = null;
  }
}

async function reconcileExposureWithBankr(opts = {}) {
  const forceSync = (typeof opts.forceSync === 'boolean')
    ? opts.forceSync
    : String(process.env.RECON_FORCE_EVERY_SCAN || 'false').toLowerCase() === 'true';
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

  const synced = await syncBankrOpenPositions(() => {}, {
    force: forceSync,
    maxAgeMs: forceSync ? 0 : Number(process.env.RECONCILE_SYNC_MAX_AGE_MS || 180000),
    maxPolls: 13,
    pollMs: 20000,
    attempts: 1,
    backoffBaseMs: 20000
  });
  if (!synced.success) {
    appendEvent('RECON_FAILED', { error: synced.error });
    return;
  }

  const bankrOpen = synced.ids || [];
  const localSet = new Set(localOpen);
  const bankrSet = new Set(bankrOpen);

  const localMissingOnBankr = localOpen.filter(id => !bankrSet.has(id));
  const bankrMissingLocal = bankrOpen.filter(id => !localSet.has(id));

  // Reconcile stale local records when Bankr is authoritative and says position is no longer open.
  if (localMissingOnBankr.length) {
    const updated = loadPositions();
    const activeStates = new Set(['open', 'exit_requested', 'exit_submitted', 'close_pending_verification', 'close_unverified']);
    let changed = 0;
    for (const id of localMissingOnBankr) {
      const candidates = (updated.positions || [])
        .filter(p => String(p.marketId) === String(id) && activeStates.has(String(p.status || '').toLowerCase()))
        .sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0));
      const pos = candidates[0];
      if (!pos) continue;
      const ageMs = Date.now() - new Date(pos.timestamp || Date.now()).getTime();
      const safeToClose = ['exit_requested', 'exit_submitted', 'close_pending_verification', 'close_unverified'].includes(String(pos.status || '').toLowerCase()) || ageMs > (4 * 60 * 60 * 1000);
      if (!safeToClose) continue;
      pos.status = 'closed_reconciled';
      pos.closedAt = new Date().toISOString();
      pos.verificationStatus = 'reconciled';
      pos.verificationNote = 'Closed by reconciliation: not present in Bankr open-position list';
      changed++;
    }
    if (changed > 0) {
      savePositions(updated);
      broadcast('positions', updated);
      addRationale(`Reconciliation auto-closed ${changed} stale local position(s).`);
    }
  }

  // Mismatch locks should decay; don't permanently block trading.
  const previous = reconciliationState?.mismatches || {};
  const nowIso = new Date().toISOString();
  const ttlMs = 6 * 60 * 60 * 1000;
  const mismatches = {};

  for (const id of localMissingOnBankr) {
    mismatches[id] = { type: 'local_open_not_on_bankr', ts: nowIso };
  }
  for (const id of bankrMissingLocal) {
    const prevTs = previous[id]?.ts ? new Date(previous[id].ts).getTime() : null;
    const ageMs = prevTs ? (Date.now() - prevTs) : null;
    if (!ageMs || ageMs < ttlMs) {
      mismatches[id] = { type: 'bankr_open_not_local', ts: previous[id]?.ts || nowIso };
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
    addRationale(`⚠️ Reconciliation mismatch detected on ${Object.keys(mismatches).length} market(s). Auto-entry locked for mismatched IDs.`);
  } else {
    appendEvent('RECON_OK', { openLocal: localOpen.length, openBankr: bankrOpen.length, source: synced.source || 'bankr' });
  }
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

  const adaptive = getAdaptiveRules();
  let rawCandidates = [];

  if (AUTO_USE_AGENT_SIGNALS) {
    const agentRun = await runAgentSignalPipeline(adaptive);
    if (agentRun.success) {
      rawCandidates = (agentRun.edges || []).filter(e =>
        Number(e.edge) >= adaptive.minEdge &&
        Number(e.overallConfidence || e.confidence || 0) >= adaptive.minConfidence &&
        goodPrice(e)
      );

      lastScan = {
        timestamp: new Date().toISOString(),
        edges: rawCandidates.slice(0, 50),
        allEdges: rawCandidates,
        summary: {
          totalMarkets: Number(agentRun.summary?.marketsFetched || 0),
          qualifyingEdges: rawCandidates.length,
          dateBuckets: lastScan?.summary?.dateBuckets || {}
        },
        diagnostics: {
          source: 'agent-pipeline',
          ...(agentRun.summary || {})
        },
        message: 'Auto candidates sourced from modular agent pipeline.'
      };
      atomicWriteJson(LAST_SCAN_FILE, lastScan);
      broadcast('scan_results', lastScan);

      addRationale(`Agent pipeline scan: fetched=${agentRun.summary?.marketsFetched || 0}, weather=${agentRun.summary?.weatherCandidates || 0}, candidates=${rawCandidates.length}.`);
    } else {
      addRationale(`Agent pipeline unavailable (${agentRun.error || 'unknown error'}); falling back to quick-edge scanner.`);
    }
  }

  if (!rawCandidates.length) {
    const scan = await runQuickEdge();
    if (!scan.success) return;
    rawCandidates = (lastScan.allEdges || lastScan.edges || []).filter(e =>
      Number(e.edge) >= adaptive.minEdge &&
      Number(e.overallConfidence || e.confidence || 0) >= adaptive.minConfidence &&
      goodPrice(e)
    );
  }

  try { await reconcileExposureWithBankr({ forceSync: true, source: 'auto-scan' }); } catch (e) { addRationale(`Reconciliation error: ${e.message}`); }

  if (!rawCandidates.length) {
    addRationale(`Auto mode: no candidates passed ${adaptive.minEdge}/${adaptive.minConfidence} + good price gates (${adaptive.regime}).`);
    return;
  }

  // Dedupe by market id, keep strongest signal
  const byId = new Map();
  for (const c of rawCandidates) {
    const key = String(c.id || '');
    const prev = byId.get(key);
    if (!prev || Number(c.edge || 0) > Number(prev.edge || 0) || Number(c.overallConfidence || c.confidence || 0) > Number(prev.overallConfidence || prev.confidence || 0)) {
      byId.set(key, c);
    }
  }
  const candidates = Array.from(byId.values());

  const uiOpenPositions = getUiOpenPositions();
  const open = uiOpenPositions.length;
  if (open >= AUTO_RULES.maxConcurrent) {
    addRationale(`Auto mode blocked: max concurrent positions reached (${open}/${AUTO_RULES.maxConcurrent}).`);
    return;
  }

  const autoState = loadAutoState();
  if (!autoState.recentAutoEntries) autoState.recentAutoEntries = {};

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

  const effectiveBalance = (realBalance !== null) ? Number(realBalance) : Number(wallet);
  const riskGate = evaluateRiskGuardianGate(effectiveBalance);
  if (!riskGate.allowTrading) {
    const nowMs = Date.now();
    const lastAlertMs = riskGuardianState?.lastAlertAt ? new Date(riskGuardianState.lastAlertAt).getTime() : 0;
    const shouldAlert = !!riskGate.hardStopTriggered || !lastAlertMs || (nowMs - lastAlertMs) > (30 * 60 * 1000);
    if (shouldAlert) {
      addRationale(`🛑 Risk Guardian pause active: ${riskGate.pauseReason || 'hard stop active'} (until ${riskGate.pauseUntil || 'n/a'}).`);
      appendEvent('RISK_GUARDIAN_BLOCK', {
        pauseUntil: riskGate.pauseUntil || null,
        pauseReason: riskGate.pauseReason || null,
        drawdownFromStartPct: riskGate?.metrics?.drawdownFromStartPct ?? null,
        drawdownFromHighPct: riskGate?.metrics?.drawdownFromHighPct ?? null,
        balanceUsd: riskGate?.metrics?.balanceUsd ?? null
      });
      if (riskGuardianState && typeof riskGuardianState === 'object') {
        riskGuardianState.lastAlertAt = new Date().toISOString();
        saveRiskGuardianState();
      }
    }
    return;
  }

  const targetGap = Number(riskGate?.positionSizing?.targetGapUsd || 0);
  if (targetGap > 0 && Number.isFinite(targetGap)) {
    const lastSizingNoteMs = autoState.lastSizingNoteAt ? new Date(autoState.lastSizingNoteAt).getTime() : 0;
    if (!lastSizingNoteMs || (Date.now() - lastSizingNoteMs) > (6 * 60 * 60 * 1000)) {
      addRationale(`Risk sizing note: projected monthly net below target by ~$${targetGap.toFixed(2)} at current bankroll/risk cap.`);
      autoState.lastSizingNoteAt = new Date().toISOString();
    }
  }

  const capacity = Math.max(0, AUTO_RULES.maxConcurrent - open);
  const toRun = candidates.slice(0, capacity);
  addRationale(`Auto regime: ${adaptive.regime} (gates ${adaptive.minEdge}/${adaptive.minConfidence}), candidates=${candidates.length}, deduped=${toRun.length}.`);

  let stateDirty = false;
  if (Number.isFinite(effectiveBalance) && effectiveBalance > 0) {
    autoState.walletBalanceUsd = Number(effectiveBalance.toFixed(4));
    stateDirty = true;
  }

  for (const edge of toRun) {
    const reentry = evaluateReentry(edge);
    if (!reentry.allow) {
      addRationale(`Auto skip re-entry: ${edge.market} | ${reentry.reason}`);
      continue;
    }

    const dupRisk = evaluateAutoDuplicateRisk(edge, autoState, uiOpenPositions);
    if (!dupRisk.allow) {
      addRationale(`Auto skip duplicate risk: ${edge.market} | ${dupRisk.reason}`);
      continue;
    }

    const amount = pickAmount(effectiveBalance, riskGate.positionSizing || {});
    if (!Number.isFinite(amount) || amount <= 0) {
      addRationale(`Auto skip invalid amount: ${edge.market}`);
      continue;
    }

    addRationale(`Auto trade rationale: ${edge.market} | edge ${edge.edge}% | conf ${edge.overallConfidence || edge.confidence}% | marketProb ${edge.marketProb}% | spread ${edge.spreadPercent}% | slippage ${edge.slippageEstimatePercent}% | liq ${edge.liquidity || edge.volume} | size $${amount}.`);
    try {
      const result = await executeViaBankr(edge, amount, (u) => {
        broadcast('bankr_status', { scope: 'auto', market: edge.market, ...u });
      });
      if (result.success) {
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

        autoState.recentAutoEntries[String(edge.id)] = {
          ts: new Date().toISOString(),
          direction: edge.direction,
          edge: Number(edge.edge || 0),
          confidence: Number(edge.overallConfidence || edge.confidence || 0),
          marketProb: Number(edge.marketProb || 0),
          amount
        };
        stateDirty = true;
      }
      broadcast('notification', { type: result.success ? 'auto_trade_executed' : 'auto_trade_failed', market: edge.market, result });
      addRationale(result.success ? `Auto trade executed: ${edge.market} $${amount}` : `Auto trade failed: ${edge.market} (${result.error})`);
    } catch (e) {
      addRationale(`Auto trade exception: ${edge.market} (${e.message})`);
    }
  }

  if (stateDirty) saveAutoState(autoState);
}


async function reconcilePendingJobsOnStartup() {
  const state = loadAutoState();
  const pending = state.pendingJobs || {};
  const jobIds = Object.keys(pending);
  if (!jobIds.length) return;

  const rawKey = process.env.BANKRBOT_API_KEY || process.env.BANKR_API_KEY || '';
  const apiKey = rawKey.trim();
  const baseUrlRaw = process.env.BANKRBOT_API_URL || 'https://api.bankr.bot';
  const baseUrl = baseUrlRaw.replace(/\/+$/, '').replace(/\/v1$/, '');
  if (!apiKey || !apiKey.startsWith('bk_')) {
    addRationale(`Startup reconcile skipped: invalid Bankr key; ${jobIds.length} pending jobs retained.`);
    return;
  }

  for (const jobId of jobIds) {
    try {
      const poll = await axios.get(`${baseUrl}/agent/job/${jobId}`, {
        headers: { 'X-API-Key': apiKey }, timeout: 15000
      });
      const status = poll.data?.status;
      if (status === 'completed' || status === 'failed' || status === 'cancelled') {
        delete state.pendingJobs[jobId];
        appendEvent('JOB_RECONCILED', { jobId, status });
        addRationale(`Reconciled pending job ${jobId}: ${status}`);
      }
    } catch (e) {
      addRationale(`Pending job reconcile error for ${jobId}: ${e.message}`);
    }
  }

  saveAutoState(state);
}

async function refreshTicker() {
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
  const TIMEOUT_MS = userInitiated ? 150000 : 260000;
  let synced;
  try {
    synced = await Promise.race([
      syncBankrOpenPositions((u) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'bankr_status', data: { scope: 'load-positions', ...u } }));
      }, {
        force,
        maxAgeMs: force ? 0 : 120000,
        maxPolls: userInitiated ? 12 : 10,
        pollMs: userInitiated ? 10000 : 12000,
        attempts: userInitiated ? 1 : 2,
        backoffBaseMs: userInitiated ? 6000 : 8000,
        _userInitiated: userInitiated
      }),
      new Promise((_, reject) => setTimeout(() => reject(new Error(`Bankr position load timed out (${Math.round(TIMEOUT_MS/1000)}s)`)), TIMEOUT_MS))
    ]);
  } catch (timeoutErr) {
    // On timeout, try returning stale cache
    if (Array.isArray(bankrOpenCache?.ids) && bankrOpenCache.ids.length) {
      addRationale(`Bankr load timed out — serving ${bankrOpenCache.ids.length} cached positions.`);
      synced = { success: true, ids: bankrOpenCache.ids, reliable: false, source: 'stale-cache-timeout', richPositions: bankrOpenCache.richPositions || null };
    } else {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'bankr_positions', data: { positions: [], error: timeoutErr.message } }));
        ws.send(JSON.stringify({ type: 'command_result', data: { success: false, scope: 'load_bankr_positions', error: timeoutErr.message } }));
      }
      return;
    }
  }

  if (!synced.success) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'bankr_positions', data: { positions: [], error: synced.error || 'Failed to load positions from Bankr' } }));
      ws.send(JSON.stringify({ type: 'command_result', data: { success: false, scope: 'load_bankr_positions', error: synced.error || 'Failed to load positions from Bankr' } }));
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
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'bankr_positions', data: { positions, source: synced.source || 'bankr', count: positions.length, fetchedAt: bankrOpenCache?.fetchedAt || null } }));
    ws.send(JSON.stringify({ type: 'command_result', data: { success: true, scope: 'load_bankr_positions', count: positions.length, source: synced.source || 'bankr' } }));
  }
}

async function maybeRefreshScanForDashboard(ws) {
  const staleMs = 12 * 60 * 1000;
  const age = lastScan?.timestamp ? (Date.now() - new Date(lastScan.timestamp).getTime()) : Infinity;
  if (scanRefreshInFlight || age < staleMs) return;
  scanRefreshInFlight = true;
  try {
    const result = await runQuickEdge({ light: true });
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
  ws.send(JSON.stringify({ type: 'risk_guardian', data: { state: riskGuardianState || null, config: RISK_GUARDIAN_CONFIG } }));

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
      if (result.success) {
        try {
          await reconcileExposureWithBankr({ forceSync: true, source: 'manual-scan' });
        } catch (e) {
          addRationale(`Manual scan reconcile error: ${e.message}`);
        }
      }
      ws.send(JSON.stringify({ type: 'command_result', data: result }));
    }

    if (cmd.type === 'run_agent_pipeline_smoke') {
      const adaptive = getAdaptiveRules();
      const smoke = await runAgentSignalPipeline(adaptive);
      ws.send(JSON.stringify({
        type: 'agent_pipeline_result',
        data: smoke.success
          ? {
              success: true,
              summary: smoke.summary || {},
              candidates: (smoke.edges || []).length,
              top: (smoke.edges || [])[0] || null,
              mode: AUTO_USE_AGENT_SIGNALS ? 'active' : 'shadow'
            }
          : {
              success: false,
              error: smoke.error || 'Agent pipeline failed',
              mode: AUTO_USE_AGENT_SIGNALS ? 'active' : 'shadow'
            }
      }));
    }

    if (cmd.type === 'refresh_positions') {
      ws.send(JSON.stringify({ type: 'positions', data: loadPositions() }));
      ws.send(JSON.stringify({ type: 'history', data: loadTradeHistory() }));
    }

    if (cmd.type === 'load_bankr_positions') {
      const now = Date.now();
      if (now - (ws._lastBankrLoadAt || 0) < 3000) {
        addRationale('[Load Positions] Debounced — last load was <3s ago.');
        return;
      }
      ws._lastBankrLoadAt = now;

      const force = true;
      addRationale('[Load Positions] User-triggered fetch from Bankr (weather positions only).');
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

      const result = await executeViaBankr(fakeEdge, amount, (u) => {
        ws.send(JSON.stringify({ type: 'bankr_status', data: { scope: 'manual', market: fakeEdge.market, ...u } }));
        addRationale(`Manual trade Bankr: ${u.message || u.status || u.phase}`);
      });

      if (result.success) {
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
      }

      ws.send(JSON.stringify({ type: 'trade_result', data: result }));
      if (result.success) {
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

        const marketTitle = item.marketTitle || localPos?.marketTitle || `Market ${marketId}`;
        const closeDirection = reverseDirectionFromAction(localPos?.action || item.side || 'BUY YES');
        const baseSize = Number(localPos?.sizeUSD || item.sizeUSD || 5);
        const amount = Number(Math.max(1, (baseSize * pct / 100)).toFixed(2));

        if (localPos) {
          updatePositionLifecycle(localPos, {
            status: 'exit_requested',
            exitReason: `Manual close requested (${pct}%)`,
            requestedClosePercent: pct,
            plannedExitAt: new Date().toISOString(),
            verificationStatus: 'pending'
          });
        } else {
          addRationale(`[Close Selected] No local record for ${marketTitle}; using Bankr row fallback close.`);
        }

        const result = await executeViaBankr({ id: marketId, market: marketTitle, direction: closeDirection }, amount, (u) => {
          ws.send(JSON.stringify({ type: 'bankr_status', data: { scope: 'manual-close', market: marketTitle, ...u } }));
        });

        if (result.success) {
          if (localPos) {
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
          }
        } else if (localPos) {
          updatePositionLifecycle(localPos, {
            status: 'open',
            verificationStatus: 'failed',
            verificationNote: `Manual close submit failed: ${result.error}`
          });
        }

        results.push({ marketId, success: !!result.success, error: result.error || null, jobId: result.jobId || null, percent: pct, usedLocal: !!localPos });
      }

      await emitBankrPositions(ws, { force: true });
      ws.send(JSON.stringify({ type: 'close_selected_result', data: { success: results.some(r => r.success), results } }));
    }


    if (cmd.type === 'redeem_weather_positions') {
      addRationale('[Redeem Sweep] Starting redeem for all redeemable weather positions...');

      const prompt = [
        'Redeem ALL currently redeemable Polymarket WEATHER positions for my wallet right now.',
        'Do not place any new trades.',
        'After redeeming, return a concise summary with count redeemed and total claimed.',
        'If none redeemable, reply EXACTLY: NOTHING_TO_REDEEM.'
      ].join(' ');

      const result = await runBankrPrompt(prompt, (u) => {
        ws.send(JSON.stringify({ type: 'bankr_status', data: { scope: 'redeem', ...u } }));
      }, { maxPolls: 20, pollMs: 10000, attempts: 2, backoffBaseMs: 8000 });

      if (result.success) {
        addRationale(`[Redeem Sweep] Completed: ${String(result.response || '').slice(0, 140).replace(/[\n\r]+/g, ' ')}`);
      } else {
        addRationale(`[Redeem Sweep] Failed: ${result.error}`);
      }

      ws.send(JSON.stringify({
        type: 'redeem_result',
        data: {
          success: !!result.success,
          response: String(result.response || ''),
          error: result.success ? null : result.error,
          jobId: result.jobId || null
        }
      }));

      await emitBankrPositions(ws, { force: true, userInitiated: true });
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

    if (cmd.type === 'lockdown') {
      autoTradingEnabled = false;
      broadcast('auto_trading_status', { enabled: false });
      if (!riskGuardianState || typeof riskGuardianState !== 'object') riskGuardianState = {};
      riskGuardianState.manualLockdown = true;
      riskGuardianState.lockedDownAt = new Date().toISOString();
      saveRiskGuardianState();
      addRationale('🔒 MANUAL LOCKDOWN activated via dashboard. Auto-trading disabled.');
      broadcastAgentThought('05', 'Risk Guardian', 'MANUAL LOCKDOWN activated — all auto-trading halted');
      appendEvent('MANUAL_LOCKDOWN', { source: 'dashboard', ts: new Date().toISOString() });
      ws.send(JSON.stringify({ type: 'command_result', data: { success: true, scope: 'lockdown' } }));
    }

    if (cmd.type === 'quarantine') {
      autoTradingEnabled = false;
      broadcast('auto_trading_status', { enabled: false });
      if (!riskGuardianState || typeof riskGuardianState !== 'object') riskGuardianState = {};
      riskGuardianState.manualLockdown = true;
      riskGuardianState.quarantine = true;
      riskGuardianState.lockedDownAt = new Date().toISOString();
      riskGuardianState.pausedUntil = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      riskGuardianState.pauseReason = 'Manual quarantine via dashboard';
      saveRiskGuardianState();
      addRationale('☢ QUARANTINE activated via dashboard. All auto-trading halted and risk guardian paused for 24h.');
      broadcastAgentThought('05', 'Risk Guardian', 'QUARANTINE activated — system fully halted for 24h');
      appendEvent('QUARANTINE', { source: 'dashboard', ts: new Date().toISOString() });
      broadcast('risk_guardian', { state: riskGuardianState, config: RISK_GUARDIAN_CONFIG });
      ws.send(JSON.stringify({ type: 'command_result', data: { success: true, scope: 'quarantine' } }));
    }
  });
});

setInterval(() => autoTradingEnabled && maybeAutoTrade(), AUTO_SCAN_MS);
setInterval(() => {
  if (!autoTradingEnabled && !scanInFlight) {
    runQuickEdge({ light: true }).catch(e => addRationale(`Background scan refresh error: ${e.message}`));
  }
}, Number(process.env.BACKGROUND_SCAN_MS || (15 * 60 * 1000)));
setInterval(() => refreshTicker(), Number(process.env.TICKER_REFRESH_MS || (5 * 60 * 1000)));
setInterval(() => {
  if (autoTradingEnabled || scanInFlight || bankrSyncInFlight) return;
  syncBankrOpenPositions(() => {}, { force: true, maxPolls: 13, pollMs: 20000, attempts: 1, backoffBaseMs: 20000 })
    .catch(e => addRationale(`Bankr sync interval error: ${e.message}`));
}, Number(process.env.BANKR_SYNC_MS || (10 * 60 * 1000)));
setInterval(() => {
  if (autoTradingEnabled || bankrSyncInFlight) return;
  reconcileExposureWithBankr().catch(e => addRationale(`Reconcile interval error: ${e.message}`));
}, Number(process.env.RECONCILE_MS || (30 * 60 * 1000)));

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

server.listen(PORT, HOST, async () => {
  console.log(`WeatherClaw Dashboard running at http://${HOST}:${PORT}`);
  addRationale('Dashboard server started.');
  addRationale(`Agent pipeline mode: ${AUTO_USE_AGENT_SIGNALS ? 'ACTIVE (source=src/agents)' : 'SHADOW/OFF (quick-edge primary)'}.`);
  await reconcilePendingJobsOnStartup();
  await refreshTicker();
  if (!SKIP_STARTUP_SCAN) {
    await runQuickEdge({ light: true }).catch(e => addRationale(`Startup scan error: ${e.message}`));
  } else {
    addRationale('Startup scan skipped by SKIP_STARTUP_SCAN=true.');
  }
  await reconcileExposureWithBankr().catch(e => addRationale(`Startup reconcile error: ${e.message}`));
  try { evaluateRiskGuardianGate(parseWalletBalance()); } catch (e) { addRationale(`Risk Guardian startup eval error: ${e.message}`); }
  await checkExits();
  scheduleExitLoop();
});
