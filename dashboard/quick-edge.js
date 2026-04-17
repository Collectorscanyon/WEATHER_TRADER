#!/usr/bin/env node
/**
 * Quick Edge Scanner - ENSEMBLE + ML VERSION
 * 
 * Uses multi-source ensemble forecasting:
 * - ECMWF (30%) - Premium accuracy
 * - Open-Meteo (40%) - Primary backup
 * - NOAA/NWS (20%) - US cities only
 * - Xweather (5%) - premium blend when configured
 * - wttr.in (5%) - simple HTTP fallback
 * 
 * Plus ML calibration for bias correction and confidence adjustment
 * 
 * Usage: node quick-edge.js [--json] [--ml] [--tomorrow] [--focus-dates]
 */

require('dotenv').config({ quiet: true });
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname);
const STATE_DIR = path.join(ROOT, 'state');
const CALIBRATION_FILE = path.join(STATE_DIR, 'confidence-calibration.json');
// 30-minute success cache: forecasts don't meaningfully change in 10 min and this
// cuts Open-Meteo calls by 3× compared to the old 10-min TTL.
const FORECAST_CACHE_TTL_MS = Math.max(0, Number(process.env.FORECAST_CACHE_TTL_MS || 1800000));
const forecastCache = new Map();

// Open-Meteo concurrency limiter — max 3 parallel requests to avoid HTTP 429 rate limits.
// Uses a simple semaphore; no npm dependencies required.
const OPEN_METEO_CONCURRENCY = 3;
let _omActive = 0;
const _omQueue = [];
function openMeteoThrottle(fn) {
  return new Promise((resolve, reject) => {
    const run = async () => {
      _omActive++;
      try {
        // Retry once on 429 with a 2s backoff before giving up
        let result;
        try {
          result = await fn();
        } catch (e) {
          if (e?.response?.status === 429) {
            await new Promise(r => setTimeout(r, 2000));
            result = await fn();
          } else {
            throw e;
          }
        }
        resolve(result);
      } catch (e) { reject(e); } finally {
        _omActive--;
        if (_omQueue.length > 0) _omQueue.shift()();
      }
    };
    if (_omActive < OPEN_METEO_CONCURRENCY) run();
    else _omQueue.push(run);
  });
}

// Load heuristic calibrator if available (NOT a trained ML model)
let mlForecaster = null;
try {
  mlForecaster = require('./src/ml-forecaster');
  console.log('⚠️ Heuristic calibrator loaded — this is NOT a trained ML model. Using raw ensemble weights.');
} catch (e) {
  console.warn('⚠️ Heuristic calibrator module missing — falling back to raw ensemble. No calibration applied.');
}

// P1: Real GFS ensemble forecaster + Kelly sizer + settlement mapper
let ensembleForecaster = null;
let kellySizer = null;
let settlementMapper = null;
let brierTracker = null;
let historicalArchive = null;
let minimaxRefiner = null;
let cityBiasTracker = null;
try {
  ensembleForecaster = require('./src/ensemble-forecaster');
  kellySizer = require('./src/kelly-sizer');
  settlementMapper = require('./src/settlement-mapper');
  brierTracker = require('./src/brier-tracker');
  historicalArchive = require('./src/historical-archive');
  minimaxRefiner = require('./src/minimax-refiner');
  cityBiasTracker = require('./src/city-bias-tracker');
  console.log('✅ All modules loaded: ensemble, Kelly, settlement, Brier, historical, Minimax, city-bias');
} catch (e) {
  console.warn('⚠️ Some modules missing:', e.message);
}

// Pass 1: CLOB-aware market enrichment (read-only, degrades gracefully if unavailable)
let mergedMarketView = null;
try {
  mergedMarketView = require('./src/adapters/merged-market-view');
} catch (e) {
  // CLOB enrichment unavailable — scoring falls back to Gamma-only data
}

// Pass 2: Ensemble weight learner (derived from source MAE history, degrades to base weights)
let ensembleWeightLearner = null;
try {
  ensembleWeightLearner = require('./src/ensemble-weight-learner');
} catch (e) {
  // Weight learning unavailable — ENSEMBLE_BASE_WEIGHTS used as-is
}

const ENSEMBLE_BASE_WEIGHTS = Object.freeze({
  'MET.no': 0.35,       // replaces ECMWF — free, no key, global, very accurate
  'Open-Meteo': 0.35,   // reduced from 0.40 to balance with MET.no
  NOAA: 0.20,
  Xweather: 0.05,
  'wttr.in': 0.05
});

const CITY_COORDS = {
  'ankara': { lat: 40.1281, lon: 32.9951, country: 'TR', coordSource: 'station:ESB' },
  'atlanta': { lat: 33.6407, lon: -84.4277, country: 'US', coordSource: 'station:KATL' },
  'auckland': { lat: -37.0082, lon: 174.7850, country: 'NZ', coordSource: 'station:AKL' },
  'buenos aires': { lat: -34.5592, lon: -58.4156, country: 'AR', coordSource: 'station:AEP' },
  'chicago': { lat: 41.9742, lon: -87.9073, country: 'US', coordSource: 'station:ORD' },
  'dallas': { lat: 32.8998, lon: -97.0403, country: 'US', coordSource: 'station:DFW' },
  'hong kong': { lat: 22.3080, lon: 113.9185, country: 'HK', coordSource: 'station:HKG' },
  'london': { lat: 51.4700, lon: -0.4543, country: 'UK', coordSource: 'station:LHR' },
  'lucknow': { lat: 26.7606, lon: 80.8893, country: 'IN', coordSource: 'station:LKO' },
  'miami': { lat: 25.7959, lon: -80.2870, country: 'US', coordSource: 'station:MIA' },
  'munich': { lat: 48.3538, lon: 11.7861, country: 'DE', coordSource: 'station:MUC' },
  'new york': { lat: 40.6413, lon: -73.7781, country: 'US', coordSource: 'station:JFK' },
  'new york city': { lat: 40.6413, lon: -73.7781, country: 'US', coordSource: 'station:JFK' },
  'nyc': { lat: 40.6413, lon: -73.7781, country: 'US', coordSource: 'station:JFK' },
  'paris': { lat: 49.0097, lon: 2.5479, country: 'FR', coordSource: 'station:CDG' },
  'sao paulo': { lat: -23.6261, lon: -46.6566, country: 'BR', coordSource: 'station:SBSP' },
  'seattle': { lat: 47.4502, lon: -122.3088, country: 'US', coordSource: 'station:SEA' },
  'seoul': { lat: 37.5583, lon: 126.7906, country: 'KR', coordSource: 'station:GMP' },
  'shanghai': { lat: 31.1443, lon: 121.8083, country: 'CN', coordSource: 'station:PVG' },
  'singapore': { lat: 1.3644, lon: 103.9915, country: 'SG', coordSource: 'station:SIN' },
  'sydney': { lat: -33.9399, lon: 151.1753, country: 'AU', coordSource: 'station:SYD' },
  'tel aviv': { lat: 32.0114, lon: 34.8867, country: 'IL', coordSource: 'station:TLV' },
  'tel aviv yafo': { lat: 32.0114, lon: 34.8867, country: 'IL', coordSource: 'station:TLV' },
  'tokyo': { lat: 35.5494, lon: 139.7798, country: 'JP', coordSource: 'station:HND' },
  'toronto': { lat: 43.6777, lon: -79.6248, country: 'CA', coordSource: 'station:YYZ' },
  'wellington': { lat: -41.3272, lon: 174.8051, country: 'NZ', coordSource: 'station:WLG' }
};

const CITY_ALIASES = Object.freeze({
  'new york': 'nyc',
  'new york city': 'nyc',
  'nyc': 'nyc',
  'new york ny': 'nyc',
  'sao paulo': 'sao paulo',
  'sao paulo br': 'sao paulo',
  'tel aviv yafo': 'tel aviv',
  'tel aviv': 'tel aviv',
  'tel aviv il': 'tel aviv',
  'london uk': 'london',
  'london gb': 'london',
  'london england': 'london',
  'buenos aires ar': 'buenos aires',
  'buenos aires argentina': 'buenos aires',
  'hong kong hk': 'hong kong',
  'sydney au': 'sydney',
  'sydney australia': 'sydney',
  'tokyo jp': 'tokyo',
  'tokyo japan': 'tokyo',
  'paris fr': 'paris',
  'paris france': 'paris',
  'munich de': 'munich',
  'munich germany': 'munich',
  'singapore sg': 'singapore',
  'toronto ca': 'toronto',
  'toronto canada': 'toronto',
  'seoul kr': 'seoul',
  'seoul south korea': 'seoul',
  'chicago il': 'chicago',
  'miami fl': 'miami',
  'atlanta ga': 'atlanta',
  'dallas tx': 'dallas',
  'seattle wa': 'seattle',
  'auckland nz': 'auckland',
  'wellington nz': 'wellington',
  'ankara tr': 'ankara',
  'ankara turkey': 'ankara',
  'shanghai cn': 'shanghai',
  'shanghai china': 'shanghai'
});

