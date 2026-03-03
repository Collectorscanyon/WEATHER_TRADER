#!/usr/bin/env node
/**
 * Quick Edge Scanner - ENSEMBLE + ML VERSION
 * 
 * Uses multi-source ensemble forecasting:
 * - ECMWF (35%) - Premium accuracy
 * - Open-Meteo (30%) - Primary backup
 * - NOAA/NWS (20%) - US cities only
 * - Xweather (5-10%) - premium blend when configured
 * - wttr.in (backup) - simple HTTP fallback
 * 
 * Plus ML calibration for bias correction and confidence adjustment
 * 
 * Usage: node quick-edge.js [--json] [--ml] [--tomorrow] [--focus-dates]
 */

require('dotenv').config({ quiet: true });
const axios = require('axios');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname);
const DEFAULT_STATE_DIR = fs.existsSync('/state') ? '/state' : path.join(ROOT, 'state');
let STATE_DIR = process.env.WEATHERCLAW_STATE_DIR || process.env.STATE_DIR || DEFAULT_STATE_DIR;
try {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.accessSync(STATE_DIR, fs.constants.R_OK | fs.constants.W_OK);
} catch {
  STATE_DIR = path.join(ROOT, 'state');
  fs.mkdirSync(STATE_DIR, { recursive: true });
}
const CALIBRATION_FILE = path.join(STATE_DIR, 'confidence-calibration.json');
let LAST_DISCOVERY_STATS = null;

// Load ML forecaster if available
let mlForecaster = null;
try {
  mlForecaster = require('./src/ml-forecaster');
} catch (e) {
  // ML module not available, will use raw ensemble
}

