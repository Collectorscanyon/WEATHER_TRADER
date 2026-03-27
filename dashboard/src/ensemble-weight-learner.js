/**
 * Ensemble Weight Learner — Pass 2
 *
 * Replaces hardcoded ENSEMBLE_BASE_WEIGHTS with weights derived from
 * measured per-source forecast accuracy (MAE against actual temperatures).
 *
 * Design:
 *   - Records absolute error per source when actual temperatures are available
 *     (looked up from the historical archive cache for past-dated markets)
 *   - Derives weights via inverse-MAE normalisation
 *   - Falls back to caller-supplied base weights per-source when sample count
 *     is below MIN_SAMPLES_FOR_LEARNING (no all-or-nothing flip)
 *   - Persists state to WEATHERCLAW_STATE_DIR/source-weights.json
 *
 * Env vars:
 *   WEATHERCLAW_STATE_DIR   - state directory (default: dashboard/state)
 *   WEIGHT_MIN_SAMPLES      - minimum outcomes before using learned weight (default 10)
 *   WEIGHT_WINDOW           - rolling window size per source (default 50)
 */

'use strict';

const fs = require('fs');
const path = require('path');

const STATE_DIR = process.env.WEATHERCLAW_STATE_DIR || path.join(__dirname, '..', 'state');
const STATE_FILE = path.join(STATE_DIR, 'source-weights.json');

const MIN_SAMPLES = Number(process.env.WEIGHT_MIN_SAMPLES) > 0
  ? Number(process.env.WEIGHT_MIN_SAMPLES)
  : 10;
const WINDOW = Number(process.env.WEIGHT_WINDOW) > 0
  ? Number(process.env.WEIGHT_WINDOW)
  : 50;

// ─── Persistence ─────────────────────────────────────────────────────────────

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

// ─── Core recording ──────────────────────────────────────────────────────────

/**
 * Record a single source outcome (predicted vs actual temperature in °C).
 *
 * @param {string} sourceName     - e.g. 'ECMWF', 'Open-Meteo', 'NOAA'
 * @param {number} predictedTempC - source's predicted max/avg temp
 * @param {number} actualTempC    - observed actual temperature
 * @param {object} [meta]         - { city, date } for auditing
 */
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

  // Rolling window
  if (entry.outcomes.length > WINDOW) {
    entry.outcomes = entry.outcomes.slice(-WINDOW);
  }

  // Recompute MAE over window
  const errors = entry.outcomes.map(o => o.absError);
  entry.mae = Math.round((errors.reduce((a, b) => a + b, 0) / errors.length) * 1000) / 1000;
  entry.count = entry.outcomes.length;

  data.lastUpdated = new Date().toISOString();
  _saveData(data);
}

/**
 * Record outcomes for multiple sources at once against a single actual temp.
 * Sources that lack a valid maxTemp/avgTemp are silently skipped.
 *
 * @param {Array}  rawSources   - ensemble rawSources array (each has .name, .forecast)
 * @param {number} actualTempC  - actual daily max temperature in °C
 * @param {object} [meta]       - { city, date }
 */
function recordFromSources(rawSources, actualTempC, meta = {}) {
  if (!Array.isArray(rawSources) || !Number.isFinite(actualTempC)) return;
  for (const src of rawSources) {
    const predicted = src?.forecast?.maxTemp ?? src?.forecast?.avgTemp;
    if (Number.isFinite(predicted)) {
      recordSourceOutcome(src.name, predicted, actualTempC, meta);
    }
  }
}

// ─── Weight derivation ───────────────────────────────────────────────────────

/**
 * Derive ensemble weights from recorded MAE data.
 *
 * For each source:
 *   - count >= MIN_SAMPLES → weight = 1 / MAE (learned, inverse-MAE)
 *   - count <  MIN_SAMPLES → weight = fallbackWeights[source] (not enough data yet)
 *
 * All weights are normalised to sum to 1.0 across the sources present in
 * fallbackWeights (so callers get a drop-in replacement for ENSEMBLE_BASE_WEIGHTS).
 *
 * @param {object} fallbackWeights  - e.g. ENSEMBLE_BASE_WEIGHTS
 * @returns {object}                - { [sourceName]: weight } summing to 1.0
 */
function getLearnedWeights(fallbackWeights = {}) {
  const data = _loadData();
  const raw = {};

  for (const [name, fallback] of Object.entries(fallbackWeights)) {
    const entry = data.sources[name];
    if (entry && entry.count >= MIN_SAMPLES && entry.mae > 0) {
      raw[name] = 1 / entry.mae; // inverse-MAE: lower error → higher weight
    } else {
      raw[name] = fallback; // not enough data — keep base weight
    }
  }

  // Normalise so weights sum to 1.0
  const total = Object.values(raw).reduce((a, b) => a + b, 0);
  if (total <= 0) return { ...fallbackWeights };

  const result = {};
  for (const [name, w] of Object.entries(raw)) {
    result[name] = Math.round((w / total) * 10000) / 10000;
  }
  return result;
}

// ─── Diagnostics ─────────────────────────────────────────────────────────────

/**
 * Returns per-source diagnostics for scan output / API exposure.
 *
 * @param {object} fallbackWeights
 * @returns {object}
 */
function getWeightsDiagnostics(fallbackWeights = {}) {
  const data = _loadData();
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
    totalSourceCount: Object.keys(perSource).length
  };
}

// ─── Historical archive lookup (pure, no I/O) ────────────────────────────────

/**
 * Look up the actual daily max temperature for a city/date from an already-loaded
 * historical archive cache. Returns null when not found.
 *
 * @param {object} archiveCache  - from historicalArchive.loadCache()
 * @param {string} cityKey       - e.g. 'dallas', 'nyc'
 * @param {string} date          - 'YYYY-MM-DD'
 * @returns {number|null}        - max temp in °C, or null
 */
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
  recordFromSources,
  getLearnedWeights,
  getWeightsDiagnostics,
  lookupActualTemp
};
