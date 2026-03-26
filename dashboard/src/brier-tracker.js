#!/usr/bin/env node
/**
 * Brier Score Tracker + Self-Calibration
 * 
 * After every resolution, stores forecast prob vs actual outcome.
 * Computes running Brier score per city and applies bias correction.
 * 
 * Brier Score = (forecast_prob - outcome)^2
 * Lower is better. 0 = perfect, 0.25 = coin flip.
 */

const fs = require('fs');
const path = require('path');

const STATE_DIR = process.env.WEATHERCLAW_STATE_DIR || path.join(__dirname, '..', 'state');
const BRIER_FILE = path.join(STATE_DIR, 'brier-scores.json');

function loadBrierData() {
  try {
    if (fs.existsSync(BRIER_FILE)) {
      return JSON.parse(fs.readFileSync(BRIER_FILE, 'utf8'));
    }
  } catch (e) { /* ignore */ }
  return { cities: {}, global: { totalScore: 0, count: 0, lastUpdated: null } };
}

function saveBrierData(data) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.writeFileSync(BRIER_FILE, JSON.stringify(data, null, 2));
  } catch (e) {
    console.error('Failed to save Brier data:', e.message);
  }
}

/**
 * Record a resolved trade outcome.
 * 
 * @param {string} city - city key
 * @param {number} forecastProb - model probability (0-1)
 * @param {number} outcome - 1 if YES won, 0 if NO won
 * @param {object} meta - additional context
 */
function recordOutcome(city, forecastProb, outcome, meta = {}) {
  const data = loadBrierData();
  const cityKey = String(city || 'unknown').toLowerCase();

  if (!data.cities[cityKey]) {
    data.cities[cityKey] = {
      outcomes: [],
      totalBrier: 0,
      count: 0,
      runningBrier: 0,
      bias: 0,        // positive = overconfident, negative = underconfident
      lastUpdated: null
    };
  }

  const cityData = data.cities[cityKey];
  const brier = (forecastProb - outcome) ** 2;

  // Keep last 100 outcomes for rolling window
  cityData.outcomes.push({
    forecastProb,
    outcome,
    brier,
    timestamp: new Date().toISOString(),
    marketId: meta.marketId || null,
    direction: meta.direction || null,
    method: meta.method || null
  });
  if (cityData.outcomes.length > 100) {
    cityData.outcomes = cityData.outcomes.slice(-100);
  }

  // Update running stats
  cityData.totalBrier += brier;
  cityData.count += 1;
  cityData.runningBrier = cityData.totalBrier / cityData.count;

  // Compute bias: mean(forecastProb - outcome)
  // Positive = overconfident (predicted higher than actual)
  // Negative = underconfident
  const recentOutcomes = cityData.outcomes.slice(-30);
  if (recentOutcomes.length >= 5) {
    const meanForecast = recentOutcomes.reduce((s, o) => s + o.forecastProb, 0) / recentOutcomes.length;
    const meanOutcome = recentOutcomes.reduce((s, o) => s + o.outcome, 0) / recentOutcomes.length;
    cityData.bias = meanForecast - meanOutcome;
  }

  cityData.lastUpdated = new Date().toISOString();

  // Update global
  data.global.totalBrier += brier;
  data.global.count += 1;
  data.global.lastUpdated = new Date().toISOString();

  saveBrierData(data);

  return { brier, runningBrier: cityData.runningBrier, bias: cityData.bias, count: cityData.count };
}

/**
 * Get calibration adjustment for a city.
 * Returns a probability correction to apply to future forecasts.
 */
function getCalibrationAdjustment(city) {
  const data = loadBrierData();
  const cityKey = String(city || 'unknown').toLowerCase();
  const cityData = data.cities[cityKey];

  if (!cityData || cityData.count < 5) {
    return { correction: 0, confidence: 'low', samples: cityData?.count || 0, brier: null };
  }

  // Correction: subtract bias from future forecasts
  // If bias is positive (overconfident), reduce probability
  // If bias is negative (underconfident), increase probability
  const correction = -cityData.bias;

  // Clamp correction to ±15%
  const clampedCorrection = Math.max(-0.15, Math.min(0.15, correction));

  const confidence = cityData.count >= 20 ? 'high' : cityData.count >= 10 ? 'medium' : 'low';

  return {
    correction: clampedCorrection,
    rawBias: cityData.bias,
    confidence,
    samples: cityData.count,
    brier: cityData.runningBrier
  };
}

/**
 * Get global Brier score summary.
 */
function getGlobalBrier() {
  const data = loadBrierData();
  const globalBrier = data.global.count > 0 ? data.global.totalBrier / data.global.count : null;

  const cityScores = {};
  for (const [city, cityData] of Object.entries(data.cities)) {
    if (cityData.count >= 3) {
      cityScores[city] = {
        brier: cityData.runningBrier,
        count: cityData.count,
        bias: cityData.bias,
        lastUpdated: cityData.lastUpdated
      };
    }
  }

  return {
    globalBrier,
    totalOutcomes: data.global.count,
    cities: cityScores,
    lastUpdated: data.global.lastUpdated
  };
}

/**
 * Apply calibration to a forecast probability.
 */
function calibrateProbability(city, rawProb) {
  const adj = getCalibrationAdjustment(city);
  const calibrated = Math.max(0.01, Math.min(0.99, rawProb + adj.correction));
  return {
    rawProb,
    calibratedProb: calibrated,
    correction: adj.correction,
    calibrationConfidence: adj.confidence,
    calibrationSamples: adj.samples,
    brier: adj.brier
  };
}

module.exports = {
  recordOutcome,
  getCalibrationAdjustment,
  getGlobalBrier,
  calibrateProbability,
  loadBrierData,
  saveBrierData
};
