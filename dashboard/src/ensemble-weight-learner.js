/**
 * Ensemble Weight Learner — Pass 2 (learning loop fix)
 *
 * Two-phase learning cycle:
 *
 *   PHASE 1 — STORE (each scan):
 *     storePrediction(city, date, rawSources, lat, lon)
 *     Saves per-source temperature predictions to state/pending-predictions.json.
 *     The prediction date is always in the future at store time (scan filter ensures
 *     all markets have endDate > now + 12h), so actuals aren't available yet.
 *
 *   PHASE 2 — REDEEM (start of each scan):
 *     redeemPendingPredictions()
 *     For each stored prediction whose date is now in the past, fetches the actual
 *     daily max temperature from Open-Meteo archive (lightweight single-day query,
 *     no pre-populated cache required), records the source error, removes the entry.
 *
 * Why the original approach didn't work:
 *   market.date = endDate.split('T')[0] — always a future date for any market
 *   surviving the scan's hoursToEnd > 12 filter.  market.date < today is
 *   structurally never true, so recordFromSources was never called.
 *
 * Env vars:
 *   WEATHERCLAW_STATE_DIR   - state directory (default: dashboard/state)
 *   WEIGHT_MIN_SAMPLES      - minimum outcomes before using learned weight (default 10)
 *   WEIGHT_WINDOW           - rolling window size per source (default 50)
 */

'use strict';

const fs = require('fs');
const path = require('path');
const axios = require('axios');

const STATE_DIR = process.env.WEATHERCLAW_STATE_DIR || path.join(__dirname, '..', 'state');
const STATE_FILE = path.join(STATE_DIR, 'source-weights.json');
const PENDING_FILE = path.join(STATE_DIR, 'pending-predictions.json');

const MIN_SAMPLES = Number(process.env.WEIGHT_MIN_SAMPLES) > 0
  ? Number(process.env.WEIGHT_MIN_SAMPLES)
  : 10;
const WINDOW = Number(process.env.WEIGHT_WINDOW) > 0
  ? Number(process.env.WEIGHT_WINDOW)
  : 50;

// Open-Meteo archive — 5-7 day lag before data is available
const ARCHIVE_API = 'https://archive-api.open-meteo.com/v1/archive';
// Only attempt redemption for dates older than this many days (archive lag buffer)
const ARCHIVE_LAG_DAYS = Number(process.env.WEIGHT_ARCHIVE_LAG_DAYS) > 0
  ? Number(process.env.WEIGHT_ARCHIVE_LAG_DAYS)
  : 2;
// Max redemption calls per scan (limits extra API overhead)
const REDEEM_BUDGET = Number(process.env.WEIGHT_REDEEM_BUDGET) > 0
  ? Number(process.env.WEIGHT_REDEEM_BUDGET)
  : 5;

// ─── Persistence helpers ──────────────────────────────────────────────────────

function _loadData() {
  try {
    if (fs.existsSync(STATE_FILE)) return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch (_) { /* corrupt or missing — start fresh */ }
  return { sources: {}, lastUpdated: null };
}

function _saveData(data) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(data, null, 2));
  } catch (e) {
    console.error('[weight-learner] save failed:', e.message);
  }
}

function _loadPending() {
  try {
    if (fs.existsSync(PENDING_FILE)) return JSON.parse(fs.readFileSync(PENDING_FILE, 'utf8'));
  } catch (_) {}
  return [];
}

function _savePending(list) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.writeFileSync(PENDING_FILE, JSON.stringify(list, null, 2));
  } catch (e) {
    console.error('[weight-learner] pending save failed:', e.message);
  }
}

// ─── Core recording ──────────────────────────────────────────────────────────

