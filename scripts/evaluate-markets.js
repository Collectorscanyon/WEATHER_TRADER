#!/usr/bin/env node
/**
 * evaluate-markets.js - Evaluate all temperature markets for edge
 * Usage: node scripts/evaluate-markets.js [--live]
 */

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const axios = require('axios');
const path = require('path');

const ROOT = path.join(__dirname, '..');

// City coordinates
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

// Gamma API
const GAMMA_API_BASE = 'https://gamma-api.polymarket.com';

function extractCity(question) {
  const cities = Object.keys(CITY_COORDS);
  const q = question.toLowerCase();
  for (const city of cities) {
    if (q.includes(city)) return city;
  }
  return null;
}

function extractDate(question) {
  if (!question) return null;
  const q = question.toLowerCase();
  
  // Match "on Feb 13" or "on February 13"
  const monthMatch = q.match(/on\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{1,2})/i);
  if (monthMatch) {
    const monthNames = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
    const month = monthNames.findIndex(m => monthMatch[1].toLowerCase().startsWith(m));
    const day = parseInt(monthMatch[2]);
    const year = new Date().getFullYear();
    return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }
  
  // Match YYYY-MM-DD
  const dateMatch = q.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (dateMatch) return `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}`;
  
  return null;
}

function parseTemperatureBucket(outcomeName) {
  const name = outcomeName.toLowerCase();
  
  // Single value: "33°C"
  const singleMatch = name.match(/(\d+)[°\s]*[cf]/i);
  if (singleMatch) {
    const temp = parseInt(singleMatch[1]);
    const unit = name.includes('f') ? 'F' : 'C';
    return { type: 'single', temp, unit };
  }
  
  // Range: "32-34°C"
  const rangeMatch = name.match(/(\d+)\s*[-–]\s*(\d+)[°\s]*[cf]/i);
  if (rangeMatch) {
    const min = parseInt(rangeMatch[1]);
    const max = parseInt(rangeMatch[2]);
    const unit = name.includes('f') ? 'F' : 'C';
    return { type: 'range', min, max, unit };
  }
  
  // "below X°C"
  const belowMatch = name.match(/below\s+(\d+)[°\s]*[cf]/i);
  if (belowMatch) {
    return { type: 'below', temp: parseInt(belowMatch[1]), unit: name.includes('f') ? 'F' : 'C' };
  }
  
  // "above X°C"
  const aboveMatch = name.match(/(above|higher than)\s+(\d+)[°\s]*[cf]/i);
  if (aboveMatch) {
    return { type: 'above', temp: parseInt(aboveMatch[2]), unit: name.includes('f') ? 'F' : 'C' };
  }
  
  return null;
}

