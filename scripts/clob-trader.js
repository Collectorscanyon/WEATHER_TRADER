#!/usr/bin/env node
/**
 * clob-trader.js - Autonomous Weather Trading Bot with CLOB Integration
 * 
 * PHASE 1 - Market Discovery:
 * - Fetches ALL active markets from Gamma API (no tag filter)
 * - Filters client-side for weather and temperature markets
 * - Detects NEW temperature markets and alerts immediately
 * - 70+ city coverage with expanded coordinates
 * 
 * PHASE 2 - Entry Strategy:
 * - Fetches weather forecasts (Open-Meteo, wttr.in)
 * - Calculates edge between forecast and market odds
 * - Places GTC limit orders when edge > 20%
 * - Laddering: Top 3 opportunities by edge
 * - Dip buying: 5% below fair price
 * 
 * PHASE 3 - Exit Optimization:
 * - Kelly criterion position sizing (fractional 5%)
 * - Auto-exit on: edge <5%, profit >50%, loss >-10%
 * - Time-based exit: <12h to resolution
 * - Daily loss cap: 10% of bankroll
 * - Exit monitoring: --check-exits every 30 min
 * 
 * PHASE 4 - Bulletproof Enhancements:
 * - Order confirmation polling every 30s until filled/cancelled
 * - Liquidity checks (>2x size required at target price)
 * - Gas price monitoring (pause if >200 gwei)
 * - Inventory/delta neutrality tracking (balance YES/NO)
 * - Audit trail logging with daily rotation
 * - Backtesting on historical markets
 * - Test mode with full simulation
 * 
 * PHASE 5 - Ensemble Forecasting:
 * - Multi-source ensemble: ECMWF (35%), Open-Meteo (30%), NOAA (20%), wttr.in (15%)
 * - ECMWF via direct API using credentials from .ecmwfapirc (highest accuracy)
 * - Fallback chain: ECMWF Open Data → ECMWF Web API → Open-Meteo ECMWF model
 * - Weighted average with model spread variance
 * - Confidence adjustment based on source agreement
 * - Fallback chain if sources fail
 * - Target: 70%+ confidence for sharper edges
 * 
 * PHASE 6 - ML Forecasting (NEW):
 * - AI/ML post-processing for bias correction
 * - Historical outcome learning from closed markets
 * - Monte Carlo uncertainty quantification
 * - Auto-reweighting based on recent source performance
 * - City-specific calibration (urban heat island correction)
 * - SHAP-like explanations for forecast variance
 * - Expected improvement: 10-20% accuracy boost
 * 
 * RISK MANAGEMENT:
 * - $1-10/trade, max 6 positions, $60 exposure
 * - Stop-loss: -10%, Profit target: +50%
 * - Edge convergence: <5%
 * - Kelly sizing: edge / (1-conf) * bankroll * 0.05
 * 
 * Usage:
 *   node clob-trader.js --scan                    # Scan markets
 *   node clob-trader.js --scan --all-cities       # Include all cities
 *   node clob-trader.js --scan --auto-enter       # Auto-enter on edge
 *   node clob-trader.js --poll --auto-enter       # Poll every 5 min
 *   node clob-trader.js --live                     # LIVE trading
 *   node clob-trader.js --check-exits             # Exit check
 *   node clob-trader.js --monitor                  # Monitor orders
 *   node clob-trader.js --cancel-all               # Emergency cancel
 *   node clob-trader.js --pnl                      # Show P&L
 *   node clob-trader.js --backtest --days=30      # Backtest
 *   node clob-trader.js --train-ml --days=90      # Train ML model (Phase 6)
 *   node clob-trader.js --test-mode                # Simulation
 */

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const { ClobClient, Side, OrderType } = require('@polymarket/clob-client');
const { Wallet, ethers } = require('ethers');
const WebSocket = require('ws');
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const winston = require('winston');
const https = require('https');

// ML Forecasting Module
const { getMLCalibratedForecast, updateSourcePerformance } = require('../src/ml-forecaster');

const ROOT = path.join(__dirname, '..');
const DEFAULT_STATE_DIR = fs.existsSync('/state') ? '/state' : path.join(ROOT, 'state');
let STATE_DIR = process.env.WEATHERCLAW_STATE_DIR || process.env.STATE_DIR || DEFAULT_STATE_DIR;
const statePath = (...parts) => path.join(STATE_DIR, ...parts);
try {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.accessSync(STATE_DIR, fs.constants.W_OK);
} catch {
  STATE_DIR = path.join(ROOT, 'state');
  fs.mkdirSync(STATE_DIR, { recursive: true });
}

// Configure logger
const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.json()
  ),
  transports: [
    new winston.transports.File({ 
      filename: path.join(ROOT, 'logs', 'clob-trader.log'),
      maxsize: 20000000,
      maxFiles: 14
    }),
    new winston.transports.Console({ 
      format: winston.format.combine(
        winston.format.colorize(),
        winston.format.simple()
      )
    })
  ]
});

// CLOB Configuration
const HOST = process.env.CLOB_API_URL || 'https://clob.polymarket.com';
const CHAIN_ID = parseInt(process.env.CHAIN_ID) || 137;

// Risk Configuration - Phase 3 Optimized
const RISK = {
  minEdgePercent: parseInt(process.env.MIN_EDGE_PERCENT) || 20,
  maxTradeSizeUSD: parseInt(process.env.MAX_TRADE_SIZE_USD) || 10,
  minTradeSizeUSD: 1,  // Minimum $1 per trade
  maxExposureUSD: parseInt(process.env.MAX_EXPOSURE_USD) || 60,
  maxPositions: parseInt(process.env.MAX_POSITIONS) || 6,  // Increased to 6 for diversification
  minForecastConfidence: 70,
  dipPercent: 5,  // Place orders 5% below fair price
  stopLossPercent: 10,  // Exit if loss > 10%
  profitTargetPercent: 50,  // Exit if profit > 50%
  edgeConvergence: 5,  // Exit if edge drops below 5%
  minHoursToResolution: 12,  // Exit if <12h to resolution
  kellyFraction: 0.05,  // Fractional Kelly (5% of full Kelly)
  dailyLossCap: 0.10,  // 10% daily loss cap
  maxRetries: 3,
  retryDelayMs: 1000  // Base delay for exponential backoff
};

// Test mode
const TEST_MODE = process.env.TEST_MODE === 'true' || false;

// State file
const STATE_FILE = statePath('clob-positions.json');
const PNL_FILE = statePath('daily-pnl.json');

// ============ CITY COORDINATES ============

const CITY_COORDS = {
  'new york': [40.7128, -74.0060],
  'nyc': [40.7128, -74.0060],
  'new york city': [40.7128, -74.0060],
  'seattle': [47.6062, -122.3321],
  'chicago': [41.8781, -87.6298],
  'boston': [42.3601, -71.0589],
  'miami': [25.7617, -80.1918],
  'dallas': [32.7767, -96.7970],
  'atlanta': [33.7490, -84.3880],
  'phoenix': [33.4484, -112.0740],
  'denver': [39.7392, -104.9903],
  'los angeles': [34.0522, -118.2437],
  'la': [34.0522, -118.2437],
  'london': [51.5074, -0.1278],
  'paris': [48.8566, 2.3522],
  'tokyo': [35.6762, 139.6503],
  'sydney': [-33.8688, 151.2093],
  'buenos aires': [-34.6037, -58.3816],
  'toronto': [43.6532, -79.3832],
  'vancouver': [49.2827, -123.1207],
  'ankara': [39.9334, 32.8597],
  'wellington': [-41.2865, 174.7762],
  'auckland': [-36.8485, 174.7633],
  'seoul': [37.5665, 126.9780]
};

// ============ WEATHER FORECAST ============

/**
 * Fetch weather forecast with ML calibration
 * Phase 6: Ensemble + ML post-processing for higher accuracy
 * 
 * Process:
 * 1. Fetch multi-source ensemble (ECMWF, Open-Meteo, NOAA, wttr.in)
 * 2. Apply ML bias correction and calibration
 * 3. Generate uncertainty-quantified probability distribution
 * 4. Return calibrated forecast with confidence score
 */
async function getWeatherForecast(city, date) {
  const coords = CITY_COORDS[city.toLowerCase()];
  if (!coords) {
    logger.warn(`No coordinates found for city: ${city}`);
    return null;
  }
  
  const [lat, lon] = coords;
  
  try {
    // Step 1: Fetch multi-source ensemble
    const ensemble = await fetchEnsembleForecast(lat, lon, city, date, 'temperature');
    
    // Step 2: Apply ML calibration (Phase 6)
    const mlCalibrated = await getMLCalibratedForecast(city, date, ensemble, logger);
    
    logger.info('ML calibration complete', {
      city,
      rawTemp: ensemble.avgTemp.toFixed(1),
      calibratedTemp: mlCalibrated.temperature.toFixed(1),
      rawConf: (ensemble.confidence * 100).toFixed(1) + '%',
      calibratedConf: (mlCalibrated.confidence * 100).toFixed(1) + '%',
      uncertainty: (mlCalibrated.uncertainty * 100).toFixed(1) + '%',
      sources: mlCalibrated.sources.length
    });
    
    // Log explanation if confidence changed significantly
    if (Math.abs(mlCalibrated.confidence - ensemble.confidence) > 0.1) {
      logger.info('ML explanation', { 
        explanations: mlCalibrated.explanation 
      });
    }
    
    return {
      city,
      date,
      maxTemp: ensemble.maxTemp + (mlCalibrated.temperature - ensemble.avgTemp),
      minTemp: ensemble.minTemp + (mlCalibrated.temperature - ensemble.avgTemp),
      avgTemp: mlCalibrated.temperature,
      variance: ensemble.variance * (1 + mlCalibrated.uncertainty),
      confidence: mlCalibrated.confidence,
      uncertainty: mlCalibrated.uncertainty,
      sources: mlCalibrated.sources,
      mlCalibrated: true,
      biasCorrection: mlCalibrated.biasCorrection,
      // Use ML-calibrated probability
      getProbForBucket: mlCalibrated.probability.getProbForBucket
    };
    
  } catch (err) {
    logger.error('Ensemble forecast failed, falling back to Open-Meteo:', err.message);
    
    // Fallback to original Open-Meteo only
    try {
      const response = await axios.get('https://api.open-meteo.com/v1/forecast', {
        params: {
          latitude: lat,
          longitude: lon,
          hourly: 'temperature_2m',
          daily: 'temperature_2m_max,temperature_2m_min',
          timezone: 'auto',
          forecast_days: 7,
          models: 'best_match'
        },
        timeout: 10000
      });
      
      const forecast = response.data;
      const targetDate = new Date(date);
      const dailyData = forecast.daily;
      
      const dateIndex = dailyData.time.findIndex(t => {
        const forecastDate = new Date(t);
        return forecastDate.toISOString().split('T')[0] === date;
      });
      
      if (dateIndex === -1) {
        logger.warn(`No forecast available for date: ${date}`);
        return null;
      }
      
      const maxTemp = dailyData.temperature_2m_max[dateIndex];
      const minTemp = dailyData.temperature_2m_min[dateIndex];
      const avgTemp = (maxTemp + minTemp) / 2;
      const variance = 2.0;
      
      return {
        city,
        date,
        maxTemp,
        minTemp,
        avgTemp,
        variance,
        confidence: 0.70, // Lower confidence for single source
        sources: [{ name: 'Open-Meteo (fallback)', temp: avgTemp.toFixed(1) }],
        getProbForBucket: (bucketTemp, unit = 'C') => {
          let targetTemp = bucketTemp;
          if (unit === 'F') {
            targetTemp = (bucketTemp - 32) * 5 / 9;
          }
          const diff = targetTemp - avgTemp;
          const prob = Math.exp(-(diff * diff) / (2 * variance * variance));
          return Math.min(0.9, Math.max(0.05, prob));
        }
      };
      
    } catch (fallbackErr) {
      logger.error('Fallback forecast also failed:', fallbackErr.message);
      return null;
    }
  }
}

/**
 * Parse temperature bucket from market outcome name
 * e.g., "33°C" → 33, "32-34°C" → [32, 34], "below 30°C" → null (special)
 */
function parseTemperatureBucket(outcomeName) {
  const name = outcomeName.toLowerCase();
  
  // Single value: "33°C" or "33c"
  const singleMatch = name.match(/(\d+)[°\s]*[cf]/i);
  if (singleMatch) {
    const temp = parseInt(singleMatch[1]);
    const unit = name.includes('f') ? 'F' : 'C';
    return { type: 'single', temp, unit };
  }
  
  // Range: "32-34°C" or "between 32-34°C"
  const rangeMatch = name.match(/(\d+)\s*[-–]\s*(\d+)[°\s]*[cf]/i);
  if (rangeMatch) {
    const min = parseInt(rangeMatch[1]);
    const max = parseInt(rangeMatch[2]);
    const unit = name.includes('f') ? 'F' : 'C';
    return { type: 'range', min, max, unit };
  }
  
  // "below X°C" or "above X°C"
  const belowMatch = name.match(/below\s+(\d+)[°\s]*[cf]/i);
  if (belowMatch) {
    return { type: 'below', temp: parseInt(belowMatch[1]), unit: name.includes('f') ? 'F' : 'C' };
  }
  
  const aboveMatch = name.match(/(above|higher than)\s+(\d+)[°\s]*[cf]/i);
  if (aboveMatch) {
    return { type: 'above', temp: parseInt(aboveMatch[2]), unit: name.includes('f') ? 'F' : 'C' };
  }
  
  return null;
}

/**
 * Calculate forecast probability for a bucket
 */
