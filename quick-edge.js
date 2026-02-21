#!/usr/bin/env node
/**
 * Quick Edge Scanner - ENSEMBLE + ML VERSION
 * 
 * Uses multi-source ensemble forecasting:
 * - ECMWF (35%) - Premium accuracy
 * - Open-Meteo (30%) - Primary backup
 * - NOAA (20%) - US cities only
 * - wttr.in (15%) - Simple HTTP backup
 * 
 * Plus ML calibration for bias correction and confidence adjustment
 * 
 * Usage: node quick-edge.js [--json] [--ml] [--tomorrow] [--focus-dates]
 */

try {
  require('dotenv').config({ quiet: true });
} catch {
  // dotenv optional in hosted runtime
}
const axios = require('axios');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname);
const CALIBRATION_FILE = path.join(ROOT, 'state', 'confidence-calibration.json');

// Load ML forecaster if available
let mlForecaster = null;
try {
  mlForecaster = require('./src/ml-forecaster');
} catch (e) {
  // ML module not available, will use raw ensemble
}

const CITY_COORDS = {
  // Station-first coordinates for resolution alignment
  'atlanta': [33.6407, -84.4277, 'US'],      // KATL
  'london': [51.4700, -0.4543, 'UK'],        // London airport reference
  'buenos aires': [-34.8222, -58.5358, 'AR'],// SAEZ (Ezeiza)
  'dallas': [32.7767, -96.7970, 'US'],
  'seattle': [47.4489, -122.3094, 'US'],
  'wellington': [-41.3276, 174.8052, 'NZ'],
  'miami': [25.7933, -80.2906, 'US'],        // KMIA
  'seoul': [37.4691, 126.4505, 'KR'],
  'new york city': [40.7939, -73.8722, 'US'], // KLGA
  'nyc': [40.7939, -73.8722, 'US'],
  'ankara': [40.1229, 32.9911, 'TR'],
  'chicago': [41.9786, -87.9048, 'US'],      // KORD
  'toronto': [43.6532, -79.3832, 'CA'],
  'paris': [48.8566, 2.3522, 'FR'],
  'tokyo': [35.6762, 139.6503, 'JP'],
  'sydney': [-33.8688, 151.2093, 'AU'],
  'auckland': [-36.8485, 174.7633, 'NZ']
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

  // Primary source: weather-tagged events (captures grouped daily temperature ladders reliably)
  // Secondary source: broad active markets sweep (fallback for edge cases)
  const rawMarkets = [];
  const seenIds = new Set();

  const eventPageSize = 200;
  const eventTags = ['temperature', 'weather'];
  for (const tag of eventTags) {
    for (let page = 0; page < 10; page++) {
      const offset = page * eventPageSize;
      const response = await axios.get('https://gamma-api.polymarket.com/events', {
        params: {
          active: true,
          closed: false,
          archived: false,
          tag_slug: tag,
          limit: eventPageSize,
          offset
        },
        timeout: 20000
      });

      const events = Array.isArray(response.data) ? response.data : [];
      for (const ev of events) {
        const evTitle = ev.title || '';
        let evMarkets = Array.isArray(ev.markets) ? ev.markets : [];

        // Gamma events API may omit nested markets; fetch by event_id when needed.
        if (!evMarkets.length && ev.id) {
          try {
            const mRes = await axios.get('https://gamma-api.polymarket.com/markets', {
              params: { active: true, closed: false, event_id: ev.id, limit: 500 },
              timeout: 15000
            });
            evMarkets = Array.isArray(mRes.data) ? mRes.data : [];
          } catch {}
        }

        for (const m of evMarkets) {
          if (!m?.id || seenIds.has(String(m.id))) continue;
          seenIds.add(String(m.id));
          rawMarkets.push({ ...m, __eventTitle: evTitle, __eventSlug: ev.slug || '' });
        }
      }
      if (events.length < eventPageSize) break;
    }
  }

  // Broad sweep fallback only when event ingestion returns thin coverage.
  // This avoids long scans/timeouts when weather events already provide the needed markets.
  if (rawMarkets.length < 200) {
    const pageSize = 500;
    const maxPages = 8; // up to 4,000 fallback markets
    for (let page = 0; page < maxPages; page++) {
      const offset = page * pageSize;
      const response = await axios.get('https://gamma-api.polymarket.com/markets', {
        params: { active: true, closed: false, limit: pageSize, offset },
        timeout: 15000
      });

      const chunk = Array.isArray(response.data) ? response.data : [];
      for (const m of chunk) {
        if (!m?.id || seenIds.has(String(m.id))) continue;
        seenIds.add(String(m.id));
        rawMarkets.push(m);
      }
      if (chunk.length < pageSize) break;
    }
  }

  const debugCandidates = [];

  for (const market of rawMarkets) {
    const question = (market.question || '').toLowerCase();
    const compositeText = `${market.__eventTitle || ''} ${market.groupItemTitle || ''} ${market.question || ''}`.toLowerCase();

    const hasTemp = /temperature|°c|°f|celsius|fahrenheit/.test(compositeText);
    const isHighMax = /high|highest|max|maximum|min|minimum/.test(compositeText);
    const hasNumber = /\d+/.test(compositeText);
    const isNoise = /earthquake|volcano|hurricane|tornado|wildfire/.test(compositeText);

    let city = null;
    for (const cityName of Object.keys(CITY_COORDS)) {
      if (compositeText.includes(cityName.toLowerCase())) {
        city = cityName;
        break;
      }
    }
    if (!city) {
      for (const alias of Object.keys(focusCityAliases)) {
        if (compositeText.includes(alias)) {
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

    if (!(hasTemp && isHighMax && hasNumber && hasFocusCity) || isNoise) continue;
    if (!market.endDate) continue;

    const hoursToEnd = getHoursToResolution(market.endDate, now);
    if (hoursToEnd <= minHoursToResolution) continue;

    const marketDate = market.endDate.split('T')[0];

    let type = 'single_c';
    let threshold = 0;

    const rangeMatch = compositeText.match(/(\d+)\s*[-–]\s*(\d+)(?:\s*°?\s*([fc]))?/i);
    const belowMatch = compositeText.match(/(?:below|under|less than)\s*(\d+)(?:\s*°?\s*([fc]))?/i);
    const aboveMatch = compositeText.match(/(?:above|over|or higher|at least)\s*(\d+)(?:\s*°?\s*([fc]))?|(\d+)\+|>(\d+)/i);
    const exactMatch = compositeText.match(/(?:be|hit|reach|of)\s*(\d+)(?:\s*°?\s*([fc]))?/i) || compositeText.match(/(\d+)(?:\s*°?\s*([fc]))/i);

    const cityCountry = CITY_COORDS[city]?.[2] || '';
    const explicitF = /°\s*f|fahrenheit/.test(compositeText);
    const explicitC = /°\s*c|celsius/.test(compositeText);
    const inferredUnit = explicitF ? 'f' : (explicitC ? 'c' : (cityCountry === 'US' ? 'f' : 'c'));

    if (rangeMatch) {
      const u = (rangeMatch[3] || inferredUnit || 'c').toLowerCase();
      type = u === 'f' ? 'range_f' : 'range_c';
      threshold = `${rangeMatch[1]}-${rangeMatch[2]}`;
    } else if (belowMatch) {
      const u = (belowMatch[2] || inferredUnit || 'c').toLowerCase();
      type = u === 'f' ? 'below_f' : 'below_c';
      threshold = parseInt(belowMatch[1], 10);
    } else if (aboveMatch) {
      const val = aboveMatch[1] || aboveMatch[3] || aboveMatch[4];
      const unitHint = aboveMatch[2] || inferredUnit || 'c';
      type = String(unitHint).toLowerCase() === 'f' ? 'above_f' : 'above_c';
      threshold = parseInt(val, 10);
    } else if (exactMatch) {
      const u = (exactMatch[2] || inferredUnit || 'c').toLowerCase();
      type = u === 'f' ? 'single_f' : 'single_c';
      threshold = parseInt(exactMatch[1], 10);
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
      slug: market.slug,
      createdAt: market.createdAt || market.creationDate || null,
      updatedAt: market.updatedAt || null
    });
  }

  if (debug && allMarkets.length === 0 && debugCandidates.length) {
    console.log('🔎 Debug weather candidates (top 10):');
    debugCandidates.slice(0, 10).forEach((c, i) => {
      console.log(`${i + 1}. ${c.question}`);
      console.log(`   hasTemp=${c.hasTemp} isHighMax=${c.isHighMax} hasNumber=${c.hasNumber} hasFocusCity=${c.hasFocusCity} hours=${c.hoursToEnd}`);
    });
  }

  // Fallback to known weather temperature markets if filtering yields nothing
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

  if (allMarkets.length === 0 && rawMarkets.length > 0 && debug) {
    console.log(`⚠️ No matches after filtering from ${rawMarkets.length} active markets; check parser/city filters.`);
  }

  return allMarkets.sort((a, b) => new Date(a.endDate) - new Date(b.endDate));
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

async function fetchNOAA(city, date) {
  if (!isUSCity(city)) return null;
  
  try {
    const coords = CITY_COORDS[city.toLowerCase()];
    const lat = coords[0];
    const lon = coords[1];
    
    // Use Open-Meteo with GFS model (NOAA)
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
    
    return {
      avgTemp: (maxC + minC) / 2,
      minTemp: minC,
      maxTemp: maxC,
      source: 'NOAA',
      confidence: 0.85
    };
  } catch (e) {
    return null;
  }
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
  const [ecmwf, openMeteo, noaa, wttr] = await Promise.all([
    fetchECMWF(lat, lon, city, date),
    fetchOpenMeteo(lat, lon, date),
    fetchNOAA(city, date),
    fetchWttrIn(city)
  ]);
  
  let ecmwfSuccess = false;
  
  if (ecmwf) {
    sources.push({ name: 'ECMWF', weight: 0.35, forecast: ecmwf, confidence: 0.90 });
    ecmwfSuccess = true;
  }
  
  if (openMeteo) {
    sources.push({ 
      name: 'Open-Meteo', 
      weight: ecmwfSuccess ? 0.30 : 0.50, 
      forecast: openMeteo, 
      confidence: 0.75 
    });
  }
  
  if (noaa) {
    sources.push({ 
      name: 'NOAA', 
      weight: ecmwfSuccess ? 0.20 : 0.30, 
      forecast: noaa, 
      confidence: 0.85 
    });
  }
  
  if (wttr) {
    sources.push({ 
      name: 'wttr.in', 
      weight: ecmwfSuccess ? 0.15 : 0.20, 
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

function toCFromF(v) {
  return (Number(v) - 32) * 5 / 9;
}

function getTargetRangeC(market) {
  const t = market.type;
  const thr = market.threshold;

  if (t === 'range_f') {
    const [minF, maxF] = String(thr).split('-').map(x => Number(x));
    return { low: toCFromF(minF), high: toCFromF(maxF) };
  }
  if (t === 'range_c') {
    const [minC, maxC] = String(thr).split('-').map(x => Number(x));
    return { low: minC, high: maxC };
  }
  if (t === 'above_f') return { low: toCFromF(Number(thr)), high: Infinity };
  if (t === 'above_c' || t === 'above') return { low: Number(thr), high: Infinity };
  if (t === 'below_f') return { low: -Infinity, high: toCFromF(Number(thr)) };
  if (t === 'below_c') return { low: -Infinity, high: Number(thr) };
  if (t === 'single_f') {
    const c = toCFromF(Number(thr));
    return { low: c - (0.5 * 5 / 9), high: c + (0.5 * 5 / 9) };
  }

  // default single_c
  const c = Number(thr);
  return { low: c - 0.5, high: c + 0.5 };
}

function calcEdge(ensemble, market, midPrice, sigmaC = 2.0) {
  const range = getTargetRangeC(market);
  const samples = (ensemble?.rawSources || [])
    .map(s => Number(s?.forecast?.maxTemp ?? s?.forecast?.avgTemp))
    .filter(v => Number.isFinite(v));

  const mean = samples.length ? samples.reduce((a, b) => a + b, 0) / samples.length : Number(ensemble?.avgTemp || 0);
  const variance = samples.length > 1
    ? samples.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / samples.length
    : Math.pow(Number(ensemble?.modelSpread || sigmaC || 2) || 2, 2);
  const std = Math.max(1.0, Math.sqrt(Math.max(variance, 0.01)));

  const empirical = samples.length
    ? samples.filter(v => v >= range.low && v < range.high).length / samples.length
    : 0.5;

  const normalProb = Math.max(0, Math.min(1, normalCdf(range.high, mean, std) - normalCdf(range.low, mean, std)));
  // Blend empirical ensemble membership with smoothed normal probability.
  let forecastProb = (0.65 * empirical) + (0.35 * normalProb);
  forecastProb = Math.max(0.01, Math.min(0.99, forecastProb));

  const edge = Math.abs(forecastProb - midPrice);
  return {
    edge,
    forecastProb,
    direction: forecastProb > midPrice ? 'BUY YES' : 'BUY NO',
    modelMean: mean,
    modelStd: std,
    sampleCount: samples.length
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
  // maxMarkets is a global cap to keep scans bounded (after per-date selection)
  const maxMarkets = process.argv.includes('--test') ? 3 : Math.max(60, parseInt(process.env.MAX_SCAN_MARKETS || '240', 10));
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
  const diagnostics = {
    mode,
    minHoursToResolution: MIN_HOURS,
    candidatesAfterTimeFilter: markets.length
  };
  
  // Limit markets while guaranteeing multi-day coverage.
  // We group by date (derived from endDate) and take Top K newest per date bucket so Feb+2 can't be crowded out by Feb+1.
  const K_PER_DATE = Math.max(10, parseInt(process.env.K_PER_DATE || '40', 10));
  const groups = markets.reduce((acc, m) => {
    (acc[m.date] ||= []).push(m);
    return acc;
  }, {});

  const dateKeys = Object.keys(groups).sort();
  let selected = [];
  for (const d of dateKeys) {
    const bucket = groups[d];
    bucket.sort((a, b) => {
      const ta = Date.parse(a.createdAt || a.updatedAt || a.endDate || 0) || 0;
      const tb = Date.parse(b.createdAt || b.updatedAt || b.endDate || 0) || 0;
      return tb - ta; // newest first
    });
    selected = selected.concat(bucket.slice(0, K_PER_DATE));
  }

  // Global safety cap (in case many date buckets are open)
  if (selected.length > maxMarkets) selected = selected.slice(0, maxMarkets);
  markets = selected;
  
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
        message: `No temperature markets resolving in >${MIN_HOURS}h found right now`
      }, null, 2));
    } else {
      console.log(`❌ No temperature markets resolving in >${MIN_HOURS}h found right now`);
    }
    return [];
  }
  
  if (!isJson) console.log(`📊 Found ${markets.length} temperature markets\n`);
  
  const edges = [];
  const skipped = [];
  const calibration = loadCalibration();
  
  for (const market of markets) {
    const hoursToEnd = getHoursToResolution(market.endDate, scanStart);
    
    const [ensemble, marketData] = await Promise.all([
      fetchEnsembleForecast(market.city, market.date),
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

    const { edge, forecastProb, direction, modelMean, modelStd, sampleCount } = calcEdge(forecast, market, midPrice, sigmaC);
    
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
      forecast: forecast.avgTemp.toFixed(1),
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
      modelMean: Math.round(modelMean * 100) / 100,
      modelStd: Math.round(modelStd * 100) / 100,
      modelSamples: sampleCount,
      marketType: market.type,
      threshold: market.threshold,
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
