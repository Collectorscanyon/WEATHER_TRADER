#!/usr/bin/env node
/**
 * collect-outcome.js - Collect market outcomes and actual weather data
 * 
 * Scans training-data.json for markets that:
 * - Have passed their forecast date
 * - Are not yet marked as resolved
 * - Need actual weather data fetched
 * 
 * Updates records with actual outcomes from Open-Meteo archive API
 */

import fs from 'fs';
import path from 'path';
import axios from 'axios';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ROOT = path.join(__dirname, '..');
const TRAINING_FILE = path.join(ROOT, 'state', 'training-data.json');
const LOG_FILE = path.join(ROOT, 'logs', `outcome-collection-${new Date().toISOString().split('T')[0]}.log`);

// City coordinates for weather API
const CITY_COORDS = {
  'atlanta': [33.7490, -84.3880],
  'london': [51.5074, -0.1278],
  'buenos aires': [-34.6037, -58.3816],
  'dallas': [32.7767, -96.7970],
  'seattle': [47.6062, -122.3321],
  'wellington': [-41.2865, 174.7762],
  'miami': [25.7617, -80.1918],
  'seoul': [37.5665, 126.9780],
  'new york city': [40.7128, -74.0060],
  'new york': [40.7128, -74.0060],
  'nyc': [40.7128, -74.0060],
  'ankara': [39.9334, 32.8597],
  'chicago': [41.8781, -87.6298],
  'toronto': [43.6532, -79.3832],
  'paris': [48.8566, 2.3522],
  'tokyo': [35.6762, 139.6503],
  'sydney': [-33.8688, 151.2093],
  'auckland': [-36.8485, 174.7633]
};

function log(level, message, data) {
  const timestamp = new Date().toISOString();
  const entry = `[${timestamp}] [${level}] ${message}${data ? ' ' + JSON.stringify(data) : ''}`;
  console.log(entry);
  try {
    fs.appendFileSync(LOG_FILE, entry + '\n');
  } catch (e) {}
}

function loadTrainingData() {
  try {
    if (fs.existsSync(TRAINING_FILE)) {
      return JSON.parse(fs.readFileSync(TRAINING_FILE, 'utf8'));
    }
  } catch (e) {
    log('ERROR', 'Failed to load training data', e.message);
  }
  return { records: [], lastUpdated: new Date().toISOString() };
}

function saveTrainingData(data) {
  try {
    data.lastUpdated = new Date().toISOString();
    fs.writeFileSync(TRAINING_FILE, JSON.stringify(data, null, 2));
    return true;
  } catch (e) {
    log('ERROR', 'Failed to save training data', e.message);
    return false;
  }
}

async function fetchHistoricalWeather(city, date) {
  const coords = CITY_COORDS[city.toLowerCase()];
  if (!coords) {
    throw new Error(`No coordinates for city: ${city}`);
  }

  const [lat, lon] = coords;
  const url = `https://archive-api.open-meteo.com/v1/archive`;
  
  const response = await axios.get(url, {
    params: {
      latitude: lat,
      longitude: lon,
      start_date: date,
      end_date: date,
      daily: 'temperature_2m_max,precipitation_sum',
      temperature_unit: 'celsius',
      timezone: 'auto'
    },
    timeout: 10000
  });

  const daily = response.data.daily;
  return {
    maxTemp: daily.temperature_2m_max[0],
    precipitation: daily.precipitation_sum[0],
    source: 'open-meteo-archive'
  };
}

