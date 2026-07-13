#!/usr/bin/env node
/**
 * Add Bankr trade to training data
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ROOT = path.join(__dirname, '..');
const TRAINING_FILE = path.join(ROOT, 'state', 'training-data.json');

function generateId() {
  return `rec_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
}

function loadTrainingData() {
  try {
    if (fs.existsSync(TRAINING_FILE)) {
      return JSON.parse(fs.readFileSync(TRAINING_FILE, 'utf8'));
    }
  } catch (e) {
    console.error('Failed to load training data:', e.message);
  }
  return { records: [], lastUpdated: null };
}

function saveTrainingData(data) {
  data.lastUpdated = new Date().toISOString();
  fs.writeFileSync(TRAINING_FILE, JSON.stringify(data, null, 2));
}

// New Bankr trade from March 25, 2026 import
const newTrade = {
  marketId: "seattle-2026-03-24-54F",
  title: "Will the highest temperature in Seattle be 54°F or higher on March 24?",
  fullTitle: "Will the highest temperature in Seattle be 54°F or higher on March 24?",
  city: "seattle",
  forecastDate: "2026-03-24",
  marketResolved: true,
  marketClosed: true,
  forecast: {
    predictedTemp: null,
    predictedPrecip: null,
    confidence: 0.8,
    source: "bankr-import"
  },
  trade: {
    action: "BUY NO",
    sizeUSD: 3.04,
    edgePercent: null,
    pnlPercent: -100
  },
  outcome: {
    actualTemp: null,
    actualTempSource: "bankr-import",
    actualPrecip: null,
    winningOutcome: "Yes",
    manuallyResolved: true
  },
  error: null,
  result: "LOSS",
  id: generateId(),
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  source: "bankr-import"
};

function addTrade() {
  const data = loadTrainingData();
  const existingIds = new Set(data.records.map(r => r.marketId));
  
  console.log('=== Bankr Data Import ===\n');
  console.log(`Existing records: ${data.records.length}`);
  
  if (existingIds.has(newTrade.marketId)) {
    console.log(`\nTrade already exists: ${newTrade.marketId}`);
    console.log('Skipping import.\n');
    return { added: 0, total: data.records.length };
  }
  
  data.records.push(newTrade);
  saveTrainingData(data);
  
  console.log(`\n✓ Added new trade:`);
  console.log(`  Market: ${newTrade.title}`);
  console.log(`  Result: ${newTrade.result}`);
  console.log(`  PnL: -$3.04 (-100%)`);
  console.log(`  Total records: ${data.records.length}\n`);
  
  return { added: 1, total: data.records.length };
}

const result = addTrade();
console.log(JSON.stringify(result));
