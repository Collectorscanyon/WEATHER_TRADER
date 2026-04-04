#!/usr/bin/env node
/**
 * City Temperature Bias Tracker
 *
 * Records forecast temperatures at scan time. Once a market date passes,
 * fetches the actual daily max from Open-Meteo archive and computes the
 * forecast error (bias = forecast − actual).
 *
 * Over time this builds a per-city correction table that is applied to the
 * ensemble forecast BEFORE edge calculation, replacing / augmenting the
 * hardcoded STATION_OFFSETS with learned values.
 *
 * Pipeline:
 *   scan() → storePrediction(city, date, forecastMaxC, lat, lon)
 *   scan() start → redeemPendingPredictions()  (fetches actuals for past dates)
 *   calcEdge() → getBiasCorrection(city)  → adjustedTemp = forecastTemp - meanBias
 */

'use strict';

const fs    = require('fs');
const path  = require('path');
const axios = require('axios');

const STATE_DIR = process.env.WEATHERCLAW_STATE_DIR || path.join(__dirname, '..', 'state');
const BIAS_FILE = path.join(STATE_DIR, 'temp-bias.json');

// Minimum samples before we trust the learned bias over the prior (station offset)
const MIN_SAMPLES_FOR_LEARNED_BIAS = 5;
// Rolling window — only last N resolved samples used for bias calculation
const ROLLING_WINDOW = 30;
// Maximum correction we'll ever apply (°C) — safety clamp
const MAX_CORRECTION_C = 3.5;
// How many days to look back when fetching the actual temperature
const FETCH_LOOKBACK_DAYS = 7;
// Minimum hours after market date before we attempt to fetch actual temp
// (give Open-Meteo time to ingest the day's data)
const REDEEM_AFTER_HOURS = 26;

// ─── persistence ─────────────────────────────────────────────────────────────

function load() {
  try {
    if (fs.existsSync(BIAS_FILE)) return JSON.parse(fs.readFileSync(BIAS_FILE, 'utf8'));
  } catch (e) { /* start fresh */ }
  return { pending: [], cities: {}, meta: { totalResolved: 0, lastRedeemAt: null } };
}

function save(data) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.writeFileSync(BIAS_FILE, JSON.stringify(data, null, 2));
  } catch (e) {
    console.error('[bias-tracker] save error:', e.message);
  }
}

// ─── store a prediction ───────────────────────────────────────────────────────

/**
 * Record a forecast temperature for a future market date.
 * Idempotent: calling again for the same (city, date) updates the forecast.
 *
 * @param {string} city          - normalized city key, e.g. 'london'
 * @param {string} date          - ISO date string, e.g. '2026-04-05'
 * @param {number} forecastMaxC  - ensemble forecast daily max temp (°C)
 * @param {number} lat
 * @param {number} lon
 * @param {string[]} sources     - source names that contributed (for diagnostics)
 */
function storePrediction(city, date, forecastMaxC, lat, lon, sources = []) {
  if (!city || !date || !Number.isFinite(forecastMaxC)) return;
  const data = load();

  // De-duplicate: one pending entry per (city, date)
  const idx = data.pending.findIndex(p => p.city === city && p.date === date);
  const entry = {
    city,
    date,
    forecastMaxC: Math.round(forecastMaxC * 100) / 100,
    lat,
    lon,
    sources,
    storedAt: new Date().toISOString()
  };

  if (idx >= 0) {
    data.pending[idx] = entry; // overwrite with fresher forecast
  } else {
    data.pending.push(entry);
    // Cap pending list — don't accumulate unbounded entries for forgotten markets
    if (data.pending.length > 500) data.pending = data.pending.slice(-500);
  }

  save(data);
}

// ─── fetch actual temperature ─────────────────────────────────────────────────

async function fetchActualMaxTemp(lat, lon, date) {
  try {
    const res = await axios.get('https://archive-api.open-meteo.com/v1/archive', {
      params: {
        latitude:   lat,
        longitude:  lon,
        start_date: date,
        end_date:   date,
        daily:      'temperature_2m_max',
        timezone:   'auto'
      },
      timeout: 15000
    });
    const maxTemps = res?.data?.daily?.temperature_2m_max;
    if (Array.isArray(maxTemps) && Number.isFinite(maxTemps[0])) {
      return maxTemps[0];
    }
    return null;
  } catch (e) {
    return null;
  }
}

// ─── redeem pending predictions ───────────────────────────────────────────────

/**
 * For each pending prediction whose market date has passed (by REDEEM_AFTER_HOURS),
 * fetch the actual daily max temp and compute the forecast error.
 * Call once per scan cycle.
 *
 * @returns {{ redeemed: number, failed: number, skipped: number }}
 */