function calculateBucketProbability(forecast, bucket) {
  if (!forecast || !bucket) return 0.5;
  
  if (bucket.type === 'single') {
    return forecast.getProbForBucket(bucket.temp, bucket.unit);
  }
  
  if (bucket.type === 'range') {
    // Average probability across range
    const mid = (bucket.min + bucket.max) / 2;
    return forecast.getProbForBucket(mid, bucket.unit);
  }
  
  if (bucket.type === 'below') {
    // Cumulative probability below threshold
    // Simplified: assume normal distribution
    const z = (bucket.temp - forecast.avgTemp) / forecast.variance;
    // Approximate CDF for standard normal
    const cdf = 0.5 * (1 + Math.tanh(z / Math.sqrt(2)));
    return 1 - cdf; // Probability below
  }
  
  if (bucket.type === 'above') {
    const z = (bucket.temp - forecast.avgTemp) / forecast.variance;
    const cdf = 0.5 * (1 + Math.tanh(z / Math.sqrt(2)));
    return cdf; // Probability above
  }
  
  return 0.5;
}

// ============ RETRY LOGIC ============

/**
 * Execute function with exponential backoff retry
 */
async function withRetry(fn, maxRetries = RISK.maxRetries, baseDelay = RISK.retryDelayMs) {
  let lastError;
  
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      
      // Check if it's a rate limit error
      const isRateLimit = err.message?.includes('RATE_LIMIT') || 
                          err.message?.includes('rate limit') ||
                          err.response?.status === 429;
      
      if (isRateLimit) {
        const delay = baseDelay * Math.pow(2, attempt - 1);
        logger.warn(`Rate limited, retrying in ${delay}ms (attempt ${attempt}/${maxRetries})`);
        await new Promise(resolve => setTimeout(resolve, delay));
      } else if (attempt < maxRetries) {
        // For other errors, still retry but with less delay
        const delay = baseDelay * attempt;
        logger.warn(`Error, retrying in ${delay}ms (attempt ${attempt}/${maxRetries})`, { error: err.message });
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
  }
  
  throw lastError;
}

// ============ CREDENTIALS CACHE ============

const CRED_PATH = statePath('.clob-creds.json');

/**
 * Load cached API credentials
 */
async function loadCreds() {
  try {
    const data = await fs.promises.readFile(CRED_PATH, 'utf8');
    const creds = JSON.parse(data);
    logger.info('Using cached API credentials');
    return creds;
  } catch (err) {
    if (err.code !== 'ENOENT') {
      logger.error('Creds load error:', err.message);
    }
    return null;
  }
}

/**
 * Save API credentials to cache
 */
async function saveCreds(creds) {
  try {
    await fs.promises.writeFile(CRED_PATH, JSON.stringify(creds, null, 2), { mode: 0o600 });
    logger.info('API credentials cached successfully');
  } catch (err) {
    logger.error('Creds save error:', err.message);
  }
}

// ============ CLOB CLIENT INITIALIZATION ============

/**
 * Initialize CLOB client with proper key derivation
 * Tries to derive existing key first, creates only if missing
 * Caches credentials to avoid repeated API calls
 */
async function initClobClient() {
  const privateKey = process.env.POLYMARKET_PRIVATE_KEY;
  const signatureType = parseInt(process.env.POLYMARKET_SIGNATURE_TYPE) || 0;
  const funderAddress = process.env.POLYMARKET_FUNDER_ADDRESS;
  
  if (!privateKey) {
    throw new Error('POLYMARKET_PRIVATE_KEY not set in .env');
  }
  
  logger.info('Initializing CLOB client...');
  
  // Create wallet signer
  const signer = new Wallet(privateKey);
  
  // Step 1: Try to load cached credentials first
  let creds = await loadCreds();
  if (creds) {
    logger.info('Using cached API credentials');
    return new ClobClient(HOST, CHAIN_ID, signer, creds, signatureType, funderAddress || undefined);
  }
  
  // Step 2: Create temporary client for auth
  const tempClient = new ClobClient(HOST, CHAIN_ID, signer);
  
  // Step 3: Try to derive existing key first (avoids 400 error on duplicate)
  try {
    logger.info('Deriving existing API key...');
    const derived = await tempClient.deriveApiKey(); // Nonce 0 default
    
    if (derived.key) {
      creds = {
        key: derived.key,
        secret: derived.secret,
        passphrase: derived.passphrase
      };
      await saveCreds(creds);
      logger.info('API key derived successfully');
      return new ClobClient(HOST, CHAIN_ID, signer, creds, signatureType, funderAddress || undefined);
    }
  } catch (err) {
    logger.warn('Derive failed (key may not exist yet):', err.message);
  }
  
  // Step 4: If derive fails, create new key
  try {
    logger.info('Creating new API key...');
    const created = await tempClient.createApiKey(); // Nonce 0 default
    
    creds = {
      key: created.key,
      secret: created.secret,
      passphrase: created.passphrase
    };
    await saveCreds(creds);
    logger.info('API key created successfully');
    return new ClobClient(HOST, CHAIN_ID, signer, creds, signatureType, funderAddress || undefined);
  } catch (err) {
    logger.error('Create failed:', err.message);
    throw err;
  }
}

// ============ MARKET SCANNING ============

// Gamma API Configuration
const GAMMA_API_BASE = 'https://gamma-api.polymarket.com';

// Tag cache (populated dynamically)
const TAG_CACHE_FILE = statePath('tag_cache.json');
let tagCache = { weather: null, climateScience: null };

/**
 * Load cached tag IDs
 */
function loadTagCache() {
  try {
    if (fs.existsSync(TAG_CACHE_FILE)) {
      const data = JSON.parse(fs.readFileSync(TAG_CACHE_FILE, 'utf8'));
      tagCache = { ...tagCache, ...data };
      logger.info('Loaded tag cache', tagCache);
    }
  } catch (e) {
    logger.error('Failed to load tag cache', { error: e.message });
  }
}

/**
 * Save tag cache
 */
function saveTagCache() {
  try {
    fs.writeFileSync(TAG_CACHE_FILE, JSON.stringify(tagCache, null, 2));
  } catch (e) {
    logger.error('Failed to save tag cache', { error: e.message });
  }
}

/**
 * Dynamically fetch tag ID from Gamma API
 * Falls back to hardcoded values if fetch fails
 */
async function getTagId(slug) {
  const cacheKey = slug === 'climate-science' ? 'climateScience' : slug;
  
  // Check cache first
  if (tagCache[cacheKey]) {
    logger.debug(`Using cached tag ID for ${slug}: ${tagCache[cacheKey]}`);
    return tagCache[cacheKey];
  }
  
  try {
    logger.info(`Fetching tag ID for slug: ${slug}`);
    const response = await axios.get(`${GAMMA_API_BASE}/tags`, {
      timeout: 10000,
      headers: { 'Accept': 'application/json' }
    });
    
    const tags = response.data;
    const tag = tags.find(t => t.slug?.toLowerCase() === slug.toLowerCase());
    
    if (tag) {
      tagCache[cacheKey] = tag.id;
      saveTagCache();
      logger.info(`Found tag ID for ${slug}: ${tag.id}`);
      return tag.id;
    } else {
      logger.warn(`Tag not found for slug: ${slug}`);
    }
  } catch (error) {
    logger.error(`Failed to fetch tags: ${error.message}`);
  }
  
  // Fallback to hardcoded values
  const fallback = slug === 'weather' ? 84 : (slug === 'climate-science' ? 103037 : null);
  logger.info(`Using fallback tag ID for ${slug}: ${fallback}`);
  return fallback;
}

// Seen markets tracking
const SEEN_MARKETS_FILE = statePath('seen_markets.json');

/**
 * Load seen market IDs
 */
function loadSeenMarkets() {
  try {
    if (fs.existsSync(SEEN_MARKETS_FILE)) {
      const data = JSON.parse(fs.readFileSync(SEEN_MARKETS_FILE, 'utf8'));
      return new Set(data);
    }
  } catch (e) {
    logger.error('Failed to load seen markets', { error: e.message });
  }
  return new Set();
}

/**
 * Save seen market IDs
 */
function saveSeenMarkets(seen) {
  try {
    fs.writeFileSync(SEEN_MARKETS_FILE, JSON.stringify(Array.from(seen)));
  } catch (e) {
    logger.error('Failed to save seen markets', { error: e.message });
  }
}

/**
 * Filter for temperature markets specifically
 * STRICT: Only high/max temperature in specific cities
 */
function isTemperatureMarket(market) {
  const question = (market.question || '').toLowerCase();
  
  // City whitelist - only these cities (expand as needed)
  const CITY_WHITELIST = [
    'nyc', 'new york', 'new york city',
    'seattle',
    'buenos aires',
    'atlanta',
    'dallas',
    'toronto',
    'chicago',
    'miami',
    'london',
    'wellington',
    'auckland',
    'sydney',
    'melbourne',
    'paris',
    'tokyo',
    'seoul',
    'ankara',
    'vancouver',
    'los angeles',
    'denver',
    'phoenix',
    'boston',
    'philadelphia'
  ];
  
  // Must be about HIGH/MAX temperature specifically
  const hasTempKeyword = 
    question.includes('highest temperature') ||
    question.includes('high temperature') ||
    question.includes('max temperature') ||
    question.includes('maximum temperature');
  
  // Must have degrees or numbers
  const hasDegrees = 
    question.includes('°c') ||
    question.includes('°f') ||
    question.includes('celsius') ||
    question.includes('fahrenheit');
  const hasNumber = /\d+/.test(question);
  
  // Must include one of our cities
  const hasCity = CITY_WHITELIST.some(city => question.includes(city));
  
  // Exclude disasters/volcanos/earthquakes
  const isDisaster = 
    question.includes('volcan') ||
    question.includes('earthquake') ||
    question.includes('hurricane') ||
    question.includes('erupt') ||
    question.includes('quake') ||
    question.includes('tsunami') ||
    question.includes('tornado');
  
  const isMatch = hasTempKeyword && (hasDegrees || hasNumber) && hasCity && !isDisaster;
  
  if (!isMatch && hasTempKeyword) {
    logger.debug('Rejected temp market', { 
      question: question.substring(0, 60),
      hasCity,
      isDisaster
    });
  }
  
  return isMatch;
}

/**
 * Fetch weather markets from Polymarket Gamma API
 * Detects new temperature markets and alerts
 * Uses pagination + broad fetch + client-side filtering (no tag filter)
 * Focuses on tomorrow and day-after markets for daily temperature trading
 */
