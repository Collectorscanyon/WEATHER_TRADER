#!/usr/bin/env node
/**
 * GFS Ensemble Forecaster — Real 31-member probability engine
 * 
 * Uses Open-Meteo's GFS ensemble (ncep_gefs025) to compute
 * exact bucket probabilities for Polymarket weather contracts.
 * 
 * This is what the top-performing weather bots use.
 */

const axios = require('axios');

const ENSEMBLE_MEMBER_COUNT = 31; // 30 perturbed + 1 control

/**
 * Fetch GFS ensemble temperatures for a location and date.
 * Returns array of { member, maxTempC, minTempC } for each ensemble member.
 */

// Simple in-memory cache for ensemble data (15 min TTL)
const ensembleCache = new Map();
const ENSEMBLE_CACHE_TTL = 15 * 60 * 1000;

// Rate limit tracking
let lastEnsembleCall = 0;
const MIN_ENSEMBLE_INTERVAL = 2000; // 2 seconds between calls

async function fetchGFSEnsemble(lat, lon, targetDate, opts = {}) {
  const timeout = opts.timeout || 12000;
  const cacheKey = `${lat.toFixed(2)},${lon.toFixed(2)}:${targetDate}`;
  
  // Check cache
  const cached = ensembleCache.get(cacheKey);
  if (cached && (Date.now() - cached.time) < ENSEMBLE_CACHE_TTL) {
    return cached.data;
  }
  
  // Rate limit: wait between calls
  const sinceLast = Date.now() - lastEnsembleCall;
  if (sinceLast < MIN_ENSEMBLE_INTERVAL) {
    await new Promise(r => setTimeout(r, MIN_ENSEMBLE_INTERVAL - sinceLast));
  }
  
  try {
    lastEnsembleCall = Date.now();
    const res = await axios.get('https://ensemble-api.open-meteo.com/v1/ensemble', {
      params: {
        latitude: lat,
        longitude: lon,
        hourly: 'temperature_2m',
        models: 'gfs_seamless',   // REQUIRED: without this the API returns only the deterministic run (1 member, not 31)
        forecast_days: Math.min(7, opts.forecastDays || 7),
        timezone: 'auto'
      },
      timeout
    });

    const hourly = res?.data?.hourly;
    if (!hourly?.time) return { success: false, reason: 'no_hourly_data' };

    // Target date as YYYY-MM-DD
    const targetDay = typeof targetDate === 'string' ? targetDate : targetDate.toISOString().split('T')[0];
    
    // Find indices for the target date
    const indices = [];
    for (let i = 0; i < hourly.time.length; i++) {
      if (hourly.time[i].startsWith(targetDay)) indices.push(i);
    }
    if (indices.length === 0) return { success: false, reason: 'date_not_in_range' };

    // Extract per-member temps for target date
    const members = [];
    // Control run (member 0)
    const controlTemps = indices.map(i => hourly.temperature_2m[i]).filter(Number.isFinite);
    if (controlTemps.length > 0) {
      members.push({
        member: 0,
        label: 'control',
        temps: controlTemps,
        maxTempC: Math.max(...controlTemps),
        minTempC: Math.min(...controlTemps),
        meanTempC: controlTemps.reduce((a, b) => a + b, 0) / controlTemps.length
      });
    }

    // Perturbed members (1-30)
    for (let m = 1; m <= 30; m++) {
      const key = `temperature_2m_member${String(m).padStart(2, '0')}`;
      if (!hourly[key]) continue;
      const temps = indices.map(i => hourly[key][i]).filter(Number.isFinite);
      if (temps.length === 0) continue;
      members.push({
        member: m,
        label: `member${String(m).padStart(2, '0')}`,
        temps,
        maxTempC: Math.max(...temps),
        minTempC: Math.min(...temps),
        meanTempC: temps.reduce((a, b) => a + b, 0) / temps.length
      });
    }

    if (members.length === 0) return { success: false, reason: 'no_valid_members' };

    const result = {
      success: true,
      memberCount: members.length,
      members,
      targetDate: targetDay,
      controlMean: members[0]?.meanTempC ?? null
    };
    
    // Cache successful result
    ensembleCache.set(cacheKey, { time: Date.now(), data: result });
    
    return result;
  } catch (e) {
    // Handle rate limiting
    if (e?.response?.status === 429) {
      console.error(`  ⚠️ GFS rate limited for ${cacheKey} — using cache if available`);
      if (cached) return cached.data; // return stale cache on rate limit
    }
    return { success: false, reason: e.message };
  }
}

