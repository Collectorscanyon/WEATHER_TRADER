const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const axios = require('axios');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), override: true, quiet: true });

const PORT = Number(process.env.DASHBOARD_PORT || process.env.PORT || 3000);
const HOST = process.env.DASHBOARD_HOST || '0.0.0.0';
const ROOT = path.resolve(process.cwd(), '..');
const STATE_DIR = path.join(ROOT, 'state');
const LOGS_DIR = path.join(ROOT, 'logs');
const CONFIG_PATH = path.join(ROOT, 'config', 'thresholds.json');

function resolveQuickEdgePath() {
  const envPath = process.env.QUICK_EDGE_PATH;
  // Check multiple possible locations for quick-edge.js
  const candidates = [
    envPath,
    path.resolve(process.cwd(), 'quick-edge.js'),
    path.resolve(process.cwd(), '..', 'quick-edge.js'),
    path.resolve(__dirname, '..', 'quick-edge.js'),
    path.resolve(__dirname, 'quick-edge.js'),
    '/app/quick-edge.js',
    '/opt/render/project/src/quick-edge.js'
  ].filter(Boolean);

  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        console.log(`[QuickEdge] Found at: ${p}`);
        return p;
      }
    } catch {}
  }
  console.log(`[QuickEdge] WARNING: Could not find quick-edge.js, tried:`, candidates);
  return candidates[0] || '/app/quick-edge.js';
}

const QUICK_EDGE = resolveQuickEdgePath();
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
const SHADOW_LOG_FILE = path.join(STATE_DIR, 'shadow-log.jsonl');
const SHADOW_MODE = String(process.env.SHADOW_MODE || 'false').toLowerCase() === 'true';

const AUTO_SCAN_MS = 5 * 60 * 1000;
const AUTO_RULES = {
  minEdge: 8,
  minConfidence: 65,
  maxSpreadPct: 20,
  maxSlippagePct: 5,
  minLiquidity: 150,
  sizePct: 0.5,
  maxPerTrade: 3,
  maxConcurrent: 6
};

// REALISTIC-A Feb 21, 2026 — shadow unlock
const TIER_A = {
  minFinalEdge: 8.0,
  minConfidence: 65,
  minLiq: 200,
  minVol: 800,
  maxModelStd: 6.0,
  minHoursToClose: 4,
  minSamples: 3
};

const TIER_B = {
  minFinalEdge: 15.0,
  minConfidence: 70,
  minLiq: 150,
  minVol: 150,
  maxModelStd: 7.0,
  minHoursToClose: 4,
  minSamples: 1
};

const AUTO_TRADING_ENABLED_BY_DEFAULT = String(process.env.AUTO_TRADING_ENABLED || 'false').toLowerCase() === 'true';

const LADDER_RULES = {
  liqDivisor: 120,
  liqCap: 2.2
};

let autoTradingEnabled = AUTO_TRADING_ENABLED_BY_DEFAULT;
let autoLoop = null;
let exitLoop = null;
let scanInFlight = false;
const recentJobIds = new Set();
const MAX_RECENT_JOBS = 50;
let exitCheckInFlight = false;
let lastScan = loadJson(LAST_SCAN_FILE, { timestamp: null, edges: [], allEdges: [], summary: {} });
let edgeHistory = loadJson(EDGE_HISTORY_FILE, []);
let rationaleLogs = [];
let cityTicker = [];
let marketWatch = loadJson(MARKET_WATCH_FILE, { seenMarketIds: [], firstSeenAt: {}, lastAlertAt: null });
let calibrationState = loadJson(CALIBRATION_FILE, { byCity: {}, byBucket: {}, totalClosed: 0, updatedAt: null });
let reconciliationState = loadJson(RECON_FILE, { lastRunAt: null, openLocal: [], openBankr: [], mismatches: {}, notes: [] });
let sourceReliability = loadJson(SOURCE_RELIABILITY_FILE, { sources: {}, updatedAt: null });

const REENTRY_RULES = {
  minEdgeDelta: 8,
  minConfidenceDelta: 6,
  cooldownMinutes: 60,
  maxAddOnsPerMarketPerDay: 1,
  maxPerMarketExposureUsd: 20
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

function saveShadowTrade(data = {}) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const row = { ts: new Date().toISOString(), ...data };
  fs.appendFileSync(SHADOW_LOG_FILE, JSON.stringify(row) + '\n');
}

function saveMarketWatch() {
  atomicWriteJson(MARKET_WATCH_FILE, marketWatch);
}

function saveCalibrationState() {
  calibrationState.updatedAt = new Date().toISOString();
  atomicWriteJson(CALIBRATION_FILE, calibrationState);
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
  const cityRows = Object.entries(calibrationState.byCity || {}).map(([city, v]) => {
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

  const sourceRows = Object.entries(sourceReliability.sources || {}).map(([source, v]) => ({
    source,
    samples: v.samples,
    mae: v.avgMae,
    weight: v.weight
  })).sort((a, b) => a.mae - b.mae);

  const avgDelta = cityRows.length ? (cityRows.reduce((s, r) => s + Number(r.calibrationDelta || 0), 0) / cityRows.length) : 0;
  return {
    overview: {
      confidenceImpact: Number(avgDelta.toFixed(2)),
      maeReduction: sourceRows.length ? Number((Math.max(0, 2.8 - (sourceRows.reduce((s, r) => s + r.mae, 0) / sourceRows.length))).toFixed(2)) : 0,
      activeCities: cityRows.length,
      totalSamples: Number(calibrationState.totalClosed || 0)
    },
    perCity: cityRows,
    sourceReliability: sourceRows,
    impactSeries: edgeHistory.slice(-120).map(p => ({
      timestamp: p.timestamp,
      pre: Number((p.topConfidence || 0) - avgDelta),
      post: Number(p.topConfidence || 0),
      samples: Number(calibrationState.totalClosed || 0)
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
    minEdge: TIER_A.minFinalEdge,
    minConfidence: TIER_A.minConfidence,
    regime: 'realistic-a'
  };

  if (avgQualifying < 0.8) {
    rules.minEdge = Math.max(8, TIER_A.minFinalEdge - 1);
    rules.minConfidence = Math.max(63, TIER_A.minConfidence - 2);
    rules.regime = 'quiet-flex-a';
  } else if (avgQualifying > 4.0) {
    rules.minEdge = TIER_A.minFinalEdge + 2;
    rules.minConfidence = TIER_A.minConfidence + 3;
    rules.regime = 'busy-tight-a';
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
  if (reconMismatch) return { allow: false, reason: `Reconciliation lock: ${reconMismatch.type}` };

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

  return executeViaBankrWithRetries(promptEdge, Number(position.sizeUSD || 1), progressCb);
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

      let reason = null;
      if (currentEdge !== undefined && Number(currentEdge) < 5) reason = `Exited due to edge collapse: ${Number(currentEdge).toFixed(1)}% < 5%`;
      else if (pnlPercent !== null && pnlPercent > 50) reason = `Exited due to TP: ${pnlPercent.toFixed(1)}% > 50%`;
      else if (pnlPercent !== null && pnlPercent < -10) reason = `Exited due to SL: ${pnlPercent.toFixed(1)}% < -10%`;
      else if (hoursToEnd !== null && hoursToEnd < 12) reason = `Exited due to time-to-res: ${hoursToEnd.toFixed(1)}h < 12h`;

      if (!reason) continue;

      addRationale(reason + ` | ${pos.marketTitle || pos.marketId}`);
      appendEvent('EXIT_SIGNAL', { marketId: pos.marketId, reason, pnlPercent, currentEdge, hoursToEnd });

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
    res.writeHead(200, { 'Content-Type': contentType });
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

  if (req.url === '/' || req.url === '/index.html') return writeStatic(req, res, path.join(FRONTEND_DIR, 'index.html'), 'text/html');
  if (req.url === '/app.js') return writeStatic(req, res, path.join(FRONTEND_DIR, 'app.js'), 'application/javascript');
  if (req.url === '/manifest.json') return writeStatic(req, res, path.join(FRONTEND_DIR, 'manifest.json'), 'application/json');
  if (req.url === '/sw.js') return writeStatic(req, res, path.join(FRONTEND_DIR, 'sw.js'), 'application/javascript');
  if (req.url === '/api/scan-results') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(lastScan));
  if (req.url === '/api/history') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(edgeHistory.slice(-400)));
  if (req.url === '/api/ticker') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(cityTicker));
  if (req.url === '/api/calibration') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(getCalibrationDiagnostics()));
  res.writeHead(404).end('Not found');
});

const wss = new WebSocket.Server({ server });
function broadcast(type, data) {
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify({ type, data }));
  }
}