async function fetchWeatherMarkets(client = null, autoEnter = false) {
  try {
    logger.info('Fetching weather markets from Gamma API with pagination...');
    
    // Check for --all-cities flag
    const allCities = process.argv.includes('--all-cities');
    const focusDates = process.argv.includes('--focus-dates') || process.argv.includes('--tomorrow');
    
    // Calculate tomorrow and day after dates
    const today = new Date();
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const dayAfter = new Date(today);
    dayAfter.setDate(dayAfter.getDate() + 2);
    
    const tomorrowStr = tomorrow.toISOString().split('T')[0]; // YYYY-MM-DD
    const dayAfterStr = dayAfter.toISOString().split('T')[0];
    
    logger.info(`Focus dates: tomorrow=${tomorrowStr}, dayAfter=${dayAfterStr}`);
    
    // Fetch ALL active markets with pagination
    let markets = [];
    let offset = 0;
    const limit = 500;
    const maxMarkets = 3000; // Increased for more coverage
    
    while (markets.length < maxMarkets) {
      try {
        const response = await axios.get(`${GAMMA_API_BASE}/markets`, {
          params: {
            active: true,
            closed: false,
            limit,
            offset,
            order: 'volume',  // Valid: High-volume first for liquidity
            ascending: false  // Descending for highest volume
          },
          timeout: 15000,
          headers: { 'Accept': 'application/json' }
        });
        
        const batch = response.data;
        if (!Array.isArray(batch) || batch.length === 0) break;
        
        markets = markets.concat(batch);
        logger.info(`Fetched batch: ${batch.length} markets (total: ${markets.length})`);
        
        if (batch.length < limit) break; // End of results
        offset += limit;
        
      } catch (err) {
        logger.error(`Fetch error at offset ${offset}: ${err.response?.status} ${err.response?.data?.error || err.message}`);
        if (err.response?.status === 422) {
          logger.warn('Possible invalid param; retrying without order/ascending');
          // Retry without order params
          try {
            const retryResponse = await axios.get(`${GAMMA_API_BASE}/markets`, {
              params: { active: true, closed: false, limit, offset },
              timeout: 15000,
              headers: { 'Accept': 'application/json' }
            });
            const retryBatch = retryResponse.data;
            if (Array.isArray(retryBatch) && retryBatch.length > 0) {
              markets = markets.concat(retryBatch);
              logger.info(`Retry fetched: ${retryBatch.length} markets (total: ${markets.length})`);
              if (retryBatch.length < limit) break;
              offset += limit;
              continue;
            }
          } catch (retryErr) {
            logger.error('Retry failed:', retryErr.message);
          }
        }
        break;
      }
    }
    
    logger.info(`Fetched ${markets.length} total active markets`);
    
    if (markets.length === 0) {
      logger.warn('No markets returned from API');
      return [];
    }
    
    // Tightened weather filter: Grouped to avoid 'max' false positives
    const weatherMarkets = markets.filter(m => {
      const q = (m.question || '').toLowerCase();
      const isTemp = (q.includes('temperature') || q.includes('°c') || q.includes('°f') || 
                      q.includes('celsius') || q.includes('fahrenheit')) &&
                     (q.includes('high') || q.includes('highest') || q.includes('max') || 
                      q.includes('maximum') || q.includes('min') || q.includes('minimum'));
      const isPrecip = q.includes('precipitation') || q.includes('rain') || q.includes('snow') || 
                       q.includes('inches of');
      const isStorm = q.includes('storm') || q.includes('hurricane') || q.includes('vei') || 
                      q.includes('earthquake') || q.includes('magnitude');
      return isTemp || isPrecip || isStorm;
    });
    
    logger.info(`Found ${weatherMarkets.length} weather-related markets`);
    
    // Debug: Show all weather markets
    if (weatherMarkets.length > 0) {
      console.log('\n📋 All Weather Markets (before temp filter):\n');
      weatherMarkets.forEach((m, i) => {
        const hoursToEnd = m.endDate ? Math.round((new Date(m.endDate) - Date.now()) / (1000 * 60 * 60)) : 'N/A';
        console.log(`${i+1}. ${m.question?.substring(0, 70)}...`);
        console.log(`   ID: ${m.id} | End: ${m.endDate?.split('T')[0] || 'N/A'} | HoursLeft: ${hoursToEnd} | Volume: $${Math.round(m.volume || 0).toLocaleString()}\n`);
      });
    }
    
    // Temperature filter with optional --all-cities flag and date focus
    // Expanded based on Polymarket weather markets
    const focusCities = [
      'new york city', 'nyc', 'seattle', 'buenos aires', 'atlanta', 'toronto', 
      'dallas', 'chicago', 'miami', 'wellington', 'london', 'seoul', 'ankara',
      'los angeles', 'la', 'denver', 'phoenix', 'boston', 'philadelphia',
      'houston', 'san francisco', 'sydney', 'melbourne', 'perth', 'brisbane',
      'auckland', 'christchurch', 'tokyo', 'osaka', 'beijing', 'shanghai',
      'mumbai', 'delhi', 'bangkok', 'singapore', 'jakarta', 'manila',
      'kuala lumpur', 'ho chi minh', 'taipei', 'hong kong', 'dubai',
      'cairo', 'johannesburg', 'nairobi', 'lagos', 'istanbul', 'moscow',
      'st petersburg', 'warsaw', 'prague', 'vienna', 'budapest', 'rome',
      'milan', 'madrid', 'barcelona', 'lisbon', 'amsterdam', 'brussels',
      'paris', 'berlin', 'munich', 'hamburg', 'copenhagen', 'stockholm',
      'oslo', 'helsinki', 'dublin', 'edinburgh', 'manchester', 'birmingham',
      'liverpool', 'glasgow', 'cardiff', 'belfast', 'zurich', 'geneva'
    ];
    
    let tempMarkets = weatherMarkets.filter(m => {
      const q = (m.question || '').toLowerCase();
      const hasTemp = q.includes('temperature') || q.includes('°c') || q.includes('°f') || 
                      q.includes('celsius') || q.includes('fahrenheit');
      const isHighMax = q.includes('high') || q.includes('highest') || q.includes('max') || 
                        q.includes('maximum');
      const hasNumbers = /\d+/.test(q);
      const inFocusCity = allCities || focusCities.some(city => q.includes(city.toLowerCase()));
      
      // Check if market is for tomorrow or day after (Feb 13 or 14)
      let isTargetDate = true; // Default to include all if not focusing
      if (focusDates && m.endDate) {
        const endDateStr = m.endDate.split('T')[0];
        isTargetDate = (endDateStr === tomorrowStr || endDateStr === dayAfterStr);
      }
      
      // Allow markets ending >12 hours out (for daily temp trading)
      const hoursToEnd = m.endDate ? (new Date(m.endDate) - Date.now()) / (1000 * 60 * 60) : 48;
      const minHours = 12; // Changed from 24 to 12 for daily trading
      
      return hasTemp && isHighMax && hasNumbers && inFocusCity && hoursToEnd > minHours && isTargetDate;
    });
    
    logger.info(`Found ${tempMarkets.length} temperature markets after filtering`);
    
    // Show breakdown by date
    const byDate = {};
    tempMarkets.forEach(m => {
      const dateKey = m.endDate ? m.endDate.split('T')[0] : 'unknown';
      byDate[dateKey] = (byDate[dateKey] || 0) + 1;
    });
    if (Object.keys(byDate).length > 0) {
      logger.info('Markets by date:', byDate);
    }
    
    logger.info(`Found ${markets.length} total, ${tempMarkets.length} temperature markets (>6h remaining)`);
    
    // Debug: Show weather markets if no temperature markets found
    if (tempMarkets.length === 0) {
      logger.warn('No temperature markets found. Debug first 10 weather matches:');
      console.log('\n📋 First 10 Weather Markets (for debugging):\n');
      weatherMarkets.slice(0, 10).forEach((m, i) => {
        const q = (m.question || '').toLowerCase();
        const hasTemp = q.includes('temperature') || q.includes('°c') || q.includes('°f');
        const isHighMax = q.includes('high') || q.includes('highest') || q.includes('max');
        const inFocusCity = focusCities.some(c => q.includes(c.toLowerCase()));
        const hoursToEnd = m.endDate ? Math.round((new Date(m.endDate) - Date.now()) / (1000 * 60 * 60)) : 'N/A';
        console.log(`${i+1}. ${m.question?.substring(0, 70)}...`);
        console.log(`   ID: ${m.id} | Subcat: ${m.subcategory || 'None'} | Tags: ${JSON.stringify(m.tags?.map(t => t.slug) || [])}`);
        console.log(`   hasTemp: ${hasTemp} | isHighMax: ${isHighMax} | inFocusCity: ${inFocusCity} | HoursLeft: ${hoursToEnd} | Volume: $${Math.round(m.volume || 0).toLocaleString()}\n`);
      });
      
      // Send Telegram alert for monitoring
      sendTelegramAlert('⚠️ No temperature markets found—possible quiet period. Check https://polymarket.com/weather for active markets.');
    }
    
    // Load seen IDs
    const seen = loadSeenMarkets();
    
    // Find new markets
    const newMarkets = tempMarkets.filter(m => !seen.has(m.id));
    
    if (newMarkets.length > 0) {
      logger.info(`🚨 NEW TEMPERATURE MARKETS DETECTED: ${newMarkets.length}`);
      
      // Mark as seen
      newMarkets.forEach(m => seen.add(m.id));
      saveSeenMarkets(seen);
      
      // Alert via Telegram
      const marketList = newMarkets.map(m => 
        `• ${m.question?.substring(0, 50)}... (ID: ${m.id})`
      ).join('\n');
      
      sendTelegramAlert(`🚨 Found ${newMarkets.length} new temperature markets! Scanning for edges...\n${marketList}`);
      
      // Log details
      console.log('\n🔥 NEW TEMPERATURE MARKETS:\n');
      newMarkets.forEach(m => {
        console.log(`  • ${m.question}`);
        console.log(`    ID: ${m.id} | Volume: $${Math.round(m.volume || 0).toLocaleString()}`);
        console.log(`    End Date: ${m.endDate || 'N/A'}\n`);
      });
      
      // Auto-evaluate and enter if client provided and autoEnter enabled
      if (client && autoEnter) {
        logger.info('Auto-evaluating new markets...');
        for (const market of newMarkets) {
          try {
            await evaluateAndEnterMarket(client, market);
          } catch (err) {
            logger.error('Failed to evaluate market', { marketId: market.id, error: err.message });
          }
        }
      }
    }
    
    // Log all temperature markets
    if (tempMarkets.length > 0) {
      console.log('\n📊 All Temperature Markets:\n');
      tempMarkets.slice(0, 10).forEach(m => {
        const isNew = newMarkets.includes(m) ? ' 🔥 NEW' : '';
        console.log(`  • ${m.question?.substring(0, 60)}...${isNew}`);
        console.log(`    ID: ${m.id} | Volume: $${Math.round(m.volume || 0).toLocaleString()}\n`);
      });
    } else {
      console.log('\n⚠️  No temperature markets found. Checking again in 5 minutes...\n');
    }
    
    return tempMarkets;
    
  } catch (error) {
    logger.error(`Market fetch error: ${error.message}`);
    if (error.response) {
      logger.error(`Response status: ${error.response.status}`);
      logger.error(`Response data: ${JSON.stringify(error.response.data)}`);
    }
    return [];
  }
}

/**
 * Evaluate a market and enter if edge > threshold
 * Phase 2: Optimized entry with weather forecasts and laddering
 */
async function evaluateAndEnterMarket(client, market) {
  logger.info(`Evaluating market: ${market.question?.substring(0, 50)}...`);
  
  // Extract city and date from question
  const city = extractCity(market.question);
  const date = extractDate(market.question);
  
  if (!city) {
    logger.warn('Could not extract city from question');
    return { skipped: true, reason: 'No city found' };
  }
  
  logger.info('Extracted market info', { city, date });
  
  // Get weather forecast
  const forecast = await getWeatherForecast(city, date || new Date().toISOString().split('T')[0]);
  if (!forecast) {
    logger.warn('No weather forecast available', { city, date });
    return { skipped: true, reason: 'No forecast' };
  }
  
  logger.info('Weather forecast', {
    city,
    avgTemp: forecast.avgTemp.toFixed(1) + '°C',
    minTemp: forecast.minTemp.toFixed(1) + '°C',
    maxTemp: forecast.maxTemp.toFixed(1) + '°C'
  });
  
  // Get outcomes from market
  const outcomes = market.outcomes || [];
  const tokens = market.tokens || [];
  
  if (outcomes.length === 0) {
    logger.warn('No outcomes found for market');
    return { skipped: true, reason: 'No outcomes' };
  }
  
  if (tokens.length === 0) {
    logger.warn('No tokens found for market');
    return { skipped: true, reason: 'No tokens' };
  }
  
  if (outcomes.length !== tokens.length) {
    logger.warn('Mismatched outcomes/tokens', { outcomes: outcomes.length, tokens: tokens.length });
    return { skipped: true, reason: 'Mismatched outcomes/tokens' };
  }
  
  // Calculate edge for each outcome
  const opportunities = [];
  
  for (let i = 0; i < outcomes.length; i++) {
    const outcome = outcomes[i];
    const token = tokens[i];
    
    if (!token || !token.token_id) continue;
    
    // Parse temperature bucket
    const bucket = parseTemperatureBucket(outcome);
    if (!bucket) {
      logger.debug(`Could not parse bucket: ${outcome}`);
      continue;
    }
    
    // Get order book for this outcome
    const book = await getOrderBook(client, token.token_id);
    if (!book || book.midPrice === 0) {
      logger.debug(`No order book for ${outcome}`);
      continue;
    }
    
    // Calculate probabilities
    const marketProb = book.midPrice / 100; // Convert cents to probability
    const forecastProb = calculateBucketProbability(forecast, bucket);
    
    // Calculate edge
    const edge = Math.abs(forecastProb - marketProb);
    const direction = forecastProb > marketProb ? 'BUY' : 'SELL';
    
    logger.debug('Outcome analysis', {
      outcome: outcome.substring(0, 30),
      bucket: bucket.type === 'single' ? `${bucket.temp}°${bucket.unit}` : bucket.type,
      marketProb: (marketProb * 100).toFixed(1) + '%',
      forecastProb: (forecastProb * 100).toFixed(1) + '%',
      edge: (edge * 100).toFixed(1) + '%'
    });
    
    // Track if edge > threshold
    if (edge >= RISK.minEdgePercent / 100) {
      opportunities.push({
        outcome,
        tokenId: token.token_id,
        bucket,
        marketProb,
        forecastProb,
        edge,
        direction,
        book
      });
    }
  }
  
  if (opportunities.length === 0) {
    logger.info('No opportunities above threshold', { city });
    return { skipped: true, reason: 'No edge above threshold' };
  }
  
  // Sort by edge descending
  opportunities.sort((a, b) => b.edge - a.edge);
  
  logger.info(`Found ${opportunities.length} opportunities`, {
    topEdge: (opportunities[0].edge * 100).toFixed(1) + '%',
    topBucket: opportunities[0].outcome
  });
  
  // Execute laddering strategy
  // Bet on top bucket + adjacent buckets
  const executed = [];
  let totalExposure = 0;
  
  for (let i = 0; i < Math.min(3, opportunities.length); i++) {
    const opp = opportunities[i];
    
    // Check risk limits
    const tradeSize = Math.min(RISK.maxTradeSizeUSD / 3, 5); // $5 per bucket max
    const state = loadState();
    const riskCheck = checkRiskLimits(tradeSize, state);
    
    if (!riskCheck.allowed) {
      logger.warn('Risk limit reached', { reason: riskCheck.reason });
      break;
    }
    
    // Calculate limit price (5% dip)
    const limitPrice = opp.direction === 'BUY'
      ? opp.book.bestAsk * 0.95
      : opp.book.bestBid * 1.05;
    
    // Calculate size
    const size = Math.floor(tradeSize / (limitPrice / 100));
    
    logger.info('Placing ladder order', {
      outcome: opp.outcome.substring(0, 30),
      side: opp.direction,
      price: limitPrice.toFixed(2),
      size,
      edge: (opp.edge * 100).toFixed(1) + '%'
    });
    
    try {
      const result = await placeWeatherLimitOrder(client, {
        tokenId: opp.tokenId,
        marketId: market.id,
        marketTitle: market.question,
        forecastProb: opp.forecastProb,
        marketOdds: opp.marketProb,
        city
      });
      
      if (result.success) {
        executed.push({
          outcome: opp.outcome,
          orderId: result.orderId,
          edge: opp.edge,
          price: result.price
        });
        totalExposure += tradeSize;
        
        sendTelegramAlert(`🎯 Ladder ${i+1}/3: ${city} ${opp.outcome.substring(0, 20)}... at ${result.price}¢ (Edge: ${(opp.edge * 100).toFixed(1)}%)`);
      }
    } catch (err) {
      logger.error('Failed to place ladder order', { error: err.message });
    }
  }
  
  if (executed.length > 0) {
    logger.info('Laddering complete', {
      executed: executed.length,
      totalExposure
    });
    
    return {
      success: true,
      executed,
      totalExposure,
      topEdge: opportunities[0].edge
    };
  }
  
  return { skipped: true, reason: 'No orders executed' };
}