const CITY_COORDS = {
  // Core weather market cities
  'new york city': [40.7128, -74.0060, 'US'],
  'new york': [40.7128, -74.0060, 'US'],
  'nyc': [40.7128, -74.0060, 'US'],
  'seattle': [47.6062, -122.3321, 'US'],
  'chicago': [41.8781, -87.6298, 'US'],
  'miami': [25.7617, -80.1918, 'US'],
  'dallas': [32.7767, -96.7970, 'US'],
  'atlanta': [33.7490, -84.3880, 'US'],
  'london': [51.5074, -0.1278, 'GB'],
  'buenos aires': [-34.6037, -58.3816, 'AR'],
  'ankara': [39.9334, 32.8597, 'TR'],
  'wellington': [-41.2865, 174.7762, 'NZ'],
  'seoul': [37.5665, 126.9780, 'KR'],
  'toronto': [43.6532, -79.3832, 'CA'],
  'paris': [48.8566, 2.3522, 'FR'],
  'sao paulo': [-23.5505, -46.6333, 'BR'],
  'minneapolis': [44.9778, -93.2650, 'US'],
  'dubai': [25.2048, 55.2708, 'AE'],

  // US expansion
  'boston': [42.3601, -71.0589, 'US'],
  'philadelphia': [39.9526, -75.1652, 'US'],
  'washington': [38.9072, -77.0369, 'US'],
  'washington dc': [38.9072, -77.0369, 'US'],
  'detroit': [42.3314, -83.0458, 'US'],
  'houston': [29.7604, -95.3698, 'US'],
  'phoenix': [33.4484, -112.0740, 'US'],
  'denver': [39.7392, -104.9903, 'US'],
  'los angeles': [34.0522, -118.2437, 'US'],
  'la': [34.0522, -118.2437, 'US'],
  'san francisco': [37.7749, -122.4194, 'US'],
  'sf': [37.7749, -122.4194, 'US'],
  'san diego': [32.7157, -117.1611, 'US'],
  'sacramento': [38.5816, -121.4944, 'US'],
  'las vegas': [36.1699, -115.1398, 'US'],
  'portland': [45.5152, -122.6784, 'US'],
  'salt lake city': [40.7608, -111.8910, 'US'],
  'albuquerque': [35.0844, -106.6504, 'US'],
  'oklahoma city': [35.4676, -97.5164, 'US'],
  'kansas city': [39.0997, -94.5786, 'US'],
  'st louis': [38.6270, -90.1994, 'US'],
  'new orleans': [29.9511, -90.0715, 'US'],
  'nashville': [36.1627, -86.7816, 'US'],
  'charlotte': [35.2271, -80.8431, 'US'],
  'raleigh': [35.7796, -78.6382, 'US'],
  'orlando': [28.5383, -81.3792, 'US'],
  'tampa': [27.9506, -82.4572, 'US'],
  'cincinnati': [39.1031, -84.5120, 'US'],
  'cleveland': [41.4993, -81.6944, 'US'],
  'columbus': [39.9612, -82.9988, 'US'],
  'indianapolis': [39.7684, -86.1581, 'US'],
  'milwaukee': [43.0389, -87.9065, 'US'],
  'pittsburgh': [40.4406, -79.9959, 'US'],
  'baltimore': [39.2904, -76.6122, 'US'],
  'memphis': [35.1495, -90.0490, 'US'],
  'austin': [30.2672, -97.7431, 'US'],
  'san antonio': [29.4241, -98.4936, 'US'],

  // Europe
  'berlin': [52.5200, 13.4050, 'DE'],
  'madrid': [40.4168, -3.7038, 'ES'],
  'rome': [41.9028, 12.4964, 'IT'],
  'lisbon': [38.7223, -9.1393, 'PT'],
  'amsterdam': [52.3676, 4.9041, 'NL'],
  'brussels': [50.8503, 4.3517, 'BE'],
  'vienna': [48.2082, 16.3738, 'AT'],
  'prague': [50.0755, 14.4378, 'CZ'],
  'warsaw': [52.2297, 21.0122, 'PL'],
  'stockholm': [59.3293, 18.0686, 'SE'],
  'oslo': [59.9139, 10.7522, 'NO'],
  'copenhagen': [55.6761, 12.5683, 'DK'],
  'helsinki': [60.1699, 24.9384, 'FI'],
  'dublin': [53.3498, -6.2603, 'IE'],
  'zurich': [47.3769, 8.5417, 'CH'],
  'geneva': [46.2044, 6.1432, 'CH'],
  'athens': [37.9838, 23.7275, 'GR'],
  'istanbul': [41.0082, 28.9784, 'TR'],

  // Asia-Pacific
  'tokyo': [35.6762, 139.6503, 'JP'],
  'osaka': [34.6937, 135.5023, 'JP'],
  'beijing': [39.9042, 116.4074, 'CN'],
  'shanghai': [31.2304, 121.4737, 'CN'],
  'hong kong': [22.3193, 114.1694, 'HK'],
  'taipei': [25.0330, 121.5654, 'TW'],
  'singapore': [1.3521, 103.8198, 'SG'],
  'bangkok': [13.7563, 100.5018, 'TH'],
  'kuala lumpur': [3.1390, 101.6869, 'MY'],
  'jakarta': [-6.2088, 106.8456, 'ID'],
  'manila': [14.5995, 120.9842, 'PH'],
  'hanoi': [21.0278, 105.8342, 'VN'],
  'delhi': [28.6139, 77.2090, 'IN'],
  'mumbai': [19.0760, 72.8777, 'IN'],
  'doha': [25.2854, 51.5310, 'QA'],
  'riyadh': [24.7136, 46.6753, 'SA'],
  'sydney': [-33.8688, 151.2093, 'AU'],
  'melbourne': [-37.8136, 144.9631, 'AU'],
  'brisbane': [-27.4698, 153.0251, 'AU'],
  'perth': [-31.9505, 115.8605, 'AU'],
  'auckland': [-36.8485, 174.7633, 'NZ'],

  // Americas + Africa
  'vancouver': [49.2827, -123.1207, 'CA'],
  'montreal': [45.5017, -73.5673, 'CA'],
  'calgary': [51.0447, -114.0719, 'CA'],
  'mexico city': [19.4326, -99.1332, 'MX'],
  'monterrey': [25.6866, -100.3161, 'MX'],
  'bogota': [4.7110, -74.0721, 'CO'],
  'lima': [-12.0464, -77.0428, 'PE'],
  'santiago': [-33.4489, -70.6693, 'CL'],
  'rio de janeiro': [-22.9068, -43.1729, 'BR'],
  'cairo': [30.0444, 31.2357, 'EG'],
  'johannesburg': [-26.2041, 28.0473, 'ZA'],
  'cape town': [-33.9249, 18.4241, 'ZA'],
  'nairobi': [-1.2921, 36.8219, 'KE'],
  'lagos': [6.5244, 3.3792, 'NG'],
  'casablanca': [33.5731, -7.5898, 'MA']
};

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
    'new york': 'new york city',
    nyc: 'new york city'
  };

  // Fetch broad universe (no tag filter), then client-side filter
  const rawMarkets = [];
  const stats = { totalFetched: 0, weatherFilterPassed: 0, temperatureFilterPassed: 0, precipFilterPassed: 0, firstTemperatureMarkets: [] };
  const pageSize = 500;
  const maxPages = 6; // up to 3000 for better weather market coverage

  for (let page = 0; page < maxPages; page++) {
    const offset = page * pageSize;
    try {
      const response = await axios.get('https://gamma-api.polymarket.com/markets', {
        params: {
          active: true,
          closed: false,
          limit: pageSize,
          offset,
          order: 'volume',
          ascending: false
        },
        timeout: 20000
      });

      const chunk = Array.isArray(response.data) ? response.data : [];
      rawMarkets.push(...chunk);
      if (chunk.length < pageSize) break;
    } catch (e) {
      if (debug) console.log(`⚠️ Page ${page} fetch error: ${e.message}`);
      // Retry without order params for compatibility
      try {
        const retry = await axios.get('https://gamma-api.polymarket.com/markets', {
          params: { active: true, closed: false, limit: pageSize, offset },
          timeout: 20000
        });
        const chunk = Array.isArray(retry.data) ? retry.data : [];
        rawMarkets.push(...chunk);
        if (chunk.length < pageSize) break;
      } catch (e2) {
        if (debug) console.log(`⚠️ Retry page ${page} failed: ${e2.message}`);
        break; // continue with what we have
      }
    }
  }

  // Backfill from weather series/events because /markets index can omit low-volume weather markets.
  try {
    const seriesMarkets = await fetchMarketsFromWeatherSeries(now, minHoursToResolution, debug);
    if (seriesMarkets.length) {
      rawMarkets.push(...seriesMarkets);
      if (debug) console.log(`🧩 Added ${seriesMarkets.length} weather markets from series backfill`);
    }
  } catch (e) {
    if (debug) console.log(`⚠️ series backfill error: ${e.message}`);
  }

  // de-duplicate fetched markets by id
  const deduped = [];
  const seenIds = new Set();
  for (const m of rawMarkets) {
    const id = String(m?.id || '');
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);
    deduped.push(m);
  }
  rawMarkets.length = 0;
  rawMarkets.push(...deduped);
  stats.totalFetched = rawMarkets.length;

  const debugCandidates = [];

  for (const market of rawMarkets) {
    const question = (market.question || '').toLowerCase();

    const hasTemp = /temperature|°c|°f|celsius|fahrenheit/.test(question);
    const isHighMax = /highest|high|max|maximum|minimum|low/.test(question);
    const hasPrecip = /\bprecipitation\b|\brain\b|\bsnow\b|inches\s+of|inch\s+of/.test(question);
    const hasNumber = /\d+/.test(question);
    const hasTempUnitPattern = /(\d+(?:\.\d+)?\s*(?:°\s*[cf]|[cf]\b|celsius|fahrenheit))|(\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?\s*°\s*[cf])/i.test(question);
    const isNoise = /earthquake|volcano|hurricane|tornado|wildfire/.test(question);

    let city = null;
    for (const cityName of Object.keys(CITY_COORDS)) {
      if (question.includes(cityName.toLowerCase())) {
        city = cityName;
        break;
      }
    }
    if (!city) {
      for (const alias of Object.keys(focusCityAliases)) {
        if (question.includes(alias)) {
          city = focusCityAliases[alias];
          break;
        }
      }
    }

    const hasFocusCity = !!city;
    const tempPass = hasTemp && isHighMax && hasNumber && hasTempUnitPattern && hasFocusCity && !isNoise;
    const precipPass = hasPrecip && hasNumber && hasFocusCity && !isNoise;
    const weatherPass = tempPass || precipPass;

    if (weatherPass) stats.weatherFilterPassed += 1;
    if (tempPass) {
      stats.temperatureFilterPassed += 1;
      if (stats.firstTemperatureMarkets.length < 10) {
        stats.firstTemperatureMarkets.push({
          id: market.id,
          question: market.question,
          volume: Number(market.volume || 0),
          endDate: market.endDate || null
        });
      }
    }
    if (precipPass) stats.precipFilterPassed += 1;

    if (debug && (hasTemp || hasPrecip)) {
      const hoursToEnd = market.endDate ? getHoursToResolution(market.endDate, now) : null;
      debugCandidates.push({
        question: market.question,
        hasTemp,
        isHighMax,
        hasPrecip,
        hasNumber,
        hasFocusCity,
        hoursToEnd: hoursToEnd === null ? null : Math.round(hoursToEnd),
        volume: Number(market.volume || 0),
        subcategory: market.subcategory || null
      });
    }

    if (!weatherPass) continue;
    if (!market.endDate) continue;

    const hoursToEnd = getHoursToResolution(market.endDate, now);
    if (hoursToEnd <= minHoursToResolution) continue;

    const marketDate = market.endDate.split('T')[0];

    let type = 'single';
    let threshold = 0;

    if (hasPrecip) {
      const precipRange = question.match(/between\s*(\d+(?:\.\d+)?)\s*and\s*(\d+(?:\.\d+)?)\s*inches?/);
      const precipRangeDash = question.match(/(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\s*inches?/);
      const precipAbove = question.match(/(\d+(?:\.\d+)?)\s*inches?\s*(?:or more|\+|and above|or higher)/);
      const precipBelow = question.match(/(\d+(?:\.\d+)?)\s*inches?\s*(?:or less|or fewer|and below|or lower|or under)/);
      const precipSingle = question.match(/(?:be|is|of)\s*(\d+(?:\.\d+)?)\s*inches?/);

      if (precipRange || precipRangeDash) {
        const m = precipRange || precipRangeDash;
        type = 'precip_range';
        threshold = `${m[1]}-${m[2]}`;
      } else if (precipAbove) {
        type = 'precip_above';
        threshold = parseFloat(precipAbove[1]);
      } else if (precipBelow) {
        type = 'precip_below';
        threshold = parseFloat(precipBelow[1]);
      } else if (precipSingle) {
        type = 'precip_single';
        threshold = parseFloat(precipSingle[1]);
      } else {
        // default if precip mentioned but bucket not clear
        type = 'precip_single';
        threshold = 0;
      }
    } else {
      const rangeMatch = question.match(/(\d+)-(\d+)[°\s]/);
      const singleMatch = question.match(/(\d+)[°\s]/);
      const aboveMatch = question.match(/(\d+)\+|[>](\d+)/);

      if (rangeMatch) {
        type = 'range';
        threshold = `${rangeMatch[1]}-${rangeMatch[2]}`;
      } else if (aboveMatch) {
        type = question.includes('°f') ? 'above_f' : 'above';
        threshold = parseInt(aboveMatch[1] || aboveMatch[2], 10);
      } else if (singleMatch) {
        threshold = parseInt(singleMatch[1], 10);
      }
    }

    allMarkets.push({
      id: market.id,
      city,
      question: market.question,
      threshold,
      type,
      date: marketDate,
      endDate: market.endDate,
      volume: Number(market.volume || 0),
      liquidity: Number(market.liquidityNum || market.liquidity || 0),
      slug: market.slug
    });
  }

  if (debug && allMarkets.length === 0 && debugCandidates.length) {
    console.log('🔎 Debug weather candidates (top 10):');
    debugCandidates.slice(0, 10).forEach((c, i) => {
      console.log(`${i + 1}. ${c.question}`);
      console.log(`   hasTemp=${c.hasTemp} isHighMax=${c.isHighMax} hasNumber=${c.hasNumber} hasFocusCity=${c.hasFocusCity} hours=${c.hoursToEnd}`);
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
        slug: m.slug || ''
      }));

    if (fallback.length > 0) {
      if (debug) console.log(`📋 Using ${fallback.length} fallback temperature markets`);
      return fallback.sort((a, b) => new Date(a.endDate) - new Date(b.endDate));
    }
  }

  LAST_DISCOVERY_STATS = { ...stats };
  return allMarkets.sort((a, b) => new Date(a.endDate) - new Date(b.endDate));
}