async function runQuickEdge() {
  console.log('[SCAN] runQuickEdge called, scanInFlight=', scanInFlight);
  if (scanInFlight) return { success: false, error: 'Scan already running' };
  scanInFlight = true;
  addRationale('Scan started (dynamic >12h temperature markets).');
  console.log('[SCAN] Starting quick-edge subprocess...');

  return await new Promise((resolve) => {
    const child = spawn('node', [QUICK_EDGE, '--json', '--ml', '--all', '--mode=research'], { cwd: ROOT });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 420000);

    child.stdout.on('data', d => stdout += d.toString());
    child.stderr.on('data', d => stderr += d.toString());

    child.on('close', (code, signal) => {
      clearTimeout(timer);
      scanInFlight = false;
      if (code !== 0) {
        const errText = stderr || `exit ${code}${signal ? ` signal ${signal}` : ''}`;
        addRationale(`Scan failed: ${errText}`);
        return resolve({ success: false, error: errText, output: stdout });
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
        return resolve({ success: true, data: lastScan });
      } catch (e) {
        addRationale(`Scan parse error: ${e.message}`);
        resolve({ success: false, error: e.message, output: stdout });
      }
    });
  });
}

function goodPrice(edge) {
  return Number(edge.spreadPercent || 100) <= AUTO_RULES.maxSpreadPct &&
    Number(edge.slippageEstimatePercent || 100) <= AUTO_RULES.maxSlippagePct &&
    Math.max(Number(edge.volume || 0), Number(edge.liquidity || 0)) >= AUTO_RULES.minLiquidity;
}

function pickAmount(walletBalance) {
  const pctAmount = walletBalance * (AUTO_RULES.sizePct / 100);
  return Math.max(1, Math.min(AUTO_RULES.maxPerTrade, Number(pctAmount.toFixed(2))));
}

function getLiquidityFactor(liquidity) {
  const liq = Math.max(0, Number(liquidity || 0));
  if (!liq) return 0;
  return Math.min(LADDER_RULES.liqCap, Math.sqrt(liq / LADDER_RULES.liqDivisor));
}

function getConfidenceScore(modelStd) {
  const std = Number(modelStd || 999);
  if (std <= 3.0) return 1.3;
  if (std <= 5.0) return 1.0;
  return 0.6;
}

function isJobDuplicate(jobId) {
  if (recentJobIds.has(jobId)) return true;
  recentJobIds.add(jobId);
  if (recentJobIds.size > MAX_RECENT_JOBS) {
    const oldest = recentJobIds.values().next().value;
    if (oldest) recentJobIds.delete(oldest);
  }
  return false;
}

function computeFinalEdgePct(ensembleProb, marketProb, liquidity, modelStd) {
  const rawEdge = Number(ensembleProb || 0) - Number(marketProb || 0); // percentage points
  const liqFactor = getLiquidityFactor(liquidity);
  const confScore = getConfidenceScore(modelStd);
  const dynamicEdge = rawEdge * liqFactor * confScore;
  return {
    rawEdge,
    liqFactor,
    confScore,
    finalEdgePct: dynamicEdge
  };
}

function qualifiesTier({
  tier,
  finalEdgePct,
  confidence,
  liquidityRef,
  volumeRef,
  hoursToClose,
  modelStd,
  modelSamples
}) {
  return Math.abs(Number(finalEdgePct || 0)) >= Number(tier.minFinalEdge || 0)
    && Number(confidence || 0) >= Number(tier.minConfidence || 0)
    && Number(liquidityRef || 0) >= Number(tier.minLiq || 0)
    && Number(volumeRef || 0) >= Number(tier.minVol || 0)
    && Number(hoursToClose || 0) >= Number(tier.minHoursToClose || 0)
    && Number(modelStd || 999) <= Number(tier.maxModelStd || 999)
    && Number(modelSamples || 0) >= Number(tier.minSamples || 0);
}

function parseClobTokenIds(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {}
    return raw.split(',').map(s => s.trim()).filter(Boolean);
  }
  return [];
}