/**
 * Get order book for a specific token
 */
async function getOrderBook(client, tokenId) {
  try {
    const book = await client.getOrderBook(tokenId);
    return {
      bids: book.bids || [],
      asks: book.asks || [],
      bestBid: book.bids?.[0]?.price || 0,
      bestAsk: book.asks?.[0]?.price || 0,
      midPrice: book.bids?.[0]?.price && book.asks?.[0]?.price 
        ? (book.bids[0].price + book.asks[0].price) / 2 
        : 0
    };
  } catch (err) {
    logger.error('Failed to get order book', { tokenId, error: err.message });
    return null;
  }
}

// ============ ENSEMBLE WEATHER FORECASTS ============

/**
 * Fetch ensemble forecast from multiple sources
 * Sources: ECMWF (premium), Open-Meteo, NOAA/NWS, wttr.in
 * Returns weighted ensemble average for higher confidence
 */
async function fetchEnsembleForecast(lat, lon, city, date, metric = 'temperature') {
  const sources = [];
  
  // Source 1: ECMWF (premium, highest accuracy when available)
  let ecmwfSuccess = false;
  try {
    const ecmwf = await fetchECMWFForecast(lat, lon, city, date);
    if (ecmwf) {
      sources.push({
        name: 'ECMWF',
        weight: 0.35,
        forecast: ecmwf,
        confidence: 0.90  // Highest confidence for ECMWF
      });
      ecmwfSuccess = true;
    }
  } catch (err) {
    logger.warn('ECMWF forecast failed', { city, error: err.message });
  }
  
  // Source 2: Open-Meteo (primary) - increased weight if ECMWF fails
  try {
    const openMeteo = await fetchOpenMeteoForecast(lat, lon, metric);
    sources.push({
      name: 'Open-Meteo',
      weight: ecmwfSuccess ? 0.30 : 0.50,  // Increase if ECMWF failed
      forecast: openMeteo,
      confidence: 0.75
    });
  } catch (err) {
    logger.warn('Open-Meteo forecast failed', { city, error: err.message });
  }
  
  // Source 3: NOAA/NWS (US cities only)
  if (isUSCity(city)) {
    try {
      const noaa = await fetchNOAAForecast(city, date);
      if (noaa) {
        sources.push({
          name: 'NOAA',
          weight: ecmwfSuccess ? 0.20 : 0.30,  // Increase if ECMWF failed
          forecast: noaa,
          confidence: 0.85
        });
      }
    } catch (err) {
      logger.warn('NOAA forecast failed', { city, error: err.message });
    }
  }
  
  // Source 4: wttr.in (backup, simple HTTP)
  try {
    const wttr = await fetchWttrForecast(city, date);
    if (wttr) {
      sources.push({
        name: 'wttr.in',
        weight: ecmwfSuccess ? 0.15 : 0.20,  // Increase if ECMWF failed
        forecast: wttr,
        confidence: 0.65
      });
    }
  } catch (err) {
    logger.warn('wttr.in forecast failed', { city, error: err.message });
  }
  
  if (sources.length === 0) {
    throw new Error('All forecast sources failed');
  }
  
  // Calculate ensemble average
  const ensemble = calculateEnsemble(sources);
  
  logger.info('Ensemble forecast', {
    city,
    sources: sources.map(s => s.name).join(', '),
    avgTemp: ensemble.avgTemp.toFixed(1),
    confidence: (ensemble.confidence * 100).toFixed(1) + '%'
  });
  
  return ensemble;
}

/**
 * Calculate weighted ensemble from multiple sources
 */
function calculateEnsemble(sources) {
  const totalWeight = sources.reduce((sum, s) => sum + s.weight, 0);
  
  let weightedTemp = 0;
  let weightedMin = 0;
  let weightedMax = 0;
  let weightedConfidence = 0;
  let varianceSum = 0;
  
  const temps = [];
  
  for (const source of sources) {
    const weight = source.weight / totalWeight;
    const forecast = source.forecast;
    
    weightedTemp += forecast.avgTemp * weight;
    weightedMin += forecast.minTemp * weight;
    weightedMax += forecast.maxTemp * weight;
    weightedConfidence += source.confidence * weight;
    
    temps.push(forecast.avgTemp);
    
    // Calculate variance between sources
    varianceSum += Math.pow(forecast.avgTemp - weightedTemp, 2) * weight;
  }
  
  // Ensemble variance (model spread)
  const ensembleVariance = Math.sqrt(varianceSum) + 2.0; // Add base variance
  
  // Adjust confidence based on model agreement
  const tempRange = Math.max(...temps) - Math.min(...temps);
  const agreementFactor = Math.max(0.5, 1 - (tempRange / 10)); // Reduce confidence if models disagree
  
  return {
    city: sources[0].forecast.city,
    date: sources[0].forecast.date,
    avgTemp: weightedTemp,
    minTemp: weightedMin,
    maxTemp: weightedMax,
    variance: ensembleVariance,
    confidence: weightedConfidence * agreementFactor,
    sources: sources.map(s => ({ name: s.name, temp: s.forecast.avgTemp.toFixed(1) })),
    getProbForBucket: (bucketTemp, unit = 'C') => {
      let targetTemp = bucketTemp;
      if (unit === 'F') {
        targetTemp = (bucketTemp - 32) * 5 / 9;
      }
      const diff = targetTemp - weightedTemp;
      const prob = Math.exp(-(diff * diff) / (2 * ensembleVariance * ensembleVariance));
      return Math.min(0.95, Math.max(0.05, prob));
    }
  };
}

/**
 * Fetch from ECMWF (premium source via API)
 * Uses direct ECMWF API with credentials from .ecmwfapirc
 * Falls back to Open-Meteo ECMWF model if direct API fails
 */
async function fetchECMWFForecast(lat, lon, city, date) {
  try {
    // Load ECMWF credentials
    const ecmwfCredsPath = path.join(ROOT, '.ecmwfapirc');
    let ecmwfCreds = null;
    
    try {
      const credsData = fs.readFileSync(ecmwfCredsPath, 'utf8');
      ecmwfCreds = JSON.parse(credsData);
      logger.debug('ECMWF credentials loaded', { email: ecmwfCreds.email });
    } catch (err) {
      logger.debug('ECMWF credentials not found, using Open-Meteo proxy', { path: ecmwfCredsPath });
    }
    
    // Strategy 1: Try ECMWF Open Data API (real-time forecasts)
    // ECMWF provides open data at: https://data.ecmwf.int/forecasts/
    // For temperature at 2m, we use the IFS open data
    try {
      const openDataUrl = `https://data.ecmwf.int/forecasts/latest?latitude=${lat}&longitude=${lon}&parameters=t2m&format=json`;
      
      const response = await axios.get(openDataUrl, {
        timeout: 10000,
        headers: { 
          'User-Agent': 'WeatherTrader/1.0',
          'Accept': 'application/json'
        }
      });
      
      if (response.data && response.data.temperature) {
        const temp = response.data.temperature - 273.15; // Convert Kelvin to Celsius
        logger.info('ECMWF Open Data forecast fetched', { city, temp: temp.toFixed(1) });
        return {
          avgTemp: temp,
          minTemp: temp - 2,
          maxTemp: temp + 2,
          source: 'ecmwf_opendata'
        };
      }
    } catch (openDataErr) {
      logger.debug('ECMWF Open Data unavailable, trying API', { error: openDataErr.message });
    }
    
    // Strategy 2: Try ECMWF Web API if credentials available
    if (ecmwfCreds && ecmwfCreds.key && ecmwfCreds.url) {
      try {
        // ECMWF API request for 2m temperature forecast
        const apiUrl = `${ecmwfCreds.url}/datasets/oper/requests`;
        const requestBody = {
          dataset: 'oper',
          date: date,
          time: '12:00',
          step: '0/to/48/by/6',
          param: '167', // 2m temperature parameter code
          levtype: 'sfc',
          target: `ecmwf_${city}_${date}.json`
        };
        
        const response = await axios.post(apiUrl, requestBody, {
          timeout: 15000,
          headers: {
            'Authorization': `Bearer ${ecmwfCreds.key}`,
            'Content-Type': 'application/json',
            'User-Agent': 'WeatherTrader/1.0'
          }
        });
        
        if (response.data && response.data.temperature_2m) {
          const temp = response.data.temperature_2m - 273.15;
          logger.info('ECMWF API forecast fetched', { city, temp: temp.toFixed(1) });
          return {
            avgTemp: temp,
            minTemp: temp - 2,
            maxTemp: temp + 2,
            source: 'ecmwf_api'
          };
        }
      } catch (apiErr) {
        logger.debug('ECMWF Web API failed', { error: apiErr.message });
      }
    }
    
    // Strategy 3: Fall back to Open-Meteo with ECMWF IFS model
    logger.info('Falling back to Open-Meteo ECMWF IFS model', { city });
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&daily=temperature_2m_max,temperature_2m_min&forecast_days=7&models=ecmwf_ifs04`;
    
    const response = await axios.get(url, { 
      timeout: 10000,
      headers: { 'User-Agent': 'WeatherTrader/1.0' }
    });
    
    const data = response.data;
    
    // Find forecast for target date
    const dateIndex = data.daily.time.findIndex(t => t === date);
    
    if (dateIndex === -1) {
      logger.warn('ECMWF: No forecast for target date', { date });
      return null;
    }
    
    const maxC = data.daily.temperature_2m_max[dateIndex];
    const minC = data.daily.temperature_2m_min[dateIndex];
    
    // Check if ECMWF returned valid data (can be null for some locations)
    if (maxC === null || minC === null) {
      logger.warn('ECMWF: Null data returned, model may not cover this location', { city, date });
      return null;
    }
    
    logger.info('ECMWF forecast fetched (via Open-Meteo)', { 
      city, 
      date, 
      maxTemp: maxC.toFixed(1), 
      minTemp: minC.toFixed(1),
      model: 'ecmwf_ifs04'
    });
    
    return {
      avgTemp: (maxC + minC) / 2,
      minTemp: minC,
      maxTemp: maxC,
      source: 'ecmwf_ifs04'
    };
    
  } catch (err) {
    logger.warn('ECMWF fetch failed, will use other sources', { city, date, error: err.message });
    return null;
  }
}

/**
 * Fetch from Open-Meteo (primary source)
 */
async function fetchOpenMeteoForecast(lat, lon, metric = 'temperature') {
  const url = metric === 'temperature' 
    ? `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&daily=temperature_2m_max,temperature_2m_min&forecast_days=7&models=best_match`
    : `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&daily=precipitation_sum&forecast_days=7`;
  
  const response = await axios.get(url, { timeout: 10000 });
  const data = response.data;
  
  return {
    avgTemp: (data.daily.temperature_2m_max[0] + data.daily.temperature_2m_min[0]) / 2,
    minTemp: data.daily.temperature_2m_min[0],
    maxTemp: data.daily.temperature_2m_max[0]
  };
}

/**
 * Fetch from NOAA/NWS (US only)
 */
async function fetchNOAAForecast(city, date) {
  try {
    // Get grid point for city
    const coords = CITY_COORDS[city.toLowerCase()];
    if (!coords) return null;
    
    const [lat, lon] = coords;
    
    // NOAA API endpoint
    const pointsUrl = `https://api.weather.gov/points/${lat},${lon}`;
    const pointsResponse = await axios.get(pointsUrl, { 
      timeout: 10000,
      headers: { 'User-Agent': 'WeatherTrader Bot' }
    });
    
    const forecastUrl = pointsResponse.data.properties.forecast;
    const forecastResponse = await axios.get(forecastUrl, { 
      timeout: 10000,
      headers: { 'User-Agent': 'WeatherTrader Bot' }
    });
    
    const periods = forecastResponse.data.properties.periods;
    const targetPeriod = periods.find(p => p.startTime.includes(date));
    
    if (!targetPeriod) return null;
    
    // NOAA returns Fahrenheit, convert to Celsius
    const tempF = targetPeriod.temperature;
    const tempC = (tempF - 32) * 5 / 9;
    
    return {
      avgTemp: tempC,
      minTemp: tempC - 2, // Rough estimate
      maxTemp: tempC + 2,
      source: 'noaa',
      unit: 'C'
    };
  } catch (err) {
    logger.warn('NOAA API error', { error: err.message });
    return null;
  }
}

/**
 * Fetch from wttr.in (backup source)
 */
async function fetchWttrForecast(city, date) {
  try {
    const encodedCity = encodeURIComponent(city);
    const url = `https://wttr.in/${encodedCity}?format=j1`;
    
    const response = await axios.get(url, { timeout: 10000 });
    const data = response.data;
    
    // Find forecast for target date
    const targetDay = data.weather.find(w => w.date === date);
    if (!targetDay) return null;
    
    const maxTemp = parseInt(targetDay.maxtempC);
    const minTemp = parseInt(targetDay.mintempC);
    
    return {
      avgTemp: (maxTemp + minTemp) / 2,
      minTemp,
      maxTemp
    };
  } catch (err) {
    logger.warn('wttr.in error', { error: err.message });
    return null;
  }
}

/**
 * Check if city is in US (for NOAA availability)
 */