function recordSourceOutcome(sourceName, predictedTempC, actualTempC, meta = {}) {
  if (!sourceName || !Number.isFinite(predictedTempC) || !Number.isFinite(actualTempC)) return;

  const data = _loadData();
  if (!data.sources[sourceName]) {
    data.sources[sourceName] = { outcomes: [], mae: null, count: 0 };
  }

  const entry = data.sources[sourceName];
  const absError = Math.abs(predictedTempC - actualTempC);

  entry.outcomes.push({
    predictedC: Math.round(predictedTempC * 10) / 10,
    actualC: Math.round(actualTempC * 10) / 10,
    absError: Math.round(absError * 100) / 100,
    city: meta.city || null,
    date: meta.date || null,
    ts: new Date().toISOString()
  });

  if (entry.outcomes.length > WINDOW) {
    entry.outcomes = entry.outcomes.slice(-WINDOW);
  }

  const errors = entry.outcomes.map(o => o.absError);
  entry.mae = Math.round((errors.reduce((a, b) => a + b, 0) / errors.length) * 1000) / 1000;
  entry.count = entry.outcomes.length;

  data.lastUpdated = new Date().toISOString();
  _saveData(data);
}

// ─── Phase 1: Store predictions ───────────────────────────────────────────────

/**
 * Store per-source temperature predictions for a market being scanned now.
 * The actual temperature for `date` isn't known yet; it will be looked up
 * at a future scan once the date has passed (see redeemPendingPredictions).
 *
 * @param {string} city         - resolved city key (e.g. 'dallas')
 * @param {string} date         - market date 'YYYY-MM-DD'
 * @param {Array}  rawSources   - ensemble.rawSources array
 * @param {number} lat          - city latitude (for archive fetch at redemption)
 * @param {number} lon          - city longitude
 */
function storePrediction(city, date, rawSources, lat, lon) {
  if (!city || !date || !Array.isArray(rawSources) || rawSources.length === 0) return;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;

  const predictions = {};
  for (const src of rawSources) {
    const temp = src?.forecast?.maxTemp ?? src?.forecast?.avgTemp;
    if (Number.isFinite(temp)) predictions[src.name] = Math.round(temp * 10) / 10;
  }
  if (Object.keys(predictions).length === 0) return;

  const pending = _loadPending();
  // Dedupe: one entry per city+date (last write wins)
  const filtered = pending.filter(p => !(p.city === city && p.date === date));
  filtered.push({ city, date, lat, lon, predictions, storedAt: new Date().toISOString() });
  _savePending(filtered);
}

// ─── Phase 2: Redeem predictions once dates are in the past ──────────────────

/**
 * Fetch actual daily max temperature for a single date from Open-Meteo archive.
 * Returns null on any failure (network, no data, archive lag).
 *
 * @param {number} lat
 * @param {number} lon
 * @param {string} date  'YYYY-MM-DD'
 * @returns {Promise<number|null>}
 */
async function _fetchActualMaxTemp(lat, lon, date) {
  try {
    const resp = await axios.get(ARCHIVE_API, {
      params: {
        latitude: lat,
        longitude: lon,
        start_date: date,
        end_date: date,
        daily: 'temperature_2m_max',
        timezone: 'auto'
      },
      timeout: 8000
    });
    const daily = resp?.data?.daily;
    if (!daily?.temperature_2m_max?.[0]) return null;
    const t = daily.temperature_2m_max[0];
    return Number.isFinite(t) ? t : null;
  } catch (_) {
    return null;
  }
}

/**
 * Redeem stored predictions whose dates are now in the past.
 * Called once at the start of each scan.
 *
 * For each eligible entry:
 *   1. Fetches actual max temp from Open-Meteo archive
 *   2. Records source errors in source-weights.json
 *   3. Removes the entry from pending-predictions.json
 *
 * Capped at REDEEM_BUDGET entries per scan to limit API overhead.
 * Entries whose archive fetch fails are kept and retried next scan.
 *
 * @returns {Promise<object>} diagnostics
 */