async function fetchWeatherBroadStats({ minHoursToResolution = 12, now = new Date() } = {}) {
  const rawMarkets = [];
  const pageSize = 500;
  const maxPages = 2;

  for (let page = 0; page < maxPages; page++) {
    const offset = page * pageSize;
    try {
      const response = await axios.get('https://gamma-api.polymarket.com/markets', {
        params: { active: true, closed: false, limit: pageSize, offset, order: 'volume', ascending: false },
        timeout: 20000
      });
      const chunk = Array.isArray(response.data) ? response.data : [];
      rawMarkets.push(...chunk);
      if (chunk.length < pageSize) break;
    } catch {
      break;
    }
  }

  let weatherBroad = 0;
  let precip = 0;
  let precipGt12 = 0;

  for (const m of rawMarkets) {
    const q = String(m.question || '').toLowerCase();
    const isWeather = /\bweather\b|\bprecipitation\b|\brain\b|\bsnow\b|inches\s+of|\btemperature\b|\btemp\b|°c|°f|\bcelsius\b|\bfahrenheit\b/.test(q);
    if (!isWeather) continue;
    weatherBroad++;

    const isPrecip = /\bprecipitation\b|\brain\b|\bsnow\b|inches\s+of/.test(q);
    if (!isPrecip) continue;
    precip++;

    if (m.endDate) {
      const h = getHoursToResolution(m.endDate, now);
      if (h > minHoursToResolution) precipGt12++;
    }
  }

  return { weatherBroad, precip, precipGt12 };
}