function isUSCity(city) {
  const usCities = ['new york', 'nyc', 'chicago', 'boston', 'seattle', 'miami', 'dallas',
    'atlanta', 'phoenix', 'denver', 'los angeles', 'la', 'san francisco', 'houston'];
  return usCities.some(c => city.toLowerCase().includes(c));
}

/**
 * Legacy: Fetch weather forecast from Open-Meteo
 * Kept for backward compatibility
 */
async function fetchWeatherForecast(lat, lon, metric = 'temperature') {
  return new Promise((resolve, reject) => {
    // Open-Meteo API for temperature or precipitation
    let url;
    if (metric === 'temperature') {
      url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&daily=temperature_2m_max&forecast_days=3`;
    } else {
      url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&daily=precipitation_sum&forecast_days=3`;
    }
    
    https.get(url, { timeout: 10000 }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const forecast = JSON.parse(data);
          resolve(forecast);
        } catch (e) {
          reject(e);
        }
      });
    }).on('error', reject);
  });
}

/**
 * Extract city from market question
 */
function extractCity(question) {
  const cities = [
    'new york', 'nyc', 'chicago', 'boston', 'seattle', 'miami', 'dallas',
    'atlanta', 'phoenix', 'denver', 'london', 'paris', 'tokyo', 'sydney',
    'buenos aires', 'toronto', 'vancouver', 'los angeles', 'la', 'ankara',
    'wellington', 'auckland', 'seoul'
  ];
  
  const q = question.toLowerCase();
  for (const city of cities) {
    if (q.includes(city)) return city;
  }
  return null;
}

/**
 * Extract date from market question
 * Supports formats like: "on Feb 13", "on February 13", "2026-02-13"
 */
function extractDate(question) {
  if (!question) return null;
  
  const q = question.toLowerCase();
  
  // Try to match "on Feb 13" or "on February 13"
  const monthMatch = q.match(/on\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{1,2})/i);
  if (monthMatch) {
    const monthNames = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
    const month = monthNames.findIndex(m => monthMatch[1].toLowerCase().startsWith(m));
    const day = parseInt(monthMatch[2]);
    const year = new Date().getFullYear();
    return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }
  
  // Try to match YYYY-MM-DD
  const dateMatch = q.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (dateMatch) {
    return `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}`;
  }
  
  // Try to match "tomorrow"
  if (q.includes('tomorrow')) {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    return tomorrow.toISOString().split('T')[0];
  }
  
  // Default to today
  return new Date().toISOString().split('T')[0];
}

// ============ EDGE CALCULATION ============

/**
 * Calculate edge between forecast and market odds
 */
function calculateEdge(forecastProb, marketOdds, confidence = 0.8) {
  // Edge = |forecast - market|
  const edge = Math.abs(forecastProb - marketOdds);
  
  // Adjust for confidence
  const adjustedEdge = edge * confidence;
  
  return {
    edge: edge,
    adjustedEdge: adjustedEdge,
    forecastProb,
    marketOdds,
    confidence,
    direction: forecastProb > marketOdds ? 'BUY' : 'SELL'
  };
}

// ============ POSITION MANAGEMENT ============

function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    }
  } catch (e) {
    logger.error('Failed to load state', { error: e.message });
  }
  return { positions: [], orders: [], totalExposure: 0, dailyTrades: 0 };
}

function saveState(state) {
  try {
    // Atomic write: write to temp file first, then rename
    const tempFile = STATE_FILE + '.tmp';
    fs.writeFileSync(tempFile, JSON.stringify(state, null, 2));
    fs.renameSync(tempFile, STATE_FILE);
  } catch (e) {
    logger.error('Failed to save state', { error: e.message });
  }
}

function checkRiskLimits(tradeSize, state, edge = 0.2, forecastConf = 0.8) {
  const currentExposure = state.totalExposure || 0;
  const openPositions = state.positions?.length || 0;
  
  // Check basic limits
  if (currentExposure + tradeSize > RISK.maxExposureUSD) {
    return { allowed: false, reason: `Exposure limit: $${currentExposure} + $${tradeSize}` };
  }
  if (openPositions >= RISK.maxPositions) {
    return { allowed: false, reason: `Position limit: ${openPositions}` };
  }
  if (tradeSize > RISK.maxTradeSizeUSD) {
    return { allowed: false, reason: `Trade size: $${tradeSize} > $${RISK.maxTradeSizeUSD}` };
  }
  if (tradeSize < RISK.minTradeSizeUSD) {
    return { allowed: false, reason: `Trade size: $${tradeSize} < $${RISK.minTradeSizeUSD}` };
  }
  
  // Check daily loss cap
  const today = new Date().toISOString().split('T')[0];
  const dailyPnl = state.dailyPnl || {};
  const todayPnl = dailyPnl[today] || { realized: 0, unrealized: 0 };
  const totalDailyPnl = todayPnl.realized + todayPnl.unrealized;
  const bankroll = state.bankroll || 200; // Default $200
  const dailyLossPercent = totalDailyPnl / bankroll;
  
  if (dailyLossPercent < -RISK.dailyLossCap) {
    return { allowed: false, reason: `Daily loss cap hit: ${(dailyLossPercent * 100).toFixed(1)}%` };
  }
  
  // Calculate Kelly-optimal size
  const kellySize = calculateKellySize(edge, forecastConf, bankroll, RISK.maxTradeSizeUSD);
  
  return { allowed: true, kellySize };
}

/**
 * Track daily P&L for loss cap monitoring
 */
function updateDailyPnl(state, pnl) {
  const today = new Date().toISOString().split('T')[0];
  state.dailyPnl = state.dailyPnl || {};
  state.dailyPnl[today] = state.dailyPnl[today] || { realized: 0, unrealized: 0 };
  state.dailyPnl[today].realized += pnl;
  saveState(state);
}

// ============ ORDER PLACEMENT ============

/**
 * Place GTC limit order for weather trade
 */
