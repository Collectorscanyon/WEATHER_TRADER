#!/usr/bin/env node
/**
 * evaluate-edge.js - Detailed edge evaluation for all temperature markets
 * Usage: node scripts/evaluate-edge.js
 */

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const axios = require('axios');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const GAMMA_API_BASE = 'https://gamma-api.polymarket.com';

// City coordinates
const CITY_COORDS = {
  'new york': [40.7128, -74.0060],
  'nyc': [40.7128, -74.0060],
  'chicago': [41.8781, -87.6298],
  'boston': [42.3601, -71.0589],
  'seattle': [47.6062, -122.3321],
  'miami': [25.7617, -80.1918],
  'dallas': [32.7767, -96.7970],
  'atlanta': [33.7490, -84.3880],
  'london': [51.5074, -0.1278],
  'buenos aires': [-34.6037, -58.3816],
  'toronto': [43.6532, -79.3832],
  'wellington': [-41.2865, 174.7762],
  'seoul': [37.5665, 126.9780]
};

// Simple forecast fetch
async function fetchForecast(city, date) {
  const coords = CITY_COORDS[city.toLowerCase()];
  if (!coords) return null;
  
  try {
    const [lat, lon] = coords;
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&daily=temperature_2m_max,temperature_2m_min&forecast_days=7`;
    const response = await axios.get(url, { timeout: 10000 });
    const data = response.data;
    
    const dateIndex = data.daily.time.findIndex(t => t === date);
    if (dateIndex === -1) return null;
    
    const maxC = data.daily.temperature_2m_max[dateIndex];
    const minC = data.daily.temperature_2m_min[dateIndex];
    
    return {
      maxTemp: maxC,
      minTemp: minC,
      avgTemp: (maxC + minC) / 2
    };
  } catch (err) {
    return null;
  }
}

// Extract temperature from outcome
function extractTargetTemp(question) {
  // Match patterns like "44°F or higher", "between 38-39°F", "16°C"
  const aboveMatch = question.match(/(\d+)[°\s]*[cf][^\d]*(?:or higher|or above|\+)/i);
  if (aboveMatch) return { temp: parseInt(aboveMatch[1]), type: 'above', unit: question.includes('°F') || question.includes('fahrenheit') ? 'F' : 'C' };
  
  const rangeMatch = question.match(/between\s+(\d+)[-\s]*(\d+)[°\s]*[cf]/i);
  if (rangeMatch) return { min: parseInt(rangeMatch[1]), max: parseInt(rangeMatch[2]), type: 'range', unit: question.includes('°F') || question.includes('fahrenheit') ? 'F' : 'C' };
  
  const singleMatch = question.match(/(\d+)[°\s]*[cf]/i);
  if (singleMatch) return { temp: parseInt(singleMatch[1]), type: 'single', unit: question.includes('°F') || question.includes('fahrenheit') ? 'F' : 'C' };
  
  return null;
}

// Calculate probability based on forecast
function calculateProbability(forecast, target) {
  if (!forecast || !target) return 0.5;
  
  const forecastMaxF = forecast.maxTemp * 9/5 + 32;
  const forecastMinF = forecast.minTemp * 9/5 + 32;
  const forecastAvgF = (forecastMaxF + forecastMinF) / 2;
  
  if (target.type === 'above') {
    // Probability temp >= target
    const diff = forecastMaxF - target.temp;
    if (diff >= 5) return 0.8;
    if (diff >= 0) return 0.6;
    if (diff >= -5) return 0.4;
    return 0.2;
  }
  
  if (target.type === 'range') {
    // Probability temp falls in range
    const mid = (target.min + target.max) / 2;
    const range = target.max - target.min;
    const diff = Math.abs(forecastMaxF - mid);
    if (diff < range/2) return 0.7;
    if (diff < range) return 0.4;
    return 0.2;
  }
  
  if (target.type === 'single') {
    // Probability temp == target
    const diff = Math.abs(forecastMaxF - target.temp);
    if (diff < 2) return 0.6;
    if (diff < 5) return 0.3;
    return 0.1;
  }
  
  return 0.5;
}

// Extract city from question
function extractCity(question) {
  const cities = Object.keys(CITY_COORDS);
  const q = question.toLowerCase();
  for (const city of cities) {
    if (q.includes(city)) return city;
  }
  return null;
}

// Extract date from question
function extractDate(question) {
  const match = question.match(/February\s+(\d{1,2})/i);
  if (match) {
    return `2026-02-${match[1].padStart(2, '0')}`;
  }
  return null;
}

async function main() {
  console.log('🔍 EVALUATING EDGE FOR ALL TEMPERATURE MARKETS\n');
  console.log('=' .repeat(70));
  
  // Fetch markets with pagination
  console.log('\n📡 Fetching markets from Gamma API...\n');
  let markets = [];
  let offset = 0;
  const limit = 500;
  
  while (markets.length < 3000) {
    try {
      const response = await axios.get(`${GAMMA_API_BASE}/markets`, {
        params: { active: true, closed: false, limit, offset },
        timeout: 30000
      });
      
      const batch = response.data;
      if (!Array.isArray(batch) || batch.length === 0) break;
      
      markets = markets.concat(batch);
      console.log(`  Fetched ${batch.length} markets (total: ${markets.length})`);
      
      if (batch.length < limit) break;
      offset += limit;
    } catch (err) {
      console.error('Fetch error:', err.message);
      break;
    }
  }
  
  console.log(`\nTotal markets fetched: ${markets.length}\n`);
  
  // Filter temperature markets
  const tempMarkets = markets.filter(m => {
    const q = (m.question || '').toLowerCase();
    return (q.includes('temperature') || q.includes('°c') || q.includes('°f')) && 
           (q.includes('high') || q.includes('highest') || q.includes('max')) &&
           /\d+/.test(q) &&
           !q.includes('volcan') &&
           !q.includes('earthquake') &&
           !q.includes('hurricane');
  });
  
  console.log(`Found ${tempMarkets.length} temperature markets\n`);
  
  // Evaluate each market
  const results = [];
  
  for (const market of tempMarkets.slice(0, 40)) {
    const city = extractCity(market.question);
    const date = extractDate(market.question);
    const target = extractTargetTemp(market.question);
    
    if (!city || !date || !target) continue;
    
    // Skip markets ending within 6 hours
    const hoursToEnd = market.endDate ? (new Date(market.endDate) - Date.now()) / (1000 * 60 * 60) : 48;
    if (hoursToEnd < 6) continue;
    
    // Fetch forecast
    const forecast = await fetchForecast(city, date);
    if (!forecast) continue;
    
    // Calculate forecast probability
    const forecastProb = calculateProbability(forecast, target);
    
    // Assume market odds (would need CLOB order book in real implementation)
    // For now, estimate based on question structure
    const marketProb = 0.5; // Placeholder - would fetch from CLOB
    
    // Calculate edge
    const edge = Math.abs(forecastProb - marketProb);
    const direction = forecastProb > marketProb ? 'BUY (Yes)' : 'SELL (No)';
    
    results.push({
      id: market.id,
      city: city.charAt(0).toUpperCase() + city.slice(1),
      date,
      question: market.question.substring(0, 60),
      volume: market.volume,
      hoursLeft: Math.round(hoursToEnd),
      forecastMax: (forecast.maxTemp * 9/5 + 32).toFixed(1),
      target: target.type === 'above' ? `≥${target.temp}°${target.unit}` : 
              target.type === 'range' ? `${target.min}-${target.max}°${target.unit}` :
              `${target.temp}°${target.unit}`,
      forecastProb: (forecastProb * 100).toFixed(1),
      marketProb: (marketProb * 100).toFixed(1),
      edge: (edge * 100).toFixed(1),
      direction,
      tradeable: edge >= 0.20
    });
  }
  
  // Sort by edge
  results.sort((a, b) => parseFloat(b.edge) - parseFloat(a.edge));
  
  // Display results
  console.log('\n📊 EDGE EVALUATION RESULTS\n');
  console.log('=' .repeat(70));
  
  const tradeable = results.filter(r => r.tradeable);
  const nonTradeable = results.filter(r => !r.tradeable);
  
  console.log(`\n✅ TRADEABLE OPPORTUNITIES (Edge ≥ 20%): ${tradeable.length}\n`);
  console.log('-'.repeat(70));
  
  if (tradeable.length === 0) {
    console.log('No markets with edge ≥ 20% found.\n');
  } else {
    tradeable.forEach((r, i) => {
      console.log(`${i + 1}. ${r.city} - ${r.target} (${r.date})`);
      console.log(`   ID: ${r.id} | Volume: $${parseFloat(r.volume).toLocaleString()}`);
      console.log(`   Forecast: ${r.forecastMax}°F max | Prob: ${r.forecastProb}%`);
      console.log(`   Market Prob: ${r.marketProb}% | Edge: ${r.edge}%`);
      console.log(`   Direction: ${r.direction} | Hours Left: ${r.hoursLeft}`);
      console.log(`   Kelly Size: $${Math.min(10, Math.max(1, (parseFloat(r.edge) / 20) * 5)).toFixed(2)}`);
      console.log('');
    });
  }
  
  console.log(`\n⚠️  NON-TRADEABLE (Edge < 20%): ${nonTradeable.length}\n`);
  console.log('-'.repeat(70));
  
  nonTradeable.slice(0, 10).forEach((r, i) => {
    console.log(`${i + 1}. ${r.city} - ${r.target} | Edge: ${r.edge}% | ${r.direction}`);
  });
  
  // Summary
  console.log('\n' + '='.repeat(70));
  console.log('\n📈 SUMMARY\n');
  console.log(`Total Markets Evaluated: ${results.length}`);
  console.log(`Tradeable (Edge ≥ 20%): ${tradeable.length}`);
  console.log(`Average Edge: ${(results.reduce((a, b) => a + parseFloat(b.edge), 0) / results.length).toFixed(1)}%`);
  console.log(`Top Edge: ${Math.max(...results.map(r => parseFloat(r.edge))).toFixed(1)}%`);
  
  if (tradeable.length > 0) {
    console.log('\n🎯 RECOMMENDED TRADES (Top 3 by Edge):\n');
    tradeable.slice(0, 3).forEach((r, i) => {
      console.log(`${i + 1}. ${r.city}: ${r.direction} @ ${r.marketProb}% (Edge ${r.edge}%)`);
    });
  }
  
  console.log('\n⚠️  NOTE: Market odds are estimated. Fetch CLOB order books for accurate pricing.\n');
}

main().catch(console.error);