async function fetchMarketsFromWeatherSeries(now = new Date(), minHoursToResolution = 12, debug = false) {
  const fromSeries = [];
  try {
    const listResp = await axios.get('https://gamma-api.polymarket.com/series', {
      params: { limit: 400, offset: 0 },
      timeout: 20000
    });
    const seriesList = Array.isArray(listResp.data) ? listResp.data : [];

    const weatherSeries = seriesList.filter(s => {
      const t = String(s?.title || s?.slug || '').toLowerCase();
      if (/ukraine|train/.test(t)) return false;
      return /daily weather|precipitation|weather|temperature/.test(t);
    });

    if (debug) console.log(`🧩 Weather series candidates: ${weatherSeries.length}`);

    for (const item of weatherSeries.slice(0, 40)) {
      try {
        const detail = await axios.get(`https://gamma-api.polymarket.com/series/${item.id}`, { timeout: 20000 });
        const events = Array.isArray(detail.data?.events) ? detail.data.events : [];
        for (const ev of events) {
          const markets = Array.isArray(ev?.markets) ? ev.markets : [];
          for (const m of markets) {
            if (!m || !m.active || m.closed) continue;
            if (!m.endDate) continue;
            const h = getHoursToResolution(m.endDate, now);
            if (h <= minHoursToResolution) continue;
            fromSeries.push({
              id: m.id,
              question: m.question,
              endDate: m.endDate,
              volume: Number(m.volume || m.volumeNum || 0),
              liquidityNum: Number(m.liquidityNum || m.liquidity || 0),
              liquidity: Number(m.liquidityNum || m.liquidity || 0),
              slug: m.slug
            });
          }
        }
      } catch (e) {
        if (debug) console.log(`⚠️ series ${item.id} fetch failed: ${e.message}`);
      }
    }
  } catch (e) {
    if (debug) console.log(`⚠️ weather series list fetch failed: ${e.message}`);
  }

  const byId = new Map();
  for (const m of fromSeries) byId.set(String(m.id), m);
  return Array.from(byId.values());
}


// ============ ENSEMBLE FORECAST FUNCTIONS ============

function isUSCity(city) {
  const coords = CITY_COORDS[city.toLowerCase()];
  return coords && coords[2] === 'US';
}

async function fetchOpenMeteo(lat, lon, date) {
  try {
    const res = await axios.get('https://api.open-meteo.com/v1/forecast', {
      params: {
        latitude: lat,
        longitude: lon,
        daily: 'temperature_2m_max,temperature_2m_min',
        forecast_days: 3,
        timezone: 'auto'
      },
      timeout: 10000
    });
    
    const dateIndex = res.data.daily.time.findIndex(t => t === date);
    if (dateIndex === -1) return null;
    
    const maxC = res.data.daily.temperature_2m_max[dateIndex];
    const minC = res.data.daily.temperature_2m_min[dateIndex];
    
    return {
      avgTemp: (maxC + minC) / 2,
      minTemp: minC,
      maxTemp: maxC,
      source: 'Open-Meteo',
      confidence: 0.75
    };
  } catch (e) {
    return null;
  }
}

async function fetchWttrIn(city) {
  try {
    const res = await axios.get(`https://wttr.in/${encodeURIComponent(city)}?format=j1`, {
      timeout: 10000,
      headers: { 'User-Agent': 'WeatherClaw/1.0' }
    });
    
    const forecast = res.data.weather?.[0];
    if (!forecast) return null;
    
    const maxC = parseInt(forecast.maxtempC);
    const minC = parseInt(forecast.mintempC);
    
    return {
      avgTemp: (maxC + minC) / 2,
      minTemp: minC,
      maxTemp: maxC,
      source: 'wttr.in',
      confidence: 0.65
    };
  } catch (e) {
    return null;
  }
}

function fToC(f) {
  return (Number(f) - 32) * 5 / 9;
}