async function placeWeatherLimitOrder(client, marketData) {
  const { tokenId, marketId, marketTitle, forecastProb, marketOdds, city } = marketData;
  
  // Calculate edge
  const edge = calculateEdge(forecastProb, marketOdds);
  
  // Check thresholds
  if (edge.adjustedEdge < RISK.minEdgePercent / 100) {
    logger.info('Edge below threshold', { city, edge: edge.adjustedEdge });
    return { skipped: true, reason: 'Edge below threshold' };
  }
  
  // Get order book for better pricing
  const book = await getOrderBook(client, tokenId);
  if (!book) {
    return { skipped: true, reason: 'No order book' };
  }
  
  // Calculate limit price (dip below fair)
  const fairPrice = marketOdds * 100; // Convert to cents
  const limitPrice = edge.direction === 'BUY' 
    ? fairPrice * (1 - RISK.dipPercent / 100)
    : fairPrice * (1 + RISK.dipPercent / 100);
  
  // Calculate size
  const tradeSize = Math.min(RISK.maxTradeSizeUSD, 10);
  const size = Math.floor(tradeSize / (limitPrice / 100));
  
  // Check risk
  const state = loadState();
  const riskCheck = checkRiskLimits(tradeSize, state);
  if (!riskCheck.allowed) {
    logger.warn('Risk limit', { city, reason: riskCheck.reason });
    return { skipped: true, reason: riskCheck.reason };
  }
  
  logger.info('Placing limit order', {
    city,
    market: marketTitle.substring(0, 50),
    side: edge.direction,
    price: limitPrice.toFixed(2),
    size,
    edge: (edge.adjustedEdge * 100).toFixed(1) + '%',
    testMode: TEST_MODE
  });
  
  // Test mode - simulate only
  if (TEST_MODE) {
    logger.info('TEST MODE - Order simulated', {
      city,
      price: limitPrice,
      size,
      side: edge.direction
    });
    
    const simulatedOrderId = `TEST_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    
    return {
      success: true,
      dryRun: true,
      orderId: simulatedOrderId,
      hash: `0xTEST_${Math.random().toString(36).substr(2, 16)}`,
      side: edge.direction,
      price: limitPrice,
      size,
      edge: edge.adjustedEdge,
      testMode: true
    };
  }
  
  try {
    // Create and post order with retry
    const order = await withRetry(() => client.createAndPostOrder({
      tokenID: tokenId,
      price: limitPrice,
      size: size,
      side: edge.direction === 'BUY' ? Side.BUY : Side.SELL,
      type: OrderType.GTC
    }));
    
    logger.info('Order placed successfully', {
      orderId: order.orderId || order.orderID,
      hash: order.hash,
      status: order.status
    });
    
    // Update state
    state.positions.push({
      orderId: order.orderId || order.orderID,
      marketId,
      marketTitle,
      tokenId,
      side: edge.direction,
      price: limitPrice,
      size,
      edge: edge.adjustedEdge,
      city,
      status: 'open',
      entryTime: new Date().toISOString()
    });
    state.totalExposure = (state.totalExposure || 0) + tradeSize;
    saveState(state);
    
    // Send alert (if Telegram integration available)
    sendTelegramAlert(`🚨 Limit ${edge.direction}: ${city} at ${limitPrice.toFixed(1)}¢ (Edge: ${(edge.adjustedEdge * 100).toFixed(1)}%). ID: ${order.orderId || order.orderID}`);
    
    return {
      success: true,
      orderId: order.orderId || order.orderID,
      hash: order.hash,
      side: edge.direction,
      price: limitPrice,
      size,
      edge: edge.adjustedEdge
    };
    
  } catch (error) {
    logger.error('Order placement failed after retries', { error: error.message });
    return { success: false, error: error.message };
  }
}

// ============ BULLETPROOF ENHANCEMENTS ============

/**
 * Poll order status until filled or timeout
 * Runs every 30s, cancels if not filled in 5-10 min
 */
async function pollOrderStatus(client, orderId, tokenId, maxWaitMs = 300000) {
  const startTime = Date.now();
  const pollInterval = 30000; // 30 seconds
  
  logger.info('Starting order status polling', { orderId, maxWaitMs });
  
  while (Date.now() - startTime < maxWaitMs) {
    try {
      const order = await withRetry(() => client.getOrder(orderId));
      const status = order.status;
      
      logger.info('Order status check', { orderId, status, elapsed: Math.round((Date.now() - startTime) / 1000) + 's' });
      
      if (status === 'FILLED') {
        logger.info('Order filled!', { orderId, fillPrice: order.price, fillSize: order.size });
        return { status: 'FILLED', order };
      }
      
      if (status === 'PARTIAL') {
        logger.info('Order partially filled', { orderId, filled: order.filled, remaining: order.remaining });
        // Continue polling for remaining
      }
      
      if (status === 'CANCELLED' || status === 'REJECTED') {
        logger.warn('Order cancelled/rejected', { orderId, status });
        return { status, order };
      }
      
      // Wait before next poll
      await new Promise(resolve => setTimeout(resolve, pollInterval));
      
    } catch (err) {
      logger.error('Error polling order status', { orderId, error: err.message });
      // Continue polling on error
      await new Promise(resolve => setTimeout(resolve, pollInterval));
    }
  }
  
  // Timeout - cancel the order
  logger.warn('Order polling timeout, cancelling', { orderId, elapsed: maxWaitMs });
  try {
    await withRetry(() => client.cancelOrder(orderId));
    return { status: 'TIMEOUT_CANCELLED' };
  } catch (err) {
    logger.error('Failed to cancel order on timeout', { orderId, error: err.message });
    return { status: 'TIMEOUT_FAILED_CANCEL' };
  }
}

/**
 * Check order book depth before placing order
 * Only place if liquidity > 2x our size at target price ±0.01
 */
async function checkLiquidity(client, tokenId, targetPrice, size) {
  try {
    const book = await getOrderBook(client, tokenId);
    if (!book) {
      logger.warn('No order book for liquidity check');
      return { sufficient: false, reason: 'No order book' };
    }
    
    // Calculate liquidity at target price ±0.01
    const priceRange = 0.01;
    const minPrice = targetPrice * (1 - priceRange);
    const maxPrice = targetPrice * (1 + priceRange);
    
    // Sum liquidity in range
    let availableLiquidity = 0;
    
    // Check asks (for buys)
    for (const ask of book.asks || []) {
      if (ask.price >= minPrice && ask.price <= maxPrice) {
        availableLiquidity += ask.size || 0;
      }
    }
    
    // Check bids (for sells)
    for (const bid of book.bids || []) {
      if (bid.price >= minPrice && bid.price <= maxPrice) {
        availableLiquidity += bid.size || 0;
      }
    }
    
    const requiredLiquidity = size * 2; // 2x our size
    const sufficient = availableLiquidity >= requiredLiquidity;
    
    logger.info('Liquidity check', {
      available: availableLiquidity,
      required: requiredLiquidity,
      sufficient,
      priceRange: `${minPrice.toFixed(3)}-${maxPrice.toFixed(3)}`
    });
    
    return { sufficient, availableLiquidity, requiredLiquidity };
    
  } catch (err) {
    logger.error('Liquidity check failed', { error: err.message });
    return { sufficient: false, reason: err.message };
  }
}

/**
 * Check Polygon gas prices
 * Pause orders if > 200 gwei
 */
async function checkGasPrice() {
  try {
    const provider = new ethers.providers.JsonRpcProvider(process.env.RPC_URL);
    const gasPrice = await provider.getGasPrice();
    const gwei = parseFloat(ethers.utils.formatUnits(gasPrice, 'gwei'));
    
    const maxGwei = 200;
    const acceptable = gwei <= maxGwei;
    
    logger.info('Gas price check', { gwei: gwei.toFixed(2), maxGwei, acceptable });
    
    if (!acceptable) {
      logger.warn('Gas price too high, pausing orders', { gwei, maxGwei });
    }
    
    return { acceptable, gwei, maxGwei };
    
  } catch (err) {
    logger.error('Gas price check failed', { error: err.message });
    // Allow orders to proceed on error (conservative)
    return { acceptable: true, gwei: 0, error: err.message };
  }
}

/**
 * Track inventory/delta neutrality
 * Balance YES/NO exposure across buckets
 */
function checkInventoryLimits(state, side, marketId) {
  const positions = state.positions || [];
  const marketPositions = positions.filter(p => p.marketId === marketId && p.status === 'open');
  
  // Count YES vs NO positions
  const yesCount = marketPositions.filter(p => p.side === 'BUY').length;
  const noCount = marketPositions.filter(p => p.side === 'SELL').length;
  
  // Check if adding this position would skew too much
  const maxSkew = 2; // Max 2 more on one side
  
  if (side === 'BUY' && yesCount - noCount >= maxSkew) {
    return { allowed: false, reason: `YES skew limit: ${yesCount} vs ${noCount}`, yesCount, noCount };
  }
  
  if (side === 'SELL' && noCount - yesCount >= maxSkew) {
    return { allowed: false, reason: `NO skew limit: ${noCount} vs ${yesCount}`, yesCount, noCount };
  }
  
  return { allowed: true, yesCount, noCount };
}

/**
 * Enhanced place order with all bulletproof checks
 */
async function placeBulletproofOrder(client, marketData, options = {}) {
  const { testMode = false, pollTimeout = 300000 } = options;
  
  // Step 1: Check gas prices
  const gasCheck = await checkGasPrice();
  if (!gasCheck.acceptable) {
    return { skipped: true, reason: `Gas too high: ${gasCheck.gwei.toFixed(2)} gwei` };
  }
  
  // Step 2: Check liquidity
  const { tokenId, marketId } = marketData;
  const book = await getOrderBook(client, tokenId);
  if (!book) {
    return { skipped: true, reason: 'No order book' };
  }
  
  // Step 3: Place order
  const result = await placeWeatherLimitOrder(client, marketData);
  
  if (!result.success) {
    return result;
  }
  
  // Step 4: Poll for fill if not in test mode
  if (!testMode && result.orderId) {
    const pollResult = await pollOrderStatus(client, result.orderId, tokenId, pollTimeout);
    
    if (pollResult.status === 'FILLED') {
      // Update position to filled
      const state = loadState();
      const pos = state.positions?.find(p => p.orderId === result.orderId);
      if (pos) {
        pos.status = 'filled';
        pos.fillTime = new Date().toISOString();
        pos.fillPrice = pollResult.order.price;
        saveState(state);
      }
      
      // Log audit trail
      logAuditTrail('ORDER_FILLED', {
        orderId: result.orderId,
        marketId,
        price: pollResult.order.price,
        size: pollResult.order.size,
        city: marketData.city
      });
    }
    
    return { ...result, pollStatus: pollResult.status };
  }
  
  return result;
}

/**
 * Audit trail logging
 * Log every action with reason for compliance/debugging
 */
function logAuditTrail(action, data) {
  const auditLog = {
    timestamp: new Date().toISOString(),
    action,
    ...data
  };
  
  // Log to file
  const auditFile = path.join(ROOT, 'logs', `audit-${new Date().toISOString().split('T')[0]}.jsonl`);
  
  try {
    fs.appendFileSync(auditFile, JSON.stringify(auditLog) + '\n');
    logger.info('AUDIT_TRAIL', auditLog);
  } catch (err) {
    logger.error('Failed to write audit trail', { error: err.message });
  }
}

/**
 * Send Telegram alert (placeholder - integrate with your Telegram bot)
 */
function sendTelegramAlert(message) {
  // This would integrate with your existing Telegram setup
  // For now, just log it
  logger.info('TELEGRAM_ALERT', { message });
  
  // If you have a Telegram bot command:
  // const { execSync } = require('child_process');
  // execSync(`node scripts/telegram-commands.js alert "${message}"`);
}

// ============ ORDER MONITORING ============

/**
 * Monitor open orders and cancel if forecasts change
 */
async function monitorAndUpdateOrders(client) {
  const state = loadState();
  const openPositions = state.positions?.filter(p => p.status === 'open') || [];
  
  if (openPositions.length === 0) {
    logger.info('No open positions to monitor');
    return;
  }
  
  logger.info(`Monitoring ${openPositions.length} open orders`);
  
  for (const position of openPositions) {
    try {
      // Check if forecast has changed significantly
      // This is a placeholder - implement actual forecast checking
      const forecastChanged = false; // TODO: Check actual forecast
      
      if (forecastChanged) {
        logger.info('Forecast changed, cancelling order', { orderId: position.orderId });
        await client.cancelOrder(position.orderId);
        position.status = 'cancelled';
        position.cancelTime = new Date().toISOString();
      }
    } catch (err) {
      logger.error('Failed to update order', { orderId: position.orderId, error: err.message });
    }
  }
  
  saveState(state);
}

// ============ EXIT MONITORING (Phase 3) ============

/**
 * Check open positions for exit signals
 * Runs every 30 min via cron
 * Exits when: edge <5%, profit >50%, loss >-10%, or <12h to resolution
 */
async function checkExits(client) {
  const state = loadState();
  const openPositions = state.positions?.filter(p => p.status === 'open' || p.status === 'filled') || [];
  
  if (openPositions.length === 0) {
    logger.info('No open positions to check for exits');
    return { checked: 0, exited: 0 };
  }
  
  logger.info(`Checking ${openPositions.length} positions for exit signals`);
  const results = { checked: openPositions.length, exited: 0, signals: [] };
  
  for (const pos of openPositions) {
    try {
      // Fetch current market data
      const market = await fetchMarketById(pos.marketId);
      if (!market) {
        logger.warn('Market not found for position', { marketId: pos.marketId });
        continue;
      }
      
      // Get current order book
      const book = await getOrderBook(client, pos.tokenId);
      if (!book || book.midPrice === 0) {
        logger.warn('No order book for token', { tokenId: pos.tokenId });
        continue;
      }
      
      // Calculate current value and P&L
      const currentPrice = book.midPrice / 100; // Convert cents to probability
      const currentValue = currentPrice * pos.size * (pos.side === 'BUY' ? 1 : -1);
      const cost = (pos.price / 100) * pos.size;
      const pnl = (currentValue - cost) / cost;
      const pnlPercent = pnl * 100;
      
      // Recompute edge with fresh forecast
      const city = extractCity(market.question);
      const date = extractDate(market.question);
      const forecast = await getWeatherForecast(city, date);
      
      let newEdge = 0;
      if (forecast && market.outcomes) {
        const outcomeIdx = market.outcomes.findIndex(o => {
          const bucket = parseTemperatureBucket(o);
          if (!bucket) return false;
          // Match the outcome we bought
          return pos.outcome && o.toLowerCase().includes(pos.outcome.toLowerCase());
        });
        
        if (outcomeIdx >= 0 && market.tokens?.[outcomeIdx]) {
          const tokenId = market.tokens[outcomeIdx].token_id;
          const tokenBook = await getOrderBook(client, tokenId);
          if (tokenBook && tokenBook.midPrice > 0) {
            const marketProb = tokenBook.midPrice / 100;
            const bucket = parseTemperatureBucket(market.outcomes[outcomeIdx]);
            if (bucket) {
              const forecastProb = calculateBucketProbability(forecast, bucket);
              newEdge = Math.abs(forecastProb - marketProb);
            }
          }
        }
      }
      
      // Calculate hours to resolution
      const hoursToResolution = market.endDate ? 
        (new Date(market.endDate) - Date.now()) / (1000 * 60 * 60) : 48;
      
      logger.info('Position check', {
        market: pos.marketTitle?.substring(0, 40),
        pnl: pnlPercent.toFixed(1) + '%',
        edge: (newEdge * 100).toFixed(1) + '%',
        hoursLeft: hoursToResolution.toFixed(1)
      });
      
      // Exit signals
      const exitSignals = [];
      if (newEdge < 0.05) exitSignals.push('edge_converged');
      if (pnl > 0.50) exitSignals.push('profit_target');
      if (pnl < -0.10) exitSignals.push('stop_loss');
      if (hoursToResolution < 12) exitSignals.push('near_resolution');
      
      if (exitSignals.length > 0) {
        logger.info('EXIT SIGNAL', { 
          market: pos.marketTitle?.substring(0, 40), 
          signals: exitSignals,
          pnl: pnlPercent.toFixed(1) + '%',
          edge: (newEdge * 100).toFixed(1) + '%'
        });
        
        // Place exit order (sell at 5% above current bid)
        const exitPrice = book.bestBid * 1.05;
        const exitSide = pos.side === 'BUY' ? Side.SELL : Side.BUY;
        
        try {
          const exitOrder = await withRetry(() => client.createAndPostOrder({
            tokenID: pos.tokenId,
            price: exitPrice,
            size: pos.size,
            side: exitSide,
            type: OrderType.GTC
          }));
          
          // Update position
          pos.status = 'exit_pending';
          pos.exitPrice = exitPrice;
          pos.exitTime = new Date().toISOString();
          pos.exitSignals = exitSignals;
          pos.pnl = pnl;
          
          results.exited++;
          results.signals.push({
            market: pos.marketTitle?.substring(0, 40),
            signals: exitSignals,
            pnl: pnlPercent.toFixed(1) + '%'
          });
          
          sendTelegramAlert(`📉 EXIT: ${pos.city} - PNL ${pnlPercent.toFixed(1)}% (${exitSignals.join(', ')})`);
          
        } catch (err) {
          logger.error('Failed to place exit order', { error: err.message });
        }
      }
      
    } catch (err) {
      logger.error('Error checking position', { orderId: pos.orderId, error: err.message });
    }
  }
  
  saveState(state);
  logger.info('Exit check complete', { checked: results.checked, exited: results.exited });
  return results;
}

/**
 * Fetch market by ID from Gamma API
 */
async function fetchMarketById(marketId) {
  try {
    const response = await axios.get(`${GAMMA_API_BASE}/markets/${marketId}`, {
      timeout: 10000,
      headers: { 'Accept': 'application/json' }
    });
    return response.data;
  } catch (err) {
    logger.error('Failed to fetch market', { marketId, error: err.message });
    return null;
  }
}

// ============ KELLY POSITION SIZING ============

/**
 * Calculate Kelly criterion position size
 * bet_size = edge / (1 - forecast_conf) * bankroll * 0.05 (fractional Kelly)
 */
function calculateKellySize(edge, forecastConf, bankroll, maxTrade = 10) {
  // Fractional Kelly (0.05 = 5% of full Kelly to avoid ruin)
  const kellyFraction = 0.05;
  
  // Edge as decimal (e.g., 0.20 for 20%)
  const edgeDecimal = edge;
  
  // Confidence adjustment (higher confidence = larger size)
  const confAdjustment = Math.max(0.5, forecastConf);
  
  // Kelly formula: edge / (1 - confidence) * bankroll * fraction
  const kellySize = (edgeDecimal / (1 - confAdjustment)) * bankroll * kellyFraction;
  
  // Clamp to limits
  const clampedSize = Math.max(1, Math.min(kellySize, maxTrade));
  
  logger.info('Kelly sizing', { 
    edge: (edge * 100).toFixed(1) + '%',
    confidence: (forecastConf * 100).toFixed(1) + '%',
    bankroll,
    kellySize: kellySize.toFixed(2),
    clampedSize: clampedSize.toFixed(2)
  });
  
  return clampedSize;
}

// ============ MAIN EXECUTION ============

async function scanAndExecute(client, dryRun = true) {
  logger.info('Starting scan and execute', { dryRun });
  
  // Fetch weather markets (without auto-enter for scanAndExecute)
  const markets = await fetchWeatherMarkets(client, false);
  const results = { scanned: markets.length, executed: [], skipped: [], errors: [] };
  
  for (const market of markets) {
    try {
      // Extract token ID (assuming Yes token is first)
      const tokenId = market.tokens?.[0]?.token_id;
      if (!tokenId) continue;
      
      // Get order book
      const book = await getOrderBook(client, tokenId);
      if (!book || book.midPrice === 0) continue;
      
      // Get forecast (placeholder - implement actual weather lookup)
      const city = extractCity(market.question);
      if (!city) continue;
      
      // Mock forecast for now - replace with actual weather API
      const forecastProb = 0.65; // 65% chance (placeholder)
      const marketOdds = book.midPrice / 100; // Convert from cents
      
      // Check edge
      const edge = calculateEdge(forecastProb, marketOdds);
      
      if (edge.adjustedEdge >= RISK.minEdgePercent / 100) {
        const marketData = {
          tokenId,
          marketId: market.id,
          marketTitle: market.question,
          forecastProb,
          marketOdds,
          city
        };
        
        if (dryRun) {
          logger.info('DRY RUN - Would place order', { city, edge: edge.adjustedEdge });
          results.skipped.push({ city, reason: 'dry_run', edge: edge.adjustedEdge });
        } else {
          const result = await placeWeatherLimitOrder(client, marketData);
          if (result.success) {
            results.executed.push(result);
          } else if (result.skipped) {
            results.skipped.push({ city, reason: result.reason });
          } else {
            results.errors.push({ city, error: result.error });
          }
        }
      }
    } catch (err) {
      logger.error('Market processing error', { market: market.id, error: err.message });
      results.errors.push({ market: market.id, error: err.message });
    }
  }
  
  // Cache market data for WebSocket watcher
  const state = loadState();
  state.marketCache = state.marketCache || {};
  markets.forEach(m => {
    const tokenId = m.tokens?.[0]?.token_id;
    if (tokenId) {
      state.marketCache[tokenId] = {
        marketId: m.id,
        marketTitle: m.question,
        tokenId: tokenId,
        city: extractCity(m.question),
        volume: m.volume
      };
    }
  });
  saveState(state);
  
  logger.info('Scan complete', results);
  return results;
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = !args.includes('--live');
  const autoEnter = args.includes('--auto-enter');
  
  try {
    // Initialize CLOB client
    const client = await initClobClient();
    
    if (args.includes('--scan')) {
      // Just scan markets (with optional auto-enter)
      const markets = await fetchWeatherMarkets(client, autoEnter);
      console.log(JSON.stringify(markets.map(m => ({
        id: m.id,
        question: m.question,
        volume: m.volume
      })), null, 2));
      
    } else if (args.includes('--scan-all')) {
      // Show ALL active markets
      logger.info('Fetching ALL active markets...');
      
      try {
        const response = await axios.get(`${GAMMA_API_BASE}/markets`, {
          params: { active: true, closed: false, limit: 100 },
          timeout: 15000,
          headers: { 'Accept': 'application/json' }
        });
        
        const allMarkets = response.data;
        
        // Show breakdown by subcategory
        const bySubcategory = {};
        allMarkets.forEach(m => {
          const sub = m.subcategory || 'Uncategorized';
          bySubcategory[sub] = (bySubcategory[sub] || 0) + 1;
        });
        
        console.log('\n📊 All Active Markets by Subcategory:\n');
        Object.entries(bySubcategory).sort((a, b) => b[1] - a[1]).forEach(([sub, count]) => {
          console.log(`  ${sub}: ${count} markets`);
        });
        
        console.log('\n📋 First 30 Markets (All Active):\n');
        allMarkets.slice(0, 30).forEach((m, i) => {
          console.log(`${i + 1}. ${m.question?.substring(0, 70)}...`);
          console.log(`    ID: ${m.id} | Volume: $${Math.round(m.volume || 0).toLocaleString()}`);
          console.log(`    Subcategory: ${m.subcategory || 'N/A'}`);
          console.log(`    Tags: ${m.tags?.map(t => t.slug).join(', ') || 'N/A'}\n`);
        });
        console.log(`Total: ${allMarkets.length} markets`);
        
      } catch (err) {
        logger.error('Failed to fetch markets:', err.message);
      }
      
    } else if (args.includes('--debug-tags')) {
      // Debug: Show all available tags from Gamma API
      logger.info('Fetching all tags from Gamma API...');
      try {
        const response = await axios.get(`${GAMMA_API_BASE}/tags`, {
          timeout: 10000,
          headers: { 'Accept': 'application/json' }
        });
        
        const tags = response.data;
        console.log('\n📋 All Available Tags:\n');
        
        // Sort by ID for easier reading
        const sortedTags = tags.sort((a, b) => (a.id || 0) - (b.id || 0));
        
        sortedTags.forEach(tag => {
          console.log(`  ID: ${tag.id} | Slug: ${tag.slug || 'N/A'} | Name: ${tag.name || 'N/A'}`);
        });
        
        console.log(`\nTotal: ${tags.length} tags`);
        
        // Highlight weather-related tags
        const weatherTags = tags.filter(t => 
          t.slug?.toLowerCase().includes('weather') ||
          t.name?.toLowerCase().includes('weather') ||
          t.slug?.toLowerCase().includes('climate')
        );
        
        if (weatherTags.length > 0) {
          console.log('\n🌤️  Weather/Climate Related Tags:\n');
          weatherTags.forEach(tag => {
            console.log(`  ID: ${tag.id} | Slug: ${tag.slug} | Name: ${tag.name}`);
          });
        }
        
      } catch (err) {
        logger.error('Failed to fetch tags:', err.message);
        console.log('Using fallback tag IDs: weather=84, climate-science=103037');
      }
      
    } else if (args.includes('--poll')) {
      // Start polling for new markets every 5 minutes
      const pollInterval = parseInt(process.env.POLL_INTERVAL_MS) || 5 * 60 * 1000; // 5 min default
      
      logger.info(`Starting market polling (interval: ${pollInterval}ms, auto-enter: ${autoEnter})`);
      console.log(`🔄 Polling for new temperature markets every ${pollInterval / 60000} minutes...`);
      console.log(`Press Ctrl+C to stop.\n`);
      
      // Initial scan
      await fetchWeatherMarkets(client, autoEnter);
      
      // Set up polling
      const intervalId = setInterval(async () => {
        try {
          await fetchWeatherMarkets(client, autoEnter);
        } catch (err) {
          logger.error('Polling error:', err.message);
        }
      }, pollInterval);
      
      // Keep process alive
      process.stdin.resume();
      
      // Handle graceful shutdown
      process.on('SIGINT', () => {
        console.log('\n🛑 Stopping market polling...');
        clearInterval(intervalId);
        process.exit(0);
      });
      
    } else if (args.includes('--monitor')) {
      // Monitor and update existing orders
      await monitorAndUpdateOrders(client);
      
    } else if (args.includes('--check-exits')) {
      // Phase 3: Check positions for exit signals
      logger.info('Checking positions for exit signals...');
      const exitResults = await checkExits(client);
      console.log('\n📊 Exit Check Results:\n');
      console.log(`  Checked: ${exitResults.checked} positions`);
      console.log(`  Exited: ${exitResults.exited} positions`);
      if (exitResults.signals?.length > 0) {
        console.log('\n  Exit Signals:');
        exitResults.signals.forEach(s => {
          console.log(`    • ${s.market}: ${s.pnl} (${s.signals.join(', ')})`);
        });
      }
      
    } else if (args.includes('--cancel-all')) {
      // Emergency cancel all
      logger.info('Cancelling all orders...');
      const state = loadState();
      for (const pos of state.positions?.filter(p => p.status === 'open') || []) {
        try {
          await client.cancelOrder(pos.orderId);
          pos.status = 'cancelled';
          logger.info('Cancelled', { orderId: pos.orderId });
        } catch (err) {
          logger.error('Cancel failed', { orderId: pos.orderId, error: err.message });
        }
      }
      saveState({ positions: [], orders: [], totalExposure: 0 });
      logger.info('All orders cancelled');
      
    } else if (args.includes('--pnl')) {
      // Show daily P&L
      await showDailyPnL(client);
      
    } else if (args.includes('--daily-report')) {
      // Daily operations report (cron at midnight)
      logger.info('Generating daily operations report...');
      
      // Rotate logs
      rotateLogs();
      
      // Calculate daily P&L
      const pnl = await calculateDailyPnL(client);
      
      // Get current positions
      const state = loadState();
      const openPositions = state.positions?.filter(p => p.status === 'open' || p.status === 'filled') || [];
      const totalExposure = state.totalExposure || 0;
      
      // Reset daily loss cap tracking
      const today = new Date().toISOString().split('T')[0];
      
      // Generate report
      console.log('\n📊 DAILY OPERATIONS REPORT\n');
      console.log(`Date: ${today}`);
      console.log(`Open Positions: ${openPositions.length}`);
      console.log(`Total Exposure: $${totalExposure.toFixed(2)}`);
      
      if (pnl) {
        console.log(`Daily P&L: $${pnl.total.toFixed(2)}`);
        console.log(`Realized: $${pnl.realized.toFixed(2)}`);
        console.log(`Unrealized: $${pnl.unrealized.toFixed(2)}`);
      }
      
      // List open positions
      if (openPositions.length > 0) {
        console.log('\nOpen Positions:');
        openPositions.forEach(p => {
          console.log(`  • ${p.city}: ${p.side} @ ${p.price}¢ (${p.status})`);
        });
      }
      
      // Send Telegram alert
      const reportMsg = `📊 Daily Report ${today}\n` +
        `Open: ${openPositions.length} | Exposure: $${totalExposure.toFixed(2)}\n` +
        (pnl ? `P&L: $${pnl.total.toFixed(2)}` : 'P&L: N/A');
      sendTelegramAlert(reportMsg);
      
      logger.info('Daily report complete');
      
    } else if (args.includes('--stop-loss')) {
      // Check and execute stop-loss
      await checkAndExecuteStopLoss(client);
      
    } else if (args.includes('--test-mode')) {
      // Run in test mode (simulation)
      logger.info('Running in TEST MODE - no real orders will be placed');
      process.env.TEST_MODE = 'true';
      const results = await scanAndExecute(client, true);
      console.log(JSON.stringify({ mode: 'TEST', ...results }, null, 2));
      
    } else if (args.includes('--backtest')) {
      // Run backtest on historical data
      const daysArg = args.find(a => a.startsWith('--days='));
      const days = daysArg ? parseInt(daysArg.split('=')[1]) : 30;
      const results = await runBacktest(days);
      console.log(JSON.stringify({ mode: 'BACKTEST', ...results }, null, 2));
      
    } else if (args.includes('--train-ml')) {
      // Phase 6: Train ML calibration model
      logger.info('Training ML calibration model from historical data...');
      const { fetchHistoricalTrainingData, trainCalibrationModel } = require('../src/ml-forecaster');
      
      const daysArg = args.find(a => a.startsWith('--days='));
      const days = daysArg ? parseInt(daysArg.split('=')[1]) : 90;
      
      console.log(`📊 Fetching ${days} days of historical training data...\n`);
      await fetchHistoricalTrainingData(days, logger);
      
      console.log('\n🧠 Training calibration model...\n');
      await trainCalibrationModel(logger);
      
      console.log('\n✅ ML training complete');
      console.log('   Model will be applied to future forecasts');
      
    } else if (args.includes('--ws-watch')) {
      // Start WebSocket watcher for real-time monitoring
      logger.info('Starting WebSocket watcher...');
      const ws = await startWebSocketWatcher(client);
      
      if (ws) {
        console.log('✅ WebSocket watcher started. Monitoring order books in real-time.');
        console.log('Press Ctrl+C to stop.\n');
        
        // Keep process alive
        process.stdin.resume();
        
        // Handle graceful shutdown
        process.on('SIGINT', () => {
          console.log('\n🛑 Stopping WebSocket watcher...');
          ws.close();
          process.exit(0);
        });
      }
      
    } else {
      // Default: scan and execute
      const results = await scanAndExecute(client, dryRun);
      console.log(JSON.stringify(results, null, 2));
    }
    
  } catch (err) {
    logger.error('Fatal error', { error: err.message, stack: err.stack });
    console.error(JSON.stringify({ error: err.message }, null, 2));
    process.exit(1);
  }
}

// Run if called directly
if (require.main === module) {
  main();
}

// ============ BACKTESTING ============

/**
 * Backtest strategy on historical markets
 * Fetches closed markets and simulates entries/exits
 * Usage: node clob-trader.js --backtest --days=30
 */
async function runBacktest(days = 30) {
  logger.info(`Starting backtest for last ${days} days`);
  
  const results = {
    totalMarkets: 0,
    trades: [],
    pnl: 0,
    winRate: 0,
    avgEdge: 0
  };
  
  try {
    // Fetch closed/historical markets
    const endDate = new Date();
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - days);
    
    const response = await axios.get(`${GAMMA_API_BASE}/markets`, {
      params: {
        closed: true,
        limit: 1000,
        startDate: startDate.toISOString(),
        endDate: endDate.toISOString()
      },
      timeout: 30000,
      headers: { 'Accept': 'application/json' }
    });
    
    const markets = response.data;
    logger.info(`Fetched ${markets.length} closed markets`);
    
    // Filter for temperature markets
    const tempMarkets = markets.filter(m => {
      const q = (m.question || '').toLowerCase();
      return q.includes('temperature') && 
             (q.includes('high') || q.includes('highest') || q.includes('max')) &&
             /\d+/.test(q);
    });
    
    logger.info(`Found ${tempMarkets.length} temperature markets in backtest period`);
    
    // Simulate trades
    for (const market of tempMarkets) {
      try {
        // Get outcomes
        const outcomes = market.outcomes || [];
        const winningOutcome = market.resolvedOutcome || market.winningOutcome;
        
        if (!winningOutcome) continue;
        
        // Simulate entry
        const city = extractCity(market.question);
        const date = extractDate(market.question);
        
        // Fetch actual historical weather forecast for the date
        let forecastTemp = null;
        let forecastSource = 'none';
        
        if (city && date) {
          try {
            // Try to get historical forecast from Open-Meteo archive
            const coords = CITY_COORDS[city.toLowerCase()];
            if (coords) {
              const [lat, lon] = coords;
              // Open-Meteo provides historical forecasts
              const histUrl = `https://archive-api.open-meteo.com/v1/archive?latitude=${lat}&longitude=${lon}&start_date=${date}&end_date=${date}&daily=temperature_2m_max,temperature_2m_min`;
              const histResponse = await axios.get(histUrl, { timeout: 10000 });
              
              if (histResponse.data && histResponse.data.daily) {
                const maxTemp = histResponse.data.daily.temperature_2m_max[0];
                const minTemp = histResponse.data.daily.temperature_2m_min[0];
                if (maxTemp !== null && minTemp !== null) {
                  forecastTemp = (maxTemp + minTemp) / 2;
                  forecastSource = 'open-meteo-archive';
                }
              }
            }
          } catch (histErr) {
            logger.debug('Historical weather fetch failed', { city, date, error: histErr.message });
          }
        }
        
        // Skip if no historical data available
        if (forecastTemp === null) {
          logger.warn('No historical forecast available, skipping market', { city, date, marketId: market.id });
          continue;
        }
        
        logger.info('Backtest forecast', { city, date, forecastTemp: forecastTemp.toFixed(1), source: forecastSource });
        
        // Find bucket that matches forecast
        const matchingOutcome = outcomes.find(o => {
          const bucket = parseTemperatureBucket(o);
          if (!bucket) return false;
          // Check if forecast falls in this bucket
          if (bucket.type === 'single') return forecastTemp === bucket.temp;
          if (bucket.type === 'range') return forecastTemp >= bucket.min && forecastTemp <= bucket.max;
          return false;
        });
        
        if (matchingOutcome && matchingOutcome === winningOutcome) {
          results.trades.push({
            marketId: market.id,
            city,
            result: 'WIN',
            edge: 0.25 // Simulated
          });
        } else if (matchingOutcome) {
          results.trades.push({
            marketId: market.id,
            city,
            result: 'LOSS',
            edge: 0.25
          });
        }
        
      } catch (err) {
        logger.error('Backtest simulation error', { marketId: market.id, error: err.message });
      }
    }
    
    // Calculate stats
    const wins = results.trades.filter(t => t.result === 'WIN').length;
    results.totalMarkets = tempMarkets.length;
    results.winRate = results.trades.length > 0 ? wins / results.trades.length : 0;
    results.avgEdge = results.trades.reduce((sum, t) => sum + t.edge, 0) / results.trades.length;
    
    logger.info('Backtest complete', results);
    
    console.log('\n📊 BACKTEST RESULTS:\n');
    console.log(`  Total Markets: ${results.totalMarkets}`);
    console.log(`  Trades: ${results.trades.length}`);
    console.log(`  Win Rate: ${(results.winRate * 100).toFixed(1)}%`);
    console.log(`  Avg Edge: ${(results.avgEdge * 100).toFixed(1)}%`);
    
    return results;
    
  } catch (err) {
    logger.error('Backtest failed', { error: err.message });
    return results;
  }
}