function normalizeCityKey(value = '') {
  return String(value || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function resolveCityCoords(city) {
  const requestedKey = normalizeCityKey(city);
  const cityKey = CITY_ALIASES[requestedKey] || requestedKey;
  const coords = CITY_COORDS[cityKey];
  if (!coords) {
    return {
      requestedCity: city,
      requestedKey,
      cityKey,
      found: false,
      coordSource: null,
      aliasApplied: requestedKey !== cityKey
    };
  }

  return {
    requestedCity: city,
    requestedKey,
    cityKey,
    found: true,
    lat: coords.lat,
    lon: coords.lon,
    country: coords.country,
    coordSource: coords.coordSource,
    aliasApplied: requestedKey !== cityKey
  };
}

function sanitizeSourceReason(error, fallback = 'request_failed') {
  if (!error || typeof error === 'string') return fallback;
  if (error.code === 'ECONNABORTED') return 'timeout';
  const status = error?.response?.status;
  if (status === 429) return 'rate_limited';
  if (Number.isFinite(status)) return `http_${status}`;
  return fallback;
}

function cloneCachedValue(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function getForecastCacheKey(providerKey, locationKey, date) {
  return `${providerKey}:${locationKey}:${date}`;
}

// Failure TTL is much shorter than success TTL — prevents cascading failures across scans.
// A rate-limited response shouldn't block retries for 10 minutes.
const FORECAST_FAILURE_CACHE_TTL_MS = 90_000; // 90 seconds

async function withForecastCache(providerKey, locationKey, date, producer) {
  if (!(FORECAST_CACHE_TTL_MS > 0)) return producer();
  const cacheKey = getForecastCacheKey(providerKey, locationKey, date);
  const now = Date.now();
  const cached = forecastCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    const cachedValue = cloneCachedValue(cached.value);
    if (cachedValue && typeof cachedValue === 'object') cachedValue.cacheHit = true;
    return cachedValue;
  }
  const value = await producer();
  // Only cache successes for the full TTL; rate-limited responses for 6h (avoid quota re-exhaustion);
  // other failures for 90s to allow recovery.
  const isSuccess = value && value.status === 'ok';
  const isRateLimit = value && value.reason === 'rate_limited';
  const ttl = isSuccess ? FORECAST_CACHE_TTL_MS :
    isRateLimit ? 6 * 60 * 60 * 1000 :  // 6 hours — don't retry Open-Meteo after daily quota hit
    FORECAST_FAILURE_CACHE_TTL_MS;
  forecastCache.set(cacheKey, { expiresAt: now + ttl, value: cloneCachedValue(value) });
  return value;
}

function roundTemp(value) {
  return Number.isFinite(value) ? Math.round(value * 10) / 10 : null;
}

function makeSourceOutcome(name, { status = 'ok', reason = null, forecast = null, provider = null, providerKey = null, cacheHit = false } = {}) {
  return {
    name,
    status,
    reason,
    provider: provider || name,
    providerKey: providerKey || sourceFieldKey(name),
    cacheHit,
    forecast,
    tempC: roundTemp(forecast?.marketTemp ?? forecast?.avgTemp),
    minTempC: roundTemp(forecast?.minTemp),
    maxTempC: roundTemp(forecast?.maxTemp),
    tempF: roundTemp(forecast?.tempF),
    minTempF: roundTemp(forecast?.minTempF),
    maxTempF: roundTemp(forecast?.maxTempF),
    matchedDate: forecast?.matchedDate || null,
    timeBasis: forecast?.timeBasis || null,
    sampleCount: Number.isFinite(forecast?.sampleCount) ? forecast.sampleCount : null
  };
}

function getECMWFPayloadFailureReason(minTempC, maxTempC) {
  if (!Number.isFinite(minTempC) || !Number.isFinite(maxTempC)) return 'missing_daily_temperatures';
  if (minTempC === 0 && maxTempC === 0) return 'invalid_zero_payload';
  return null;
}

function pickWttrForecastDay(weatherEntries = [], targetDate) {
  if (!Array.isArray(weatherEntries)) return null;
  return weatherEntries.find(day => String(day?.date || '') === String(targetDate)) || null;
}

function sourceFieldKey(name) {
  const map = {
    ECMWF: 'ecmwf',
    'Open-Meteo': 'openmeteo',
    NOAA: 'noaa',
    Xweather: 'xweather',
    'wttr.in': 'wttr'
  };
  return map[name] || normalizeCityKey(name).replace(/\s+/g, '');
}

function buildSourceDiagnostics(outcomes = []) {
  const sourceStatus = {};
  const sourceValues = {};
  const sourceReasons = {};
  const providerStatusDetails = {};
  const ensembleFailureReasons = [];

  for (const outcome of outcomes) {
    const key = sourceFieldKey(outcome.name);
    sourceStatus[key] = outcome.status;
    if (outcome.reason) sourceReasons[key] = outcome.reason;
    const value = { status: outcome.status };
    if (outcome.provider && outcome.provider !== outcome.name) value.provider = outcome.provider;
    if (outcome.reason) value.reason = outcome.reason;
    if (outcome.tempC != null) value.tempC = outcome.tempC;
    if (outcome.minTempC != null) value.minTempC = outcome.minTempC;
    if (outcome.maxTempC != null) value.maxTempC = outcome.maxTempC;
    if (outcome.tempF != null) value.tempF = outcome.tempF;
    if (outcome.minTempF != null) value.minTempF = outcome.minTempF;
    if (outcome.maxTempF != null) value.maxTempF = outcome.maxTempF;
    if (outcome.matchedDate) value.matchedDate = outcome.matchedDate;
    if (outcome.timeBasis) value.timeBasis = outcome.timeBasis;
    if (outcome.sampleCount != null) value.sampleCount = outcome.sampleCount;
    if (outcome.cacheHit) value.cacheHit = true;
    sourceValues[key] = value;
    providerStatusDetails[outcome.providerKey || key] = {
      source: key,
      provider: outcome.provider || outcome.name,
      status: outcome.status,
      reason: outcome.reason || null,
      contributed: outcome.status === 'ok',
      cacheHit: Boolean(outcome.cacheHit)
    };
    if (outcome.tempC != null) providerStatusDetails[outcome.providerKey || key].tempC = outcome.tempC;
    if (outcome.minTempC != null) providerStatusDetails[outcome.providerKey || key].minTempC = outcome.minTempC;
    if (outcome.maxTempC != null) providerStatusDetails[outcome.providerKey || key].maxTempC = outcome.maxTempC;
    if (outcome.tempF != null) providerStatusDetails[outcome.providerKey || key].tempF = outcome.tempF;
    if (outcome.minTempF != null) providerStatusDetails[outcome.providerKey || key].minTempF = outcome.minTempF;
    if (outcome.maxTempF != null) providerStatusDetails[outcome.providerKey || key].maxTempF = outcome.maxTempF;
    if (outcome.matchedDate) providerStatusDetails[outcome.providerKey || key].matchedDate = outcome.matchedDate;
    if (outcome.timeBasis) providerStatusDetails[outcome.providerKey || key].timeBasis = outcome.timeBasis;
    if (outcome.sampleCount != null) providerStatusDetails[outcome.providerKey || key].sampleCount = outcome.sampleCount;
    if (outcome.status !== 'ok') {
      ensembleFailureReasons.push(`${key}:${outcome.reason || outcome.status}`);
    }
  }

  return {
    sourceStatus,
    sourceValues,
    sourceReasons,
    providerStatusDetails,
    ensembleFailureReasons: [...new Set(ensembleFailureReasons)]
  };
}

function bumpCount(bucket, key, delta = 1) {
  bucket[key] = (bucket[key] || 0) + delta;
}

function mergeProviderStatusSummary(target, providerStatusDetails = {}) {
  for (const [providerKey, detail] of Object.entries(providerStatusDetails || {})) {
    const providerBucket = target[providerKey] || { statuses: {}, reasons: {}, contributions: 0, cacheHits: 0 };
    bumpCount(providerBucket.statuses, detail.status || 'unknown');
    if (detail.reason) bumpCount(providerBucket.reasons, detail.reason);
    if (detail.contributed) providerBucket.contributions += 1;
    if (detail.cacheHit) providerBucket.cacheHits += 1;
    target[providerKey] = providerBucket;
  }
  return target;
}

function buildCoordsMissingDiagnostics(coordResolution) {
  return {
    sourceStatus: {},
    sourceValues: {},
    sourceReasons: {},
    providerStatusDetails: {
      coords: {
        status: 'missing',
        reason: 'missing_coords',
        contributed: false,
        requestedKey: coordResolution?.requestedKey || null
      }
    },
    ensembleFailureReasons: ['coords:missing_coords'],
    ensembleSourceCount: 0,
    ensembleDegraded: true,
    activeWeights: {},
    activeSourceWeights: {},
    baseSourceWeights: Object.fromEntries(Object.entries(ENSEMBLE_BASE_WEIGHTS).map(([name, weight]) => [sourceFieldKey(name), weight]))
  };
}

// Base market templates - will be cloned with dynamic dates
const MARKET_TEMPLATES = [
  { city: 'atlanta', threshold: '58-59', type: 'range', tempC: [14.4, 15.0] },
  { city: 'london', threshold: 8, type: 'single', tempC: 8 },
  { city: 'buenos aires', threshold: 28, type: 'single', tempC: 28 },
  { city: 'dallas', threshold: '62-63', type: 'range', tempC: [16.7, 17.2] },
  { city: 'london', threshold: 6, type: 'single', tempC: 6 },
  { city: 'seattle', threshold: '50-51', type: 'range', tempC: [10.0, 10.6] },
  { city: 'wellington', threshold: 17, type: 'single', tempC: 17 },
  { city: 'miami', threshold: '84-85', type: 'range', tempC: [28.9, 29.4] },
  { city: 'buenos aires', threshold: 32, type: 'single', tempC: 32 },
  { city: 'atlanta', threshold: '56-57', type: 'range', tempC: [13.3, 13.9] },
  { city: 'ankara', threshold: 11, type: 'single', tempC: 11 },
  { city: 'new york city', threshold: '44-45', type: 'range', tempC: [6.7, 7.2] },
  { city: 'seoul', threshold: 11, type: 'above', tempC: 11 },
  { city: 'new york city', threshold: 50, type: 'above_f', tempC: 10 },
  { city: 'chicago', threshold: '48-49', type: 'range', tempC: [8.9, 9.4] }
];

// Calculate hours until market end
function getHoursToResolution(endDate, now = new Date()) {
  const end = new Date(endDate);
  return (end - now) / (1000 * 60 * 60);
}

function getDateBucket(dateStr) {
  const date = new Date(dateStr);
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function classifyMarket(question) {
  const q = (question || '').toLowerCase();
  const globalClimatePatterns = [
    'global temperature increase',
    'global temperature anomaly',
    'climate anomaly',
    'temperature anomaly',
    'global temp increase',
    'temperature increase by',
    'giss',
    'land-ocean temperature'
  ];
  if (globalClimatePatterns.some(pattern => q.includes(pattern))) {
    return {
      marketClass: 'global_climate_anomaly',
      tradeEligible: false,
      excludedReason: 'requires climate/anomaly model, not local weather ensemble'
    };
  }
  const localCityPatterns = [
    'highest temperature in',
    'lowest temperature in',
    'daily high in',
    'daily low in',
    'high temperature in',
    'low temperature in'
  ];
  if (localCityPatterns.some(pattern => q.includes(pattern))) {
    return {
      marketClass: 'local_city_temperature',
      tradeEligible: false,
      excludedReason: 'non-canonical discovery source'
    };
  }
  return {
    marketClass: 'unknown',
    tradeEligible: false,
    excludedReason: 'unclassified market type'
  };
}

function loadCalibration() {
  try {
    return JSON.parse(fs.readFileSync(CALIBRATION_FILE, 'utf8'));
  } catch {
    return { byCity: {}, byBucket: {}, totalClosed: 0 };
  }
}

function getCalibrationAdjustment(calibration, city, direction) {
  const byCity = calibration?.byCity || {};
  const byBucket = calibration?.byBucket || {};
  const cityKey = String(city || '').toLowerCase();
  const sideKey = `${cityKey}|${String(direction || '').includes('YES') ? 'YES' : 'NO'}`;

  const c = byCity[cityKey];
  const b = byBucket[sideKey];

  let delta = 0;
  if (c && c.n >= 3) {
    const wr = c.wins / c.n;
    delta += Math.max(-6, Math.min(6, Math.round((wr - 0.5) * 20)));
  }
  if (b && b.n >= 2) {
    const wr = b.wins / b.n;
    delta += Math.max(-4, Math.min(4, Math.round((wr - 0.5) * 14)));
  }

  return {
    delta,
    citySamples: c?.n || 0,
    bucketSamples: b?.n || 0
  };
}

// Format date for display
function formatDate(dateStr) {
  const date = new Date(dateStr);
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

// Generate dynamic markets for dates
async function fetchMarketsForDate(date) {
  const markets = [];
  
  for (const template of MARKET_TEMPLATES) {
    const cityFormatted = template.city.replace(/\s+/g, '-');
    const dateFormatted = date.replace(/-/g, '');
    
    // Try to find actual market ID from Polymarket
    // For now, use placeholder IDs that will be resolved
    const placeholderId = `${cityFormatted}-${template.threshold}-${dateFormatted}`;
    
    let question;
    const displayDate = formatDate(date);
    if (template.type === 'range') {
      question = `${template.city.charAt(0).toUpperCase() + template.city.slice(1)} ${template.threshold}°F ${displayDate}`;
    } else if (template.type === 'above') {
      question = `${template.city.charAt(0).toUpperCase() + template.city.slice(1)} ${template.threshold}°C+ ${displayDate}`;
    } else if (template.type === 'above_f') {
      question = `${template.city.charAt(0).toUpperCase() + template.city.slice(1)} ${template.threshold}°F+ ${displayDate}`;
    } else {
      question = `${template.city.charAt(0).toUpperCase() + template.city.slice(1)} ${template.threshold}°C ${displayDate}`;
    }
    
    markets.push({
      id: placeholderId,
      city: template.city,
      question: question,
      threshold: template.threshold,
      type: template.type,
      date: date,
      tempC: template.tempC,
      endDate: `${date}T23:59:59Z` // End of day
    });
  }
  
  return markets;
}

// Known market IDs for Feb 14 (fallback if API fails)
const KNOWN_MARKETS_FEB14 = [
  { id: '1369001', city: 'atlanta', question: 'Atlanta 58-59°F Feb 14', threshold: '58-59', type: 'range', date: '2026-02-14', endDate: '2026-02-14T23:59:59Z' },
  { id: '1368888', city: 'london', question: 'London 8°C Feb 14', threshold: 8, type: 'single', date: '2026-02-14', endDate: '2026-02-14T23:59:59Z' },
  { id: '1368911', city: 'buenos aires', question: 'Buenos Aires 28°C Feb 14', threshold: 28, type: 'single', date: '2026-02-14', endDate: '2026-02-14T23:59:59Z' },
  { id: '1368992', city: 'dallas', question: 'Dallas 62-63°F Feb 14', threshold: '62-63', type: 'range', date: '2026-02-14', endDate: '2026-02-14T23:59:59Z' },
  { id: '1368884', city: 'london', question: 'London 6°C Feb 14', threshold: 6, type: 'single', date: '2026-02-14', endDate: '2026-02-14T23:59:59Z' },
  { id: '1368977', city: 'seattle', question: 'Seattle 50-51°F Feb 14', threshold: '50-51', type: 'range', date: '2026-02-14', endDate: '2026-02-14T23:59:59Z' },
  { id: '1369038', city: 'wellington', question: 'Wellington 17°C Feb 14', threshold: 17, type: 'single', date: '2026-02-14', endDate: '2026-02-14T23:59:59Z' },
  { id: '1369011', city: 'miami', question: 'Miami 84-85°F Feb 14', threshold: '84-85', type: 'range', date: '2026-02-14', endDate: '2026-02-14T23:59:59Z' },
  { id: '1368920', city: 'buenos aires', question: 'Buenos Aires 32°C Feb 14', threshold: 32, type: 'single', date: '2026-02-14', endDate: '2026-02-14T23:59:59Z' },
  { id: '1369000', city: 'atlanta', question: 'Atlanta 56-57°F Feb 14', threshold: '56-57', type: 'range', date: '2026-02-14', endDate: '2026-02-14T23:59:59Z' },
  { id: '1369031', city: 'ankara', question: 'Ankara 11°C Feb 14', threshold: 11, type: 'single', date: '2026-02-14', endDate: '2026-02-14T23:59:59Z' },
  { id: '1368984', city: 'new york city', question: 'NYC 44-45°F Feb 14', threshold: '44-45', type: 'range', date: '2026-02-14', endDate: '2026-02-14T23:59:59Z' },
  { id: '1368948', city: 'seoul', question: 'Seoul 11°C+ Feb 14', threshold: 11, type: 'above', date: '2026-02-14', endDate: '2026-02-14T23:59:59Z' },
  { id: '1368987', city: 'new york city', question: 'NYC 50°F+ Feb 14', threshold: 50, type: 'above_f', date: '2026-02-14', endDate: '2026-02-14T23:59:59Z' },
  { id: '1369020', city: 'chicago', question: 'Chicago 48-49°F Feb 14', threshold: '48-49', type: 'range', date: '2026-02-14', endDate: '2026-02-14T23:59:59Z' }
];

// Fetch real markets from Polymarket Gamma API
async function fetchRealMarkets({ minHoursToResolution = 12, now = new Date(), debug = false } = {}) {
  const allMarkets = [];
  const focusCityAliases = {
    'new york': 'nyc',
    'new york city': 'nyc',
    'nyc': 'nyc',
    'sao paulo': 'sao paulo',
    'tel aviv yafo': 'tel aviv'
  };

  // Fetch broad universe (no tag filter), then client-side filter
  const rawMarkets = [];
  const pageSize = 500;
  const maxPages = 25; // up to 1000 (reduced to keep scan under 600s and avoid OOM)

  for (let page = 0; page < maxPages; page++) {
    const offset = page * pageSize;
    try {
      const response = await axios.get('https://gamma-api.polymarket.com/markets', {
        params: {
          active: true,
          closed: false,
          limit: pageSize,
          offset
        },
        timeout: 20000
      });

      const chunk = Array.isArray(response.data) ? response.data : [];
      rawMarkets.push(...chunk);
      if (chunk.length < pageSize) break;
    } catch (e) {
      if (debug) console.log(`⚠️ Page ${page} fetch error: ${e.message}`);
      break; // continue with what we have
    }
  }


  // Method 2: Direct slug queries for known weather markets (beyond pagination)
  const weatherSlugs = [
    'will-global-temperature-increase-by-less-than-1pt05c-in-february-2026',
    'will-global-temperature-increase-by-1pt05-1pt09c-in-february-2026', 
    'will-global-temperature-increase-by-1pt1-1pt14c-in-february-2026',
    'will-global-temperature-increase-by-more-than-1pt15c-in-february-2026',
    'february-2026-temperature-increase-c',
  ];

  for (const slug of weatherSlugs) {
    try {
      const response = await axios.get(`https://gamma-api.polymarket.com/markets?slug=${slug}`);
      if (Array.isArray(response.data) && response.data[0]) {
        rawMarkets.push(response.data[0]);
      }
    } catch (e) {}
  }

  const debugCandidates = [];

  for (const market of rawMarkets) {
    const question = (market.question || '').toLowerCase();

    const hasTemp = /temperature|°c|°f|celsius|fahrenheit/.test(question);
    const isHighMax = /high|highest|max|maximum|min|minimum/.test(question);
    const hasNumber = /\d+/.test(question);
    const isNoise = /earthquake|volcano|hurricane|tornado|wildfire/.test(question);

// Classify market type: local_city_temperature vs global_climate_anomaly
function classifyMarket(question) {
  const q = (question || '').toLowerCase();
  
  const globalClimatePatterns = [
    'global temperature increase',
    'global temperature anomaly',
    'climate anomaly',
    'temperature anomaly',
    'global temp increase',
    'temperature increase by',
    'giss',
    'land-ocean temperature'
  ];
  
  const isGlobalClimate = globalClimatePatterns.some(pattern => q.includes(pattern));
  if (isGlobalClimate) {
    return {
      marketClass: 'global_climate_anomaly',
      tradeEligible: false,
      excludedReason: 'requires climate/anomaly model, not local weather ensemble'
    };
  }
  
  const localCityPatterns = [
    'highest temperature in',
    'lowest temperature in',
    'daily high in',
    'daily low in',
    'high temperature in',
    'low temperature in'
  ];
  
  const isLocalCity = localCityPatterns.some(pattern => q.includes(pattern));
  if (isLocalCity) {
    return {
      marketClass: 'local_city_temperature',
      tradeEligible: false,
      excludedReason: 'non-canonical discovery source'
    };
  }
  
  return {
    marketClass: 'unknown',
    tradeEligible: false,
    excludedReason: 'unclassified market type'
  };
}



    const normalizedQuestion = normalizeCityKey(question);
    let city = null;
    for (const cityName of Object.keys(CITY_COORDS)) {
      if (normalizedQuestion.includes(cityName)) {
        city = cityName;
        break;
      }
    }
    if (!city) {
      for (const alias of Object.keys(focusCityAliases)) {
        if (normalizedQuestion.includes(alias)) {
          city = focusCityAliases[alias];
          break;
        }
      }
    }

    const hasFocusCity = !!city;

    if (debug && hasTemp && isHighMax) {
      const hoursToEnd = market.endDate ? getHoursToResolution(market.endDate, now) : null;
      debugCandidates.push({
        question: market.question,
        hasTemp,
        isHighMax,
        hasNumber,
        hasFocusCity,
        hoursToEnd: hoursToEnd === null ? null : Math.round(hoursToEnd),
        volume: Number(market.volume || 0),
        subcategory: market.subcategory || null
      });
    }

    const isGlobalTemp = /global|earth|climate|increase|temperature.*d+.*ºC/i.test(question);
    if (!((hasTemp && isHighMax && hasNumber && hasFocusCity) || (hasTemp && hasNumber && isGlobalTemp)) || isNoise) continue;
    if (!market.endDate) continue;

    const hoursToEnd = getHoursToResolution(market.endDate, now);
    if (hoursToEnd <= minHoursToResolution) continue;

    const marketDate = market.endDate.split('T')[0];

    let type = 'single';
    let threshold = 0;
    const rangeMatch = question.match(/(\d+)-(\d+)[°\s]/);
    const singleMatch = question.match(/(\d+)[°\s]/);
    const aboveMatch = question.match(
      /(\d+)\+|[>≥](\d+)|(\d+)\s*(?:°[fc])?\s*or\s*higher|(\d+)\s*(?:°[fc])?\s*or\s*above|(\d+)\s*(?:°[fc])?\s*or\s*more|above\s*(\d+)|exceed(?:s|ing)?\s*(\d+)|at\s*least\s*(\d+)|minimum\s+(?:of\s+)?(\d+)/i
    );

    // DEBUG: log classification for markets with "or higher"
    if (question.includes('or higher') || question.includes('or above')) {
      console.error(`  CLASSIFY: "${question.slice(0, 80)}" | range=${!!rangeMatch} above=${!!aboveMatch} single=${!!singleMatch} | aboveGroups=${aboveMatch ? aboveMatch.slice(1).join(',') : 'none'}`);
    }

    if (rangeMatch) {
      // Detect unit: °C marker or non-Fahrenheit range (values ≤ 40 are almost certainly Celsius)
      const hasCelsius = question.includes('°c') || question.includes(' c ') || question.toLowerCase().includes('celsius');
      const rangeMin = parseInt(rangeMatch[1], 10);
      // Values ≤ 40 can't be Fahrenheit weather temps (40°F = 4.4°C is plausible but 10-35 is clearly Celsius)
      const looksLikeCelsius = rangeMin <= 40 && !question.includes('°f') && !question.toLowerCase().includes('fahrenheit');
      type = (hasCelsius || looksLikeCelsius) ? 'range_c' : 'range';
      threshold = `${rangeMatch[1]}-${rangeMatch[2]}`;
    } else if (aboveMatch) {
      type = question.includes('°f') || question.includes('fahrenheit') ? 'above_f' : 'above';
      threshold = parseInt(aboveMatch.slice(1).find(g => g != null), 10);
    } else if (singleMatch) {
      threshold = parseInt(singleMatch[1], 10);
    }

    // Log type classification for all markets to diagnose edge quality
    console.error(`  SCAN: "${(market.question || '').slice(0, 70)}" | type=${type} thr=${threshold} city=${city || 'none'}`);

    // For global temperature markets, use London as representative
    const effectiveCity = isGlobalTemp ? 'dallas' : city;
    
    const classification = classifyMarket(market.question);
    const broadScanDraft = {
      id: market.id,
      city: effectiveCity,
      question: market.question,
      threshold,
      type,
      date: marketDate,
      endDate: market.endDate,
      volume: Number(market.volume || 0),
      liquidity: Number(market.liquidityNum || market.liquidity || 0),
      slug: market.slug,
      marketClass: classification.marketClass,
      tradeEligible: false,
      excludedReason: classification.excludedReason,
      discoverySource: 'gamma_broad_scan',
      eventQualified: false,
      marketHydrationComplete: true,
      // Token fields required for CLOB enrichment — preserve raw Gamma values
      clobTokenIds: market.clobTokenIds,
      conditionId: market.conditionId,
      outcomes: market.outcomes,
      clob_token_ids: market.clob_token_ids,
      tokens: market.tokens
    };
    // Apply eligibility check — gamma_broad_scan local city markets with a resolved city are tradeable
    const eligibility = determineTradeEligibility(broadScanDraft);
    broadScanDraft.tradeEligible = eligibility.tradeEligible;
    if (!eligibility.tradeEligible && eligibility.excludedReason) {
      broadScanDraft.excludedReason = eligibility.excludedReason;
    }
    allMarkets.push(broadScanDraft);
  }

  if (debug && allMarkets.length === 0 && debugCandidates.length) {
    console.log('🔎 Debug weather candidates (top 10):');
    debugCandidates.slice(0, 10).forEach((c, i) => {
      console.log(`${i + 1}. ${c.question}`);
      if (process.env.ENSEMBLE_DEBUG === 'true') console.error(`   hasTemp=${c.hasTemp} isHighMax=${c.isHighMax} hasNumber=${c.hasNumber} hasFocusCity=${c.hasFocusCity} hours=${c.hoursToEnd}`);
    });
  }

  // Fallback to known weather temperature markets if Gamma returns none
  if (allMarkets.length === 0) {
    const fallback = KNOWN_MARKETS_FEB14
      .filter(m => getHoursToResolution(m.endDate, now) > minHoursToResolution)
      .map(m => ({
        id: m.id,
        city: m.city,
        question: m.question,
        threshold: m.threshold,
        type: m.type,
        date: m.date,
        endDate: m.endDate,
        volume: 0,
        liquidity: 0,
        slug: m.slug || '',
        marketClass: 'local_city_temperature',
        tradeEligible: false,
        excludedReason: 'fallback-only discovery blocked by fail-closed policy',
        discoverySource: 'fallback_only',
        eventQualified: false,
        marketHydrationComplete: false
      }));

    if (fallback.length > 0) {
      if (debug) console.log(`📋 Using ${fallback.length} fallback temperature markets`);
      return fallback.sort((a, b) => new Date(a.endDate) - new Date(b.endDate));
    }
  }

  return allMarkets.sort((a, b) => new Date(a.endDate) - new Date(b.endDate));
}

// ============ ENSEMBLE FORECAST FUNCTIONS ============

function isUSCity(city) {
  const coords = resolveCityCoords(city);
  return coords.found && coords.country === 'US';
}

function cToF(c) {
  return (Number(c) * 9 / 5) + 32;
}

function aggregateHourlyTempsForTargetDate(hourlyTimes = [], hourlyTemps = [], targetDate) {
  if (!Array.isArray(hourlyTimes) || !Array.isArray(hourlyTemps) || hourlyTimes.length === 0 || hourlyTemps.length === 0) {
    return { found: false, reason: 'missing_hourly_temperatures' };
  }

  const matchingTemps = [];
  let matchingHourCount = 0;
  for (let i = 0; i < Math.min(hourlyTimes.length, hourlyTemps.length); i++) {
    const localDate = String(hourlyTimes[i] || '').slice(0, 10);
    if (localDate !== targetDate) continue;
    matchingHourCount += 1;
    const temp = Number(hourlyTemps[i]);
    if (Number.isFinite(temp)) matchingTemps.push(temp);
  }

  if (matchingHourCount === 0) return { found: false, reason: 'target_date_not_found' };
  if (matchingTemps.length === 0) return { found: false, reason: 'missing_hourly_temperatures' };

  const minTemp = Math.min(...matchingTemps);
  const maxTemp = Math.max(...matchingTemps);
  return {
    found: true,
    sampleCount: matchingTemps.length,
    minTemp,
    maxTemp,
    meanTemp: matchingTemps.reduce((sum, value) => sum + value, 0) / matchingTemps.length
  };
}

function buildMarketAlignedForecast({ minTempC, maxTempC, source, confidence, matchedDate, timeBasis, sampleCount = null, rawTempUnit = 'C', minTempRaw = null, maxTempRaw = null } = {}) {
  const meanTempC = (Number(minTempC) + Number(maxTempC)) / 2;
  const minTempF = rawTempUnit === 'F' && Number.isFinite(minTempRaw) ? Number(minTempRaw) : cToF(minTempC);
  const maxTempF = rawTempUnit === 'F' && Number.isFinite(maxTempRaw) ? Number(maxTempRaw) : cToF(maxTempC);
  return {
    avgTemp: maxTempC,
    marketTemp: maxTempC,
    meanTemp: meanTempC,
    minTemp: minTempC,
    maxTemp: maxTempC,
    tempF: maxTempF,
    minTempF,
    maxTempF,
    source,
    confidence,
    matchedDate,
    timeBasis,
    sampleCount
  };
}

async function fetchOpenMeteo(lat, lon, date, resolvedCityKey = 'unknown') {
  return withForecastCache('openmeteo', `${resolvedCityKey}:${lat.toFixed(4)},${lon.toFixed(4)}`, date, async () => {
    try {
      const res = await openMeteoThrottle(() => axios.get('https://api.open-meteo.com/v1/forecast', {
        params: {
          latitude: lat,
          longitude: lon,
          hourly: 'temperature_2m',
          forecast_days: 16,
          timezone: 'auto'
        },
        timeout: 12000
      }));

      const aggregate = aggregateHourlyTempsForTargetDate(res?.data?.hourly?.time, res?.data?.hourly?.temperature_2m, date);
      if (!aggregate.found) {
        return makeSourceOutcome('Open-Meteo', { status: 'fail', reason: aggregate.reason, providerKey: 'openmeteo' });
      }

      return makeSourceOutcome('Open-Meteo', {
        providerKey: 'openmeteo',
        forecast: buildMarketAlignedForecast({
          minTempC: aggregate.minTemp,
          maxTempC: aggregate.maxTemp,
          source: 'Open-Meteo',
          confidence: 0.75,
          matchedDate: date,
          timeBasis: 'hourly_local_day',
          sampleCount: aggregate.sampleCount
        })
      });
    } catch (e) {
      return makeSourceOutcome('Open-Meteo', { status: 'fail', reason: sanitizeSourceReason(e), providerKey: 'openmeteo' });
    }
  });
}

async function fetchWttrIn(city, date, resolvedCityKey = 'unknown') {
  return withForecastCache('wttr', resolvedCityKey, date, async () => {
    try {
      const res = await axios.get(`https://wttr.in/${encodeURIComponent(city)}?format=j1`, {
        timeout: 6000,
        headers: { 'User-Agent': 'WeatherTrader/1.0 (github.com/collectorscanyon/weather_trader)' }
      });

      const forecast = pickWttrForecastDay(res.data.weather, date);
      if (!forecast) return makeSourceOutcome('wttr.in', { status: 'fail', reason: 'target_date_not_found', providerKey: 'wttr' });

      const maxC = Number.parseInt(forecast.maxtempC, 10);
      const minC = Number.parseInt(forecast.mintempC, 10);
      if (!Number.isFinite(maxC) || !Number.isFinite(minC)) {
        return makeSourceOutcome('wttr.in', { status: 'fail', reason: 'missing_daily_temperatures', providerKey: 'wttr' });
      }

      return makeSourceOutcome('wttr.in', {
        providerKey: 'wttr',
        forecast: buildMarketAlignedForecast({
          minTempC: minC,
          maxTempC: maxC,
          source: 'wttr.in',
          confidence: 0.65,
          matchedDate: date,
          timeBasis: 'daily_local_day'
        })
      });
    } catch (e) {
      return makeSourceOutcome('wttr.in', { status: 'fail', reason: sanitizeSourceReason(e), providerKey: 'wttr' });
    }
  });
}


// ============================================================
// CANONICAL DISCOVERY: Temperature Page + Event Hydration
// Primary discovery path - fetches from polymarket.com/predictions/temperature
// ============================================================

async function hydrateEventPage(eventSlug, provenance = 'unknown', debug = false) {
  try {
    // The event slug format is: highest-temperature-in-dallas-on-march-8-2026
    const slugMatch = eventSlug.match(/highest-temperature-in-(\w+)-on-(\w+)-(\d+)-(\d+)/);
    
    // Provenance determines trade eligibility:
    // - temperature_page_visible: from direct HTML extraction = TRADEABLE
    // - next_data_page1: from __NEXT_DATA__ JSON = TRADEABLE  
    // - slug_fallback: generated from city/date patterns = WATCHLIST ONLY (may not exist)
    
    const isTradeable = (provenance === 'temperature_page_visible' || provenance === 'next_data_page1');
    
    if (!slugMatch) {
      const altMatch = eventSlug.match(/highest-temperature-in-(\w+)-on-(\w+-\d+-\d+)/);
      if (!altMatch) {
        if (debug) console.error(`⚠️ Could not parse city/date from slug: ${eventSlug}`);
        return null;
      }
      
      const city = altMatch[1];
      const dateStr = altMatch[2];
      
      const market = {
        id: `temp_${eventSlug}`,
        slug: eventSlug,
        question: `Highest temperature in ${city} on ${dateStr.replace(/-/g, ' ')}?`,
        description: `Local temperature prediction for ${city}`,
        endDate: null,
        active: true,
        closed: false,
        city: city,
        targetDate: dateStr,
        marketClass: 'local_city_temperature',
        tradeEligible: isTradeable,
        excludedReason: isTradeable ? null : 'discovered_via_slug_fallback_only',
        _discoveryMethod: 'temperature_page',
        _discoveryProvenance: provenance
      };
      
      return { eventSlug, markets: [market], city, dateStr };
    }
    
    const [, city, month, day, year] = slugMatch;
    const dateStr = `${month}-${day}-${year}`;
    
    const market = {
      id: `temp_${eventSlug}`,
      slug: eventSlug,
      question: `Highest temperature in ${city} on ${month} ${day}?`,
      description: `Local temperature prediction for ${city}`,
      endDate: null,
      active: true,
      closed: false,
      city: city,
      targetDate: dateStr,
      marketClass: 'local_city_temperature',
      tradeEligible: isTradeable,
      excludedReason: isTradeable ? null : 'discovered_via_slug_fallback_only',
      _discoveryMethod: 'temperature_page',
      _discoveryProvenance: provenance
    };
    
    return { eventSlug, markets: [market], city, dateStr };
    
  } catch (e) {
    if (debug) console.error(`⚠️ Hydrate error for ${eventSlug}: ${e.message}`);
    return null;
  }
}

// Canonical temperature discovery + reconciliation helpers
const GAMMA_API_BASE = 'https://gamma-api.polymarket.com';
const GAMMA_TEMPERATURE_TAG_ID = '103040';
const TEMPERATURE_PAGE_URL = 'https://polymarket.com/predictions/temperature';

function normalizeSlug(slug) {
  return String(slug || '').trim().toLowerCase();
}

function parseCityDateBucketFromSlug(slug) {
  const s = normalizeSlug(slug);
  const m = s.match(/highest-temperature-in-(.+)-on-([a-z]+)-(\d{1,2})(?:-(\d{4}))?$/i);
  if (!m) return null;
  const city = m[1].replace(/-/g, ' ');
  const year = m[4] || String(new Date().getUTCFullYear());
  return `${city}|${m[2]}-${m[3]}-${year}`;
}

function parseThresholdAndType(question = '') {
  const q = String(question || '').toLowerCase();
  let type = 'single';
  let threshold = 0;
  const rangeMatch = q.match(/(\d+)-(\d+)[°\s]/);
  const singleMatch = q.match(/(\d+)[°\s]/);
  const aboveMatch = q.match(/(\d+)\+|[>](\d+)|(\d+)\s*(?:°[fc])?\s*or\s*higher|(\d+)\s*(?:°[fc])?\s*or\s*above|above\s*(\d+)/i);

  if (rangeMatch) {
    const hasCelsius = q.includes('°c') || q.includes('celsius');
    const rangeMin = parseInt(rangeMatch[1], 10);
    const looksLikeCelsius = rangeMin <= 40 && !q.includes('°f') && !q.includes('fahrenheit');
    type = (hasCelsius || looksLikeCelsius) ? 'range_c' : 'range';
    threshold = `${rangeMatch[1]}-${rangeMatch[2]}`;
  } else if (aboveMatch) {
    type = q.includes('°f') || q.includes('f ') || q.includes('fahrenheit') ? 'above_f' : 'above';
    threshold = parseInt(aboveMatch[1] || aboveMatch[2] || aboveMatch[3] || aboveMatch[4] || aboveMatch[5], 10);
  } else if (singleMatch) {
    threshold = parseInt(singleMatch[1], 10);
  }

  return { type, threshold };
}

function isFutureDatedEvent(event, now = new Date()) {
  const end = event?.endDate ? new Date(event.endDate) : null;
  return !!(end && Number.isFinite(end.getTime()) && end.getTime() > now.getTime());
}

function isQualifiedGammaEvent(event, now = new Date()) {
  return !!(event && event.active === true && event.closed === false && event.archived === false && isFutureDatedEvent(event, now));
}

function determineTradeEligibility(market) {
  if (market.marketClass !== 'local_city_temperature') {
    return { tradeEligible: false, excludedReason: market.excludedReason || 'non-local temperature market' };
  }
  if (market.marketHydrationComplete !== true) {
    return { tradeEligible: false, excludedReason: market.excludedReason || 'market hydration incomplete' };
  }

  // Canonical path: gamma_tag_103040 markets are fully trusted
  if (market.discoverySource === 'gamma_tag_103040') {
    if (market.eventQualified !== true) {
      return { tradeEligible: false, excludedReason: 'event not qualified' };
    }
    return { tradeEligible: true, excludedReason: null };
  }

  // Broad scan: accept properly-hydrated gamma_broad_scan markets (US + international cities)
  // These are real Polymarket markets found via Gamma search, just not on the curated page seeds.
  if (market.discoverySource === 'gamma_broad_scan') {
    // Must have a resolved city so we can fetch a forecast
    if (!market.city) {
      return { tradeEligible: false, excludedReason: 'city not resolved' };
    }
    return { tradeEligible: true, excludedReason: null };
  }

  return { tradeEligible: false, excludedReason: market.excludedReason || 'non-canonical discovery source' };
}

async function fetchTemperaturePageReconciliation({ debug = false } = {}) {
  const report = {
    officialPageMarketCount: 0,
    pageVisibleSeedSlugs: [],
    pageVisibleCityDateBuckets: []
  };

  try {
    const response = await axios.get(TEMPERATURE_PAGE_URL, {
      timeout: 30000,
      headers: { 'User-Agent': 'WeatherClaw/1.0' }
    });
    const html = String(response.data || '');
    const totalMatch = html.match(/"totalCount":(\d+)/) || html.match(/"activeMarketCount":(\d+)/);
    report.officialPageMarketCount = totalMatch ? Number(totalMatch[1]) : 0;

    const slugs = new Set();
    for (const match of html.matchAll(/\/event\/(highest-temperature-in-[^"?#]+)/g)) {
      slugs.add(normalizeSlug(match[1]));
    }

    report.pageVisibleSeedSlugs = Array.from(slugs).sort();
    report.pageVisibleCityDateBuckets = Array.from(new Set(report.pageVisibleSeedSlugs.map(parseCityDateBucketFromSlug).filter(Boolean))).sort();
  } catch (e) {
    if (debug) console.error(`⚠️ Temperature page reconciliation error: ${e.message}`);
  }

  return report;
}

function resolveGammaValidatorModule() {
  const candidates = [
    path.join(__dirname, '..', 'scripts', 'validate-gamma-temperature.js'),
    path.join(__dirname, 'scripts', 'validate-gamma-temperature.js'),
    path.join(__dirname, 'validate-gamma-temperature.js')
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  const err = new Error(`Gamma validator not found. Tried: ${candidates.join(', ')}`);
  err.candidates = candidates;
  throw err;
}

async function discoverFromTemperaturePage({ debug = false } = {}) {
  const startTime = Date.now();

  try {
    const validatorPathResolved = resolveGammaValidatorModule();
    const { runValidation: runGammaTemperatureValidation } = await import(pathToFileURL(validatorPathResolved).href);
    const { result: validationReport, details } = await runGammaTemperatureValidation();
    if (debug) {
      console.error('🔍 Canonical Gamma validator executed');
      console.error(`   Official count: ${validationReport.officialPageMarketCount}`);
      console.error(`   Gamma raw events: ${validationReport.gammaEventCountRaw}`);
      console.error(`   Gamma qualified events: ${validationReport.gammaEventCountQualified}`);
      console.error(`   Hydrated active future markets: ${validationReport.gammaHydratedActiveFutureMarketCount}`);
      console.error(`   Actionable: ${validationReport.actionableCount} | Watchlist: ${validationReport.watchlistCount}`);
      console.error(`   Fail-closed: ${validationReport.failClosedStatus}`);
      console.error(`   Delta: ${validationReport.reconciliationDelta}`);
    }

    const validationMarkets = (details?.markets || []).map(m => ({
      id: m.id,
      slug: m.slug,
      question: m.question || m.title,
      endDate: m.endDate,
      active: m.active,
      closed: m.closed,
      volume: 0,
      liquidity: 0,
      city: m.city,
      date: m.date,
      threshold: m.threshold,
      type: m.type,
      marketClass: m.marketClass,
      tradeEligible: m.tradeEligible === true,
      excludedReason: m.excludedReason || null,
      discoverySource: m.discoverySource,
      eventQualified: m.eventQualified,
      marketHydrationComplete: m.marketHydrationComplete,
      _discoveryMethod: 'gamma_tag_103040',
      _discoveryProvenance: 'gamma_tag_103040',
      // Token fields required for CLOB enrichment — preserve raw Gamma values
      clobTokenIds: m.clobTokenIds,
      conditionId: m.conditionId,
      outcomes: m.outcomes,
      clob_token_ids: m.clob_token_ids,
      tokens: m.tokens
    }));

    return { markets: validationMarkets, validationReport, elapsedMs: Date.now() - startTime, validatorPathResolved };
  } catch (e) {
    const validationReport = {
      officialPageMarketCount: 0,
      gammaEventCountRaw: 0,
      gammaEventCountQualified: 0,
      gammaHydratedActiveFutureMarketCount: 0,
      matchedPageSeedSlugs: [],
      pastDatedPageSeedSlugs: [],
      trueMissingPageSeedSlugs: [],
      matchedCityDateBuckets: [],
      pastDatedCityDateBuckets: [],
      trueMissingCityDateBuckets: [],
      actionableCount: 0,
      watchlistCount: 0,
      failClosedStatus: 'FAIL',
      reconciliationDelta: 0,
      reconciliationDeltaReason: e.message,
      unresolvedMissingSlugs: [],
      tradeEligibleSamples: [],
      excludedSamples: []
    };
    if (debug) console.error(`⚠️ Canonical Gamma discovery error: ${e.message}`);
    return { markets: [], validationReport, elapsedMs: Date.now() - startTime, error: e.message, validatorPathResolved: e?.candidates || null };
  }
}

async function discoverLocalCityMarkets({ now = new Date() } = {}) {
  const methodCounts = { publicSearch: 0, slug: 0, deepPage: 0 };
  const cities = [
    'dallas', 'new-york', 'los-angeles', 'chicago', 'miami', 
    'seattle', 'boston', 'denver', 'atlanta', 'phoenix',
    'london', 'paris', 'tokyo', 'sydney', 'toronto'
  ];
  
  // Generate future dates (next 14 days)
  const dates = [];
  for (let i = 1; i <= 14; i++) {
    const d = new Date(now);
    d.setDate(d.getDate() + i);
    dates.push(d.toISOString().split('T')[0]);
  }
  
  const allDiscovered = [];
  
  // METHOD 1: Public search queries (highest temperature in X)
  const searchTerms = ['highest temperature in', 'lowest temperature in'];
  for (const term of searchTerms) {
    try {
      const response = await axios.get(`https://gamma-api.polymarket.com/markets?question=${encodeURIComponent(term)}&limit=100`, { timeout: 8000 });
      if (Array.isArray(response.data)) {
        for (const m of response.data) {
          if (m.active && m.question && m.question.toLowerCase().includes(term.toLowerCase())) {
            allDiscovered.push({ market: m, method: 'publicSearch' });
            methodCounts.publicSearch++;
          }
        }
      }
    } catch (e) {
      // Ignore
    }
  }

  // METHOD 2: Slug-based discovery (most reliable for known patterns)
  // Hard cap at 60s total — 105 sequential calls can otherwise consume 300s+
  const _slugDeadline = Date.now() + 60000;
  let _slugSkipped = 0;
  outer: for (const city of cities) {
    for (const date of dates.slice(0, 7)) {
      if (Date.now() > _slugDeadline) { _slugSkipped++; continue outer; }
      const dateSlug = date.replace(/-/g, '-');
      const slug = `highest-temperature-in-${city}-on-${dateSlug}`;
      try {
        const response = await axios.get(`https://gamma-api.polymarket.com/markets?slug=${slug}`, { timeout: 5000 });
        if (Array.isArray(response.data) && response.data[0] && response.data[0].active) {
          allDiscovered.push({ market: response.data[0], method: 'slug' });
          methodCounts.slug++;
        }
      } catch (e) {
        // Ignore individual failures
      }
    }
  }
  if (_slugSkipped > 0) console.error(`[discovery] Slug discovery hit 60s deadline — skipped ${_slugSkipped} cities`);
  
  // METHOD 3: Deep pagination fallback - already handled in fetchRealMarkets (offset 12,500)
  // The main scan already paginates deep, so local city markets found there flow through markets[]
  
  // Dedupe by ID
  const seen = new Set();
  const unique = [];
  for (const { market, method } of allDiscovered) {
    if (!seen.has(market.id)) {
      seen.add(market.id);
      const classification = classifyMarket(market.question || '');
      unique.push({
        ...market,
        marketClass: classification.marketClass,
        tradeEligible: false,
        excludedReason: method === 'slug' ? 'heuristic-only slug discovery blocked by fail-closed policy' : 'heuristic-only discovery blocked by fail-closed policy',
        discoverySource: 'heuristic_only',
        eventQualified: false,
        marketHydrationComplete: false,
        _discoveryMethod: method
      });
    }
  }
  
  return { localCityMarkets: unique, methodCounts };
}

function fToC(f) {
  return (Number(f) - 32) * 5 / 9;
}

async function fetchNOAA(city, date, resolvedCityKey = null) {
  const coords = resolveCityCoords(city);
  if (!coords.found) return makeSourceOutcome('NOAA', { status: 'fail', reason: 'missing_coords', providerKey: 'noaa' });
  if (coords.country !== 'US') return makeSourceOutcome('NOAA', { status: 'na', reason: 'non_us_city', providerKey: 'noaa' });

  return withForecastCache('noaa', resolvedCityKey || coords.cityKey || normalizeCityKey(city), date, async () => {
    const { lat, lon } = coords;
    let nwsFailureReason = 'noaa_unavailable';

    try {
      const ua = process.env.NOAA_USER_AGENT || 'WeatherClaw/1.0 (michaelperry1121@gmail.com)';
      const points = await axios.get(`https://api.weather.gov/points/${lat.toFixed(4)},${lon.toFixed(4)}`, {
        timeout: 10000,
        headers: {
          'User-Agent': ua,
          'Accept': 'application/geo+json'
        }
      });

      const forecastHourlyUrl = points?.data?.properties?.forecastHourly;
      if (forecastHourlyUrl) {
        const fc = await axios.get(forecastHourlyUrl, {
          timeout: 10000,
          headers: {
            'User-Agent': ua,
            'Accept': 'application/geo+json'
          }
        });

        const periods = fc?.data?.properties?.periods || [];
        const matchingPeriods = periods.filter(p => String(p?.startTime || '').slice(0, 10) === date);
        if (matchingPeriods.length) {
          const tempsF = matchingPeriods
            .map(p => Number(p?.temperature))
            .filter(v => Number.isFinite(v));

          if (tempsF.length) {
            const maxTempF = Math.max(...tempsF);
            const minTempF = Math.min(...tempsF);
            const maxTempC = fToC(maxTempF);
            const minTempC = fToC(minTempF);
            return makeSourceOutcome('NOAA', {
              provider: 'NOAA NWS',
              providerKey: 'noaa',
              forecast: buildMarketAlignedForecast({
                minTempC,
                maxTempC,
                source: 'NOAA NWS',
                confidence: 0.88,
                matchedDate: date,
                timeBasis: 'hourly_local_day',
                sampleCount: tempsF.length,
                rawTempUnit: 'F',
                minTempRaw: minTempF,
                maxTempRaw: maxTempF
              })
            });
          }
          nwsFailureReason = 'missing_hourly_temperatures';
        } else {
          nwsFailureReason = 'target_date_not_found';
        }
      } else {
        nwsFailureReason = 'noaa_hourly_unavailable';
      }
    } catch (e) {
      nwsFailureReason = sanitizeSourceReason(e, 'noaa_unavailable');
    }

    try {
      const res = await openMeteoThrottle(() => axios.get('https://api.open-meteo.com/v1/forecast', {
        params: {
          latitude: lat,
          longitude: lon,
          hourly: 'temperature_2m',
          forecast_days: 16,
          timezone: 'auto'
        },
        timeout: 12000
      }));

      const aggregate = aggregateHourlyTempsForTargetDate(res?.data?.hourly?.time, res?.data?.hourly?.temperature_2m, date);
      if (!aggregate.found) return makeSourceOutcome('NOAA', { status: 'fail', reason: aggregate.reason, providerKey: 'noaa' });

      return makeSourceOutcome('NOAA', {
        provider: 'NOAA (GFS)',
        providerKey: 'noaa',
        forecast: buildMarketAlignedForecast({
          minTempC: aggregate.minTemp,
          maxTempC: aggregate.maxTemp,
          source: 'NOAA (GFS)',
          confidence: 0.82,
          matchedDate: date,
          timeBasis: 'hourly_local_day_gfs',
          sampleCount: aggregate.sampleCount
        })
      });
    } catch (e) {
      return makeSourceOutcome('NOAA', { status: 'fail', reason: sanitizeSourceReason(e, nwsFailureReason), providerKey: 'noaa' });
    }
  });
}

async function fetchXweather(city, date, lat, lon, resolvedCityKey = 'unknown') {
  const clientId = process.env.XWEATHER_CLIENT_ID || '';
  const clientSecret = process.env.XWEATHER_CLIENT_SECRET || '';
  if (!clientId || !clientSecret) {
    return makeSourceOutcome('Xweather', { status: 'misconfigured', reason: 'missing_credentials', providerKey: 'xweather' });
  }

  return withForecastCache('xweather', `${resolvedCityKey}:${lat.toFixed(4)},${lon.toFixed(4)}`, date, async () => {
    try {
      const location = `${lat},${lon}`;
      const res = await axios.get(`https://data.api.xweather.com/forecasts/${location}`, {
        params: {
          client_id: clientId,
          client_secret: clientSecret,
          filter: 'day',
          limit: 7
        },
        timeout: 12000
      });

      const periods = res?.data?.response?.[0]?.periods || [];
      const period = periods.find(p => String(p?.dateTimeISO || '').slice(0, 10) === date);
      if (!period) return makeSourceOutcome('Xweather', { status: 'fail', reason: 'target_date_not_found', providerKey: 'xweather' });

      const maxC = Number(period.maxTempC);
      const minC = Number(period.minTempC);
      if (!Number.isFinite(maxC) || !Number.isFinite(minC)) {
        return makeSourceOutcome('Xweather', { status: 'fail', reason: 'missing_daily_temperatures', providerKey: 'xweather' });
      }

      return makeSourceOutcome('Xweather', {
        providerKey: 'xweather',
        forecast: buildMarketAlignedForecast({
          minTempC: minC,
          maxTempC: maxC,
          source: 'Xweather',
          confidence: 0.83,
          matchedDate: date,
          timeBasis: 'daily_local_day'
        })
      });
    } catch (e) {
      return makeSourceOutcome('Xweather', { status: 'fail', reason: sanitizeSourceReason(e), providerKey: 'xweather' });
    }
  });
}

// MET.no (Norwegian Meteorological Institute) — free, no API key, global, hourly 10-day forecast.
// Replaces Open-Meteo ECMWF to reduce Open-Meteo quota usage by 50%.
// API: https://api.met.no/weatherapi/locationforecast/2.0/compact
async function fetchMetNo(lat, lon, city, date, resolvedCityKey = 'unknown') {
  return withForecastCache('metno', `${resolvedCityKey}:${lat.toFixed(4)},${lon.toFixed(4)}`, date, async () => {
    try {
      const res = await axios.get('https://api.met.no/weatherapi/locationforecast/2.0/compact', {
        params: { lat: lat.toFixed(4), lon: lon.toFixed(4) },
        headers: {
          'User-Agent': 'WeatherTrader/1.0 github.com/collectorscanyon/weather_trader',
          'Accept': 'application/json'
        },
        timeout: 12000
      });

      const timeseries = res?.data?.properties?.timeseries;
      if (!Array.isArray(timeseries) || timeseries.length === 0) {
        return makeSourceOutcome('MET.no', { status: 'fail', reason: 'no_timeseries', providerKey: 'metno' });
      }

      // Extract hourly air_temperature for the target date
      const temps = [];
      for (const entry of timeseries) {
        if (entry.time && entry.time.startsWith(date)) {
          const t = entry?.data?.instant?.details?.air_temperature;
          if (Number.isFinite(t)) temps.push(t);
        }
      }

      if (temps.length === 0) {
        // MET.no only covers 10 days; try next available if date not found
        return makeSourceOutcome('MET.no', { status: 'fail', reason: 'target_date_not_found', providerKey: 'metno' });
      }

      const minC = Math.min(...temps);
      const maxC = Math.max(...temps);

      return makeSourceOutcome('MET.no', {
        providerKey: 'metno',
        forecast: buildMarketAlignedForecast({
          minTempC: minC,
          maxTempC: maxC,
          source: 'MET.no',
          confidence: 0.88,
          matchedDate: date,
          timeBasis: 'hourly_local_day',
          sampleCount: temps.length
        })
      });
    } catch (e) {
      return makeSourceOutcome('MET.no', { status: 'fail', reason: sanitizeSourceReason(e), providerKey: 'metno' });
    }
  });
}

async function fetchEnsembleForecast(city, date) {
  if (!city) return null;
  const coords = resolveCityCoords(city);
  if (!coords.found) {
    return {
      available: false,
      city,
      resolvedCityKey: coords.cityKey,
      coordSource: null,
      date,
      ...buildCoordsMissingDiagnostics(coords)
    };
  }

  const { lat, lon } = coords;

  // Fetch all sources in parallel
  // MET.no replaces ECMWF to halve Open-Meteo API quota usage
  const outcomes = await Promise.all([
    fetchMetNo(lat, lon, city, date, coords.cityKey),
    fetchOpenMeteo(lat, lon, date, coords.cityKey),
    fetchNOAA(city, date, coords.cityKey),
    fetchXweather(city, date, lat, lon, coords.cityKey),
    fetchWttrIn(city, date, coords.cityKey)
  ]);

  // P1: Fetch GFS 31-member ensemble for bucket probability
  let gfsEnsemble = null;
  if (ensembleForecaster) {
    try {
      gfsEnsemble = await ensembleForecaster.fetchGFSEnsemble(lat, lon, date, { timeout: 12000 });
      if (gfsEnsemble?.success) {
        const spread = ensembleForecaster.ensembleSpread(gfsEnsemble.members);
        console.error(`  ✅ GFS ${city}: ${gfsEnsemble.memberCount} members, mean=${spread.mean?.toFixed(1)}°C=${(spread.mean*9/5+32).toFixed(1)}°F, σ=${spread.sigma?.toFixed(2)}°C`);
      } else {
        console.error(`  ❌ GFS ${city}: ${gfsEnsemble?.reason || 'unknown failure'}`);
      }
    } catch (e) {
      console.error(`  ❌ GFS ${city} exception: ${e.message}`);
      // DIRECT FALLBACK: fetch ensemble directly if module fails (with rate limit protection)
      try {
        await new Promise(r => setTimeout(r, 2000)); // wait 2s before fallback
        const fallbackRes = await axios.get('https://ensemble-api.open-meteo.com/v1/ensemble', {
          params: { latitude: lat, longitude: lon, hourly: 'temperature_2m', forecast_days: 7, timezone: 'auto' },
          timeout: 12000
        });
        const fh = fallbackRes?.data?.hourly;
        if (fh?.time) {
          const targetDay = date;
          const indices = [];
          for (let i = 0; i < fh.time.length; i++) {
            if (fh.time[i].startsWith(targetDay)) indices.push(i);
          }
          if (indices.length > 0) {
            const members = [];
            // Control
            const ctrlTemps = indices.map(i => fh.temperature_2m[i]).filter(Number.isFinite);
            if (ctrlTemps.length) members.push({ member: 0, maxTempC: Math.max(...ctrlTemps), minTempC: Math.min(...ctrlTemps), meanTempC: ctrlTemps.reduce((a,b)=>a+b,0)/ctrlTemps.length, temps: ctrlTemps, label: 'control' });
            for (let m = 1; m <= 30; m++) {
              const key = `temperature_2m_member${String(m).padStart(2,'0')}`;
              if (!fh[key]) continue;
              const temps = indices.map(i => fh[key][i]).filter(Number.isFinite);
              if (temps.length) members.push({ member: m, maxTempC: Math.max(...temps), minTempC: Math.min(...temps), meanTempC: temps.reduce((a,b)=>a+b,0)/temps.length, temps, label: key });
            }
            if (members.length >= 20) {
              gfsEnsemble = { success: true, memberCount: members.length, members, targetDate: targetDay };
              console.error(`  ✅ GFS ${city} FALLBACK: ${members.length} members`);
            }
          }
        }
      } catch (fe) {
        console.error(`  ❌ GFS ${city} fallback also failed: ${fe.message}`);
      }
    }
  } else {
    console.error(`  ❌ GFS ${city}: ensembleForecaster module not loaded`);
  }

  // Pass 2: use learned weights when available, per-source fallback to base
  const _effectiveWeights = ensembleWeightLearner
    ? ensembleWeightLearner.getLearnedWeights(ENSEMBLE_BASE_WEIGHTS)
    : ENSEMBLE_BASE_WEIGHTS;

  const sources = outcomes
    .filter(outcome => outcome.status === 'ok' && outcome.forecast)
    .map(outcome => ({
      name: outcome.name,
      weight: _effectiveWeights[outcome.name] ?? ENSEMBLE_BASE_WEIGHTS[outcome.name] ?? 0.10,
      forecast: outcome.forecast,
      confidence: outcome.forecast.confidence
    }));

  const diagnostics = buildSourceDiagnostics(outcomes);

  // Report source contributions for debugging
  if (process.env.ENSEMBLE_DEBUG === 'true') console.error('=== ENSEMBLE SOURCE REPORT ===');
  if (process.env.ENSEMBLE_DEBUG === 'true') console.error('City:', city, 'Resolved:', coords.cityKey, 'Date:', date, 'CoordSource:', coords.coordSource);
  if (process.env.ENSEMBLE_DEBUG === 'true') console.error('Statuses:', diagnostics.sourceStatus);

  for (const outcome of outcomes.filter(outcome => outcome.status !== 'ok')) {
    console.error(`  ❌ Source ${outcome.name} failed for ${city}/${date}: ${outcome.reason || outcome.status}`);
    if (process.env.ENSEMBLE_DEBUG === 'true') console.error(`  ${outcome.name}: ${outcome.status} (${outcome.reason || 'no_data'})`);
  }

  if (sources.length === 0) {
    if (process.env.ENSEMBLE_DEBUG === 'true') console.error('===========================');
    return {
      available: false,
      city,
      resolvedCityKey: coords.cityKey,
      coordSource: coords.coordSource,
      date,
      rawSources: [],
      sources: [],
      sourceStatus: diagnostics.sourceStatus,
      sourceValues: diagnostics.sourceValues,
      sourceReasons: diagnostics.sourceReasons,
      providerStatusDetails: diagnostics.providerStatusDetails,
      ensembleSourceCount: 0,
      ensembleDegraded: true,
      ensembleFailureReasons: diagnostics.ensembleFailureReasons,
      activeWeights: {},
      activeSourceWeights: {},
      baseSourceWeights: Object.fromEntries(Object.entries(ENSEMBLE_BASE_WEIGHTS).map(([name, weight]) => [sourceFieldKey(name), weight])),
      modelSpread: null
    };
  }

  // Calculate weighted ensemble
  const totalWeight = sources.reduce((sum, s) => sum + s.weight, 0);
  let weightedTemp = 0;
  let weightedMin = 0;
  let weightedMax = 0;
  let weightedConfidence = 0;
  const temps = [];
  const activeSourceWeights = {};

  let validWeightSum = 0;
  for (const source of sources) {
    const rawWeight = source.weight;
    const avgT = source.forecast?.avgTemp;
    const minT = source.forecast?.minTemp;
    const maxT = source.forecast?.maxTemp;
    const conf = source.forecast?.confidence;
    // Skip any source whose temperature is not a finite number — guards against NaN poisoning
    if (!Number.isFinite(avgT) || !Number.isFinite(maxT)) {
      console.error(`  ⚠️ Skipping ${source.name} from ensemble: avgTemp=${avgT} maxTemp=${maxT} (non-finite)`);
      continue;
    }
    validWeightSum += rawWeight;
    const weight = rawWeight; // will be normalized by validWeightSum below
    activeSourceWeights[sourceFieldKey(source.name)] = rawWeight;
    weightedTemp += avgT * weight;
    weightedMin += (Number.isFinite(minT) ? minT : avgT) * weight;
    weightedMax += maxT * weight;
    weightedConfidence += (Number.isFinite(conf) ? conf : 0.8) * weight;
    temps.push(avgT);
    if (process.env.ENSEMBLE_DEBUG === 'true') console.error(`  ${source.name}: ✓ avgTemp=${avgT?.toFixed(1)}°C weight=${rawWeight}`);
  }
  // Normalize by actual sum of valid weights (not total, which may include skipped sources)
  if (validWeightSum > 0) {
    weightedTemp /= validWeightSum;
    weightedMin /= validWeightSum;
    weightedMax /= validWeightSum;
    weightedConfidence /= validWeightSum;
    for (const k of Object.keys(activeSourceWeights)) {
      activeSourceWeights[k] = Math.round(activeSourceWeights[k] / validWeightSum * 10000) / 10000;
    }
  } else {
    // No valid sources after NaN filtering — this shouldn't happen since sources filtered by status===ok
    console.error('  ⚠️ All sources had non-finite temperatures after NaN guard — ensemble unavailable');
    return { available: false, city, resolvedCityKey: coords.cityKey, coordSource: coords.coordSource, date, rawSources: [], sources: [], sourceStatus: diagnostics.sourceStatus, sourceValues: diagnostics.sourceValues, sourceReasons: diagnostics.sourceReasons, providerStatusDetails: diagnostics.providerStatusDetails, ensembleSourceCount: 0, ensembleDegraded: true, ensembleFailureReasons: ['all_sources_nan'], activeWeights: {}, activeSourceWeights: {}, baseSourceWeights: Object.fromEntries(Object.entries(ENSEMBLE_BASE_WEIGHTS).map(([n, w]) => [sourceFieldKey(n), w])), modelSpread: null };
  }
  if (process.env.ENSEMBLE_DEBUG === 'true') console.error('===========================');

  // Adjust confidence based on model agreement
  const tempRange = Math.max(...temps) - Math.min(...temps);
  const agreementFactor = Math.max(0.5, 1 - (tempRange / 10));
  const finalConfidence = weightedConfidence * agreementFactor;

  return {
    available: true,
    city,
    resolvedCityKey: coords.cityKey,
    coordSource: coords.coordSource,
    date,
    avgTemp: weightedTemp,
    minTemp: weightedMin,
    maxTemp: weightedMax,
    confidence: finalConfidence,
    sources: sources.filter(s => Number.isFinite(s.forecast?.avgTemp)).map(s => ({ name: s.name, temp: s.forecast.avgTemp.toFixed(1) })),
    rawSources: sources,
    sourceStatus: diagnostics.sourceStatus,
    sourceValues: diagnostics.sourceValues,
    sourceReasons: diagnostics.sourceReasons,
    providerStatusDetails: diagnostics.providerStatusDetails,
    ensembleSourceCount: sources.length,
    ensembleDegraded: sources.length < 2 || diagnostics.ensembleFailureReasons.length > 0,
    ensembleFailureReasons: diagnostics.ensembleFailureReasons,
    activeWeights: activeSourceWeights,
    activeSourceWeights,
    baseSourceWeights: Object.fromEntries(Object.entries(ENSEMBLE_BASE_WEIGHTS).map(([name, weight]) => [sourceFieldKey(name), weight])),
    modelSpread: tempRange.toFixed(1), // How much models disagree
    // P1: GFS 31-member ensemble data for bucket probability
    gfsEnsemble: gfsEnsemble?.success ? {
      memberCount: gfsEnsemble.memberCount,
      members: gfsEnsemble.members,
      spread: ensembleForecaster?.ensembleSpread(gfsEnsemble.members)
    } : null
  };
}

// ============ ML CALIBRATION ============

function applyMLCalibration(city, ensemble) {
  if (!mlForecaster || !mlForecaster.getMLCalibratedForecast) {
    return {
      ...ensemble,
      mlCalibrated: false,
      calibrationNote: 'ML module not available'
    };
  }
  
  try {
    const calibrated = mlForecaster.getMLCalibratedForecast(city, ensemble.date, ensemble);
    
    return {
      ...ensemble,
      avgTemp: calibrated.temperature || ensemble.avgTemp,
      confidence: calibrated.confidence || ensemble.confidence,
      uncertainty: calibrated.uncertainty,
      mlCalibrated: true,
      calibrationFactors: calibrated.factors
    };
  } catch (e) {
    return {
      ...ensemble,
      mlCalibrated: false,
      calibrationError: e.message
    };
  }
}

// ============ EDGE CALCULATION ============

function erf(x) {
  const sign = x < 0 ? -1 : 1;
  x = Math.abs(x);
  const a1 = 0.254829592, a2 = -0.284496736, a3 = 1.421413741, a4 = -1.453152027, a5 = 1.061405429, p = 0.3275911;
  const t = 1 / (1 + p * x);
  const y = 1 - (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t * Math.exp(-x * x);
  return sign * y;
}

function normalCdf(x, mean, sigma) {
  if (!sigma || sigma <= 0) return x >= mean ? 1 : 0;
  return 0.5 * (1 + erf((x - mean) / (sigma * Math.sqrt(2))));
}

function calcEdge(forecast, market, midPrice, sigmaC = 2.0, ensembleData = null) {
  let forecastProb = 0.5;
  let method = 'gaussian_fallback';
  let ensembleProb = null;

  // P1: Use real GFS ensemble if available
  if (ensembleData?.gfsEnsemble?.members?.length >= 20 && ensembleForecaster) {
    // FORCE FIX: override market type for "or higher/above" questions
    const q = (market.question || '').toLowerCase();
    const fixedMarket = { ...market };
    if ((q.includes('or higher') || q.includes('or above') || q.includes('above ')) && fixedMarket.type === 'single') {
      fixedMarket.type = q.includes('°f') || q.includes('f ') || q.includes('fahrenheit') ? 'above_f' : 'above';
      console.error(`  FORCE FIX: "${q.slice(0,60)}" → type=${fixedMarket.type} (was single)`);
    }
    
    const ensResult = ensembleForecaster.calcEnsembleProbability(ensembleData.gfsEnsemble, fixedMarket);
    if (ensResult.memberCount >= 20) {
      forecastProb = ensResult.prob;
      method = ensResult.method;
      ensembleProb = ensResult;
    }
  }

  // Fallback: Gaussian CDF (used when ensemble has <20 members)
  if (method === 'gaussian_fallback') {
    if (market.type === 'range' || market.type === 'range_c') {
      const [min, max] = String(market.threshold).split('-').map(x => parseInt(x, 10));
      let minC, maxC;
      if (market.type === 'range_c') {
        // Threshold already in Celsius
        minC = min; maxC = max;
      } else if (Array.isArray(market.tempC) && market.tempC.length >= 2) {
        // Pre-computed from template — most reliable, avoid double-conversion
        minC = market.tempC[0]; maxC = market.tempC[1];
      } else {
        // Default: Fahrenheit (US markets without °C in question)
        minC = (min - 32) * 5 / 9;
        maxC = (max - 32) * 5 / 9;
      }
      forecastProb = Math.max(0, Math.min(1, normalCdf(maxC, forecast, sigmaC) - normalCdf(minC, forecast, sigmaC)));
      // Log if this is a suspiciously low probability with high market confidence
      if (forecastProb < 0.05) {
        console.error(`  ⚠️ CALIB: range market fProb=${(forecastProb*100).toFixed(1)}% | forecast=${forecast?.toFixed(1)}°C | range=[${minC?.toFixed(1)},${maxC?.toFixed(1)}]°C | sigma=${sigmaC.toFixed(2)} | type=${market.type}`);
      }
    } else if (market.type === 'above_f') {
      const targetC = (market.threshold - 32) * 5 / 9;
      forecastProb = 1 - normalCdf(targetC, forecast, sigmaC);
    } else if (market.type === 'above') {
      forecastProb = 1 - normalCdf(market.threshold, forecast, sigmaC);
    } else {
      // Single-degree target: ±0.75°C band (wider than original ±0.5 to avoid extreme probs)
      const low = market.threshold - 0.75;
      const high = market.threshold + 0.75;
      forecastProb = Math.max(0, Math.min(1, normalCdf(high, forecast, sigmaC) - normalCdf(low, forecast, sigmaC)));
    }
  }

  // P2: Brier score self-calibration
  let brierCal = null;
  if (brierTracker && market.city) {
    brierCal = brierTracker.calibrateProbability(market.city, forecastProb);
    forecastProb = brierCal.calibratedProb;
  }

  // Guard: reject extreme market prices (traps) — UNLESS edge is ≥ 35% (high conviction)
  const rawEdge = Math.abs(forecastProb - midPrice);
  if ((midPrice > 0.92 || midPrice < 0.08) && rawEdge < 0.35) {
    return {
      edge: rawEdge,
      forecastProb,
      rawForecastProb: forecastProb,
      direction: forecastProb > midPrice ? 'BUY YES' : 'BUY NO',
      method: 'rejected_extreme_price',
      ensembleProb: null,
      spreadFactor: 1,
      spreadSigma: null,
      brierCalibration: brierCal ? { rawProb: brierCal.rawProb, correction: brierCal.correction, confidence: brierCal.calibrationConfidence, samples: brierCal.calibrationSamples, brier: brierCal.brier } : null,
      kelly: null
    };
  }

  const edge = Math.abs(forecastProb - midPrice);
  const direction = forecastProb > midPrice ? 'BUY YES' : 'BUY NO';

  // P2.5: Ensemble spread filter — high disagreement = shrink Kelly
  let spreadFactor = 1.0;
  let spreadSigma = null;
  if (ensembleData?.gfsEnsemble?.spread) {
    spreadSigma = ensembleData.gfsEnsemble.spread.sigma;
    // sigma < 1.5°C = high agreement (factor 1.0)
    // sigma 1.5-3.0°C = moderate (factor 0.5-1.0)
    // sigma > 3.0°C = high disagreement (factor 0.2)
    if (spreadSigma <= 1.5) {
      spreadFactor = 1.0;
    } else if (spreadSigma <= 3.0) {
      spreadFactor = 1.0 - ((spreadSigma - 1.5) / 1.5) * 0.5; // linear decay from 1.0 to 0.5
    } else {
      spreadFactor = Math.max(0.2, 0.5 - ((spreadSigma - 3.0) / 3.0) * 0.3); // decay to 0.2
    }
  }

  // P1: Kelly sizing with spread adjustment
  let kelly = null;
  if (kellySizer) {
    kelly = kellySizer.kellyPosition(edge, midPrice, direction, 1000); // bankroll set at execution time
    if (kelly.sizeUSD > 0 && spreadFactor < 1.0) {
      kelly = {
        ...kelly,
        sizeUSD: Math.round(kelly.sizeUSD * spreadFactor * 100) / 100,
        spreadAdjusted: true,
        spreadFactor: Math.round(spreadFactor * 100) / 100,
        originalSize: kelly.sizeUSD
      };
    }
  }

  // P2.5: Multi-model consensus — blend ensemble prob with deterministic sources
  let consensusProb = forecastProb;
  let consensusMethod = method;
  if (ensembleData?.gfsEnsemble?.members?.length >= 20 && ensembleData?.avgTemp != null) {
    // Ensemble gives bucket probability, deterministic gives Gaussian probability
    // Weight: 60% ensemble, 40% deterministic (ensemble is more reliable for bucket markets)
    const deterministicProb = forecastProb; // already computed from Gaussian if ensemble wasn't used
    if (method !== 'ensemble_range' && method !== 'ensemble_above' && method !== 'ensemble_exact') {
      // We have both — blend them
      consensusProb = 0.6 * forecastProb + 0.4 * deterministicProb;
      consensusMethod = 'consensus_blend';
    } else {
      // Ensemble was already used — just note it
      consensusMethod = method + '_consensus';
    }
  }

  return {
    edge: Math.abs(consensusProb - midPrice),
    forecastProb: consensusProb,
    rawForecastProb: forecastProb,
    direction: consensusProb > midPrice ? 'BUY YES' : 'BUY NO',
    method: consensusMethod,
    ensembleProb,
    spreadFactor: Math.round(spreadFactor * 100) / 100,
    spreadSigma: spreadSigma ? Math.round(spreadSigma * 100) / 100 : null,
    brierCalibration: brierCal ? {
      rawProb: brierCal.rawProb,
      correction: brierCal.correction,
      confidence: brierCal.calibrationConfidence,
      samples: brierCal.calibrationSamples,
      brier: brierCal.brier
    } : null,
    kelly: kelly ? {
      sizeUSD: kelly.sizeUSD,
      kellyFraction: kelly.kellyFraction,
      capped: kelly.capped,
      reason: kelly.reason
    } : null
  };
}

// ============ MAIN SCAN ============

async function getMarketData(marketId) {
  try {
    const res = await axios.get(`https://gamma-api.polymarket.com/markets/${marketId}`, { timeout: 5000 });
    return res.data;
  } catch (e) { 
    return null; 
  }
}

async function scan() {
  const isJson = process.argv.includes('--json');
  const useML = process.argv.includes('--ml');
  const showAll = process.argv.includes('--all');
  const debugMarkets = process.argv.includes('--debug-markets');
  const modeArg = process.argv.find(a => a.startsWith('--mode='));
  const mode = modeArg ? modeArg.split('=')[1] : 'production';
  const outArg = process.argv.find(a => a.startsWith('--out='));
  const outFile = outArg ? outArg.slice('--out='.length) : null;
  const maxMarkets = process.argv.includes('--test') ? 3 : 999;
  const scanStart = new Date();
  const MIN_HOURS = 12;
  const LEAD_EDGE = 15;
  const LEAD_CONF = 70;
  const AUTO_EDGE = 25;
  const AUTO_CONF = 80;
  
  if (!isJson) {
    console.log('\n╔════════════════════════════════════════════════════════╗');
    console.log('║  🌡️  WEATHERCLAW ENSEMBLE + ML EDGE SCANNER 🌡️       ║');
    console.log('╚════════════════════════════════════════════════════════╝\n');
    console.log(`📅 Dynamic scan started: ${scanStart.toLocaleString('en-US', { hour12: false })}`);
    console.log(`⏱️  Filter: temperature markets resolving in >${MIN_HOURS}h`);
    console.log('⏳ Fetching multi-source ensemble forecasts...\n');
  }
  
  // Fetch real markets from Polymarket
  let markets = await fetchRealMarkets({ minHoursToResolution: MIN_HOURS, now: scanStart, debug: debugMarkets && !isJson });

  // ============================================================
  // PRIMARY DISCOVERY: Temperature Page → Event Hydration
  // ============================================================
  let temperaturePageResult = null;
  let temperaturePageValidationReport = null;
  let validatorPathResolved = null;
  let validatorError = null;
  let fallbackReason = null;
  let localDiscovery = { publicSearch: 0, slug: 0, deepPage: 0, temperaturePage: 0 };
  
  if (!isJson) console.error('🔍 Running canonical temperature page discovery...');

  try {
    // Hard 60s timeout on temperature page discovery — runGammaTemperatureValidation
    // paginates Gamma events API with up to 101 calls and no internal timeout.
    temperaturePageResult = await Promise.race([
      discoverFromTemperaturePage({ debug: debugMarkets && !isJson }),
      new Promise(resolve => setTimeout(() => {
        console.error('⚠️ discoverFromTemperaturePage timeout (60s) — proceeding with existing markets');
        resolve(null);
      }, 60000))
    ]);
    
    if (temperaturePageResult) {
      validatorPathResolved = temperaturePageResult.validatorPathResolved || validatorPathResolved;
      validatorError = temperaturePageResult.error || null;
      temperaturePageValidationReport = temperaturePageResult.validationReport || temperaturePageValidationReport;
      if (temperaturePageResult.error) fallbackReason = `gamma_validator_failed: ${temperaturePageResult.error}`;
    }

    if (temperaturePageResult && temperaturePageResult.markets && temperaturePageResult.markets.length > 0) {
      const { markets: tpMarkets, validationReport } = temperaturePageResult;
      temperaturePageValidationReport = validationReport;
      
      if (!isJson) {
        console.error(`📊 Temperature Page Discovery Report:`);
        console.error(`   Official count: ${validationReport.officialPageMarketCount}`);
        console.error(`   Gamma raw events: ${validationReport.gammaEventCountRaw}`);
        console.error(`   Gamma qualified events: ${validationReport.gammaEventCountQualified}`);
        console.error(`   Hydrated active future markets: ${validationReport.gammaHydratedActiveFutureMarketCount}`);
        console.error(`   Actionable: ${validationReport.actionableCount} | Watchlist: ${validationReport.watchlistCount}`);
        console.error(`   Fail-closed: ${validationReport.failClosedStatus}`);
        console.error(`   Past-dated page seeds: ${validationReport.pastDatedPageSeedSlugs.length}`);
        console.error(`   True missing page seeds: ${validationReport.trueMissingPageSeedSlugs.length}`);
      }
      
      localDiscovery.temperaturePage = tpMarkets.length;
      
      const existingById = new Map(markets.map(m => [String(m.id), m]));
      for (const m of tpMarkets) {
        existingById.set(String(m.id), m);
      }
      markets = Array.from(existingById.values());
      
      if (!isJson) console.error(`✅ Temperature page: ${tpMarkets.length} markets added\n`);
    }
  } catch (e) {
    fallbackReason = `temperature_page_discovery_error: ${e.message}`;
    if (!isJson) console.error(`⚠️ Temperature page error: ${e.message}\n`);
  }

  if (!temperaturePageValidationReport) {
    fallbackReason = fallbackReason || 'gamma_validator_unavailable';
  }

  // ============================================================
  // SECONDARY: Gamma/Clob discovery (enrichment only)
  // ============================================================
  const { localCityMarkets, methodCounts } = await discoverLocalCityMarkets({ now: scanStart });
  localDiscovery = { ...localDiscovery, ...methodCounts };
  if (localCityMarkets && localCityMarkets.length > 0) {
    console.error(`Discovery: temperaturePage=${localDiscovery.temperaturePage}, publicSearch=${methodCounts.publicSearch}, slug=${methodCounts.slug}, deepPage=${methodCounts.deepPage}, merged=${localCityMarkets.length}`);
    const existingById = new Map(markets.map(m => [String(m.id), m]));
    for (const m of localCityMarkets) {
      if (!existingById.has(String(m.id))) {
        existingById.set(String(m.id), m);
      }
    }
    markets = Array.from(existingById.values());
  } else {
    console.error(`Discovery: temperaturePage=${localDiscovery.temperaturePage}, publicSearch=${methodCounts.publicSearch}, slug=${methodCounts.slug}, deepPage=${methodCounts.deepPage}, merged=0`);
  }
  // Pass 1: CLOB enrichment (non-blocking, best-effort)
  // Adds clobBestBid/Ask, depth, executable price, spread, slippage to each market.
  // Falls back gracefully if CLOB is unavailable or any individual market call fails.
  // Budget: skip entirely if pre-loop already consumed >420s; pass deadline so it stops at 480s from scanStart.
  let clobEnrichedCount = 0;
  const _preLoopElapsedMs = Date.now() - scanStart.getTime();
  if (mergedMarketView && _preLoopElapsedMs < 420000) {
    try {
      const _clobDeadline = scanStart.getTime() + 480000; // CLOB must release by 480s from scan start
      markets = await mergedMarketView.enrichMarketsWithClob(markets, { deadline: _clobDeadline });
      clobEnrichedCount = markets.filter(m => m.clobEnriched).length;
      if (!isJson) console.error(`🔗 CLOB enrichment: ${clobEnrichedCount}/${markets.length} markets enriched (pre-loop: ${Math.round(_preLoopElapsedMs/1000)}s elapsed)`);
    } catch (e) {
      if (!isJson) console.error(`⚠️ CLOB enrichment failed (non-fatal): ${e.message}`);
    }
  } else {
    if (!isJson) console.error(`⚠️ CLOB enrichment skipped — pre-loop took ${Math.round(_preLoopElapsedMs/1000)}s (budget exhausted)`);
  }

  // Post-merge eligibility override: all properly-resolved local city temperature markets
  // should be tradeable regardless of discovery path. The canonical validator or broad scan
  // may have set tradeEligible=false due to path-specific policy checks. Override here so
  // the scoring pass sees the correct eligibility.
  const nowMs = scanStart.getTime();
  for (const m of markets) {
    if (m.tradeEligible !== true && m.marketClass === 'local_city_temperature') {
      // If city was not set by the discovery path (e.g. validator slug mismatch), try to
      // detect it from the question text so this market can still be traded.
      let cityKey = m.city || null;
      if (!cityKey && m.question) {
        const nq = normalizeCityKey(m.question);
        for (const cn of Object.keys(CITY_COORDS)) {
          if (nq.includes(cn)) { cityKey = cn; break; }
        }
      }
      if (cityKey) {
        const coords = resolveCityCoords(cityKey);
        if (coords.found && m.endDate && new Date(m.endDate).getTime() > nowMs) {
          if (!m.city) m.city = cityKey;  // backfill so forecast lookup works
          m.tradeEligible = true;
          m.excludedReason = null;
        }
      }
    }
  }

  const diagnostics = {
    mode,
    minHoursToResolution: MIN_HOURS,
    candidatesAfterTimeFilter: markets.length,
    clobEnrichedCount,
    citiesNotInCoords: Array.from(new Set(markets
      .map(m => {
        const resolved = resolveCityCoords(m.city);
        return resolved.found ? null : resolved.requestedKey;
      })
      .filter(Boolean))).sort()
  };
  
  // Limit markets for faster testing
  if (markets.length > maxMarkets) {
    markets = markets.slice(0, maxMarkets);
  }
  
  if (markets.length === 0) {
    if (isJson) {
      console.log(JSON.stringify({
        timestamp: new Date().toISOString(),
        scanStartedAt: scanStart.toISOString(),
        minHoursToResolution: MIN_HOURS,
        totalMarkets: 0,
        edgesFound: 0,
        qualifyingEdges: 0,
        highConfidenceEdges: 0,
        skipped: 0,
        dateBuckets: {},
        edges: [],
        highConfidenceSet: [],
        allEdges: showAll ? [] : undefined,
        skippedDetails: showAll ? [] : undefined,
        ensemble: true,
        mlEnabled: useML,
        message: 'No temperature markets resolving in >12h found right now'
      }, null, 2));
    } else {
      console.log('❌ No temperature markets resolving in >12h found right now');
    }
    return [];
  }
  
  if (!isJson) console.log(`📊 Found ${markets.length} temperature markets\n`);
  
  const edges = [];
  const skipped = [];
  const calibration = loadCalibration();
  // Use remaining budget: stop 60s before the actual 600s kill timer.
  // scanStart-relative so pre-loop time is accounted for (previously was Date.now()+240s
  // which always added 240s on top of however long pre-loop took, causing 600s overrun).
  const scanDeadline = Math.min(
    scanStart.getTime() + 540000,   // hard cap: 540s from scan start (60s before 600s kill)
    Date.now() + 480000             // soft cap: never more than 480s from now
  );
  const forecastResolvedCitiesSet = new Set();
  const forecastMissingCitiesSet = new Set();
  const providerStatusSummary = {};
  let marketDataMissingCount = 0;

  // Pass 2: load archive cache once for the whole scan (disk read, fast)
  const _archiveCache = (historicalArchive && ensembleWeightLearner)
    ? historicalArchive.loadCache()
    : null;
  const todayStr = scanStart.toISOString().split('T')[0];

  // Pass 2: redeem any stored predictions whose dates have now passed
  let _learningCycleDiag = null;
  if (ensembleWeightLearner) {
    try {
      _learningCycleDiag = await ensembleWeightLearner.redeemPendingPredictions();
    } catch (e) {
      console.error('[weight-learner] redemption error (non-fatal):', e.message);
    }
  }

  // Pass 2b: redeem city temperature bias predictions
  if (cityBiasTracker) {
    try {
      const bStats = await cityBiasTracker.redeemPendingPredictions();
      if (bStats.redeemed > 0) console.error(`[bias-tracker] redeemed ${bStats.redeemed} predictions (${bStats.failed} failed, ${bStats.skipped} not-yet-due)`);
    } catch (e) {
      console.error('[bias-tracker] redemption error (non-fatal):', e.message);
    }
  }

  if (minimaxRefiner) minimaxRefiner._callCount = 0; // reset per-scan Minimax call cap
  for (const market of markets) {
    if (Date.now() > scanDeadline) {
      if (!isJson) console.log('⏰ Approaching scan timeout, stopping market processing.');
      skipped.push({ market: '(remaining markets)', reason: 'Scan timeout approaching' });
      break;
    }
    const hoursToEnd = getHoursToResolution(market.endDate, scanStart);
    
    const coordResolution = resolveCityCoords(market.city);
    const [ensemble, marketData] = await Promise.all([
      fetchEnsembleForecast(market.city, market.date),
      getMarketData(market.id)
    ]);
    if (ensemble?.providerStatusDetails) mergeProviderStatusSummary(providerStatusSummary, ensemble.providerStatusDetails);
    
    if (!ensemble || ensemble.available !== true) {
      if (market.city) forecastMissingCitiesSet.add(market.city.toLowerCase());
      skipped.push({
        market: market.question,
        city: market.city,
        date: market.date,
        reason: coordResolution.found ? 'No forecast available' : `Missing city coords: ${coordResolution.requestedKey}`,
        resolvedCityKey: ensemble?.resolvedCityKey || coordResolution.cityKey,
        coordSource: ensemble?.coordSource || null,
        sourceStatus: ensemble?.sourceStatus || {},
        sourceValues: ensemble?.sourceValues || {},
        sourceReasons: ensemble?.sourceReasons || {},
        providerStatusDetails: ensemble?.providerStatusDetails || buildCoordsMissingDiagnostics(coordResolution).providerStatusDetails,
        ensembleSourceCount: ensemble?.ensembleSourceCount || 0,
        ensembleDegraded: ensemble?.ensembleDegraded !== false,
        ensembleFailureReasons: ensemble?.ensembleFailureReasons || ['coords:missing_coords']
      });
      continue;
    }
    
    if (market.city) forecastResolvedCitiesSet.add(market.city.toLowerCase());

    // Pass 2: store current predictions for future redemption once market date passes
    if (ensembleWeightLearner && ensemble.rawSources?.length && coordResolution.found) {
      ensembleWeightLearner.storePrediction(
        ensemble.resolvedCityKey || market.city,
        market.date,
        ensemble.rawSources,
        coordResolution.lat,
        coordResolution.lon
      );
    }

    // Pass 2b: store forecast temp for city bias calibration
    if (cityBiasTracker && coordResolution.found && Number.isFinite(ensemble.maxTemp)) {
      cityBiasTracker.storePrediction(
        ensemble.resolvedCityKey || market.city,
        market.date,
        ensemble.maxTemp,
        coordResolution.lat,
        coordResolution.lon,
        (ensemble.sources || []).map(s => s.name || s)
      );
    }

    if (!marketData) {
      marketDataMissingCount++;
      skipped.push({ market: market.question, reason: 'No market data' });
      continue;
    }
    
    // Apply ML calibration if requested
    let forecast = ensemble;
    if (useML) {
      forecast = applyMLCalibration(market.city, ensemble);
    }
    
    const bestBid = parseFloat(marketData.bestBid || 0);
    const bestAsk = parseFloat(marketData.bestAsk || 1);
    const midPrice = (bestBid + bestAsk) / 2;
    const spread = Math.max(0, bestAsk - bestBid);
    const slippageEstimatePercent = Math.round((spread * 0.5) * 10000) / 100;
    const volumeUsd = parseFloat(marketData.volume || market.volume || 0);
    const liquidityUsd = parseFloat(marketData.liquidityNum || market.liquidity || 0);

    const sourceMae = { 'MET.no': 1.4, ECMWF: 1.4, NOAA: 1.8, 'Open-Meteo': 2.0, Xweather: 2.0, 'wttr.in': 2.6 };
    const sourceNames = (forecast.sources || []).map(s => s.name || s);
    const avgMae = sourceNames.length
      ? sourceNames.reduce((acc, s) => acc + (sourceMae[s] || 2.4), 0) / sourceNames.length
      : 2.4;
    // sigma = forecast uncertainty. MAE * 1.25 converts to Gaussian sigma.
    // Model spread is weighted at 0.2 (was 0.4) — reduce inflation from source disagreement.
    // Floor at 1.8°C (slightly below old 2.0 — tighter when single top-tier source like MET.no).
    // Ceiling at 5.0°C.
    const rawSpread = parseFloat(forecast.modelSpread || '0');
    const sigmaC = Math.max(1.8, Math.min(5.0, avgMae * 1.25 + rawSpread * 0.2));

    // Station-to-market settlement offset: airports used for coords run warm/cool vs city-center.
    // Hardcoded priors — replaced by learned bias from city-bias-tracker once 5+ samples exist.
    // Sign convention: formula is adjustedTemp = rawTemp - priorOffset
    // Positive offset subtracts from forecast (for WARM airports), negative adds (for COOL airports)
    const STATION_OFFSETS_PRIOR = {
      'london': 1.0,        // LHR warm vs Central London → subtract 1°C from forecast
      'paris': -0.5,        // CDG cool vs Parc Montsouris → add 0.5°C to forecast
      'new york': -0.5,     // JFK coastal/cool vs Manhattan → add 0.5°C to forecast
      'nyc': -0.5,
      'chicago': -0.3,      // ORD cool vs downtown → add 0.3°C to forecast
      'tokyo': 0.5,         // HND warm vs Tokyo Obs → subtract 0.5°C from forecast
      'seoul': 0.3,         // airport warm bias → subtract 0.3°C from forecast
      'buenos aires': -0.3, // AEP suburban/cool vs city center → add 0.3°C to forecast
      'sydney': 0.0,
      'singapore': 0.0,
    };
    const resolvedCityKey = forecast.resolvedCityKey || normalizeCityKey(market.city);
    const priorOffset = STATION_OFFSETS_PRIOR[resolvedCityKey] || 0;

    // Get learned bias correction (falls back to prior when <5 samples)
    const biasInfo = cityBiasTracker
      ? cityBiasTracker.getBiasCorrection(resolvedCityKey, priorOffset)
      : { correction: priorOffset, source: 'prior', sampleCount: 0 };

    // adjustedForecastTemp = raw ensemble max − learned bias
    // (positive bias means forecast runs warm → we subtract to correct downward)
    const adjustedForecastTemp = (forecast.maxTemp ?? forecast.avgTemp) - biasInfo.correction;

    const { edge, forecastProb, direction, method, kelly, spreadFactor, spreadSigma } = calcEdge(adjustedForecastTemp, market, midPrice, sigmaC, forecast);
    
    // P3: Minimax M2.7 refinement for significant edges
    let minimaxData = null;
    let finalForecastProb = forecastProb;
    let finalMethod = method;
    if (minimaxRefiner && forecast.gfsEnsemble?.members?.length >= 20 && edge >= 0.25 && (minimaxRefiner._callCount = (minimaxRefiner._callCount || 0) + 1) <= 8) {
      try {
        const gfsTempsC = forecast.gfsEnsemble.members.map(m => m.maxTempC);
        const refined = await minimaxRefiner.refineEdge({
          forecastProb: Math.round(forecastProb * 100),
          marketProb: Math.round(midPrice * 100),
          market: market.question,
          settlementStation: settlementMapper?.resolveSettlement(market.city)?.station || null
        }, gfsTempsC);
        if (refined?.minimaxProb != null) {
          finalForecastProb = refined.forecastProb / 100;
          finalMethod = refined.probabilityMethod;
          minimaxData = {
            minimaxProb: refined.minimaxProb,
            reasoning: refined.minimaxReasoning,
            confidence: refined.minimaxConfidence
          };
        }
      } catch (e) { /* Minimax failure is non-fatal */ }
    }
    
    const edgePercent = Math.round(Math.abs(finalForecastProb - midPrice) * 100);
    const marketProbPercent = Math.round(midPrice * 100);
    const forecastProbPercent = Math.round(finalForecastProb * 100);
    // Diagnostic: log every scored market so we can trace type/threshold/forecast/market mismatches
    const _biasTag = `${biasInfo.source}[n=${biasInfo.sampleCount},corr=${biasInfo.correction>=0?'+':''}${biasInfo.correction?.toFixed(2)}]`;
    console.error(`  EDGE ${market.city||'?'} [${market.type}@${market.threshold}] raw=${forecast.maxTemp?.toFixed(1)}°C adj=${adjustedForecastTemp?.toFixed(1)}°C bias=${_biasTag} fProb=${forecastProbPercent}% mkt=${marketProbPercent}% edge=${edgePercent}% σ=${sigmaC?.toFixed(2)} q="${(market.question||'').slice(0,48)}"`);
    const baseConfidence = Math.round(forecast.confidence * 100);
    const spreadPenalty = Math.min(15, Math.round(parseFloat(forecast.modelSpread || 0) * 2));
    const sourceBonus = Math.min(10, (forecast.sources?.length || 1) * 2);
    const preCalConfidence = baseConfidence - spreadPenalty + sourceBonus;
    const cal = getCalibrationAdjustment(calibration, market.city, direction);

    // Pass 1: CLOB-aware scoring (additive — all fall back gracefully if CLOB unavailable)
    const clobEnriched = market.clobEnriched === true;
    const clobBestBid = clobEnriched ? (market.clobBestBid ?? null) : null;
    const clobBestAsk = clobEnriched ? (market.clobBestAsk ?? null) : null;
    const clobMidpoint = clobEnriched ? (market.clobMidpoint ?? null) : null;
    const clobSpreadPct = clobEnriched ? (market.clobSpreadPct ?? null) : null;
    const clobDepthUsd = clobEnriched ? (market.clobVisibleDepthUsd ?? null) : null;
    const clobStalenessSeconds = clobEnriched ? (market.clobStalenessSeconds ?? null) : null;
    const clobExecutableEntry = clobEnriched ? (market.clobExecutableEntryPrice ?? null) : null;
    const clobExecutableExit = clobEnriched ? (market.clobExecutableExitPrice ?? null) : null;
    const clobSlippagePct = clobEnriched ? (market.clobSlippageEstimatePct ?? null) : null;

    // Configurable thresholds (env vars override defaults)
    const CLOB_MIN_DEPTH_USD = Number(process.env.CLOB_MIN_DEPTH_USD) > 0
      ? Number(process.env.CLOB_MIN_DEPTH_USD) : 50;
    const CLOB_STALE_SECONDS = Number(process.env.CLOB_STALE_SECONDS) > 0
      ? Number(process.env.CLOB_STALE_SECONDS) : 300;
    const CLOB_DEPTH_PENALTY_THRESHOLD = Number(process.env.CLOB_DEPTH_PENALTY_THRESHOLD) > 0
      ? Number(process.env.CLOB_DEPTH_PENALTY_THRESHOLD) : 200;

    // Thin-book hard gate: skip if CLOB data present and depth below minimum
    const skipReasons = [];
    if (clobEnriched && clobDepthUsd !== null && clobDepthUsd < CLOB_MIN_DEPTH_USD) {
      skipped.push({ market: market.question, id: market.id, reason: `thin_book: CLOB depth $${clobDepthUsd.toFixed(0)} < $${CLOB_MIN_DEPTH_USD}` });
      continue;
    }

    // Stale-book penalty: reduce confidence if orderbook is stale
    const clobStalenessPenalty = (clobEnriched && clobStalenessSeconds !== null && clobStalenessSeconds > CLOB_STALE_SECONDS)
      ? Math.min(15, Math.round((clobStalenessSeconds - CLOB_STALE_SECONDS) / 60)) : 0;
    if (clobStalenessPenalty > 0) skipReasons.push(`stale_book:${Math.round(clobStalenessSeconds)}s`);

    // Depth-aware confidence penalty: thin-but-not-gated books reduce confidence
    const clobDepthPenalty = (clobEnriched && clobDepthUsd !== null && clobDepthUsd < CLOB_DEPTH_PENALTY_THRESHOLD)
      ? Math.round((CLOB_DEPTH_PENALTY_THRESHOLD - clobDepthUsd) / CLOB_DEPTH_PENALTY_THRESHOLD * 8) : 0;

    // Effective spread/slippage: prefer CLOB over Gamma estimates when available
    const effectiveSpreadPct = (clobEnriched && clobSpreadPct !== null)
      ? clobSpreadPct
      : Math.round(spread * 10000) / 100;
    const effectiveSlippagePct = (clobEnriched && clobSlippagePct !== null)
      ? clobSlippagePct
      : slippageEstimatePercent;

    if (effectiveSpreadPct > 20) skipReasons.push(`spread_too_wide:${effectiveSpreadPct.toFixed(1)}%`);

    // Apply CLOB penalties to confidence (stale + depth)
    const overallConfidence = Math.max(1, Math.min(99,
      preCalConfidence + cal.delta - clobStalenessPenalty - clobDepthPenalty
    ));

    // P1: Use Kelly sizing when available, fallback to edge-band sizing
    const recommendedSize = kelly && kelly.sizeUSD > 0
      ? Math.max(1, Math.round(kelly.sizeUSD))
      : (edgePercent >= 30 ? 10 : edgePercent >= 25 ? 7 : edgePercent >= 20 ? 5 : 3);

    const goodPrice = effectiveSpreadPct <= 20 && effectiveSlippagePct <= 5 && Math.max(volumeUsd, liquidityUsd) >= 500;
    const liquidityPenalty = Math.max(0, (500 - Math.max(volumeUsd, liquidityUsd)) / 500) * 10;
    // CLOB-aware EV: uses real spread/slippage when available, penalises staleness + thin depth
    const evScore = Math.round((edgePercent
      - (effectiveSlippagePct * 0.8)
      - liquidityPenalty
      - (clobStalenessPenalty * 0.5)
      - (clobDepthPenalty * 0.5)
    ) * 100) / 100;

    // Confidence rating
    let confidenceRating = 'LOW';
    if (overallConfidence >= 80) confidenceRating = 'HIGH';
    else if (overallConfidence >= 65) confidenceRating = 'MEDIUM';
    
    edges.push({
      title: market.question,
      question: market.question,
      market: market.question,
      id: market.id,
      edge: edgePercent,
      forecast: forecast.avgTemp.toFixed(1),
      forecastProb: forecastProbPercent,
      marketProb: marketProbPercent,
      direction,
      slug: marketData.slug,
      discoverySource: market.discoverySource || null,
      marketClass: market.marketClass || 'unknown',
      tradeEligible: market.tradeEligible === true,
      excludedReason: market.excludedReason || null,
      confidence: overallConfidence,
      baseConfidence,
      preCalibrationConfidence: Math.max(1, Math.min(99, preCalConfidence)),
      calibrationDelta: cal.delta,
      calibrationSamplesCity: cal.citySamples,
      calibrationSamplesBucket: cal.bucketSamples,
      localDiscovery,
      confidenceRating,
      overallConfidence,
      recommendedSize,
      city: market.city,
      date: market.date,
      dateBucket: getDateBucket(market.date),
      hoursToEnd: Math.round(hoursToEnd),
      timestamp: new Date().toISOString(),
      sources: forecast.sources?.map(s => s.name).join(', ') || 'Open-Meteo',
      sourceCount: forecast.sources?.length || 1,
      ensembleWeights: Object.fromEntries((forecast.rawSources || []).map(s => [s.name, Number((s.weight || 0).toFixed(3))])),
      ensembleSourcesDetailed: (forecast.rawSources || []).map(s => ({
        name: s.name,
        temp: Number(s.forecast?.avgTemp ?? 0),
        confidence: Number(s.confidence ?? 0),
        normalizedWeight: Number((((s.weight || 0) / Math.max(0.0001, (forecast.rawSources || []).reduce((sum, src) => sum + (src.weight || 0), 0))).toFixed(3)))
      })),
      sourceStatus: forecast.sourceStatus || {},
      sourceValues: forecast.sourceValues || {},
      sourceReasons: forecast.sourceReasons || {},
      providerStatusDetails: forecast.providerStatusDetails || {},
      ensembleSourceCount: forecast.ensembleSourceCount || (forecast.sources?.length || 1),
      ensembleDegraded: Boolean(forecast.ensembleDegraded),
      ensembleFailureReasons: forecast.ensembleFailureReasons || [],
      coordSource: forecast.coordSource || null,
      settlementStation: settlementMapper?.resolveSettlement(market.city)?.station || null,
      resolvedCityKey: forecast.resolvedCityKey || normalizeCityKey(market.city),
      activeWeights: forecast.activeWeights || forecast.activeSourceWeights || {},
      activeSourceWeights: forecast.activeSourceWeights || forecast.activeWeights || {},
      baseSourceWeights: forecast.baseSourceWeights || {},
      mlCalibrated: forecast.mlCalibrated || false,
      modelSpread: forecast.modelSpread || '0.0',
      spreadPercent: Math.round(spread * 10000) / 100,
      slippageEstimatePercent,
      volume: volumeUsd.toFixed(0),
      liquidity: liquidityUsd.toFixed(0),
      goodPrice,
      evScore,
      sigmaC: Math.round(sigmaC * 100) / 100,
      // P1: Ensemble probability method and Kelly sizing
      probabilityMethod: finalMethod,
      minimaxProb: minimaxData?.minimaxProb || null,
      minimaxReasoning: minimaxData?.reasoning || null,
      gfsEnsembleMembers: forecast.gfsEnsemble?.memberCount || 0,
      ensembleFallback: !forecast.gfsEnsemble || (forecast.gfsEnsemble?.memberCount || 0) < 20,
      // GFS ensemble fraction: what fraction of 31 members support the YES condition (temp >= threshold)
      ensembleFraction: (() => {
        const members = forecast.gfsEnsemble?.members;
        if (!members?.length) return null;
        const threshRaw = Array.isArray(market.tempC) ? market.tempC[0] : market.tempC;
        if (threshRaw == null) return null;
        const threshC = Number(threshRaw);
        const aboveCount = members.filter(m => (m.maxTempC ?? m.meanTempC ?? 0) >= threshC).length;
        return Math.round((aboveCount / members.length) * 100) / 100;
      })(),
      ensembleSpread: forecast.gfsEnsemble?.spread?.sigma != null
        ? Math.round(forecast.gfsEnsemble.spread.sigma * 100) / 100 : null,
      sourceAgreement: null,  // Not yet calculated from per-source data; gate skips when null
      sourceCount: null,
      kellySize: kelly?.sizeUSD || null,
      kellyFraction: kelly?.kellyFraction || null,
      // P2.5: Spread filter and consensus
      spreadFactor: kelly?.spreadFactor || null,
      spreadSigma: forecast.gfsEnsemble?.spread?.sigma ? Math.round(forecast.gfsEnsemble.spread.sigma * 100) / 100 : null,
      spreadAdjusted: kelly?.spreadAdjusted || false,
      tier: 'TIER_C',
      qualifies12h: hoursToEnd > MIN_HOURS,
      // Pass 1: CLOB-aware fields (null when CLOB unavailable — never breaks consumers)
      clobEnriched,
      clobBestBid,
      clobBestAsk,
      clobMidpoint,
      clobSpreadPct,
      clobVisibleDepthUsd: clobDepthUsd,
      clobExecutableEntryPrice: clobExecutableEntry,
      clobExecutableExitPrice: clobExecutableExit,
      clobSlippageEstimatePct: clobSlippagePct,
      clobStalenessSeconds,
      clobStalenessPenalty,
      clobDepthPenalty,
      effectiveSpreadPct: Math.round(effectiveSpreadPct * 100) / 100,
      effectiveSlippagePct: Math.round(effectiveSlippagePct * 100) / 100,
      skipReasons
    });
  }
  
  // Sort by expected value, then edge
  edges.sort((a, b) => (b.evScore - a.evScore) || (b.edge - a.edge));

  const tierA = edges.filter(e => e.tradeEligible === true && e.edge >= AUTO_EDGE && e.overallConfidence >= AUTO_CONF && e.goodPrice).map(e => ({ ...e, tier: 'TIER_A' }));
  const tierB = edges.filter(e => e.tradeEligible === true && e.edge >= LEAD_EDGE && e.overallConfidence >= LEAD_CONF && !tierA.find(a => a.id === e.id)).map(e => ({ ...e, tier: 'TIER_B' }));
  const tierC = edges.filter(e => !tierA.find(a => a.id === e.id) && !tierB.find(b => b.id === e.id)).map(e => ({ ...e, tier: 'TIER_C' }));

  // Log why each tier C candidate didn't qualify — critical for diagnosing 0-autotrade-qualified
  for (const e of tierC.slice(0, 20)) {
    const reasons = [];
    if (e.tradeEligible !== true) reasons.push(`tradeEligible=false(${e.excludedReason || 'unknown'})`);
    else if (e.edge < LEAD_EDGE) reasons.push(`edge=${e.edge?.toFixed(1)}%<${LEAD_EDGE}%`);
    else if (e.overallConfidence < LEAD_CONF) reasons.push(`conf=${e.overallConfidence?.toFixed(0)}%<${LEAD_CONF}%`);
    else if (!e.goodPrice) reasons.push(`badPrice(spread=${e.spreadPercent?.toFixed(1)}%,liq=${e.liquidity})`);
    console.error(`  ⬇️ TIER_C: ${(e.market || e.question || '').slice(0, 60)} → ${e.direction} edge=${e.edge?.toFixed(1)}% conf=${e.overallConfidence?.toFixed(0)}% | ${reasons.join('; ')}`);
  }

  const primaryEdges = mode === 'research' ? [...tierA, ...tierB] : tierA;
  
  if (isJson) {
    const dateBuckets = edges.reduce((acc, e) => {
      acc[e.dateBucket] = (acc[e.dateBucket] || 0) + 1;
      return acc;
    }, {});

    const gammaTradeEligibleCount = Number(temperaturePageValidationReport?.actionableCount || 0);
    const actionableCount = primaryEdges.length;
    const scoredAllEdgesCount = edges.length;
    const watchlistCount = Number(temperaturePageValidationReport?.watchlistCount || 0);
    const failClosedStatus = temperaturePageValidationReport?.failClosedStatus || 'FAIL';
    const noForecastCount = skipped.filter(s => s.reason === 'No forecast available').length;
    const citiesAttempted = [...new Set(markets.map(m => m.city).filter(Boolean))];
    const forecastResolvedCities = [...forecastResolvedCitiesSet];
    const forecastMissingCities = [...forecastMissingCitiesSet];
    const citiesNotInCoords = citiesAttempted.filter(c => !resolveCityCoords(c).found);
    let forecastProviderStatus = computeForecastProviderStatus(markets.length, noForecastCount, forecastResolvedCities.length);
    const forecastProviderError = (forecastProviderStatus === 'all_failed' || forecastProviderStatus === 'degraded')
      ? `${noForecastCount} of ${markets.length} candidate markets skipped: forecast unavailable`
      : null;
    const xweatherContributionCount = Number(providerStatusSummary?.xweather?.contributions || 0);
    const reconciliationSnapshot = {
      timestamp: new Date().toISOString(),
      officialPageMarketCount: Number(temperaturePageValidationReport?.officialPageMarketCount || 0),
      gammaHydratedActiveFutureMarketCount: Number(temperaturePageValidationReport?.gammaHydratedActiveFutureMarketCount || 0),
      actionableCount: gammaTradeEligibleCount,
      watchlistCount,
      reconciliationDelta: Number(temperaturePageValidationReport?.reconciliationDelta || 0),
      reconciliationDeltaReason: temperaturePageValidationReport?.reconciliationDeltaReason || null
    };
    const recentReconciliationHistory = [reconciliationSnapshot];
    const payload = {
      timestamp: new Date().toISOString(),
      scanStartedAt: scanStart.toISOString(),
      minHoursToResolution: MIN_HOURS,
      officialPageMarketCount: Number(temperaturePageValidationReport?.officialPageMarketCount || 0),
      gammaEventCountRaw: Number(temperaturePageValidationReport?.gammaEventCountRaw || 0),
      gammaEventCountQualified: Number(temperaturePageValidationReport?.gammaEventCountQualified || 0),
      gammaHydratedActiveFutureMarketCount: Number(temperaturePageValidationReport?.gammaHydratedActiveFutureMarketCount || 0),
      matchedPageSeedSlugs: temperaturePageValidationReport?.matchedPageSeedSlugs || [],
      pastDatedPageSeedSlugs: temperaturePageValidationReport?.pastDatedPageSeedSlugs || [],
      trueMissingPageSeedSlugs: temperaturePageValidationReport?.trueMissingPageSeedSlugs || [],
      matchedCityDateBuckets: temperaturePageValidationReport?.matchedCityDateBuckets || [],
      pastDatedCityDateBuckets: temperaturePageValidationReport?.pastDatedCityDateBuckets || [],
      trueMissingCityDateBuckets: temperaturePageValidationReport?.trueMissingCityDateBuckets || [],
      actionableCount,
      gammaTradeEligibleCount,
      scoredAllEdgesCount,
      watchlistCount,
      failClosedStatus,
      noForecastCount,
      forecastFailureSummary: {
        noForecastCount,
        noMarketDataCount: marketDataMissingCount,
        timeoutCount: skipped.filter(s => s.reason === 'Scan timeout approaching').length,
        providerStatusSummary,
        xweatherContributionCount,
        coordsMissingCount: Number(providerStatusSummary?.coords?.statuses?.missing || 0)
      },
      forecastProviderStatus,
      providerStatusSummary,
      xweatherContributionCount,
      forecastProviderError,
      cityBiasSummary: cityBiasTracker ? cityBiasTracker.getSummary() : null,
      citiesAttempted,
      forecastResolvedCities,
      forecastMissingCities,
      citiesNotInCoords,
      firstMissingForecastCities: forecastMissingCities.slice(0, 5),
      reconciliationDelta: Number(temperaturePageValidationReport?.reconciliationDelta || 0),
      reconciliationDeltaReason: temperaturePageValidationReport?.reconciliationDeltaReason || null,
      unresolvedMissingSlugs: temperaturePageValidationReport?.unresolvedMissingSlugs || [],
      validatorPathResolved,
      validatorError,
      fallbackReason,
      tradeEligibleSamples: temperaturePageValidationReport?.tradeEligibleSamples || [],
      excludedSamples: temperaturePageValidationReport?.excludedSamples || [],
      totalMarkets: markets.length,
      edgesFound: edges.length,
      qualifyingEdges: tierA.length,
      leadEdges: tierB.length,
      watchlistEdges: tierC.length,
      skipped: skipped.length,
      diagnostics: {
        ...diagnostics,
        scannedMarkets: markets.length,
        scoredMarkets: edges.length,
        droppedNoEdgeLead: edges.filter(e => e.edge < LEAD_EDGE || e.overallConfidence < LEAD_CONF).length
      },
      // Always-present CLOB enrichment coverage diagnostics (Pass 1 follow-up).
      // Aggregates all CLOB outcomes in one block — no need to sift per-edge
      // skipReasons[] or skipped[] separately. Surfaces automatically at
      // /api/scan-results (server.js spreads lastScan) and WS scan_results event.
      clobDiagnostics: {
        enabled: !!mergedMarketView,
        totalCandidatesConsidered: markets.length,
        enriched: clobEnrichedCount,
        notEnrichedTotal: markets.filter(m => m.clobEnriched === false).length,
        notEnrichedNoTokenId: markets.filter(m => m.clobEnriched === false && m.clobSkipReason === 'no_token_id').length,
        notEnrichedFetchError: markets.filter(m => m.clobEnriched === false && String(m.clobSkipReason || '').startsWith('fetch_error')).length,
        notEnrichedOther: markets.filter(m => m.clobEnriched === false && m.clobSkipReason && m.clobSkipReason !== 'no_token_id' && !String(m.clobSkipReason).startsWith('fetch_error')).length,
        skippedThinBook: skipped.filter(s => String(s.reason || '').startsWith('thin_book')).length,
        stalePenaltyApplied: edges.filter(e => (e.clobStalenessPenalty || 0) > 0).length,
        spreadTooWide: edges.filter(e => (e.skipReasons || []).some(r => String(r).startsWith('spread_too_wide'))).length,
        _debug: mergedMarketView?.getLastDebugInfo ? mergedMarketView.getLastDebugInfo() : null
      },
      // Pass 2: ensemble weight learning diagnostics
      weightsDiagnostics: ensembleWeightLearner
        ? { ...ensembleWeightLearner.getWeightsDiagnostics(ENSEMBLE_BASE_WEIGHTS), _learningCycle: _learningCycleDiag }
        : { enabled: false },
      dateBuckets,
      edges: primaryEdges,
      tierA,
      tierB,
      tierC: tierC.slice(0, 25),
      highConfidenceSet: tierB,
      allEdges: showAll ? edges : undefined,
      skippedDetails: showAll ? skipped : undefined,
      localDiscovery,
      temperaturePageValidationReport,
      validatorPathResolved,
      validatorError,
      fallbackReason,
      reconciliationSummary: temperaturePageValidationReport ? {
        officialPageMarketCount: Number(temperaturePageValidationReport.officialPageMarketCount || 0),
        matchedPageSeedSlugCount: Number((temperaturePageValidationReport.matchedPageSeedSlugs || []).length),
        pastDatedPageSeedSlugCount: Number((temperaturePageValidationReport.pastDatedPageSeedSlugs || []).length),
        trueMissingPageSeedSlugCount: Number((temperaturePageValidationReport.trueMissingPageSeedSlugs || []).length),
        matchedCityDateBucketCount: Number((temperaturePageValidationReport.matchedCityDateBuckets || []).length),
        pastDatedCityDateBucketCount: Number((temperaturePageValidationReport.pastDatedCityDateBuckets || []).length),
        trueMissingCityDateBucketCount: Number((temperaturePageValidationReport.trueMissingCityDateBuckets || []).length),
        reconciliationDelta: Number(temperaturePageValidationReport.reconciliationDelta || 0),
        reconciliationDeltaReason: temperaturePageValidationReport.reconciliationDeltaReason || null,
        unresolvedMissingSlugs: temperaturePageValidationReport.unresolvedMissingSlugs || []
      } : null,
      reconciliationHistory: recentReconciliationHistory,
      ensemble: true,
      mlEnabled: useML,
      calibrationEnabled: true,
      calibrationSamples: Number(calibration.totalClosed || 0)
    };
    if (outFile) {
      const tmpFile = outFile + '.tmp';
      try {
        fs.mkdirSync(path.dirname(outFile), { recursive: true });
        fs.writeFileSync(tmpFile, JSON.stringify(payload, null, 2));
        fs.renameSync(tmpFile, outFile);
      } catch (e) {
        try { fs.unlinkSync(tmpFile); } catch {}
        throw e;
      }
    } else {
      console.log(JSON.stringify(payload, null, 2));
    }
  } else {
    // Console output with confidence display
    const buckets = edges.reduce((acc, e) => {
      acc[e.dateBucket] = (acc[e.dateBucket] || 0) + 1;
      return acc;
    }, {});

    console.log(`📊 RESULTS SUMMARY:`);
    if (process.env.ENSEMBLE_DEBUG === 'true') console.error(`   Markets scanned: ${markets.length}`);
    if (process.env.ENSEMBLE_DEBUG === 'true') console.error(`   Scored: ${edges.length}`);
    if (process.env.ENSEMBLE_DEBUG === 'true') console.error(`   Tier A (AUTO 25/80+price): ${tierA.length}`);
    if (process.env.ENSEMBLE_DEBUG === 'true') console.error(`   Tier B (LEADS 15/70): ${tierB.length}`);
    if (process.env.ENSEMBLE_DEBUG === 'true') console.error(`   Tier C (watchlist): ${tierC.length}`);
    if (process.env.ENSEMBLE_DEBUG === 'true') console.error(`   Skipped: ${skipped.length}`);
    if (process.env.ENSEMBLE_DEBUG === 'true') console.error(`   Date buckets: ${Object.entries(buckets).map(([d, c]) => `${d} (${c})`).join(', ') || 'none'}\n`);
    
    if (tierA.length === 0 && tierB.length === 0) {
      console.log('❌ No Tier A/B opportunities this scan\n');
      
      if (showAll) {
        console.log('📊 All markets scanned:');
        edges.forEach(e => {
          const confEmoji = e.confidence >= 80 ? '✅' : e.confidence >= 65 ? '⚠️' : '❌';
          if (process.env.ENSEMBLE_DEBUG === 'true') console.error(`   ${e.edge}% edge | ${confEmoji} ${e.confidence}% conf | ${e.market} (${e.sources})`);
        });
      }
      console.log('');
    }
    
    // Display Tier A
    if (tierA.length > 0) {
      console.log(`✅ TIER A (AUTO READY):\n`);
      
      tierA.forEach((e, i) => {
        const fire = e.edge >= 30 ? '🔥🔥🔥' : (e.edge >= 25 ? '🔥🔥' : '🔥');
        const mlBadge = e.mlCalibrated ? ' [ML]' : '';
        const confEmoji = e.confidence >= 80 ? '✅' : '⚠️';
        
        console.log(`${fire} #${i+1}: ${e.edge}% EDGE${mlBadge}`);
        if (process.env.ENSEMBLE_DEBUG === 'true') console.error(`   📊 Confidence: ${confEmoji} ${e.confidence}% (${e.confidenceRating})`);
        if (process.env.ENSEMBLE_DEBUG === 'true') console.error(`   📈 Model Spread: ±${e.modelSpread}°C`);
        if (process.env.ENSEMBLE_DEBUG === 'true') console.error(`   🎯 Market: ${e.market}`);
        if (process.env.ENSEMBLE_DEBUG === 'true') console.error(`   📡 Sources: ${e.sources}`);
        if (process.env.ENSEMBLE_DEBUG === 'true') console.error(`   🌡️  Forecast: ${e.forecast}°C (${(e.forecast * 9/5 + 32).toFixed(1)}°F)`);
        if (process.env.ENSEMBLE_DEBUG === 'true') console.error(`   💰 Market Odds: ${e.marketProb}%`);
        if (process.env.ENSEMBLE_DEBUG === 'true') console.error(`   📍 Action: ${e.direction}`);
        if (process.env.ENSEMBLE_DEBUG === 'true') console.error(`   💵 Volume: $${e.volume}`);
        if (process.env.ENSEMBLE_DEBUG === 'true') console.error(`   📐 Size: $${e.recommendedSize}`);
        if (process.env.ENSEMBLE_DEBUG === 'true') console.error(`   ⏰ Hours to end: ${e.hoursToEnd}h`);
        if (process.env.ENSEMBLE_DEBUG === 'true') console.error(`   🔗 https://polymarket.com/market/${e.slug}`);
        if (process.env.ENSEMBLE_DEBUG === 'true') console.error(`   🆔 ${e.id}\n`);
      });
    }
    
    // Display Tier B leads
    if (tierB.length > 0) {
      console.log(`⚠️  TIER B LEADS (≥15% edge, ≥70% confidence):\n`);
      
      tierB.slice(0, 8).forEach((e) => {
        if (process.env.ENSEMBLE_DEBUG === 'true') console.error(`   ${e.edge}% | ${e.confidence}% | EV ${e.evScore} | ${e.market}`);
      });
      console.log('');
    }

    if (tierC.length > 0) {
      console.log(`🧭 TIER C WATCHLIST (top 5 by EV):`);
      tierC.slice(0, 5).forEach((e) => {
        if (process.env.ENSEMBLE_DEBUG === 'true') console.error(`   EV ${e.evScore} | ${e.edge}% | ${e.confidence}% | ${e.market}`);
      });
      console.log('');
    }
    
    console.log('═════════════════════════════════════════════════════════');
    console.log('💡 Use --json for machine-readable output');
    console.log('💡 Use --ml for ML-calibrated forecasts');
    console.log('💡 Use --all to see all markets including low edge');
    console.log('═════════════════════════════════════════════════════════');
  }
  
  return edges;
}

function computeForecastProviderStatus(marketsCount, noForecastCount, forecastResolvedCitiesCount) {
  if (marketsCount === 0) return 'no_markets';
  if (noForecastCount === 0) return 'ok';
  if (forecastResolvedCitiesCount === 0) return 'all_failed';
  return 'degraded';
}

module.exports = {
  ENSEMBLE_BASE_WEIGHTS,
  normalizeCityKey,
  resolveCityCoords,
  sanitizeSourceReason,
  aggregateHourlyTempsForTargetDate,
  buildMarketAlignedForecast,
  pickWttrForecastDay,
  makeSourceOutcome,
  buildSourceDiagnostics,
  mergeProviderStatusSummary,
  buildCoordsMissingDiagnostics,
  getECMWFPayloadFailureReason,
  __test: { computeForecastProviderStatus }
};

if (require.main === module) {
  scan().then(() => process.exit(0)).catch(err => { console.error(err); process.exit(1); });
}