/**
 * Compute probability that the daily max temp falls within [lowC, highC]
 * using raw ensemble member counts.
 */
function ensembleRangeProbability(members, lowC, highC, metric = 'maxTempC') {
  if (!members?.length) return { prob: 0.5, memberCount: 0, inBucket: 0 };
  let inBucket = 0;
  for (const m of members) {
    const val = m[metric];
    if (val >= lowC && val <= highC) inBucket++;
  }
  return {
    prob: inBucket / members.length,
    memberCount: members.length,
    inBucket
  };
}

/**
 * Compute probability that daily max temp is above thresholdC.
 */
function ensembleAboveProbability(members, thresholdC, metric = 'maxTempC') {
  if (!members?.length) return { prob: 0.5, memberCount: 0, above: 0 };
  let above = 0;
  for (const m of members) {
    if (m[metric] >= thresholdC) above++;
  }
  return {
    prob: above / members.length,
    memberCount: members.length,
    above
  };
}

/**
 * Compute probability for an exact temperature (whole degree).
 * Counts members whose rounded max temp equals the target.
 */
function ensembleExactProbability(members, targetWholeDeg, metric = 'maxTempC') {
  if (!members?.length) return { prob: 0.5, memberCount: 0, exact: 0 };
  let exact = 0;
  for (const m of members) {
    const rounded = Math.round(m[metric]);
    if (rounded === targetWholeDeg) exact++;
  }
  return {
    prob: exact / members.length,
    memberCount: members.length,
    exact
  };
}

/**
 * Main probability calculator — maps market type to ensemble probability.
 * All temps in Celsius internally.
 */
function calcEnsembleProbability(ensemble, market) {
  const members = ensemble?.members;
  if (!members?.length) return { prob: 0.5, method: 'no_ensemble', memberCount: 0 };

  const metric = 'maxTempC'; // Polymarket weather = daily high

  if (market.type === 'range' || market.type === 'range_c') {
    const [min, max] = String(market.threshold).split('-').map(Number);
    let minC, maxC;
    if (market.type === 'range_c') {
      // Threshold is already in Celsius — do NOT convert
      minC = min; maxC = max;
    } else if (Array.isArray(market.tempC) && market.tempC.length >= 2) {
      // Pre-computed Celsius from template (most reliable)
      minC = market.tempC[0]; maxC = market.tempC[1];
    } else {
      // Default: assume Fahrenheit (US markets)
      minC = fahrenheitToCelsius(min); maxC = fahrenheitToCelsius(max);
    }
    const result = ensembleRangeProbability(members, minC, maxC, metric);
    return { ...result, method: 'ensemble_range', rangeC: [minC, maxC] };
  }

  if (market.type === 'above_f') {
    const thresholdC = fahrenheitToCelsius(market.threshold);
    const result = ensembleAboveProbability(members, thresholdC, metric);
    return { ...result, method: 'ensemble_above', thresholdC };
  }

  if (market.type === 'above') {
    // Threshold is already in Celsius
    const thresholdC = market.threshold;
    const result = ensembleAboveProbability(members, thresholdC, metric);
    return { ...result, method: 'ensemble_above', thresholdC };
  }

  // Default: exact temp (whole degree)
  const targetDeg = Math.round(market.threshold);
  const result = ensembleExactProbability(members, targetDeg, metric);
  return { ...result, method: 'ensemble_exact', targetDeg };
}

/**
 * Ensemble spread diagnostic — how much do members disagree?
 */
function ensembleSpread(members, metric = 'maxTempC') {
  if (!members?.length) return { spread: 0, sigma: 0, min: 0, max: 0 };
  const vals = members.map(m => m[metric]);
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  const variance = vals.reduce((sum, v) => sum + (v - mean) ** 2, 0) / vals.length;
  return {
    mean,
    sigma: Math.sqrt(variance),
    min: Math.min(...vals),
    max: Math.max(...vals),
    spread: Math.max(...vals) - Math.min(...vals)
  };
}

function fahrenheitToCelsius(f) {
  return (f - 32) * 5 / 9;
}

function celsiusToFahrenheit(c) {
  return c * 9 / 5 + 32;
}

module.exports = {
  fetchGFSEnsemble,
  ensembleRangeProbability,
  ensembleAboveProbability,
  ensembleExactProbability,
  calcEnsembleProbability,
  ensembleSpread,
  fahrenheitToCelsius,
  celsiusToFahrenheit,
  ENSEMBLE_MEMBER_COUNT
};