async function redeemPendingPredictions() {
  const pending = _loadPending();
  const today = new Date();
  // Subtract ARCHIVE_LAG_DAYS to avoid fetching before archive is populated
  const cutoffDate = new Date(today);
  cutoffDate.setDate(cutoffDate.getDate() - ARCHIVE_LAG_DAYS);
  const cutoffStr = cutoffDate.toISOString().split('T')[0];

  const eligible = pending.filter(p => p.date < cutoffStr);
  const notYetEligible = pending.filter(p => p.date >= cutoffStr);

  const toProcess = eligible.slice(0, REDEEM_BUDGET);
  const remainder = eligible.slice(REDEEM_BUDGET); // over budget — carry forward

  let redeemed = 0;
  let archiveMisses = 0;
  const stillPending = [...notYetEligible, ...remainder];

  for (const entry of toProcess) {
    const actualTempC = await _fetchActualMaxTemp(entry.lat, entry.lon, entry.date);
    if (actualTempC === null) {
      archiveMisses++;
      stillPending.push(entry); // retry next scan
      continue;
    }
    for (const [sourceName, predictedC] of Object.entries(entry.predictions)) {
      recordSourceOutcome(sourceName, predictedC, actualTempC, {
        city: entry.city,
        date: entry.date
      });
    }
    redeemed++;
  }

  _savePending(stillPending);

  const result = {
    pendingTotal: pending.length,
    eligibleForRedemption: eligible.length,
    processed: toProcess.length,
    redeemed,
    archiveMisses,
    overBudget: remainder.length,
    cutoffDate: cutoffStr
  };

  console.log(
    `[WEIGHT-LEARN] pending=${result.pendingTotal} eligible=${result.eligibleForRedemption}` +
    ` redeemed=${result.redeemed} archiveMisses=${result.archiveMisses}` +
    ` overBudget=${result.overBudget}`
  );

  return result;
}

// ─── Weight derivation ───────────────────────────────────────────────────────

function getLearnedWeights(fallbackWeights = {}) {
  const data = _loadData();
  const raw = {};

  for (const [name, fallback] of Object.entries(fallbackWeights)) {
    const entry = data.sources[name];
    if (entry && entry.count >= MIN_SAMPLES && entry.mae > 0) {
      raw[name] = 1 / entry.mae;
    } else {
      raw[name] = fallback;
    }
  }

  const total = Object.values(raw).reduce((a, b) => a + b, 0);
  if (total <= 0) return { ...fallbackWeights };

  const result = {};
  for (const [name, w] of Object.entries(raw)) {
    result[name] = Math.round((w / total) * 10000) / 10000;
  }
  return result;
}

// ─── Diagnostics ─────────────────────────────────────────────────────────────

function getWeightsDiagnostics(fallbackWeights = {}) {
  const data = _loadData();
  const pending = _loadPending();
  const learned = getLearnedWeights(fallbackWeights);
  const perSource = {};

  for (const [name, fallback] of Object.entries(fallbackWeights)) {
    const entry = data.sources[name] || { mae: null, count: 0 };
    const isLearned = entry.count >= MIN_SAMPLES && entry.mae != null && entry.mae > 0;
    perSource[name] = {
      mae: entry.mae,
      count: entry.count,
      learnedWeight: learned[name] ?? null,
      fallbackWeight: fallback,
      isLearned,
      sampleStatus: entry.count === 0
        ? 'no_data'
        : entry.count < MIN_SAMPLES
          ? `insufficient (${entry.count}/${MIN_SAMPLES})`
          : 'learned'
    };
  }

  return {
    perSource,
    minSamplesThreshold: MIN_SAMPLES,
    window: WINDOW,
    lastUpdated: data.lastUpdated,
    learnedSourceCount: Object.values(perSource).filter(s => s.isLearned).length,
    totalSourceCount: Object.keys(perSource).length,
    pendingPredictions: pending.length,
    archiveLagDays: ARCHIVE_LAG_DAYS,
    redeemBudget: REDEEM_BUDGET
  };
}

// ─── Legacy archive lookup (kept for backward compat) ────────────────────────

function lookupActualTemp(archiveCache, cityKey, date) {
  if (!archiveCache || !cityKey || !date) return null;
  const data = archiveCache[cityKey];
  if (!data?.dates || !data?.dailyMaxC) return null;
  const idx = data.dates.indexOf(date);
  if (idx < 0) return null;
  const t = data.dailyMaxC[idx];
  return Number.isFinite(t) ? t : null;
}

module.exports = {
  recordSourceOutcome,
  storePrediction,
  redeemPendingPredictions,
  getLearnedWeights,
  getWeightsDiagnostics,
  lookupActualTemp
};