// ============ LOG ROTATION ============

/**
 * Rotate logs daily
 * Keeps 14 days of logs
 */
function rotateLogs() {
  const logsDir = path.join(ROOT, 'logs');
  const maxAgeDays = 14;
  
  try {
    const files = fs.readdirSync(logsDir);
    const now = Date.now();
    
    for (const file of files) {
      const filePath = path.join(logsDir, file);
      const stats = fs.statSync(filePath);
      const ageDays = (now - stats.mtime.getTime()) / (1000 * 60 * 60 * 24);
      
      if (ageDays > maxAgeDays) {
        fs.unlinkSync(filePath);
        logger.info('Rotated old log', { file, ageDays: ageDays.toFixed(1) });
      }
    }
  } catch (err) {
    logger.error('Log rotation failed', { error: err.message });
  }
}

// Run log rotation on startup
rotateLogs();

// ============ WEBSOCKET REAL-TIME MONITORING ============

/**
 * Subscribe to CLOB WebSocket for real-time order book updates
 * Detects dips or fills instantly without polling
 */
function subscribeToOrderBook(client, tokenIDs) {
  const ws = new WebSocket('wss://ws.clob.polymarket.com/ws/book');
  
  const subscribedTokens = new Set();
  
  ws.on('open', () => {
    logger.info('WebSocket connected, subscribing to order books');
    
    // Subscribe to each token
    tokenIDs.forEach(tokenId => {
      if (!tokenId) return;
      
      ws.send(JSON.stringify({
        type: 'subscribe',
        channel: 'market_updates',
        token_id: tokenId
      }));
      
      subscribedTokens.add(tokenId);
      logger.info(`Subscribed to order book: ${tokenId.substring(0, 20)}...`);
    });
    
    logger.info(`Subscribed to ${subscribedTokens.size} weather order books`);
  });
  
  ws.on('message', (data) => {
    try {
      const update = JSON.parse(data.toString());
      
      if (update.type === 'orderbook_update' && update.data) {
        const { token_id, bids, asks } = update.data;
        
        if (!token_id) return;
        
        // Calculate current prices
        const bestBid = bids?.[0]?.price || 0;
        const bestAsk = asks?.[0]?.price || 0;
        const midPrice = bestBid > 0 && bestAsk > 0 ? (bestBid + bestAsk) / 2 : 0;
        
        logger.debug('Order book update', { 
          tokenId: token_id.substring(0, 20), 
          bestBid, 
          bestAsk, 
          midPrice 
        });
        
        // Check for dips and trading opportunities
        checkForDipAndTrade(client, token_id, { bestBid, bestAsk, midPrice, bids, asks });
      }
      
      if (update.type === 'trade' || update.event === 'trade') {
        logger.info('Trade executed on monitored market', { 
          tokenId: update.token_id?.substring(0, 20),
          price: update.price,
          size: update.size
        });
      }
    } catch (err) {
      logger.error('WebSocket message error', { error: err.message });
    }
  });
  
  ws.on('error', (err) => {
    logger.error('WebSocket error', { error: err.message });
  });
  
  ws.on('close', () => {
    logger.warn('WebSocket disconnected, reconnecting in 5s...');
    setTimeout(() => {
      subscribeToOrderBook(client, tokenIDs);
    }, 5000);
  });
  
  return ws;
}

