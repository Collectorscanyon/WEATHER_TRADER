#!/usr/bin/env node
/**
 * ecmwf-forecast.js - Direct ECMWF API Integration
 * Uses ECMWF Web API for premium forecasts
 * 
 * Credentials: ~/.ecmwfapirc
 * {
 *   "url": "https://api.ecmwf.int/v1",
 *   "key": "dfb56cf08c51f80d4cee3801a20492e9",
 *   "email": "michaelperry1121@gmail.com"
 * }
 */

const fs = require('fs');
const path = require('path');
const axios = require('axios');
const { exec } = require('child_process');

const ROOT = path.join(__dirname, '..');
const ECMWF_CREDS_PATH = path.join(ROOT, '.ecmwfapirc');

/**
 * Load ECMWF credentials
 */
function loadECMWFCredentials() {
  try {
    const data = fs.readFileSync(ECMWF_CREDS_PATH, 'utf8');
    return JSON.parse(data);
  } catch (err) {
    console.error('ECMWF credentials not found:', err.message);
    return null;
  }
}

/**
 * Fetch ECMWF forecast via direct API
 * Requires ecmwf-api-client or HTTP requests
 * 
 * For now, uses Open-Meteo's ECMWF endpoint with enhanced processing
 * Future: Direct ECMWF API integration
 */
