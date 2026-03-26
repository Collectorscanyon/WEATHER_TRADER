#!/usr/bin/env node
/**
 * Historical Weather Archive
 * 
 * Pulls hourly temps from Open-Meteo archive API (back to 1940).
 * Computes daily max temps (what Polymarket settles on).
 * Caches to disk for backtesting and Brier calibration.
 */

const axios = require('axios');
const fs = require('fs');
const path = require('path');

const STATE_DIR = process.env.WEATHERCLAW_STATE_DIR || path.join(__dirname, '..', 'state');
const CACHE_FILE = path.join(STATE_DIR, 'historical-cache.json');
const HISTORICAL_API = 'https://archive-api.open-meteo.com/v1/archive';

function loadCache() {
  try {
    if (fs.existsSync(CACHE_FILE)) return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
  } catch (e) { /* ignore */ }
  return {};
}

function saveCache(cache) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2));
  } catch (e) {
    console.error('Failed to save historical cache:', e.message);
  }
}

/**
 * Fetch historical daily max temps for a station.
 * 
 * @param {string} key - city/station key (e.g., 'atlanta', 'KATL')
 * @param {number} lat
 * @param {number} lon
 * @param {number} yearsBack - default 10, max 80
 * @returns {object} - { key, dailyMaxC, dates, count }
 */
async function fetchHistoricalForStation(key, lat, lon, yearsBack = 10) {
  const endDate = new Date();
  const startDate = new Date(Date.now() - yearsBack * 365.25 * 86400000);
  
  const startStr = startDate.toISOString().split('T')[0];
  const endStr = endDate.toISOString().split('T')[0];

  try {
    const res = await axios.get(HISTORICAL_API, {
      params: {
        latitude: lat,
        longitude: lon,
        start_date: startStr,
        end_date: endStr,
        hourly: 'temperature_2m',
        timezone: 'auto'
      },
      timeout: 30000
    });

    const hourly = res?.data?.hourly;
    if (!hourly?.time || !hourly?.temperature_2m) {
      return { key, error: 'no_hourly_data', dailyMaxC: [], dates: [] };
    }

    // Group into daily max temps
    const dailyMaxC = [];
    const dates = [];
    for (let i = 0; i < hourly.time.length; i += 24) {
      const dayTemps = hourly.temperature_2m.slice(i, Math.min(i + 24, hourly.time.length));
      const validTemps = dayTemps.filter(Number.isFinite);
      if (validTemps.length === 0) continue;
      dailyMaxC.push(Math.max(...validTemps));
      dates.push(hourly.time[i].split('T')[0]);
    }

    return { key, dailyMaxC, dates, count: dailyMaxC.length, lat, lon, yearsBack };
  } catch (e) {
    return { key, error: e.message, dailyMaxC: [], dates: [] };
  }
}

/**
 * Initialize historical cache for all cities.
 * Call once on startup.
 */
async function initHistoricalCache(cityCoords, yearsBack = 10) {
  const cache = loadCache();
  const toFetch = [];

  for (const [cityKey, coords] of Object.entries(cityCoords)) {
    if (!cache[cityKey] || cache[cityKey].count < 365) {
      toFetch.push({ key: cityKey, lat: coords.lat, lon: coords.lon });
    }
  }

  if (toFetch.length === 0) {
    console.log(`Historical cache: ${Object.keys(cache).length} cities cached`);
    return cache;
  }

  console.log(`Fetching historical data for ${toFetch.length} cities (${yearsBack}y)...`);
  
  // Fetch sequentially to avoid rate limits
  for (const city of toFetch) {
    const result = await fetchHistoricalForStation(city.key, city.lat, city.lon, yearsBack);
    if (result.count > 0) {
      cache[city.key] = result;
      console.log(`  ✓ ${city.key}: ${result.count} days (${result.dates[0]} → ${result.dates[result.dates.length - 1]})`);
    } else {
      console.log(`  ✗ ${city.key}: ${result.error || 'no data'}`);
    }
    // Rate limit: 1 request per second
    await new Promise(r => setTimeout(r, 1000));
  }

  saveCache(cache);
  console.log(`Historical cache saved: ${Object.keys(cache).length} cities`);
  return cache;
}

/**
 * Get historical stats for a city + month (for calibration).
 */
function getHistoricalStats(cache, cityKey, month) {
  const data = cache[cityKey];
  if (!data || !data.dates?.length) return null;

  const monthTemps = [];
  for (let i = 0; i < data.dates.length; i++) {
    const m = parseInt(data.dates[i].split('-')[1], 10);
    if (m === month) monthTemps.push(data.dailyMaxC[i]);
  }

  if (monthTemps.length < 10) return null;

  const mean = monthTemps.reduce((a, b) => a + b, 0) / monthTemps.length;
  const variance = monthTemps.reduce((s, t) => s + (t - mean) ** 2, 0) / monthTemps.length;
  const sorted = [...monthTemps].sort((a, b) => a - b);

  return {
    mean: Math.round(mean * 10) / 10,
    sigma: Math.round(Math.sqrt(variance) * 10) / 10,
    min: sorted[0],
    max: sorted[sorted.length - 1],
    p10: sorted[Math.floor(sorted.length * 0.1)],
    p25: sorted[Math.floor(sorted.length * 0.25)],
    p50: sorted[Math.floor(sorted.length * 0.5)],
    p75: sorted[Math.floor(sorted.length * 0.75)],
    p90: sorted[Math.floor(sorted.length * 0.9)],
    count: monthTemps.length
  };
}

module.exports = {
  fetchHistoricalForStation,
  initHistoricalCache,
  getHistoricalStats,
  loadCache,
  saveCache
};