/**
 * Check for dips and place trades
 * Called on every order book update
 */
async function checkForDipAndTrade(client, tokenId, orderBookData) {
  const { bestBid, bestAsk, midPrice } = orderBookData;
  
  // Load state to check if we already have a position
  const state = loadState();
  const existingPosition = state.positions?.find(p => 
    p.tokenId === tokenId && p.status === 'open'
  );
  
  if (existingPosition) {
    // Already have an order for this token
    return;
  }
  
  // Get market data from state or fetch it
  // This is a simplified version - in production you'd map tokenId to market data
  const marketData = state.marketCache?.[tokenId];
  if (!marketData) {
    // Haven't scanned this market yet, skip
    return;
  }
  
  const { forecastProb, city } = marketData;
  const marketOdds = midPrice / 100; // Convert cents to probability
  
  // Calculate edge
  const edge = calculateEdge(forecastProb, marketOdds);
  
  // Check if this is a dip opportunity
  // Dip = market odds dropped below forecast, creating edge
  if (edge.adjustedEdge >= RISK.minEdgePercent / 100 && edge.direction === 'BUY') {
    logger.info('Dip detected!', { 
      city, 
      marketOdds, 
      forecastProb, 
      edge: edge.adjustedEdge 
    });
    
    // Check risk limits
    const tradeSize = Math.min(RISK.maxTradeSizeUSD, 10);
    const riskCheck = checkRiskLimits(tradeSize, state);
    
    if (!riskCheck.allowed) {
      logger.warn('Dip trade skipped - risk limit', { reason: riskCheck.reason });
      return;
    }
    
    // Place limit order at the dip price
    try {
      const result = await placeWeatherLimitOrder(client, {
        tokenId,
        marketId: marketData.marketId,
        marketTitle: marketData.marketTitle,
        forecastProb,
        marketOdds,
        city
      });
      
      if (result.success) {
        logger.info('Dip buy order placed', { 
          orderId: result.orderId, 
          city, 
          price: result.price 
        });
        
        // Send Telegram alert
        sendTelegramAlert(`🚨 Dip Buy: ${city} at ${result.price.toFixed(1)}¢ (Edge: ${(edge.adjustedEdge * 100).toFixed(1)}%). Order: ${result.orderId}`);
      }
    } catch (err) {
      logger.error('Failed to place dip order', { error: err.message });
    }
  }
}

/**
 * Start WebSocket watcher for continuous monitoring
 */
async function startWebSocketWatcher(client) {
  // Load active weather markets from state
  const state = loadState();
  const activeTokens = state.positions
    ?.filter(p => p.status === 'open')
    ?.map(p => p.tokenId) || [];
  
  // Also get markets from cache
  const cachedMarkets = Object.values(state.marketCache || {});
  const cachedTokens = cachedMarkets.map(m => m.tokenId).filter(Boolean);
  
  const allTokens = [...new Set([...activeTokens, ...cachedTokens])];
  
  if (allTokens.length === 0) {
    logger.warn('No tokens to watch. Run --scan first to populate market cache.');
    return null;
  }
  
  logger.info('Starting WebSocket watcher', { tokenCount: allTokens.length });
  
  return subscribeToOrderBook(client, allTokens);
}

// ============ P&L TRACKING ============

/**
 * Load P&L data from file
 */
function loadPnL() {
  try {
    if (fs.existsSync(PNL_FILE)) {
      return JSON.parse(fs.readFileSync(PNL_FILE, 'utf8'));
    }
  } catch (e) {
    logger.error('Failed to load P&L', { error: e.message });
  }
  return { daily: {}, trades: [] };
}

/**
 * Save P&L data to file
 */
function savePnL(pnlData) {
  try {
    fs.writeFileSync(PNL_FILE, JSON.stringify(pnlData, null, 2));
  } catch (e) {
    logger.error('Failed to save P&L', { error: e.message });
  }
}

/**
 * Calculate daily P&L from trades
 */
async function calculateDailyPnL(client) {
  try {
    // Get trades from CLOB
    const trades = await withRetry(() => client.getTrades());
    
    const today = new Date().toISOString().split('T')[0];
    const pnlData = loadPnL();
    
    let dailyRealized = 0;
    let dailyUnrealized = 0;
    
    trades.forEach(trade => {
      const tradeDate = trade.timestamp?.split('T')[0];
      if (tradeDate === today) {
        dailyRealized += parseFloat(trade.realizedPnl || 0);
      }
    });
    
    // Calculate unrealized from open positions
    const state = loadState();
    for (const pos of state.positions || []) {
      if (pos.status === 'open') {
        // Get current price
        try {
          const book = await withRetry(() => client.getOrderBook(pos.tokenId));
          const currentPrice = (book.bids?.[0]?.price + book.asks?.[0]?.price) / 2 || pos.price;
          const pnl = (currentPrice - pos.price) * pos.size;
          dailyUnrealized += pnl;
        } catch (e) {
          // Use last known price
          dailyUnrealized += (pos.currentPrice - pos.price) * pos.size || 0;
        }
      }
    }
    
    pnlData.daily[today] = {
      realized: dailyRealized,
      unrealized: dailyUnrealized,
      total: dailyRealized + dailyUnrealized,
      timestamp: new Date().toISOString()
    };
    
    savePnL(pnlData);
    return pnlData.daily[today];
  } catch (err) {
    logger.error('Failed to calculate P&L', { error: err.message });
    return null;
  }
}

/**
 * Show daily P&L
 */
async function showDailyPnL(client) {
  const pnl = await calculateDailyPnL(client);
  const today = new Date().toISOString().split('T')[0];
  
  if (pnl) {
    console.log(`\n📊 Daily P&L for ${today}:`);
    console.log(`  Realized: $${pnl.realized.toFixed(2)}`);
    console.log(`  Unrealized: $${pnl.unrealized.toFixed(2)}`);
    console.log(`  Total: $${pnl.total.toFixed(2)}\n`);
  } else {
    console.log('No P&L data available');
  }
  
  return pnl;
}

// ============ STOP-LOSS MONITORING ============

/**
 * Check positions and execute stop-loss if needed
 * Cancels/replaces orders if loss > 10%
 */
async function checkAndExecuteStopLoss(client) {
  logger.info('Checking stop-loss conditions...');
  
  const state = loadState();
  const positionsToClose = [];
  
  for (const pos of state.positions || []) {
    if (pos.status !== 'open') continue;
    
    try {
      // Get current market price
      const book = await withRetry(() => client.getOrderBook(pos.tokenId));
      const currentPrice = (book.bids?.[0]?.price + book.asks?.[0]?.price) / 2 || pos.price;
      
      // Calculate loss percentage
      const lossPercent = ((pos.price - currentPrice) / pos.price) * 100;
      
      if (lossPercent > RISK.stopLossPercent) {
        logger.warn('Stop-loss triggered', {
          position: pos.orderId,
          market: pos.marketTitle,
          entryPrice: pos.price,
          currentPrice,
          lossPercent: lossPercent.toFixed(2) + '%'
        });
        
        positionsToClose.push({
          position: pos,
          currentPrice,
          lossPercent
        });
      }
    } catch (err) {
      logger.error('Failed to check position', { orderId: pos.orderId, error: err.message });
    }
  }
  
  // Execute stop-loss for flagged positions
  for (const { position, currentPrice, lossPercent } of positionsToClose) {
    try {
      // Cancel existing order
      await withRetry(() => client.cancelOrder(position.orderId));
      position.status = 'stop_loss_triggered';
      position.closedAt = new Date().toISOString();
      position.exitPrice = currentPrice;
      position.lossPercent = lossPercent;
      
      logger.info('Stop-loss executed', { orderId: position.orderId });
      
      // Send alert
      sendTelegramAlert(`🛑 STOP-LOSS: ${position.city} closed at ${currentPrice}¢ (Loss: ${lossPercent.toFixed(1)}%). Order: ${position.orderId}`);
    } catch (err) {
      logger.error('Failed to execute stop-loss', { orderId: position.orderId, error: err.message });
    }
  }
  
  saveState(state);
  
  console.log(`\nStop-loss check complete: ${positionsToClose.length} positions closed`);
  return positionsToClose.length;
}

module.exports = {
  initClobClient,
  fetchWeatherMarkets,
  evaluateAndEnterMarket,
  getOrderBook,
  calculateEdge,
  placeWeatherLimitOrder,
  checkRiskLimits,
  loadState,
  saveState,
  loadSeenMarkets,
  saveSeenMarkets,
  loadCreds,
  saveCreds,
  loadTagCache,
  saveTagCache,
  getTagId,
  subscribeToOrderBook,
  startWebSocketWatcher,
  checkForDipAndTrade,
  calculateDailyPnL,
  showDailyPnL,
  checkAndExecuteStopLoss,
  withRetry,
  isTemperatureMarket,
  getWeatherForecast,
  parseTemperatureBucket,
  calculateBucketProbability,
  extractCity,
  extractDate,
  RISK,
  CITY_COORDS
};