async function redeemPendingPredictions() {
  const data = load();
  if (!data.pending.length) return { redeemed: 0, failed: 0, skipped: 0 };

  const nowMs  = Date.now();
  const stats  = { redeemed: 0, failed: 0, skipped: 0 };
  const stillPending = [];

  for (const p of data.pending) {
    // Check if enough time has passed since the market date
    const marketEndMs = new Date(p.date + 'T23:59:59Z').getTime();
    const hoursElapsed = (nowMs - marketEndMs) / 3_600_000;

    if (hoursElapsed < REDEEM_AFTER_HOURS) {
      stillPending.push(p);
      stats.skipped++;
      continue;
    }

    // Too old to have meaningful archive data (>60 days is fine but >365 we skip)
    if (hoursElapsed > 365 * 24) {
      stats.skipped++;
      continue; // drop silently
    }

    const actualMaxC = await fetchActualMaxTemp(p.lat, p.lon, p.date);

    if (!Number.isFinite(actualMaxC)) {
      // Keep in pending for next cycle (archive API may not have ingested yet)
      if (hoursElapsed < FETCH_LOOKBACK_DAYS * 24) {
        stillPending.push(p);
      }
      stats.failed++;
      continue;
    }

    // Record resolved sample
    const error = p.forecastMaxC - actualMaxC; // positive = forecast ran warm
    if (!data.cities[p.city]) {
      data.cities[p.city] = { samples: [], meanError: 0, stdError: 0, sampleCount: 0, lastUpdated: null };
    }
    const cityRec = data.cities[p.city];
    cityRec.samples.push({
      date:          p.date,
      forecastMaxC:  p.forecastMaxC,
      actualMaxC:    Math.round(actualMaxC * 100) / 100,
      error:         Math.round(error * 100) / 100,
      sources:       p.sources,
      resolvedAt:    new Date().toISOString()
    });

    // Keep rolling window
    if (cityRec.samples.length > ROLLING_WINDOW) {
      cityRec.samples = cityRec.samples.slice(-ROLLING_WINDOW);
    }

    // Recompute stats
    const errors = cityRec.samples.map(s => s.error);
    const meanError = errors.reduce((a, b) => a + b, 0) / errors.length;
    const variance  = errors.reduce((a, b) => a + (b - meanError) ** 2, 0) / errors.length;
    cityRec.meanError    = Math.round(meanError * 1000) / 1000;
    cityRec.stdError     = Math.round(Math.sqrt(variance) * 1000) / 1000;
    cityRec.sampleCount  = cityRec.samples.length;
    cityRec.lastUpdated  = new Date().toISOString();

    data.meta.totalResolved++;
    stats.redeemed++;

    console.error(`[bias-tracker] ✓ ${p.city} ${p.date}: forecast=${p.forecastMaxC}°C actual=${actualMaxC}°C err=${error.toFixed(2)}°C | city bias now ${cityRec.meanError.toFixed(2)}°C (n=${cityRec.sampleCount})`);
  }

  data.pending = stillPending;
  data.meta.lastRedeemAt = new Date().toISOString();
  save(data);

  return stats;
}

// ─── get bias correction ──────────────────────────────────────────────────────

/**
 * Returns the temperature correction to SUBTRACT from the ensemble forecast.
 * A positive correction means our forecast runs warm → we subtract to align.
 *
 * @param {string} city - normalized city key
 * @returns {{ correction: number, source: 'learned'|'prior'|'none', sampleCount: number, meanError: number }}
 */
function getBiasCorrection(city, priorOffset = 0) {
  if (!city) return { correction: priorOffset, source: 'prior', sampleCount: 0, meanError: 0 };

  const data = load();
  const rec  = data.cities[String(city).toLowerCase()];

  if (!rec || rec.sampleCount < MIN_SAMPLES_FOR_LEARNED_BIAS) {
    // Not enough data — fall back to the hardcoded station prior
    return {
      correction:   priorOffset,
      source:       'prior',
      sampleCount:  rec?.sampleCount || 0,
      meanError:    rec?.meanError || 0,
      stdError:     rec?.stdError || 0
    };
  }

  // Blend learned and prior when sample count is low-moderate
  // At 5 samples: 20% learned, 80% prior
  // At 20+ samples: 100% learned
  const learnedWeight = Math.min(1, (rec.sampleCount - MIN_SAMPLES_FOR_LEARNED_BIAS) / 15);
  const blended = learnedWeight * rec.meanError + (1 - learnedWeight) * priorOffset;
  const clamped = Math.max(-MAX_CORRECTION_C, Math.min(MAX_CORRECTION_C, blended));

  return {
    correction:   Math.round(clamped * 1000) / 1000,
    source:       rec.sampleCount >= 20 ? 'learned' : 'blended',
    learnedWeight: Math.round(learnedWeight * 100),
    sampleCount:  rec.sampleCount,
    meanError:    rec.meanError,
    stdError:     rec.stdError
  };
}

// ─── summary ─────────────────────────────────────────────────────────────────

/**
 * Returns a summary table of all city bias data (for dashboard display).
 */
function getSummary() {
  const data = load();
  const table = {};
  for (const [city, rec] of Object.entries(data.cities)) {
    table[city] = {
      meanError:   rec.meanError,
      stdError:    rec.stdError,
      sampleCount: rec.sampleCount,
      lastUpdated: rec.lastUpdated,
      recentSamples: rec.samples.slice(-5).map(s => ({
        date: s.date,
        forecastMaxC: s.forecastMaxC,
        actualMaxC:   s.actualMaxC,
        error:        s.error
      }))
    };
  }
  return {
    cities:           table,
    totalResolved:    data.meta.totalResolved,
    pendingCount:     data.pending.length,
    lastRedeemAt:     data.meta.lastRedeemAt
  };
}

module.exports = {
  storePrediction,
  redeemPendingPredictions,
  getBiasCorrection,
  getSummary,
  load,
  save
};
