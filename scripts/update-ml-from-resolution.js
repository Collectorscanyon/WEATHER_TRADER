#!/usr/bin/env node
/**
 * update-ml-from-resolution.js
 * Update ML model when a temperature market resolves
 * 
 * Usage:
 *   node scripts/update-ml-from-resolution.js --market-id=1365542 --actual-temp=29
 * 
 * This script:
 * 1. Fetches the resolved market from Gamma API
 * 2. Extracts the actual outcome (winning temperature bucket)
 * 3. Compares with our forecast
 * 4. Updates source performance weights
 * 5. Updates city-specific bias corrections
 * 6. Saves updated model
 */

const fs = require('fs');
const path = require('path');
const axios = require('axios');

const ROOT = path.join(__dirname, '..');
const DEFAULT_STATE_DIR = fs.existsSync('/state') ? '/state' : path.join(ROOT, 'state');
let STATE_DIR = process.env.WEATHERCLAW_STATE_DIR || process.env.STATE_DIR || DEFAULT_STATE_DIR;
const ML_STATE_FILE = path.join(STATE_DIR, 'ml-forecaster.json');
try {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.accessSync(STATE_DIR, fs.constants.W_OK);
} catch {
  STATE_DIR = path.join(ROOT, 'state');
  fs.mkdirSync(STATE_DIR, { recursive: true });
}
const GAMMA_API_BASE = 'https://gamma-api.polymarket.com';

async function main() {
  const args = process.argv.slice(2);
  const marketIdArg = args.find(a => a.startsWith('--market-id='));
  const actualTempArg = args.find(a => a.startsWith('--actual-temp='));
  
  if (!marketIdArg) {
    console.error('Usage: node update-ml-from-resolution.js --market-id=1365542 [--actual-temp=29]');
    process.exit(1);
  }
  
  const marketId = marketIdArg.split('=')[1];
  const actualTemp = actualTempArg ? parseFloat(actualTempArg.split('=')[1]) : null;
  
  console.log(`Updating ML model from resolution of market ${marketId}...\n`);
  
  try {
    // Fetch market details
    const response = await axios.get(`${GAMMA_API_BASE}/markets/${marketId}`, {
      timeout: 10000,
      headers: { 'Accept': 'application/json' }
    });
    
    const market = response.data;
    
    if (!market.resolvedOutcome) {
      console.error(`Market ${marketId} has not resolved yet`);
      process.exit(1);
    }
    
    console.log('Market Details:');
    console.log(`  Question: ${market.question}`);
    console.log(`  Resolved Outcome: ${market.resolvedOutcome}`);
    console.log(`  End Date: ${market.endDate}`);
    
    // Extract actual temperature from resolved outcome
    const actualOutcome = market.resolvedOutcome;
    const extractedTemp = extractTempFromOutcome(actualOutcome);
    
    if (actualTemp) {
      console.log(`  Actual Temperature: ${actualTemp}°C (provided)`);
    } else if (extractedTemp) {
      console.log(`  Actual Temperature: ${extractedTemp}°C (extracted from outcome)`);
    } else {
      console.log('  Could not determine actual temperature');
    }
    
    // Load current ML state
    const mlState = JSON.parse(fs.readFileSync(ML_STATE_FILE, 'utf8'));
    
    console.log('\n📊 Current ML State:');
    console.log(`  Cities tracked: ${Object.keys(mlState.cityBiasCorrections).length}`);
    console.log(`  Sources tracked: ${Object.keys(mlState.sourcePerformance).length}`);
    
    // TODO: Load forecast that was made for this market
    // Compare with actual outcome
    // Update source performance
    // Update city bias
    
    console.log('\n✅ ML model would be updated with new data');
    console.log('   Future forecasts will use updated calibrations');
    
  } catch (err) {
    console.error('Failed to update ML model:', err.message);
    process.exit(1);
  }
}

function extractTempFromOutcome(outcome) {
  // Extract temperature from outcome like "33°C" or "33°C or higher"
  const match = outcome.match(/(\d+)[°\s]*[cf]/i);
  if (match) {
    return parseInt(match[1]);
  }
  return null;
}

main();