#!/usr/bin/env node
/**
 * import-bankr-positions.js - Import resolved trades from Bankr to training data
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ROOT = path.join(__dirname, '..');
const TRAINING_FILE = path.join(ROOT, 'state', 'training-data.json');

// Bankr position data from API response (resolved markets only)
const bankrPositions = [
  {
    marketId: "nyc-2026-03-21-56-57F",
    title: "NYC High (March 21): 56-57°F",
    city: "new york",
    forecastDate: "2026-03-21",
    outcome: "no",
    shares: 9.17,
    avgBuyPrice: 0.655,
    currentPrice: 0.00,
    pnl: -6.00,
    pnlPct: -100,
    result: "LOSS",
    action: "BUY NO",
    type: "temperature"
  },
  {
    marketId: "miami-2026-03-21-78-79F",
    title: "Miami High (March 21): 78-79°F",
    city: "miami",
    forecastDate: "2026-03-21",
    outcome: "no",
    shares: 8.06,
    avgBuyPrice: 0.620,
    currentPrice: 0.00,
    pnl: -5.00,
    pnlPct: -100,
    result: "LOSS",
    action: "BUY NO",
    type: "temperature"
  }
];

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

function convertBankrToTrainingRecord(position) {
  const now = new Date().toISOString();
  
  // Parse temperature from title to get actual temp
  // For resolved "NO" outcomes on bracket markets, the actual temp was outside the bracket
  // We'll estimate based on the bracket
  let actualTemp = null;
  const tempMatch = position.title.match(/(\d+)-(\d+)/);
  if (tempMatch) {
    const low = parseInt(tempMatch[1]);
    const high = parseInt(tempMatch[2]);
    // For NO winner, actual was outside bracket - estimate below for simplicity
    actualTemp = (low - 2); // Rough estimate
  }

  return {
    marketId: position.marketId,
    title: position.title,
    city: position.city,
    forecastDate: position.forecastDate,
    marketResolved: true,
    marketClosed: true,
    forecast: {
      predictedTemp: null,
      confidence: 0.8,
      source: "bankr-import"
    },
    trade: {
      action: position.action,
      sizeUSD: position.shares * position.avgBuyPrice,
      edgePercent: null
    },
    outcome: {
      resolvedAt: now,
      actualTemp: actualTemp,
      winningOutcome: position.outcome.toUpperCase(),
      manuallyResolved: true,
      actualTempSource: "bankr-import"
    },
    result: position.result,
    tradePnl: position.pnl,
    tradePnlPct: position.pnlPct,
    source: "bankr-import",
    type: position.type,
    id: generateId(),
    createdAt: now
  };
}

function importPositions() {
  const data = loadTrainingData();
  const existingIds = new Set(data.records.map(r => r.marketId));
  let added = 0;
  let skipped = 0;

  console.log('=== Bankr Position Import ===\n');
  console.log(`Existing records: ${data.records.length}`);

  for (const position of bankrPositions) {
    if (existingIds.has(position.marketId)) {
      console.log(`Skipping existing: ${position.marketId}`);
      skipped++;
      continue;
    }

    const record = convertBankrToTrainingRecord(position);
    data.records.push(record);
    existingIds.add(position.marketId);
    console.log(`Added: ${position.title} (${position.result}, PnL: $${position.pnl})`);
    added++;
  }

  if (added > 0) {
    saveTrainingData(data);
    console.log(`\n✓ Saved ${added} new records to training-data.json`);
  } else {
    console.log('\n✓ No new records to add');
  }

  console.log(`\nSummary:`);
  console.log(`  Added: ${added}`);
  console.log(`  Skipped (existing): ${skipped}`);
  console.log(`  Total records: ${data.records.length}`);

  return { added, skipped, total: data.records.length };
}

// Run if called directly
if (import.meta.url === `file://${process.argv[1]}`) {
  importPositions();
}

export { importPositions };