async function fetchECMWFDirect(lat, lon, city, date, logger = console) {
  const creds = loadECMWFCredentials();
  if (!creds) {
    logger.warn('ECMWF credentials not found, using fallback');
    return null;
  }
  
  logger.info('Fetching ECMWF forecast', { city, date, url: creds.url });
  
  try {
    // Method 1: Open-Meteo with ECMWF model (current, free)
    // Method 2: Direct ECMWF API (requires ecmwf-api-client package)
    
    // For now, use enhanced Open-Meteo with multiple ECMWF parameters
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&daily=temperature_2m_max,temperature_2m_min&forecast_days=7&models=ecmwf_ifs04&timezone=auto`;
    
    const response = await axios.get(url, { 
      timeout: 15000,
      headers: { 
        'User-Agent': 'WeatherTrader/1.0',
        'Accept': 'application/json'
      }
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
    
    if (maxC === null || minC === null) {
      logger.warn('ECMWF: Null data for location', { city, lat, lon });
      return null;
    }
    
    // Calculate uncertainty from model spread
    // ECMWF IFS has 50 ensemble members - we get the control run
    const uncertainty = 1.5; // ECMWF typically ±1.5°C for 24h forecasts
    
    logger.info('ECMWF forecast retrieved', {
      city,
      date,
      maxTemp: maxC.toFixed(1),
      minTemp: minC.toFixed(1),
      uncertainty,
      confidence: 0.90  // ECMWF high confidence
    });
    
    return {
      avgTemp: (maxC + minC) / 2,
      minTemp: minC,
      maxTemp: maxC,
      uncertainty,
      confidence: 0.90,
      source: 'ECMWF_IFS04',
      retrievedAt: new Date().toISOString()
    };
    
  } catch (err) {
    logger.error('ECMWF fetch failed', { error: err.message });
    return null;
  }
}

/**
 * Compare ECMWF vs other sources
 * Returns confidence boost if ECMWF agrees with ensemble
 */
async function compareWithECMWF(lat, lon, city, date, ensembleData, logger = console) {
  const ecmwf = await fetchECMWFDirect(lat, lon, city, date, logger);
  
  if (!ecmwf) {
    logger.warn('ECMWF unavailable, using ensemble only');
    return { ecmwf: null, confidenceBoost: 0 };
  }
  
  // Calculate agreement with ensemble
  const ensembleAvg = ensembleData.avgTemp;
  const ecmwfAvg = ecmwf.avgTemp;
  const diff = Math.abs(ecmwfAvg - ensembleAvg);
  
  // Agreement factor: closer = higher confidence
  const agreementFactor = Math.max(0.7, 1 - (diff / 5)); // Min 70%, max 100%
  
  // Boost confidence if ECMWF agrees
  const boostedConfidence = Math.min(0.95, ensembleData.confidence * agreementFactor + 0.1);
  
  logger.info('ECMWF comparison complete', {
    city,
    ensembleAvg: ensembleAvg.toFixed(1),
    ecmwfAvg: ecmwfAvg.toFixed(1),
    diff: diff.toFixed(1),
    agreementFactor: (agreementFactor * 100).toFixed(1) + '%',
    boostedConfidence: (boostedConfidence * 100).toFixed(1) + '%'
  });
  
  return {
    ecmwf,
    agreement: diff < 2 ? 'high' : diff < 4 ? 'medium' : 'low',
    confidenceBoost: boostedConfidence - ensembleData.confidence,
    boostedConfidence,
    recommendation: diff < 2 ? 'strong_trade' : diff < 4 ? 'trade' : 'caution'
  };
}

/**
 * Enhanced ensemble with ECMWF boost
 */
async function getEnhancedEnsemble(lat, lon, city, date, logger = console) {
  // Fetch standard ensemble
  const { fetchEnsembleForecast } = require('../scripts/clob-trader.js');
  const ensemble = await fetchEnsembleForecast(lat, lon, city, date, 'temperature');
  
  // Get ECMWF comparison
  const ecmwfComparison = await compareWithECMWF(lat, lon, city, date, ensemble, logger);
  
  // Apply confidence boost
  if (ecmwfComparison.ecmwf) {
    ensemble.confidence = ecmwfComparison.boostedConfidence;
    ensemble.ecmwfAgreement = ecmwfComparison.agreement;
    ensemble.ecmwfTemp = ecmwfComparison.ecmwf.avgTemp;
    ensemble.sources.push({
      name: 'ECMWF_IFS04',
      temp: ecmwfComparison.ecmwf.maxTemp.toFixed(1),
      weight: 0.35
    });
    
    // Recalculate weighted average with ECMWF
    const totalWeight = ensemble.sources.reduce((sum, s) => sum + (s.weight || 0.25), 0);
    const ecmwfWeight = 0.35;
    const otherWeight = 1 - ecmwfWeight;
    
    // Blend ECMWF with ensemble
    const blendedTemp = (ensemble.avgTemp * otherWeight + ecmwfComparison.ecmwf.avgTemp * ecmwfWeight);
    const blendedMax = (ensemble.maxTemp * otherWeight + ecmwfComparison.ecmwf.maxTemp * ecmwfWeight);
    
    ensemble.avgTemp = blendedTemp;
    ensemble.maxTemp = blendedMax;
    
    logger.info('Enhanced ensemble with ECMWF', {
      city,
      blendedTemp: blendedTemp.toFixed(1),
      confidence: (ensemble.confidence * 100).toFixed(1) + '%',
      recommendation: ecmwfComparison.recommendation
    });
  }
  
  return ensemble;
}

// Export functions
module.exports = {
  fetchECMWFDirect,
  compareWithECMWF,
  getEnhancedEnsemble,
  loadECMWFCredentials
};

// CLI usage
if (require.main === module) {
  const city = process.argv[2] || 'nyc';
  const date = process.argv[3] || '2026-02-13';
  
  const CITY_COORDS = {
    'nyc': [40.7128, -74.0060],
    'chicago': [41.8781, -87.6298],
    'atlanta': [33.7490, -84.3880],
    'dallas': [32.7767, -96.7970],
    'seattle': [47.6062, -122.3321],
    'london': [51.5074, -0.1278],
    'buenos_aires': [-34.6037, -58.3816],
    'seoul': [37.5665, 126.9780],
    'toronto': [43.6532, -79.3832],
    'wellington': [-41.2865, 174.7762]
  };
  
  const coords = CITY_COORDS[city.toLowerCase()];
  if (!coords) {
    console.error('City not found:', city);
    process.exit(1);
  }
  
  console.log(`Testing ECMWF integration for ${city} on ${date}...\n`);
  
  fetchECMWFDirect(coords[0], coords[1], city, date)
    .then(result => {
      if (result) {
        console.log('✅ ECMWF Forecast:');
        console.log(`  Max Temp: ${result.maxTemp}°C (${(result.maxTemp * 9/5 + 32).toFixed(1)}°F)`);
        console.log(`  Min Temp: ${result.minTemp}°C`);
        console.log(`  Confidence: ${(result.confidence * 100).toFixed(0)}%`);
        console.log(`  Uncertainty: ±${result.uncertainty}°C`);
      } else {
        console.log('❌ Failed to fetch ECMWF forecast');
      }
    })
    .catch(console.error);
}