async function fetchLiveMarketMetrics(marketId) {
  try {
    const marketRes = await axios.get(`https://gamma-api.polymarket.com/markets/${marketId}`, { timeout: 12000 });
    const m = marketRes.data || {};
    const tokenIds = parseClobTokenIds(m.clobTokenIds);
    const yesToken = tokenIds[0];
    if (!yesToken) return { success: false, error: 'Missing CLOB token IDs' };

    const [priceRes, bookRes] = await Promise.all([
      axios.get(`https://clob.polymarket.com/price?token_id=${encodeURIComponent(yesToken)}&side=BUY`, { timeout: 12000 }),
      axios.get(`https://clob.polymarket.com/book?token_id=${encodeURIComponent(yesToken)}`, { timeout: 12000 })
    ]);

    const marketProb = Number(priceRes.data?.price || 0);
    const bids = Array.isArray(bookRes.data?.bids) ? bookRes.data.bids : [];
    const asks = Array.isArray(bookRes.data?.asks) ? bookRes.data.asks : [];

    const nearBids = bids.filter(b => Number(b.price || 0) >= Math.max(0, marketProb - 0.05));
    const nearAsks = asks.filter(a => Number(a.price || 1) <= Math.min(1, marketProb + 0.05));
    const depthShares = [...nearBids, ...nearAsks].reduce((acc, r) => acc + Number(r.size || 0), 0);
    const depthUsdApprox = depthShares * 100; // rough $ notional proxy (1 share ~= $1 payout)

    const end = new Date(m.endDate || m.end || m.resolutionDate || Date.now());
    const hoursToClose = Math.max(0, (end.getTime() - Date.now()) / 3600000);

    return {
      success: true,
      marketProb,
      yesToken,
      depthUsdApprox,
      liquidityNum: Number(m.liquidityNum || m.liquidity || 0),
      volumeNum: Number(m.volumeNum || m.volume || 0),
      hoursToClose,
      question: m.question || ''
    };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

function isExecutionResponseConfirmed(responseText = '') {
  const t = String(responseText || '').toLowerCase();
  if (!t) return false;

  const needsInput = [
    'would you like',
    'which side',
    'couldn\'t find',
    'cannot find',
    'can\'t find',
    'need more',
    'please confirm',
    'clarify'
  ];
  if (needsInput.some(k => t.includes(k))) return false;

  const successHints = ['just placed', 'bought', 'sold', 'matched', 'order placed', 'bet placed', 'transaction hash'];
  return successHints.some(k => t.includes(k));
}

async function cancelBankrJob(jobId) {
  const rawKey = process.env.BANKRBOT_API_KEY || process.env.BANKR_API_KEY || '';
  const apiKey = rawKey.trim();
  if (!apiKey || !jobId) return { success: false, error: 'Missing api key or jobId' };
  const baseUrlRaw = process.env.BANKRBOT_API_URL || 'https://api.bankr.bot';
  const baseUrl = baseUrlRaw.replace(/\/+$/, '').replace(/\/v1$/, '');

  const attempts = [
    () => axios.post(`${baseUrl}/agent/job/${jobId}/cancel`, {}, { headers: { 'x-api-key': apiKey }, timeout: 15000 }),
    () => axios.post(`${baseUrl}/agent/job/${jobId}/abort`, {}, { headers: { 'x-api-key': apiKey }, timeout: 15000 }),
    () => axios.delete(`${baseUrl}/agent/job/${jobId}`, { headers: { 'x-api-key': apiKey }, timeout: 15000 })
  ];

  for (const fn of attempts) {
    try {
      const r = await fn();
      return { success: true, raw: r.data || null };
    } catch {}
  }
  return { success: false, error: 'Cancel endpoint not accepted by provider' };
}

async function executeViaBankr(edge, amount, progressCb = () => {}, control = {}) {
  try {
    const rawKey = process.env.BANKRBOT_API_KEY || process.env.BANKR_API_KEY || '';
    console.log('[Bankr] Execute, key prefix:', rawKey.substring(0, 15), 'full length:', rawKey.length);
    const apiKey = rawKey.trim();
    if (!apiKey || apiKey === 'your-bankr-api-key-here' || !apiKey.startsWith('bk_')) {
      return { success: false, error: 'Invalid/missing Bankr API key in environment' };
    }

    const baseUrlRaw = process.env.BANKRBOT_API_URL || process.env.BANKR_API_URL || 'https://api.bankr.bot';
    const baseUrl = baseUrlRaw.replace(/\/+$/, '').replace(/\/v1$/, '');
    console.log('[Bankr] Execute using baseUrl:', baseUrl);

    const side = edge.direction.includes('YES') ? 'YES' : 'NO';
    const prompt = `Buy ${side} on Polymarket market ${edge.id} for $${amount}. Market: ${edge.market}`;

    progressCb({ phase: 'submit', message: 'Submitting job to Bankr...' });
    const submit = await axios.post(`${baseUrl}/agent/prompt`, { prompt }, {
      headers: { 'x-api-key': apiKey, 'Content-Type': 'application/json' }, timeout: 30000
    });

    if (!submit.data?.success || !submit.data?.jobId) {
      return { success: false, error: 'Bankr submit failed', raw: submit.data };
    }

    const jobId = submit.data.jobId;
    
    // Skip if this job was recently submitted (dedup)
    if (isJobDuplicate(jobId)) {
      console.log(`[Bankr] Skipping duplicate job ${jobId}`);
      return { success: false, error: 'Duplicate job submission prevented', jobId };
    }
    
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
    appendEvent('TRADE_SUBMITTED', { jobId, marketId: edge.id, market: edge.market, direction: edge.direction, amount });
    progressCb({ phase: 'submitted', jobId, message: `Bankr job submitted: ${jobId}` });

    const maxPolls = 30; // up to ~30 minutes (increased from 15)
    const startTime = Date.now();
    console.log(`[Bankr] Job ${jobId} - starting poll (max ${maxPolls} attempts, ~${Math.round(maxPolls*60/60)}min timeout)`);
    
    for (let i = 0; i < maxPolls; i++) {
      const elapsedSec = Math.round((Date.now() - startTime) / 1000);
      const msg = `Bankr job ${jobId} still pending — attempt ${i + 1}/${maxPolls} (${elapsedSec}s elapsed)`;
      console.log(`[Bankr] ${msg}`);
      progressCb({ phase: 'polling', jobId, attempt: i + 1, maxAttempts: maxPolls, elapsedSec, message: msg });

      if (typeof control.isCancelled === 'function' && control.isCancelled()) {
        const cancelRes = await cancelBankrJob(jobId);
        const st = loadAutoState();
        if (st.pendingJobs) { delete st.pendingJobs[jobId]; saveAutoState(st); }
        appendEvent('TRADE_CANCEL_REQUESTED', { jobId, marketId: edge.id, cancelSuccess: cancelRes.success, cancelError: cancelRes.error || null });
        return { success: false, cancelled: true, jobId, error: cancelRes.success ? 'Cancelled by user' : `Cancel requested (provider uncertain): ${cancelRes.error}` };
      }

      await new Promise(r => setTimeout(r, 60000)); // poll once per minute

      const poll = await axios.get(`${baseUrl}/agent/job/${jobId}`, {
        headers: { 'x-api-key': apiKey }, timeout: 15000
      });

      const status = poll.data?.status;
      const statusMsg = poll.data?.statusUpdates?.[poll.data?.statusUpdates?.length - 1]?.message || 'no details';
      console.log(`[Bankr] Job ${jobId} status: ${status}`, { attempt: i + 1, elapsedSec, statusDetails: statusMsg });
      progressCb({ phase: 'status', jobId, status, statusDetails: statusMsg, response: poll.data?.response || null });

      if (status === 'completed') {
        const responseText = String(poll.data?.response || '');
        const confirmed = isExecutionResponseConfirmed(responseText);
        console.log(`[Bankr] Job ${jobId} completed`, { elapsedSec, confirmed, response: responseText.slice(0, 200) });
        const st = loadAutoState();
        if (st.pendingJobs) { delete st.pendingJobs[jobId]; saveAutoState(st); }
        if (!confirmed) {
          appendEvent('TRADE_UNCONFIRMED', { jobId, elapsedSec, response: responseText.slice(0, 500) });
          return { success: false, jobId, unconfirmed: true, error: 'Execution unconfirmed (Bankr completed but did not confirm fill)', response: responseText, elapsedSec };
        }
        appendEvent('TRADE_FILLED', { jobId, status, elapsedSec });
        return { success: true, jobId, response: poll.data.response, elapsedSec, confirmed: true };
      }
      if (status === 'failed' || status === 'cancelled') {
        console.log(`[Bankr] Job ${jobId} ${status}`, { error: poll.data.error, response: poll.data.response });
        const st = loadAutoState();
        if (st.pendingJobs) { delete st.pendingJobs[jobId]; saveAutoState(st); }
        appendEvent('TRADE_FAILED', { jobId, status, error: poll.data.error || status });
        return { success: false, jobId, error: poll.data.error || status, raw: poll.data };
      }
    }

    const totalElapsed = Math.round((Date.now() - startTime) / 1000);
    console.log(`[Bankr] Job ${jobId} timed out after ${totalElapsed}s (${maxPolls} attempts)`);
    return { success: false, error: `Bankr job poll timeout (~${Math.round(totalElapsed/60)}m at 60s polling interval)` };
  } catch (err) {
    const status = err?.response?.status;
    const detail = err?.response?.data || err.message;
    return { success: false, error: `Bankr request error${status ? ` (${status})` : ''}: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` };
  }
}

async function executeViaBankrWithRetries(edge, amount, progressCb = () => {}, control = {}, opts = {}) {
  const maxAttempts = Number(opts.maxAttempts || 3);
  const delays = [2000, 8000, 16000];
  let last = { success: false, error: 'Unknown execution failure' };

  for (let i = 0; i < maxAttempts; i++) {
    const attempt = i + 1;
    progressCb({ phase: 'attempt', attempt, message: `Execution attempt ${attempt}/${maxAttempts}` });

    const result = await executeViaBankr(edge, amount, (u) => {
      progressCb({ ...u, attempt, maxAttempts });
    }, control);

    if (result.success) return { ...result, attempt };

    last = result;
    const retryable = result.unconfirmed || /timeout|429|502|503|504|402/i.test(String(result.error || ''));
    if (!retryable || attempt >= maxAttempts) break;

    const waitMs = delays[Math.min(i, delays.length - 1)] || 16000;
    progressCb({ phase: 'retry_backoff', attempt, message: `Retrying in ${Math.round(waitMs / 1000)}s...`, error: result.error });
    await new Promise(r => setTimeout(r, waitMs));
  }

  return { ...last, attemptsTried: maxAttempts };
}

function tryParseJsonFromText(text) {
  if (!text) return null;
  const s = String(text);
  // Try direct JSON first
  try { return JSON.parse(s); } catch {}
  // Try to extract first JSON array/object block
  const startObj = s.indexOf('{');
  const startArr = s.indexOf('[');
  const start = (startArr !== -1 && (startArr < startObj || startObj === -1)) ? startArr : startObj;
  if (start === -1) return null;
  for (let end = s.length; end > start; end--) {
    const chunk = s.slice(start, end);
    try { return JSON.parse(chunk); } catch {}
  }
  return null;
}

async function loadPositionsFromBankr(progressCb = () => {}) {
  // Debug: Log what key is being used
  const bankrBotKey = process.env.BANKRBOT_API_KEY || 'NOT_SET';
  const bankrKey = process.env.BANKR_API_KEY || 'NOT_SET';
  console.log('[Bankr] Env vars - BANKRBOT_API_KEY:', bankrBotKey.substring(0, 15), '| BANKR_API_KEY:', bankrKey.substring(0, 15));
  const rawKey = process.env.BANKRBOT_API_KEY || process.env.BANKR_API_KEY || '';
  console.log('[Bankr] Loading positions, key prefix:', rawKey.substring(0, 15), 'full length:', rawKey.length);
  
  const prompt = [
    'Return ONLY machine-parseable data. No prose.',
    '',
    'Task: list ALL currently OPEN Polymarket positions in this wallet (any category).',
    'If you can identify weather/temperature positions, include them; otherwise include everything and we will filter.',
    '',
    'Output format (strict):',
    'OPEN_POSITIONS_JSON:',
    '{"positions":[',
    '  {"marketId":"<id>","marketTitle":"<string>","side":"YES|NO|BUY YES|BUY NO",',
    '   "sizeUSD":<number>,"shares":<number|null>,"avgEntryPrice":<number 0-1|null>,"currentPrice":<number 0-1|null>,',
    '   "pnlUsd":<number|null>,"pnlPercent":<number|null>}',
    ']}',
    '',
    'Rules:',
    '- If you cannot compute pnl or prices, set them to null.',
    '- sizeUSD should be the current notional exposure in USD if available; otherwise estimate.',
    '- Do not include closed positions.',
    '- End with the JSON object only after the OPEN_POSITIONS_JSON: label.'
  ].join('\n');

  const r = await runBankrPrompt(prompt, progressCb, { attempts: 2, maxPolls: 12, pollMs: 60000, backoffBaseMs: 1500 });
  if (!r.success) return r;

  const rawText = String(r.response || r.text || r.output || r.result || '');
  const afterLabel = rawText.includes('OPEN_POSITIONS_JSON:') ? rawText.split('OPEN_POSITIONS_JSON:').slice(1).join('OPEN_POSITIONS_JSON:') : rawText;
  const parsed = tryParseJsonFromText(afterLabel);
  const positions = parsed?.positions || (Array.isArray(parsed) ? parsed : []);
  const cleaned = Array.isArray(positions) ? positions
    .filter(p => p && (p.marketId || p.id || p.conditionId))
    .map(p => {
      const shares = (p.shares == null ? null : Number(p.shares));
      let currentPrice = (p.currentPrice == null ? null : Number(p.currentPrice));
      let sizeUSD = (p.sizeUSD == null ? null : Number(p.sizeUSD));
      const avgEntryPrice = (p.avgEntryPrice == null ? null : Number(p.avgEntryPrice));

      // Treat 0 as "unknown" when the position clearly exists
      if (currentPrice === 0 && shares && shares > 0 && avgEntryPrice && avgEntryPrice > 0) currentPrice = null;
      if (sizeUSD === 0 && shares && shares > 0) sizeUSD = null;

      return {
        marketId: String(p.conditionId || p.marketId || p.id),
        conditionId: p.conditionId ? String(p.conditionId) : null,
        gammaMarketId: p.gammaMarketId == null ? null : String(p.gammaMarketId),
        marketTitle: p.marketTitle || p.title || p.market || null,
        side: p.side || p.direction || null,
        shares,
        avgEntryPrice,
        entryPrice: (p.entryPrice == null ? null : Number(p.entryPrice)),
        currentPrice,
        sizeUSD,
        pnlUsd: (p.pnlUsd == null ? null : Number(p.pnlUsd)),
        pnlPercent: (p.pnlPercent == null ? null : Number(p.pnlPercent)),
        endDate: p.endDate || p.endsAt || p.end || null,
        date: (p.endDate ? String(p.endDate).split('T')[0] : null)
      };
    })
    : [];

  return { success: true, positions: cleaned };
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
        headers: { 'x-api-key': apiKey, 'Content-Type': 'application/json' }, timeout: 30000
      });
      if (!submit.data?.success || !submit.data?.jobId) {
        if (attempt === attempts) return { success: false, error: 'Bankr verification submit failed' };
      } else {
        const jobId = submit.data.jobId;
        for (let i = 0; i < maxPolls; i++) {
          await new Promise(r => setTimeout(r, pollMs));
          const poll = await axios.get(`${baseUrl}/agent/job/${jobId}`, {
            headers: { 'x-api-key': apiKey }, timeout: 20000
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
  const prompt = `Return my currently OPEN Polymarket weather positions with market IDs and PnL. If market ID ${position.marketId} is open, explicitly say OPEN:${position.marketId}. If not open, say CLOSED:${position.marketId}.`;
  const result = await runBankrPrompt(prompt, progressCb);
  if (!result.success) return { verified: false, reason: `Bankr verify failed: ${result.error}` };

  const txt = result.response.toUpperCase();
  if (txt.includes(`OPEN:${String(position.marketId).toUpperCase()}`)) {
    return { verified: false, reason: `Bankr reports still OPEN:${position.marketId}` };
  }
  if (txt.includes(`CLOSED:${String(position.marketId).toUpperCase()}`)) {
    return { verified: true, reason: `Bankr reports CLOSED:${position.marketId}`, raw: result.response };
  }

  // fallback heuristic if strict marker isn't followed
  if (txt.includes(String(position.marketId).toUpperCase()) && txt.includes('OPEN')) {
    return { verified: false, reason: `Bankr response indicates open position for ${position.marketId}` };
  }

  return { verified: false, reason: 'Bankr verification inconclusive', raw: result.response };
}

function extractMarketIds(text = '') {
  const t = String(text || '');
  const ids = new Set();

  const block = t.match(/OPEN_MARKET_IDS\s*:\s*([^\n\r]+)/i);
  if (block?.[1]) {
    const v = block[1].trim();
    if (!/^none$/i.test(v)) {
      (v.match(/\d{6,10}/g) || []).forEach(x => ids.add(String(x)));
    }
  }

  (t.match(/OPEN\s*:\s*(\d{6,10})/gi) || []).forEach(m => {
    const n = m.match(/(\d{6,10})/);
    if (n) ids.add(String(n[1]));
  });

  (t.match(/market\s*id\s*[:#-]?\s*(\d{6,10})/gi) || []).forEach(m => {
    const n = m.match(/(\d{6,10})/);
    if (n) ids.add(String(n[1]));
  });

  // last-resort fallback
  if (!ids.size) {
    (t.match(/\b\d{6,10}\b/g) || []).forEach(x => ids.add(String(x)));
  }

  const hasStructured = /OPEN_MARKET_IDS\s*:/i.test(t);
  const explicitNone = /OPEN_MARKET_IDS\s*:\s*NONE/i.test(t);
  return { ids: Array.from(ids), reliable: hasStructured || explicitNone };
}

async function reconcileExposureWithBankr() {
  const localPositions = (loadPositions().positions || []);
  const localOpen = localPositions
    .filter(p => ['open', 'exit_requested', 'exit_submitted', 'close_pending_verification', 'close_unverified'].includes(String(p.status || '').toLowerCase()))
    .map(p => String(p.marketId));

  const prompt = [
    'List ONLY my currently OPEN Polymarket weather positions.',
    'Return EXACTLY one line in this format:',
    'OPEN_MARKET_IDS: <comma-separated market IDs>',
    'If none are open, return: OPEN_MARKET_IDS: NONE',
    'Do not include any extra text.'
  ].join(' ');

  const result = await runBankrPrompt(prompt, () => {}, {
    maxPolls: 6,
    pollMs: 30000,
    attempts: 3,
    backoffBaseMs: 15000
  });
  if (!result.success) {
    appendEvent('RECON_FAILED', { error: result.error });
    return;
  }

  const parsed = extractMarketIds(result.response || '');
  const bankrOpen = parsed.ids;

  if (!parsed.reliable) {
    reconciliationState = {
      ...reconciliationState,
      lastRunAt: new Date().toISOString(),
      notes: [`unreliable_bankr_response`, `raw=${String(result.response || '').slice(0, 180)}`]
    };
    atomicWriteJson(RECON_FILE, reconciliationState);
    appendEvent('RECON_UNCERTAIN', { response: String(result.response || '').slice(0, 300) });
    addRationale('Reconciliation uncertain: Bankr response not in structured ID format; keeping prior locks unchanged.');
    return;
  }

  const localSet = new Set(localOpen);
  const bankrSet = new Set(bankrOpen);

  const localMissingOnBankr = localOpen.filter(id => !bankrSet.has(id));
  const bankrMissingLocal = bankrOpen.filter(id => !localSet.has(id));

  const mismatches = {};
  for (const id of localMissingOnBankr) mismatches[id] = { type: 'local_open_not_on_bankr', ts: new Date().toISOString() };
  for (const id of bankrMissingLocal) mismatches[id] = { type: 'bankr_open_not_local', ts: new Date().toISOString() };

  reconciliationState = {
    lastRunAt: new Date().toISOString(),
    openLocal: localOpen,
    openBankr: bankrOpen,
    mismatches,
    notes: [
      `local=${localOpen.length}`,
      `bankr=${bankrOpen.length}`,
      `mismatch=${Object.keys(mismatches).length}`,
      `reliable=true`
    ]
  };
  atomicWriteJson(RECON_FILE, reconciliationState);

  if (Object.keys(mismatches).length) {
    appendEvent('RECON_MISMATCH', { mismatches });
    addRationale(`⚠️ Reconciliation mismatch detected on ${Object.keys(mismatches).length} market(s). Auto-entry locked for mismatched IDs.`);
  } else {
    appendEvent('RECON_OK', { openLocal: localOpen.length, openBankr: bankrOpen.length });
  }
}

async function maybeAutoTrade() {
  const shadowOnly = SHADOW_MODE && !autoTradingEnabled;
  if (!autoTradingEnabled && !shadowOnly) return;
  console.log('[AUTO] Starting scan...');

  const scan = await runQuickEdge();
  console.log('[AUTO] Scan done, success:', scan.success);
  if (!scan.success) return;

  try {
    console.log('[AUTO] Processing candidates...');
    // Skip hanging reconcile for now - uncomment if needed
    // console.log('[AUTO] Calling reconcileExposureWithBankr...');
    // try { await reconcileExposureWithBankr(); console.log('[AUTO] Reconciliation done'); } catch (e) { console.log('[AUTO] Reconciliation error:', e.message); }
    
    console.log('[AUTO] Getting adaptive rules...');

  const adaptive = getAdaptiveRules();
  console.log('[AUTO] Adaptive rules:', JSON.stringify(adaptive));
  const allEdges = (lastScan.allEdges || lastScan.edges || []);
  console.log('[AUTO] allEdges count:', allEdges.length);

  const candidates = allEdges.filter(e =>
    Number(e.edge || 0) >= Math.max(8, adaptive.minEdge - 2) &&
    Number(e.overallConfidence || e.confidence || 0) >= Math.max(60, adaptive.minConfidence - 5)
  );
  console.log('[AUTO] Candidates after prefilter:', candidates.length);

  if (!candidates.length) {
    addRationale(`Auto mode: no candidates passed prefilter ${Math.max(8, adaptive.minEdge - 2)}/${Math.max(60, adaptive.minConfidence - 5)} (${adaptive.regime}).`);
    console.log(`[DEBUG ${new Date().toISOString()}] PREFILTER_EMPTY | threshold_edge:${Math.max(8, adaptive.minEdge - 2)} | threshold_conf:${Math.max(60, adaptive.minConfidence - 5)} | regime:${adaptive.regime}`);
    return;
  }

  const open = currentOpenPositions();
  if (!shadowOnly && open >= AUTO_RULES.maxConcurrent) {
    addRationale(`Auto mode blocked: max concurrent positions reached (${open}/${AUTO_RULES.maxConcurrent}).`);
    return;
  }

  const wallet = parseWalletBalance();
  const maxRun = shadowOnly ? 20 : Math.max(0, AUTO_RULES.maxConcurrent - open);
  const toRun = candidates.slice(0, maxRun);
  addRationale(`Auto regime: ${adaptive.regime} (prefilter ${Math.max(8, adaptive.minEdge - 2)}/${Math.max(60, adaptive.minConfidence - 5)}), candidates=${candidates.length}, running=${toRun.length}, shadowOnly=${shadowOnly}.`);
  console.log(`[DEBUG ${new Date().toISOString()}] PREFILTER | total_all_edges:${allEdges.length} | candidates:${candidates.length} | running:${toRun.length} | regime:${adaptive.regime}`);

  console.log('[AUTO] Starting candidate loop, count:', toRun.length);
  for (const edge of toRun) {
    console.log('[AUTO] Processing candidate:', edge.id, edge.city);
    const reentry = evaluateReentry(edge);
    if (!reentry.allow) {
      addRationale(`Auto skip re-entry: ${edge.market} | ${reentry.reason}`);
      console.log(`[DEBUG ${new Date().toISOString()}] CANDIDATE | ${edge.id} | ${edge.city || 'unknown'} | ${edge.date || '?'} | edge:${Number(edge.edge || 0).toFixed(1)} | ens:${Number(edge.forecastProb || 0).toFixed(0)}% | mkt:${Number(edge.marketProb || 0).toFixed(0)}% | liq:$${Math.round(Number(edge.liquidity || 0))} | vol:$${Math.round(Number(edge.volume || 0))} | std:${Number(edge.modelStd || 999).toFixed(1)} | samples:${Number(edge.modelSamples || 0)} | hours:${Math.round(Number(edge.hoursToEnd || 0))} | qualifies_TIER_B:false | failing_checks:[reentry_block:${String(reentry.reason || '').replace(/\s+/g, '_')}] | ${String(edge.market || '').slice(0, 90)}`);
      continue;
    }

    const live = await fetchLiveMarketMetrics(edge.id);
    if (!live.success) {
      addRationale(`Auto skip: ${edge.market} | live market fetch failed (${live.error}).`);
      console.log(`[DEBUG ${new Date().toISOString()}] CANDIDATE | ${edge.id} | ${edge.city || 'unknown'} | ${edge.date || '?'} | edge:${Number(edge.edge || 0).toFixed(1)} | ens:${Number(edge.forecastProb || 0).toFixed(0)}% | mkt:${Number(edge.marketProb || 0).toFixed(0)}% | liq:$${Math.round(Number(edge.liquidity || 0))} | vol:$${Math.round(Number(edge.volume || 0))} | std:${Number(edge.modelStd || 999).toFixed(1)} | samples:${Number(edge.modelSamples || 0)} | hours:${Math.round(Number(edge.hoursToEnd || 0))} | qualifies_TIER_B:false | failing_checks:[live_fetch_failed:${String(live.error || '').replace(/\s+/g, '_')}] | ${String(edge.market || '').slice(0, 90)}`);
      continue;
    }

    const ensembleProbPct = Number(edge.forecastProb || 0);
    const marketProbPct = Number(live.marketProb || 0) * 100;
    const liquidityRef = Math.max(Number(live.depthUsdApprox || 0), Number(live.liquidityNum || 0));
    const volumeRef = Number(live.volumeNum || 0);
    const modelStd = Number(edge.modelStd || 999);
    const modelSamples = Number(edge.modelSamples || 0);
    const confidencePct = Number(edge.overallConfidence || edge.confidence || 0);

    const { rawEdge, liqFactor, confScore, finalEdgePct } = computeFinalEdgePct(ensembleProbPct, marketProbPct, liquidityRef, modelStd);
    const dynamicDirection = finalEdgePct >= 0 ? 'BUY YES' : 'BUY NO';

    // Debug: Log ALL candidates with full metrics
    const tierA = qualifiesTier({
      tier: TIER_A,
      finalEdgePct,
      confidence: confidencePct,
      liquidityRef,
      volumeRef,
      hoursToClose: Number(live.hoursToClose || 0),
      modelStd,
      modelSamples
    });

    const tierB = !tierA && qualifiesTier({
      tier: TIER_B,
      finalEdgePct,
      confidence: confidencePct,
      liquidityRef,
      volumeRef,
      hoursToClose: Number(live.hoursToClose || 0),
      modelStd,
      modelSamples
    });

    // Build failing checks list
    const failingChecks = [];
    if (Math.abs(finalEdgePct) < TIER_B.minFinalEdge) failingChecks.push(`edge<${TIER_B.minFinalEdge}`);
    if (confidencePct < TIER_B.minConfidence) failingChecks.push(`conf<${TIER_B.minConfidence}`);
    if (liquidityRef < TIER_B.minLiq) failingChecks.push(`liq<${TIER_B.minLiq}`);
    if (volumeRef < TIER_B.minVol) failingChecks.push(`vol<${TIER_B.minVol}`);
    if (Number(live.hoursToClose || 0) < TIER_B.minHoursToClose) failingChecks.push(`hrs<${TIER_B.minHoursToClose}`);
    if (modelStd > TIER_B.maxModelStd) failingChecks.push(`std>${TIER_B.maxModelStd}`);
    if (modelSamples < TIER_B.minSamples) failingChecks.push(`samples<${TIER_B.minSamples}`);

    console.log(`[DEBUG ${new Date().toISOString()}] CANDIDATE | ${edge.id} | ${edge.city || 'unknown'} | ${edge.date || '?'} | edge:${finalEdgePct.toFixed(1)} | ens:${ensembleProbPct.toFixed(0)}% | mkt:${marketProbPct.toFixed(0)}% | liq:$${Math.round(liquidityRef)} | vol:$${Math.round(volumeRef)} | std:${modelStd.toFixed(1)} | samples:${modelSamples} | hours:${Math.round(live.hoursToClose || 0)} | qualifies_TIER_B:${tierB ? 'true' : 'false'} | failing_checks:[${failingChecks.join(',')}] | ${String(edge.market || '').slice(0, 90)}`);

    if (!tierA && !tierB) {
      addRationale(`Auto skip: ${edge.market} | final edge ${finalEdgePct.toFixed(2)}% (raw ${rawEdge.toFixed(2)} * liq ${liqFactor.toFixed(2)} * conf ${confScore.toFixed(2)}) | conf ${confidencePct.toFixed(1)} | vol ${Math.round(volumeRef)} | liq ${Math.round(liquidityRef)} | hrs ${Math.round(live.hoursToClose || 0)} | std ${modelStd.toFixed(2)} | samples ${modelSamples}.`);
      continue;
    }

    const tier = tierA ? 'TIER_A' : 'TIER_B';
    const edgeForExecution = {
      ...edge,
      tier,
      direction: dynamicDirection,
      marketProb: Math.round(marketProbPct),
      dynamicEdge: Math.round(Math.abs(finalEdgePct) * 100) / 100,
      finalEdge: Math.round(finalEdgePct * 100) / 100,
      rawEdge: Math.round(rawEdge * 100) / 100,
      liquidityFactor: Math.round(liqFactor * 100) / 100,
      confidenceScore: Math.round(confScore * 100) / 100,
      liquidityLive: Math.round(liquidityRef),
      volumeLive: Math.round(volumeRef)
    };

    const cappedEdge = Math.max(-55, Math.min(55, finalEdgePct));
    const walletCap = Math.max(1, Number((wallet * 0.005).toFixed(2)));
    const scaled = Number((Math.abs(cappedEdge) / 22 * 1.5).toFixed(2));
    const amount = Math.max(1, Math.min(3.0, walletCap, scaled));

    addRationale(`Auto trade rationale (${tier}): ${edge.market} | final edge ${finalEdgePct.toFixed(2)}% (capped ${cappedEdge.toFixed(2)}%) | raw ${rawEdge.toFixed(2)} | conf ${confidencePct}% | market ${marketProbPct.toFixed(1)} | liq ${Math.round(liquidityRef)} | vol ${Math.round(volumeRef)} | std ${modelStd.toFixed(2)}.`);

    if (SHADOW_MODE && (tierA || tierB)) {
      const ts = new Date().toISOString();
      const shadowEntry = {
        mode: 'shadow',
        tier,
        marketId: edge.id,
        market: edge.market,
        city: edge.city,
        date: edge.date,
        hoursToClose: Number(live.hoursToClose || edge.hoursToEnd || 0),
        direction: edgeForExecution.direction,
        amount,
        ensembleProb: ensembleProbPct,
        marketProb: Math.round(marketProbPct * 100) / 100,
        rawEdge: Math.round(rawEdge * 100) / 100,
        finalEdge: Math.round(finalEdgePct * 100) / 100,
        cappedEdge: Math.round(cappedEdge * 100) / 100,
        liquidity: Math.round(liquidityRef),
        volume: Math.round(volumeRef),
        modelStd: Math.round(modelStd * 100) / 100,
        modelSamples,
        confidence: Math.round(confidencePct * 100) / 100
      };
      saveShadowTrade(shadowEntry);
      const shadowLine = `[SHADOW ${ts}] ${edgeForExecution.direction} $${amount.toFixed(2)} on #${edge.id} | ${edge.city} ${edge.date} | edge ${cappedEdge.toFixed(1)} | ens ${ensembleProbPct}% vs mkt ${marketProbPct.toFixed(1)}% | std ${modelStd.toFixed(2)} | ${String(edge.market).slice(0, 80)}`;
      addRationale(shadowLine);
      console.log(shadowLine);
      continue;
    }

    // Live execution enabled for Tier A + Tier B (Tier B unlocked for current launch profile).

    try {
      const result = await executeViaBankrWithRetries(edgeForExecution, amount, (u) => {
        broadcast('bankr_status', { scope: 'auto', market: edge.market, ...u });
      });
      if (result.success) {
        recordPosition({
          marketId: edge.id,
          marketTitle: edge.market,
          side: edgeForExecution.direction,
          sizeUSD: amount,
          edgePercent: edgeForExecution.dynamicEdge || edge.edge,
          confidencePercent: edge.overallConfidence || edge.confidence,
          entryYesProb: Number(edgeForExecution.marketProb || 0) / 100,
          source: 'auto'
        });
      }
      broadcast('notification', { type: result.success ? 'auto_trade_executed' : 'auto_trade_failed', market: edge.market, result });
      addRationale(result.success ? `Auto trade executed: ${edge.market} $${amount}` : `Auto trade failed: ${edge.market} (${result.error})`);
    } catch (e) {
      addRationale(`Auto trade exception: ${edge.market} (${e.message})`);
    }
  }
  } catch (err) {
    console.log('[AUTO] ERROR in maybeAutoTrade:', err.message, err.stack);
    addRationale(`maybeAutoTrade error: ${err.message}`);
  }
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
        headers: { 'x-api-key': apiKey }, timeout: 15000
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

wss.on('connection', ws => {
  ws.manualState = { inFlight: false, cancelRequested: false, currentJobId: null };
  ws.send(JSON.stringify({ type: 'positions', data: loadPositions() }));
  ws.send(JSON.stringify({ type: 'history', data: loadTradeHistory() }));
  ws.send(JSON.stringify({ type: 'config', data: loadConfig() }));
  ws.send(JSON.stringify({ type: 'log', data: rationaleLogs.slice(-80) }));
  ws.send(JSON.stringify({ type: 'scan_results', data: lastScan }));
  ws.send(JSON.stringify({ type: 'edges', data: edgeHistory.slice(-200) }));
  ws.send(JSON.stringify({ type: 'ticker', data: cityTicker }));
  ws.send(JSON.stringify({ type: 'auto_trading_status', data: { enabled: autoTradingEnabled } }));
  ws.send(JSON.stringify({ type: 'calibration_diagnostics', data: getCalibrationDiagnostics() }));

  ws.on('message', async raw => {
    let cmd;
    try { cmd = JSON.parse(raw); } catch { return; }

    if (cmd.type === 'run_scan') {
      const result = await runQuickEdge();
      ws.send(JSON.stringify({ type: 'command_result', data: result }));
    }

    if (cmd.type === 'toggle_auto_trading') {
      autoTradingEnabled = !!cmd.data?.enabled;
      broadcast('auto_trading_status', { enabled: autoTradingEnabled });
      addRationale(`Auto trading ${autoTradingEnabled ? 'ENABLED' : 'DISABLED'}.`);
      if (autoTradingEnabled) maybeAutoTrade();
    }

    if (cmd.type === 'manual_trade') {
      if (ws.manualState?.inFlight) {
        ws.send(JSON.stringify({ type: 'trade_result', data: { success: false, error: 'Manual trade already in-flight. Cancel or wait.' } }));
        return;
      }

      const market = cmd.data || {};
      const fakeEdge = {
        id: market.marketId,
        market: market.marketTitle,
        direction: (market.outcome || 'yes').toUpperCase() === 'YES' ? 'BUY YES' : 'BUY NO'
      };

      ws.manualState.inFlight = true;
      ws.manualState.cancelRequested = false;
      ws.manualState.currentJobId = null;

      const amount = Number(market.amount || 5);
      const result = await executeViaBankrWithRetries(fakeEdge, amount, (u) => {
        if (u?.jobId && u?.phase === 'submitted') ws.manualState.currentJobId = u.jobId;
        ws.send(JSON.stringify({ type: 'bankr_status', data: { scope: 'manual', market: fakeEdge.market, ...u } }));
        addRationale(`Manual trade Bankr: ${u.message || u.status || u.phase}`);
      }, {
        isCancelled: () => !!ws.manualState?.cancelRequested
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

      ws.manualState.inFlight = false;
      ws.manualState.cancelRequested = false;
      ws.manualState.currentJobId = null;
      ws.send(JSON.stringify({ type: 'trade_result', data: result }));
    }

    if (cmd.type === 'manual_cancel') {
      if (!ws.manualState?.inFlight) {
        ws.send(JSON.stringify({ type: 'manual_cancel_result', data: { success: false, error: 'No in-flight manual trade' } }));
        return;
      }
      ws.manualState.cancelRequested = true;
      const jobId = cmd.data?.jobId || ws.manualState.currentJobId || null;
      if (jobId) {
        const r = await cancelBankrJob(jobId);
        ws.send(JSON.stringify({ type: 'manual_cancel_result', data: { success: r.success, error: r.error || null, jobId } }));
      } else {
        ws.send(JSON.stringify({ type: 'manual_cancel_result', data: { success: true, error: null, note: 'Cancel flag set; awaiting job id from submit phase' } }));
      }
    }

    if (cmd.type === 'load_bankr_positions') {
      addRationale('Loading current positions from Bankr…');
      const result = await loadPositionsFromBankr((u)=>{
        ws.send(JSON.stringify({ type: 'bankr_status', data: { scope: 'load-positions', ...u } }));
      });
      if (result.success) {
        ws.send(JSON.stringify({ type: 'bankr_positions', data: { positions: result.positions } }));
        addRationale(`Loaded ${result.positions.length} position(s) from Bankr.`);
      } else {
        addRationale(`Bankr positions load failed: ${result.error}`);
        ws.send(JSON.stringify({ type: 'bankr_positions', data: { positions: [] } }));
      }
    }

    if (cmd.type === 'close_selected_positions') {
      const items = cmd.data?.positions || [];
      if (!Array.isArray(items) || items.length === 0) {
        ws.send(JSON.stringify({ type: 'exit_result', data: { success: false, error: 'No positions provided' } }));
        return;
      }

      const results = [];
      for (const it of items) {
        const title = String(it.marketTitle || '').trim();
        const side = String(it.side || '').trim().toUpperCase();
        const pct = Math.max(1, Math.min(100, Number(it.percent || 100)));
        if (!title) {
          results.push({ success: false, error: 'Missing marketTitle' });
          continue;
        }

        const closePrompt = `close "${title}" ${side} ${pct}%`;
        addRationale(`Batch close: ${title} | side=${side} | ${pct}%`);

        const r = await runBankrPrompt(closePrompt, (u) => {
          ws.send(JSON.stringify({ type: 'bankr_status', data: { scope: 'batch-close', market: title, ...u } }));
        }, { attempts: 1, maxPolls: 12, pollMs: 60000 });

        results.push({ marketTitle: title, side, percent: pct, success: !!r.success, error: r.error || null });
      }

      ws.send(JSON.stringify({ type: 'exit_result', data: { success: true, results } }));
    }

    if (cmd.type === 'manual_exit') {
      const data = cmd.data || {};
      const openPos = (loadPositions().positions || []).find(p => String(p.marketId) === String(data.marketId) && String(p.status || '').toLowerCase() === 'open');
      if (!openPos) {
        ws.send(JSON.stringify({ type: 'exit_result', data: { success: false, error: 'No open position found for market id' } }));
        return;
      }

      const reason = data.reason || 'Manual exit';
      updatePositionLifecycle(openPos, {
        status: 'exit_requested',
        verificationStatus: 'pending',
        exitReason: reason,
        plannedExitAt: new Date().toISOString()
      });

      const result = await executeExitViaBankr({ ...openPos, sizeUSD: Number(data.amount || openPos.sizeUSD || 5) }, reason, (u) => {
        ws.send(JSON.stringify({ type: 'bankr_status', data: { scope: 'manual-exit', market: openPos.marketTitle || openPos.marketId, ...u } }));
      });

      if (!result.success) {
        updatePositionLifecycle(openPos, { status: 'open', verificationStatus: 'failed', verificationNote: `Manual exit submit failed: ${result.error}` });
        ws.send(JSON.stringify({ type: 'exit_result', data: { success: false, error: result.error } }));
        return;
      }

      updatePositionLifecycle(openPos, {
        status: 'close_pending_verification',
        verificationStatus: 'pending',
        closeRequestJobId: result.jobId || null,
        closeSubmittedAt: new Date().toISOString()
      });

      const verify = await verifyPositionClosedWithBankr(openPos, (u) => {
        ws.send(JSON.stringify({ type: 'bankr_status', data: { scope: 'manual-exit-verify', market: openPos.marketTitle || openPos.marketId, ...u } }));
      });

      if (verify.verified) {
        closePositionRecord(openPos, reason, openPos.pnlPercent ?? null, { verificationNote: verify.reason });
        recordTradeHistory({ marketId: openPos.marketId, marketTitle: openPos.marketTitle, action: 'EXIT', sizeUSD: data.amount || openPos.sizeUSD, status: 'closed_verified', source: 'manual-exit', reason, verification: verify.reason });
        appendEvent('POSITION_CLOSED_VERIFIED', { marketId: openPos.marketId, reason, verification: verify.reason, source: 'manual-exit' });
        ws.send(JSON.stringify({ type: 'exit_result', data: { success: true, verification: verify.reason } }));
      } else {
        updatePositionLifecycle(openPos, {
          status: 'close_unverified',
          verificationStatus: 'unverified',
          verificationNote: verify.reason,
          closeVerificationCheckedAt: new Date().toISOString()
        });
        appendEvent('POSITION_CLOSE_UNVERIFIED', { marketId: openPos.marketId, reason, verify: verify.reason, source: 'manual-exit' });
        ws.send(JSON.stringify({ type: 'exit_result', data: { success: false, error: `Unverified close: ${verify.reason}` } }));
      }
    }
  });
});

setInterval(() => (autoTradingEnabled || SHADOW_MODE) && maybeAutoTrade(), AUTO_SCAN_MS);
setInterval(() => refreshTicker(), 120000);
setInterval(() => reconcileExposureWithBankr().catch(e => addRationale(`Reconcile interval error: ${e.message}`)), 20 * 60 * 1000);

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
  console.log(`[STARTUP] SHADOW_MODE=${SHADOW_MODE} autoTradingEnabled=${autoTradingEnabled}`);
  
  // Skip hanging reconciliations - run them in background
  setTimeout(() => {
    reconcilePendingJobsOnStartup().catch(e => console.log('[STARTUP] reconcilePendingJobs error:', e.message));
    refreshTicker().catch(e => console.log('[STARTUP] refreshTicker error:', e.message));
    reconcileExposureWithBankr().catch(e => console.log('[STARTUP] reconcileExposure error:', e.message));
    checkExits().catch(e => console.log('[STARTUP] checkExits error:', e.message));
  }, 5000);
  
  if (SHADOW_MODE || autoTradingEnabled) {
    console.log('[STARTUP] Triggering initial scan in 3s...');
    setTimeout(() => {
      maybeAutoTrade().catch(e => {
        console.log(`[STARTUP] Scan error: ${e.message}`);
      });
    }, 3000);
  }
  scheduleExitLoop();
});