function determineOutcome(record, weather) {
  const threshold = record.trade?.threshold || record.market?.threshold;
  const type = record.market?.type || 'single';
  
  if (!threshold || weather.maxTemp === null) {
    return { winningOutcome: null, confidence: 0 };
  }

  const tempC = weather.maxTemp;
  let winningOutcome = null;

  if (type === 'range') {
    const [min, max] = String(threshold).split('-').map(t => {
      // Convert F to C if needed
      const num = parseFloat(t);
      return t.includes('°F') || (num > 50) ? (num - 32) * 5/9 : num;
    });
    winningOutcome = (tempC >= min && tempC <= max) ? 'Yes' : 'No';
  } else if (type === 'above' || type === 'above_f') {
    const target = parseFloat(threshold);
    const targetC = type === 'above_f' ? (target - 32) * 5/9 : target;
    winningOutcome = tempC >= targetC ? 'Yes' : 'No';
  } else {
    const target = parseFloat(threshold);
    const diff = Math.abs(tempC - target);
    winningOutcome = diff <= 0.5 ? 'Yes' : 'No'; // Within 0.5°C
  }

  return { winningOutcome, actualTemp: tempC };
}

async function processOutcomes() {
  const data = loadTrainingData();
  const now = new Date();
  const results = {
    checked: 0,
    updated: 0,
    errors: 0,
    newOutcomes: [],
    skipped: 0
  };

  log('INFO', 'Starting outcome collection', { records: data.records.length });

  for (const record of data.records) {
    results.checked++;

    // Skip if already has outcome with actual temp
    if (record.outcome?.actualTemp !== null && record.outcome?.actualTemp !== undefined) {
      results.skipped++;
      continue;
    }

    // Skip if forecast date hasn't passed
    const forecastDate = new Date(record.forecastDate);
    if (forecastDate > now) {
      results.skipped++;
      continue;
    }

    // Skip if no city
    if (!record.city) {
      results.skipped++;
      continue;
    }

    try {
      log('INFO', `Fetching weather for ${record.city} on ${record.forecastDate}`);
      
      const weather = await fetchHistoricalWeather(record.city, record.forecastDate);
      const outcome = determineOutcome(record, weather);

      // Update record
      if (!record.outcome) record.outcome = {};
      record.outcome.actualTemp = weather.maxTemp;
      record.outcome.actualTempSource = weather.source;
      record.outcome.actualPrecip = weather.precipitation;
      record.outcome.winningOutcome = outcome.winningOutcome;
      record.outcome.resolvedAt = new Date().toISOString();

      // Determine if our trade won
      if (record.trade?.action) {
        const ourOutcome = record.trade.action.includes('YES') ? 'Yes' : 'No';
        record.result = ourOutcome === outcome.winningOutcome ? 'WIN' : 'LOSS';
      }

      record.marketResolved = true;
      record.updatedAt = new Date().toISOString();
      if (record.error) delete record.error;

      results.updated++;
      results.newOutcomes.push({
        marketId: record.marketId,
        city: record.city,
        actualTemp: weather.maxTemp,
        winningOutcome: outcome.winningOutcome,
        result: record.result
      });

      log('INFO', `Updated ${record.marketId}`, { 
        actualTemp: weather.maxTemp, 
        winningOutcome: outcome.winningOutcome,
        result: record.result 
      });

      // Rate limiting
      await new Promise(r => setTimeout(r, 500));

    } catch (e) {
      results.errors++;
      record.error = e.message;
      log('ERROR', `Failed to process ${record.marketId}`, e.message);
    }
  }

  // Save results
  if (results.updated > 0) {
    saveTrainingData(data);
  }

  log('INFO', 'Outcome collection complete', results);
  return results;
}

// Run if called directly
if (import.meta.url === `file://${process.argv[1]}`) {
  processOutcomes()
    .then(results => {
      console.log('\n=== OUTCOME COLLECTION SUMMARY ===');
      console.log(`Records checked: ${results.checked}`);
      console.log(`New outcomes found: ${results.updated}`);
      console.log(`Errors: ${results.errors}`);
      console.log(`Skipped (future/resolved): ${results.skipped}`);
      if (results.newOutcomes.length > 0) {
        console.log('\nNew outcomes:');
        results.newOutcomes.forEach(o => {
          console.log(`  ${o.marketId}: ${o.result} (actual: ${o.actualTemp?.toFixed(1)}°C)`);
        });
      }
      process.exit(0);
    })
    .catch(e => {
      log('ERROR', 'Fatal error', e.message);
      process.exit(1);
    });
}

export { processOutcomes, fetchHistoricalWeather };