async function fetchNOAA(city, date) {
  if (!isUSCity(city)) return null;

  const coords = CITY_COORDS[city.toLowerCase()];
  const lat = coords[0];
  const lon = coords[1];

  // Preferred: direct NWS API (free, no key; requires User-Agent)
  try {
    const ua = process.env.NOAA_USER_AGENT || 'WeatherClaw/1.0 (michaelperry1121@gmail.com)';
    const points = await axios.get(`https://api.weather.gov/points/${lat.toFixed(4)},${lon.toFixed(4)}`, {
      timeout: 10000,
      headers: {
        'User-Agent': ua,
        'Accept': 'application/geo+json'
      }
    });

    const forecastUrl = points?.data?.properties?.forecast;
    if (forecastUrl) {
      const fc = await axios.get(forecastUrl, {
        timeout: 10000,
        headers: {
          'User-Agent': ua,
          'Accept': 'application/geo+json'
        }
      });

      const periods = fc?.data?.properties?.periods || [];
      const dayPeriods = periods.filter(p => {
        const d = String(p?.startTime || '').slice(0, 10);
        return d === date;
      });

      if (dayPeriods.length) {
        const tempsC = dayPeriods
          .map(p => {
            const t = Number(p?.temperature);
            const unit = String(p?.temperatureUnit || 'F').toUpperCase();
            if (!Number.isFinite(t)) return null;
            return unit === 'C' ? t : fToC(t);
          })
          .filter(v => Number.isFinite(v));

        if (tempsC.length) {
          const maxC = Math.max(...tempsC);
          const minC = Math.min(...tempsC);
          return {
            avgTemp: (maxC + minC) / 2,
            minTemp: minC,
            maxTemp: maxC,
            source: 'NOAA NWS',
            confidence: 0.88
          };
        }
      }
    }
  } catch (e) {
    // fallback below
  }

  // Fallback: Open-Meteo GFS proxy for NOAA-like signal
  try {
    const res = await axios.get('https://api.open-meteo.com/v1/forecast', {
      params: {
        latitude: lat,
        longitude: lon,
        daily: 'temperature_2m_max,temperature_2m_min',
        forecast_days: 3,
        models: 'gfs_seamless',
        timezone: 'auto'
      },
      timeout: 10000
    });

    const dateIndex = res.data.daily.time.findIndex(t => t === date);
    if (dateIndex === -1) return null;

    const maxC = res.data.daily.temperature_2m_max[dateIndex];
    const minC = res.data.daily.temperature_2m_min[dateIndex];
    if (maxC == null || minC == null) return null;

    return {
      avgTemp: (maxC + minC) / 2,
      minTemp: minC,
      maxTemp: maxC,
      source: 'NOAA (GFS)',
      confidence: 0.82
    };
  } catch (e) {
    return null;
  }
}

async function fetchXweather(city, date, lat, lon) {
  const clientId = process.env.XWEATHER_CLIENT_ID || '';
  const clientSecret = process.env.XWEATHER_CLIENT_SECRET || '';
  if (!clientId || !clientSecret) return null;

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
    if (!period) return null;

    const maxC = Number(period.maxTempC);
    const minC = Number(period.minTempC);
    if (!Number.isFinite(maxC) || !Number.isFinite(minC)) return null;

    return {
      avgTemp: (maxC + minC) / 2,
      minTemp: minC,
      maxTemp: maxC,
      source: 'Xweather',
      confidence: 0.83
    };
  } catch (e) {
    return null;
  }
}

// Precipitation forecast functions
async function fetchOpenMeteoPrecipitation(lat, lon, date) {
  try {
    const res = await axios.get('https://api.open-meteo.com/v1/forecast', {
      params: {
        latitude: lat,
        longitude: lon,
        daily: 'precipitation_sum',
        forecast_days: 7,
        timezone: 'auto'
      },
      timeout: 10000
    });

    const dateIndex = res.data.daily.time.findIndex(t => t === date);
    if (dateIndex === -1) return null;

    const precipMm = res.data.daily.precipitation_sum[dateIndex];
    if (precipMm === null || precipMm === undefined) return null;

    const precipIn = precipMm / 25.4;

    return {
      precipitationIn: precipIn,
      precipitationMm: precipMm,
      source: 'Open-Meteo',
      confidence: 0.75
    };
  } catch (e) {
    return null;
  }
}

async function fetchXweatherPrecipitation(city, date, lat, lon) {
  const clientId = process.env.XWEATHER_CLIENT_ID || '';
  const clientSecret = process.env.XWEATHER_CLIENT_SECRET || '';
  if (!clientId || !clientSecret) return null;

  try {
    const res = await axios.get(`https://data.api.xweather.com/forecasts/${lat},${lon}`, {
      params: { client_id: clientId, client_secret: clientSecret, filter: 'day', limit: 7 },
      timeout: 12000
    });

    const periods = res?.data?.response?.[0]?.periods || [];
    const period = periods.find(p => String(p?.dateTimeISO || '').slice(0, 10) === date);
    if (!period) return null;

    const precipIn = Number(period.precipIN);
    const precipMm = Number(period.precipMM);

    if (!Number.isFinite(precipIn) && !Number.isFinite(precipMm)) return null;

    return {
      precipitationIn: Number.isFinite(precipIn) ? precipIn : precipMm / 25.4,
      precipitationMm: Number.isFinite(precipMm) ? precipMm : precipIn * 25.4,
      source: 'Xweather',
      confidence: 0.80
    };
  } catch (e) {
    return null;
  }
}

async function fetchEnsemblePrecipitation(city, date) {
  const coords = CITY_COORDS[city.toLowerCase()];
  if (!coords) return null;

  const [lat, lon] = coords;
  const sources = [];

  const [openMeteo, xweather] = await Promise.all([
    fetchOpenMeteoPrecipitation(lat, lon, date),
    fetchXweatherPrecipitation(city, date, lat, lon)
  ]);

  if (openMeteo) sources.push({ name: 'Open-Meteo', weight: 0.60, forecast: openMeteo, confidence: 0.75 });
  if (xweather) sources.push({ name: 'Xweather', weight: 0.40, forecast: xweather, confidence: 0.80 });

  if (sources.length === 0) return null;

  const totalWeight = sources.reduce((sum, s) => sum + s.weight, 0);
  const avgPrecipIn = sources.reduce((sum, s) => sum + s.forecast.precipitationIn * s.weight, 0) / totalWeight;
  const confidence = sources.reduce((sum, s) => sum + s.confidence * s.weight, 0) / totalWeight;

  const vals = sources.map(s => s.forecast.precipitationIn).filter(v => Number.isFinite(v));
  const spread = vals.length > 1 ? (Math.max(...vals) - Math.min(...vals)) : 0;
  return {
    avgPrecipIn,
    precipitationIn: avgPrecipIn,
    precipitationMm: avgPrecipIn * 25.4,
    confidence,
    sources: sources.map(s => ({ name: s.name, precipIn: Number(s.forecast.precipitationIn).toFixed(2) })),
    rawSources: sources,
    modelSpread: spread.toFixed(2)
  };
}

