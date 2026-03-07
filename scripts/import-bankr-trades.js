#!/usr/bin/env node
/**
 * import-bankr-trades.js - Import resolved trades from Bankr into training data
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ROOT = path.join(__dirname, '..');
const TRAINING_FILE = path.join(ROOT, 'state', 'training-data.json');

// Parse Bankr response data
const bankrTrades = [
  {
    marketId: "ankara-2026-03-01-2corbelow",
    title: "ankara 2°C or below 2026-03-01",
    city: "ankara",
    date: "2026-03-01",
    bracket: "2°C or below",
    side: "YES",
    shares: 20000,
    avgBuy: 0.001,
    current: 0,
    pnl: -20.00,
    pnlPct: -100,
    winner: "NO"
  },
  {
    marketId: "atlanta-2026-03-01-68-69F",
    title: "atlanta 68-69°F 2026-03-01",
    city: "atlanta",
    date: "2026-03-01",
    bracket: "68-69°F",
    side: "YES",
    shares: 304,
    avgBuy: 0.0164,
    current: 0,
    pnl: -5.00,
    pnlPct: -100,
    winner: "NO"
  },
  {
    marketId: "miami-2026-02-28-84-85F",
    title: "miami 84-85°F 2026-02-28",
    city: "miami",
    date: "2026-02-28",
    bracket: "84-85°F",
    side: "NO",
    shares: 5000,
    avgBuy: 0.001,
    current: 1,
    pnl: -5.00,
    pnlPct: -100,
    winner: "YES"
  },
  {
    marketId: "wellington-2026-02-28-18C",
    title: "wellington 18°C 2026-02-28",
    city: "wellington",
    date: "2026-02-28",
    bracket: "18°C",
    side: "YES",
    shares: 22.9,
    avgBuy: 0.0873,
    current: 1,
    pnl: 19.93,
    pnlPct: 664.4,
    winner: "YES"
  },
  {
    marketId: "ankara-2026-02-28-7C",
    title: "ankara 7°C 2026-02-28",
    city: "ankara",
    date: "2026-02-28",
    bracket: "7°C",
    side: "YES",
    shares: 25,
    avgBuy: 0.12,
    current: 0,
    pnl: -3.00,
    pnlPct: -100,
    winner: "NO"
  },
  {
    marketId: "wellington-2026-02-27-16C",
    title: "wellington 16°C 2026-02-27",
    city: "wellington",
    date: "2026-02-27",
    bracket: "16°C",
    side: "YES",
    shares: 15,
    avgBuy: 0.4,
    current: 1,
    pnl: 9.00,
    pnlPct: 150,
    winner: "YES"
  },
  {
    marketId: "miami-2026-02-27-82-83F",
    title: "miami 82-83°F 2026-02-27",
    city: "miami",
    date: "2026-02-27",
    bracket: "82-83°F",
    side: "YES",
    shares: 14.7,
    avgBuy: 0.0592,
    current: 1,
    pnl: 8.71,
    pnlPct: 145.2,
    winner: "YES"
  },
  {
    marketId: "chicago-2026-02-26-40-41F",
    title: "chicago 40-41°F 2026-02-26",
    city: "chicago",
    date: "2026-02-26",
    bracket: "40-41°F",
    side: "YES",
    shares: 13.4,
    avgBuy: 0.2239,
    current: 1,
    pnl: 10.39,
    pnlPct: 346.4,
    winner: "YES"
  },
  {
    marketId: "ankara-2026-03-01-7C-no",
    title: "ankara 7°C 2026-03-01",
    city: "ankara",
    date: "2026-03-01",
    bracket: "7°C",
    side: "NO",
    shares: 5.3,
    avgBuy: 0.94,
    current: 1,
    pnl: 0.32,
    pnlPct: 6.4,
    winner: "NO"
  }
];

function loadTrainingData() {
  try {
    if (fs.existsSync(TRAINING_FILE)) {
      return JSON.parse(fs.readFileSync(TRAINING_FILE, 'utf8'));
    }
  } catch (e) {
    console.error('Failed to load training data:', e.message);
  }
  return { records: [], lastUpdated: new Date().toISOString() };
}

function saveTrainingData(data) {
  try {
    data.lastUpdated = new Date().toISOString();
    fs.writeFileSync(TRAINING_FILE, JSON.stringify(data, null, 2));
    return true;
  } catch (e) {
    console.error('Failed to save training data:', e.message);
    return false;
  }
}

function generateId() {
  return `rec_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
}

function convertFtoC(f) {
  return (f - 32) * 5 / 9;
}

function importTrades() {
  const data = loadTrainingData();
  const existingIds = new Set(data.records.map(r => r.marketId));
  let added = 0;
  let skipped = 0;

  for (const trade of bankrTrades) {
    // Skip if already exists
    if (existingIds.has(trade.marketId)) {
      console.log(`Skipping existing trade: ${trade.marketId}`);
      skipped++;
      continue;
    }

    const isWin = trade.winner === trade.side;
    
    // Parse temperature from bracket
    let actualTemp = null;
    const tempMatch = trade.bracket.match(/(\d+)/);
    if (tempMatch) {
      const temp = parseInt(tempMatch[1]);
      if (trade.bracket.includes('°F')) {
        actualTemp = convertFtoC(temp);
      } else {
        actualTemp = temp;
      }
    }

    const record = {
      marketId: trade.marketId,
      title: trade.title,
      city: trade.city,
      forecastDate: trade.date,
      marketResolved: true,
      marketClosed: true,
      forecast: {
        predictedTemp: null,
        confidence: 0.8,
        source: "bankr-import"
      },
      trade: {
        action: `BUY ${trade.side}`,
        sizeUSD: trade.shares * trade.avgBuy,
        edgePercent: null
      },
      outcome: {
        resolvedAt: new Date().toISOString(),
        actualTemp: actualTemp,
        winningOutcome: trade.winner,
        manuallyResolved: true,
        actualTempSource: "bankr-import"
      },
      result: isWin ? "WIN" : "LOSS",
      tradePnl: trade.pnl,
      tradePnlPct: trade.pnlPct,
      source: "bankr-import",
      type: "temperature",
      id: generateId(),
      createdAt: new Date().toISOString()
    };

    data.records.push(record);
    added++;
    console.log(`Added: ${trade.marketId} → ${record.result} ($${trade.pnl.toFixed(2)})`);
  }

  if (added > 0) {
    saveTrainingData(data);
    console.log(`\nImport complete: ${added} new records added, ${skipped} skipped`);
  } else {
    console.log(`\nNo new records to import (${skipped} already existed)`);
  }

  return { added, skipped, total: data.records.length };
}

importTrades();