async function fetchOpenMeteoForecast(lat, lon, date) {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&daily=temperature_2m_max,temperature_2m_min&forecast_days=7`;
  
  const response = await axios.get(url, { timeout: 10000 });
  const data = response.data;
  
  const dateIndex = data.daily.time.findIndex(t => t === date);
  if (dateIndex === -1) return null;
  
  const maxC = data.daily.temperature_2m_max[dateIndex];
  const minC = data.daily.temperature_2m_min[dateIndex];
  
  if (maxC === null || minC === null) return null;
  
  return {
    avgTemp: (maxC + minC) / 2,
    minTemp: minC,
    maxTemp: maxC,
    variance: 2.0
  };
}

function calculateBucketProbability(forecast, bucket) {
  if (!forecast || !bucket) return 0.5;
  
  const avgTemp = forecast.avgTemp;
  const variance = forecast.variance || 2.0;
  
  if (bucket.type === 'single') {
    let targetTemp = bucket.temp;
    if (bucket.unit === 'F') targetTemp = (bucket.temp - 32) * 5 / 9;
    const diff = targetTemp - avgTemp;
    const prob = Math.exp(-(diff * diff) / (2 * variance * variance));
    return Math.min(0.9, Math.max(0.05, prob));
  }
  
  if (bucket.type === 'range') {
    let min = bucket.min;
    let max = bucket.max;
    if (bucket.unit === 'F') {
      min = (min - 32) * 5 / 9;
      max = (max - 32) * 5 / 9;
    }
    const mid = (min + max) / 2;
    const diff = mid - avgTemp;
    const prob = Math.exp(-(diff * diff) / (2 * variance * variance));
    return Math.min(0.9, Math.max(0.05, prob));
  }
  
  if (bucket.type === 'below') {
    let threshold = bucket.temp;
    if (bucket.unit === 'F') threshold = (threshold - 32) * 5 / 9;
    const z = (threshold - avgTemp) / variance;
    const cdf = 0.5 * (1 + Math.tanh(z / Math.sqrt(2)));
    return 1 - cdf;
  }
  
  if (bucket.type === 'above') {
    let threshold = bucket.temp;
    if (bucket.unit === 'F') threshold = (threshold - 32) * 5 / 9;
    const z = (threshold - avgTemp) / variance;
    const cdf = 0.5 * (1 + Math.tanh(z / Math.sqrt(2)));
    return cdf;
  }
  
  return 0.5;
}

function isTemperatureMarket(market) {
  const question = (market.question || '').toLowerCase();
  
  const CITY_WHITELIST = [
    'nyc', 'new york', 'new york city', 'seattle', 'buenos aires', 'atlanta', 'dallas',
    'toronto', 'chicago', 'miami', 'london', 'wellington', 'auckland', 'sydney',
    'melbourne', 'paris', 'tokyo', 'seoul', 'ankara', 'vancouver', 'los angeles',
    'la', 'denver', 'phoenix', 'boston', 'philadelphia'
  ];
  
  const hasTempKeyword = 
    question.includes('highest temperature') ||
    question.includes('high temperature') ||
    question.includes('max temperature') ||
    question.includes('maximum temperature');
  
  const hasDegrees = 
    question.includes('°c') ||
    question.includes('°f') ||
    question.includes('celsius') ||
    question.includes('fahrenheit');
  const hasNumber = /\d+/.test(question);
  
  const hasCity = CITY_WHITELIST.some(city => question.includes(city));
  
  const isDisaster = 
    question.includes('volcan') ||
    question.includes('earthquake') ||
    question.includes('hurricane') ||
    question.includes('erupt') ||
    question.includes('quake') ||
    question.includes('tsunami') ||
    question.includes('tornado');
  
  return hasTempKeyword && (hasDegrees || hasNumber) && hasCity && !isDisaster;
}

async function fetchTemperatureMarkets() {
  console.log('🔍 Fetching temperature markets from Polymarket...\n');
  
  let markets = [];
  let offset = 0;
  const limit = 500;
  const maxMarkets = 3000;
  
  while (markets.length < maxMarkets) {
    try {
      const response = await axios.get(`${GAMMA_API_BASE}/markets`, {
        params: { 
          active: true, 
          closed: false, 
          limit, 
          offset,
          order: 'volume',
          ascending: false
        },
        timeout: 15000,
        headers: { 'Accept': 'application/json' }
      });
      
      const batch = response.data;
      if (!Array.isArray(batch) || batch.length === 0) break;
      
      markets = markets.concat(batch);
      console.log(`Fetched batch: ${batch.length} markets (total: ${markets.length})`);
      
      if (batch.length < limit) break;
      offset += limit;
    } catch (err) {
      // Retry without order params
      if (err.response?.status === 422) {
        const response = await axios.get(`${GAMMA_API_BASE}/markets`, {
          params: { active: true, closed: false, limit, offset },
          timeout: 15000,
          headers: { 'Accept': 'application/json' }
        });
        const batch = response.data;
        if (Array.isArray(batch) && batch.length > 0) {
          markets = markets.concat(batch);
          if (batch.length < limit) break;
          offset += limit;
          continue;
        }
      }
      break;
    }
  }
  
  console.log(`Fetched ${markets.length} total markets`);
  
  // First filter: weather-related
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
  
  console.log(`Found ${weatherMarkets.length} weather-related markets`);
  
  // Second filter: strict temperature markets
  const tempMarkets = weatherMarkets.filter(isTemperatureMarket);
  
  return tempMarkets;
}

async function evaluateMarket(market) {
  const city = extractCity(market.question);
  const date = extractDate(market.question);
  
  if (!city || !date) return null;
  
  const coords = CITY_COORDS[city.toLowerCase()];
  if (!coords) return null;
  
  // Fetch forecast
  const forecast = await fetchOpenMeteoForecast(coords[0], coords[1], date);
  if (!forecast) return null;
  
  const opportunities = [];
  const outcomes = market.outcomes || [];
  
  for (const outcome of outcomes) {
    const bucket = parseTemperatureBucket(outcome);
    if (!bucket) continue;
    
    const forecastProb = calculateBucketProbability(forecast, bucket);
    
    opportunities.push({
      outcome: outcome.substring(0, 40),
      bucket: bucket.type === 'single' ? `${bucket.temp}°${bucket.unit}` : 
              bucket.type === 'range' ? `${bucket.min}-${bucket.max}°${bucket.unit}` :
              bucket.type === 'below' ? `<${bucket.temp}°${bucket.unit}` :
              `>${bucket.temp}°${bucket.unit}`,
      forecastProb: (forecastProb * 100).toFixed(1) + '%',
      forecastTemp: forecast.avgTemp.toFixed(1) + '°C'
    });
  }
  
  return {
    id: market.id,
    question: market.question.substring(0, 70),
    city,
    date,
    volume: market.volume,
    forecastTemp: forecast.avgTemp.toFixed(1) + '°C',
    opportunities: opportunities.slice(0, 5)
  };
}

async function main() {
  try {
    const markets = await fetchTemperatureMarkets();
    console.log(`📊 Found ${markets.length} temperature markets\n`);
    
    if (markets.length === 0) {
      console.log('No temperature markets found. Check back later.');
      return;
    }
    
    const results = [];
    let evaluated = 0;
    
    for (const market of markets) {
      const evalResult = await evaluateMarket(market);
      if (evalResult && evalResult.opportunities.length > 0) {
        results.push(evalResult);
        evaluated++;
      }
    }
    
    console.log(`✅ Evaluated ${evaluated} markets with valid forecasts\n`);
    console.log('='.repeat(80));
    
    // Sort by number of opportunities
    results.sort((a, b) => b.opportunities.length - a.opportunities.length);
    
    for (const result of results) {
      console.log(`\n🌡️  ${result.question}`);
      console.log(`   City: ${result.city} | Date: ${result.date} | Volume: $${Math.round(result.volume || 0).toLocaleString()}`);
      console.log(`   Forecast: ${result.forecastTemp}`);
      console.log(`   Market ID: ${result.id}`);
      console.log(`\n   Outcomes:`);
      for (const opp of result.opportunities) {
        console.log(`      • ${opp.outcome}`);
        console.log(`        Bucket: ${opp.bucket} | Forecast: ${opp.forecastProb}`);
      }
      console.log('-'.repeat(80));
    }
    
    // Summary
    console.log(`\n📈 SUMMARY`);
    console.log(`   Total Temperature Markets: ${markets.length}`);
    console.log(`   Evaluated with Forecasts: ${evaluated}`);
    
  } catch (err) {
    console.error('Error:', err.message);
    process.exit(1);
  }
}

main();