async function fetchECMWF(lat, lon, city, date) {
  try {
    // Try Open-Meteo with ECMWF model
    const res = await axios.get('https://api.open-meteo.com/v1/forecast', {
      params: {
        latitude: lat,
        longitude: lon,
        daily: 'temperature_2m_max,temperature_2m_min',
        forecast_days: 3,
        models: 'ecmwf_ifs04',
        timezone: 'auto'
      },
      timeout: 10000
    });
    
    const dateIndex = res.data.daily.time.findIndex(t => t === date);
    if (dateIndex === -1) return null;
    
    const maxC = res.data.daily.temperature_2m_max[dateIndex];
    const minC = res.data.daily.temperature_2m_min[dateIndex];
    
    // Check for null values
    if (maxC === null || minC === null || isNaN(maxC) || isNaN(minC)) {
      return null;
    }
    
    return {
      avgTemp: (maxC + minC) / 2,
      minTemp: minC,
      maxTemp: maxC,
      source: 'ECMWF',
      confidence: 0.90
    };
  } catch (e) {
    return null;
  }
}

async function fetchEnsembleForecast(city, date) {
  const coords = CITY_COORDS[city.toLowerCase()];
  if (!coords) return null;
  
  const [lat, lon] = coords;
  const sources = [];
  
  // Fetch all sources in parallel
  const [ecmwf, openMeteo, noaa, xweather, wttr] = await Promise.all([
    fetchECMWF(lat, lon, city, date),
    fetchOpenMeteo(lat, lon, date),
    fetchNOAA(city, date),
    fetchXweather(city, date, lat, lon),
    fetchWttrIn(city)
  ]);

  if (ecmwf) {
    sources.push({ name: 'ECMWF', weight: 0.30, forecast: ecmwf, confidence: 0.90 });
  }

  if (openMeteo) {
    sources.push({
      name: 'Open-Meteo',
      weight: 0.40,
      forecast: openMeteo,
      confidence: 0.75
    });
  }

  if (noaa) {
    sources.push({
      name: 'NOAA',
      weight: 0.20,
      forecast: noaa,
      confidence: 0.86
    });
  }

  if (xweather) {
    sources.push({
      name: 'Xweather',
      weight: 0.05,
      forecast: xweather,
      confidence: 0.83
    });
  }

  if (wttr) {
    sources.push({
      name: 'wttr.in',
      weight: 0.05,
      forecast: wttr,
      confidence: 0.65
    });
  }
  
  if (sources.length === 0) {
    return null;
  }
  
  // Calculate weighted ensemble
  const totalWeight = sources.reduce((sum, s) => sum + s.weight, 0);
  let weightedTemp = 0;
  let weightedMin = 0;
  let weightedMax = 0;
  let weightedConfidence = 0;
  const temps = [];
  
  for (const source of sources) {
    const weight = source.weight / totalWeight;
    weightedTemp += source.forecast.avgTemp * weight;
    weightedMin += source.forecast.minTemp * weight;
    weightedMax += source.forecast.maxTemp * weight;
    weightedConfidence += source.confidence * weight;
    temps.push(source.forecast.avgTemp);
  }
  
  // Adjust confidence based on model agreement
  const tempRange = Math.max(...temps) - Math.min(...temps);
  const agreementFactor = Math.max(0.5, 1 - (tempRange / 10));
  const finalConfidence = weightedConfidence * agreementFactor;
  
  return {
    city,
    date,
    avgTemp: weightedTemp,
    minTemp: weightedMin,
    maxTemp: weightedMax,
    confidence: finalConfidence,
    sources: sources.map(s => ({ name: s.name, temp: s.forecast.avgTemp.toFixed(1) })),
    rawSources: sources,
    modelSpread: tempRange.toFixed(1) // How much models disagree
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

function calcEdge(forecast, market, midPrice, sigmaC = 2.0) {
  let forecastProb = 0.5;

  if (market.type === 'range') {
    const [min, max] = String(market.threshold).split('-').map(x => parseInt(x, 10));
    const minC = (min - 32) * 5 / 9;
    const maxC = (max - 32) * 5 / 9;
    forecastProb = Math.max(0, Math.min(1, normalCdf(maxC, forecast, sigmaC) - normalCdf(minC, forecast, sigmaC)));
  } else if (market.type === 'above_f') {
    const targetC = (market.threshold - 32) * 5 / 9;
    forecastProb = 1 - normalCdf(targetC, forecast, sigmaC);
  } else if (market.type === 'above') {
    forecastProb = 1 - normalCdf(market.threshold, forecast, sigmaC);
  } else if (market.type === 'precip_range') {
    const [min, max] = String(market.threshold).split('-').map(x => parseFloat(x));
    const sigmaIn = Math.max(0.15, sigmaC * 0.25);
    forecastProb = Math.max(0, Math.min(1, normalCdf(max, forecast, sigmaIn) - normalCdf(min, forecast, sigmaIn)));
  } else if (market.type === 'precip_above') {
    const sigmaIn = Math.max(0.15, sigmaC * 0.25);
    forecastProb = 1 - normalCdf(Number(market.threshold), forecast, sigmaIn);
  } else if (market.type === 'precip_below') {
    const sigmaIn = Math.max(0.15, sigmaC * 0.25);
    forecastProb = normalCdf(Number(market.threshold), forecast, sigmaIn);
  } else if (market.type === 'precip_single') {
    const sigmaIn = Math.max(0.15, sigmaC * 0.25);
    const target = Number(market.threshold || 0);
    forecastProb = Math.max(0, Math.min(1, normalCdf(target + 0.15, forecast, sigmaIn) - normalCdf(target - 0.15, forecast, sigmaIn)));
  } else {
    const low = market.threshold - 0.75;
    const high = market.threshold + 0.75;
    forecastProb = Math.max(0, Math.min(1, normalCdf(high, forecast, sigmaC) - normalCdf(low, forecast, sigmaC)));
  }

  const edge = Math.abs(forecastProb - midPrice);
  return {
    edge,
    forecastProb,
    direction: forecastProb > midPrice ? 'BUY YES' : 'BUY NO'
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
    console.log(`⏱️  Filter: weather markets resolving in >${MIN_HOURS}h`);
    console.log('⏳ Fetching multi-source ensemble forecasts...\n');
  }
  
  // Fetch real markets from Polymarket
  let markets = await fetchRealMarkets({ minHoursToResolution: MIN_HOURS, now: scanStart, debug: debugMarkets && !isJson });
  const diagnostics = {
    mode,
    minHoursToResolution: MIN_HOURS,
    candidatesAfterTimeFilter: markets.length,
    totalFetched: LAST_DISCOVERY_STATS?.totalFetched || 0,
    weatherFilterPassed: LAST_DISCOVERY_STATS?.weatherFilterPassed || 0,
    temperatureFilterPassed: LAST_DISCOVERY_STATS?.temperatureFilterPassed || 0,
    precipFilterPassed: LAST_DISCOVERY_STATS?.precipFilterPassed || 0,
    firstTemperatureMarkets: LAST_DISCOVERY_STATS?.firstTemperatureMarkets || []
  };
  
  // Limit markets for faster testing
  if (markets.length > maxMarkets) {
    markets = markets.slice(0, maxMarkets);
  }
  
  if (markets.length === 0) {
    const broad = await fetchWeatherBroadStats({ minHoursToResolution: MIN_HOURS, now: scanStart });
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
        diagnostics: {
          ...diagnostics,
          weatherBroadMarkets: broad.weatherBroad,
          precipMarkets: broad.precip,
          precipMarketsGt12h: broad.precipGt12
        },
        message: `No weather markets resolving in >12h found right now (weather broad=${broad.weatherBroad}, precip>${MIN_HOURS}h=${broad.precipGt12})`
      }, null, 2));
    } else {
      console.log(`❌ No weather markets resolving in >12h found right now (weather broad=${broad.weatherBroad}, precip>${MIN_HOURS}h=${broad.precipGt12})`);
    }
    return [];
  }
  
  if (!isJson) console.log(`📊 Found ${markets.length} weather markets\n`);
  
  const edges = [];
  const skipped = [];
  const calibration = loadCalibration();
  const scanDeadline = Date.now() + 240000; // stop processing 60s before 300s SIGKILL
  
  for (const market of markets) {
    if (Date.now() > scanDeadline) {
      if (!isJson) console.log('⏰ Approaching scan timeout, stopping market processing.');
      skipped.push({ market: '(remaining markets)', reason: 'Scan timeout approaching' });
      break;
    }
    const hoursToEnd = getHoursToResolution(market.endDate, scanStart);
    
    const [ensemble, marketData] = await Promise.all([
      market.type && String(market.type).startsWith('precip')
        ? fetchEnsemblePrecipitation(market.city, market.date)
        : fetchEnsembleForecast(market.city, market.date),
      getMarketData(market.id)
    ]);
    
    if (!ensemble) {
      skipped.push({ market: market.question, reason: 'No forecast available' });
      continue;
    }
    
    if (!marketData) {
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

    const sourceMae = { ECMWF: 1.4, NOAA: 1.8, 'Open-Meteo': 2.0, 'wttr.in': 2.6 };
    const sourceNames = (forecast.sources || []).map(s => s.name || s);
    const avgMae = sourceNames.length
      ? sourceNames.reduce((acc, s) => acc + (sourceMae[s] || 2.4), 0) / sourceNames.length
      : 2.4;
    const sigmaC = Math.max(1.1, Math.min(3.5, avgMae + (parseFloat(forecast.modelSpread || '0') * 0.2)));

    const forecastValue = market.type && String(market.type).startsWith('precip')
      ? Number(forecast.avgPrecipIn ?? forecast.precipitationIn)
      : Number(forecast.avgTemp);

    if (!Number.isFinite(forecastValue)) {
      skipped.push({ market: market.question, reason: 'Forecast value unavailable' });
      continue;
    }

    const { edge, forecastProb, direction } = calcEdge(forecastValue, market, midPrice, sigmaC);
    
    const edgePercent = Math.round(edge * 100);
    const marketProbPercent = Math.round(midPrice * 100);
    const forecastProbPercent = Math.round(forecastProb * 100);
    const baseConfidence = Math.round(forecast.confidence * 100);
    const spreadPenalty = Math.min(15, Math.round(parseFloat(forecast.modelSpread || 0) * 2));
    const sourceBonus = Math.min(10, (forecast.sources?.length || 1) * 2);
    const preCalConfidence = baseConfidence - spreadPenalty + sourceBonus;
    const cal = getCalibrationAdjustment(calibration, market.city, direction);
    const overallConfidence = Math.max(1, Math.min(99, preCalConfidence + cal.delta));
    const recommendedSize = edgePercent >= 30 ? 10 : edgePercent >= 25 ? 7 : edgePercent >= 20 ? 5 : 3;
    
    const goodPrice = spread <= 0.20 && slippageEstimatePercent <= 5 && Math.max(volumeUsd, liquidityUsd) >= 500;
    const liquidityPenalty = Math.max(0, (500 - Math.max(volumeUsd, liquidityUsd)) / 500) * 10;
    const evScore = Math.round((edgePercent - (slippageEstimatePercent * 0.6) - liquidityPenalty) * 100) / 100;

    // Confidence rating
    let confidenceRating = 'LOW';
    if (overallConfidence >= 80) confidenceRating = 'HIGH';
    else if (overallConfidence >= 65) confidenceRating = 'MEDIUM';
    
    edges.push({
      market: market.question,
      id: market.id,
      edge: edgePercent,
      forecast: (market.type && String(market.type).startsWith('precip')) ? forecastValue.toFixed(2) : forecastValue.toFixed(1),
      forecastProb: forecastProbPercent,
      marketProb: marketProbPercent,
      direction,
      slug: marketData.slug,
      confidence: overallConfidence,
      baseConfidence,
      preCalibrationConfidence: Math.max(1, Math.min(99, preCalConfidence)),
      calibrationDelta: cal.delta,
      calibrationSamplesCity: cal.citySamples,
      calibrationSamplesBucket: cal.bucketSamples,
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
      mlCalibrated: forecast.mlCalibrated || false,
      modelSpread: forecast.modelSpread || '0.0',
      spreadPercent: Math.round(spread * 10000) / 100,
      slippageEstimatePercent,
      volume: volumeUsd.toFixed(0),
      liquidity: liquidityUsd.toFixed(0),
      goodPrice,
      evScore,
      sigmaC: Math.round(sigmaC * 100) / 100,
      tier: 'TIER_C',
      qualifies12h: hoursToEnd > MIN_HOURS
    });
  }
  
  // Sort by expected value, then edge
  edges.sort((a, b) => (b.evScore - a.evScore) || (b.edge - a.edge));

  const tierA = edges.filter(e => e.edge >= AUTO_EDGE && e.overallConfidence >= AUTO_CONF && e.goodPrice).map(e => ({ ...e, tier: 'TIER_A' }));
  const tierB = edges.filter(e => e.edge >= LEAD_EDGE && e.overallConfidence >= LEAD_CONF && !tierA.find(a => a.id === e.id)).map(e => ({ ...e, tier: 'TIER_B' }));
  const tierC = edges.filter(e => !tierA.find(a => a.id === e.id) && !tierB.find(b => b.id === e.id)).map(e => ({ ...e, tier: 'TIER_C' }));

  const primaryEdges = mode === 'research' ? [...tierA, ...tierB] : tierA;
  
  if (isJson) {
    const dateBuckets = edges.reduce((acc, e) => {
      acc[e.dateBucket] = (acc[e.dateBucket] || 0) + 1;
      return acc;
    }, {});

    console.log(JSON.stringify({
      timestamp: new Date().toISOString(),
      scanStartedAt: scanStart.toISOString(),
      minHoursToResolution: MIN_HOURS,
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
      dateBuckets,
      edges: primaryEdges,
      tierA,
      tierB,
      tierC: tierC.slice(0, 25),
      highConfidenceSet: tierB,
      allEdges: showAll ? edges : undefined,
      skippedDetails: showAll ? skipped : undefined,
      ensemble: true,
      mlEnabled: useML,
      calibrationEnabled: true,
      calibrationSamples: Number(calibration.totalClosed || 0)
    }, null, 2));
  } else {
    // Console output with confidence display
    const buckets = edges.reduce((acc, e) => {
      acc[e.dateBucket] = (acc[e.dateBucket] || 0) + 1;
      return acc;
    }, {});

    console.log(`📊 RESULTS SUMMARY:`);
    console.log(`   Markets scanned: ${markets.length}`);
    console.log(`   Scored: ${edges.length}`);
    console.log(`   Tier A (AUTO 25/80+price): ${tierA.length}`);
    console.log(`   Tier B (LEADS 15/70): ${tierB.length}`);
    console.log(`   Tier C (watchlist): ${tierC.length}`);
    console.log(`   Skipped: ${skipped.length}`);
    console.log(`   Date buckets: ${Object.entries(buckets).map(([d, c]) => `${d} (${c})`).join(', ') || 'none'}\n`);
    
    if (tierA.length === 0 && tierB.length === 0) {
      console.log('❌ No Tier A/B opportunities this scan\n');
      
      if (showAll) {
        console.log('📊 All markets scanned:');
        edges.forEach(e => {
          const confEmoji = e.confidence >= 80 ? '✅' : e.confidence >= 65 ? '⚠️' : '❌';
          console.log(`   ${e.edge}% edge | ${confEmoji} ${e.confidence}% conf | ${e.market} (${e.sources})`);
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
        console.log(`   📊 Confidence: ${confEmoji} ${e.confidence}% (${e.confidenceRating})`);
        console.log(`   📈 Model Spread: ±${e.modelSpread}°C`);
        console.log(`   🎯 Market: ${e.market}`);
        console.log(`   📡 Sources: ${e.sources}`);
        console.log(`   🌡️  Forecast: ${e.forecast}°C (${(e.forecast * 9/5 + 32).toFixed(1)}°F)`);
        console.log(`   💰 Market Odds: ${e.marketProb}%`);
        console.log(`   📍 Action: ${e.direction}`);
        console.log(`   💵 Volume: $${e.volume}`);
        console.log(`   📐 Size: $${e.recommendedSize}`);
        console.log(`   ⏰ Hours to end: ${e.hoursToEnd}h`);
        console.log(`   🔗 https://polymarket.com/market/${e.slug}`);
        console.log(`   🆔 ${e.id}\n`);
      });
    }
    
    // Display Tier B leads
    if (tierB.length > 0) {
      console.log(`⚠️  TIER B LEADS (≥15% edge, ≥70% confidence):\n`);
      
      tierB.slice(0, 8).forEach((e) => {
        console.log(`   ${e.edge}% | ${e.confidence}% | EV ${e.evScore} | ${e.market}`);
      });
      console.log('');
    }

    if (tierC.length > 0) {
      console.log(`🧭 TIER C WATCHLIST (top 5 by EV):`);
      tierC.slice(0, 5).forEach((e) => {
        console.log(`   EV ${e.evScore} | ${e.edge}% | ${e.confidence}% | ${e.market}`);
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

scan().then(() => process.exit(0)).catch(err => { console.error(err); process.exit(1); });
