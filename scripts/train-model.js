#!/usr/bin/env node
/**
 * train-model.js - Train ML model from historical outcomes
 * 
 * Analyzes training-data.json to update:
 * - City bias corrections
 * - Source accuracy weights
 * - Bucket performance metrics
 * - Confidence calibration
 * 
 * Outputs updated ml-forecaster.json
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ROOT = path.join(__dirname, '..');
const TRAINING_FILE = path.join(ROOT, 'state', 'training-data.json');
const MODEL_FILE = path.join(ROOT, 'state', 'ml-forecaster.json');
const LOG_FILE = path.join(ROOT, 'logs', `model-training-${new Date().toISOString().split('T')[0]}.log`);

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
  return { records: [] };
}

function loadModel() {
  try {
    if (fs.existsSync(MODEL_FILE)) {
      return JSON.parse(fs.readFileSync(MODEL_FILE, 'utf8'));
    }
  } catch (e) {
    log('WARN', 'No existing model, creating new one');
  }
  return createDefaultModel();
}

function createDefaultModel() {
  return {
    cityBiasCorrections: {},
    sourcePerformance: {
      open_meteo: { predictions: 0, totalError: 0, mae: 2.5, reliability: 0.75 },
      noaa: { predictions: 0, totalError: 0, mae: 2, reliability: 0.85 },
      wttr_in: { predictions: 0, totalError: 0, mae: 3, reliability: 0.65 }
    },
    modelVersion: '1.0.0',
    initialized: new Date().toISOString(),
    trainedWeights: {
      cityBiases: {},
      sourceAccuracy: {},
      bucketPerformance: {}
    },
    trainingWindowDays: 90,
    globalCalibration: {
      fallbackMultiplier: 1,
      fallbackConfidence: 0.75
    }
  };
}

function saveModel(model) {
  try {
    model.lastTrainingRun = new Date().toISOString();
    fs.writeFileSync(MODEL_FILE, JSON.stringify(model, null, 2));
    return true;
  } catch (e) {
    log('ERROR', 'Failed to save model', e.message);
    return false;
  }
}

function getTempBucket(tempC) {
  if (tempC === null || tempC === undefined) return 'unknown';
  if (tempC < 5) return 'cold';
  if (tempC < 15) return 'cool';
  if (tempC < 25) return 'warm';
  return 'hot';
}

function getMarketType(record) {
  return record.type || record.market?.type || 'temperature';
}

async function trainModel() {
  const data = loadTrainingData();
  const model = loadModel();
  
  const results = {
    recordsAnalyzed: 0,
    wins: 0,
    losses: 0,
    cityUpdates: 0,
    sourceUpdates: 0,
    bucketUpdates: 0,
    accuracy: 0
  };

  // Initialize counters
  const cityStats = {};
  const sourceStats = {};
  const bucketStats = {};

  log('INFO', 'Starting model training', { 
    totalRecords: data.records?.length || 0 
  });

  // Analyze all resolved records
  for (const record of (data.records || [])) {
    // Skip unresolved records
    if (!record.result || !record.outcome?.winningOutcome) {
      continue;
    }

    results.recordsAnalyzed++;
    const isWin = record.result === 'WIN';
    if (isWin) results.wins++;
    else results.losses++;

    const city = (record.city || 'unknown').toLowerCase();
    const source = (record.forecast?.source || 'unknown').toLowerCase().replace(/\s+/g, '_');
    const bucket = getTempBucket(record.outcome?.actualTemp);
    const marketType = getMarketType(record);
    const bucketKey = `${marketType}_${bucket}`;

    // Update city stats
    if (!cityStats[city]) {
      cityStats[city] = { wins: 0, losses: 0, samples: 0 };
    }
    cityStats[city].samples++;
    if (isWin) cityStats[city].wins++;
    else cityStats[city].losses++;

    // Update source stats
    if (!sourceStats[source]) {
      sourceStats[source] = { wins: 0, losses: 0, samples: 0 };
    }
    sourceStats[source].samples++;
    if (isWin) sourceStats[source].wins++;
    else sourceStats[source].losses++;

    // Update bucket stats
    if (!bucketStats[bucketKey]) {
      bucketStats[bucketKey] = { 
        wins: 0, losses: 0, samples: 0, 
        type: marketType,
        tempRange: bucket 
      };
    }
    bucketStats[bucketKey].samples++;
    if (isWin) bucketStats[bucketKey].wins++;
    else bucketStats[bucketKey].losses++;
  }

  // Calculate overall accuracy
  if (results.recordsAnalyzed > 0) {
    results.accuracy = results.wins / results.recordsAnalyzed;
  }

  log('INFO', 'Analysis complete', {
    analyzed: results.recordsAnalyzed,
    wins: results.wins,
    losses: results.losses,
    accuracy: (results.accuracy * 100).toFixed(1) + '%'
  });

  // Update model city biases
  model.trainedWeights.cityBiases = model.trainedWeights.cityBiases || {};
  for (const [city, stats] of Object.entries(cityStats)) {
    if (stats.samples >= 1) { // Update even with 1 sample for now
      const accuracy = stats.wins / stats.samples;
      // Adjustment: 0.5 to 1.5 based on accuracy
      // 0.5 accuracy = 0.75 adjustment (reduce confidence)
      // 1.0 accuracy = 1.5 adjustment (increase confidence)
      const adjustment = 0.75 + (accuracy * 0.75);
      
      model.trainedWeights.cityBiases[city] = {
        sampleSize: stats.samples,
        accuracy: accuracy,
        wins: stats.wins,
        losses: stats.losses,
        lastUpdated: new Date().toISOString(),
        adjustment: Math.round(adjustment * 100) / 100
      };
      results.cityUpdates++;
    }
  }

  // Update source accuracy
  model.trainedWeights.sourceAccuracy = model.trainedWeights.sourceAccuracy || {};
  for (const [source, stats] of Object.entries(sourceStats)) {
    if (stats.samples >= 1) {
      const accuracy = stats.wins / stats.samples;
      const adjustment = 0.75 + (accuracy * 0.75);
      
      model.trainedWeights.sourceAccuracy[source] = {
        sampleSize: stats.samples,
        accuracy: accuracy,
        wins: stats.wins,
        losses: stats.losses,
        lastUpdated: new Date().toISOString(),
        adjustment: Math.round(adjustment * 100) / 100
      };
      results.sourceUpdates++;
    }
  }

  // Update bucket performance
  model.trainedWeights.bucketPerformance = model.trainedWeights.bucketPerformance || {};
  for (const [bucketKey, stats] of Object.entries(bucketStats)) {
    if (stats.samples >= 1) {
      const accuracy = stats.wins / stats.samples;
      const adjustment = 0.75 + (accuracy * 0.75);
      
      model.trainedWeights.bucketPerformance[bucketKey] = {
        sampleSize: stats.samples,
        accuracy: accuracy,
        wins: stats.wins,
        losses: stats.losses,
        type: stats.type,
        adjustment: Math.round(adjustment * 100) / 100
      };
      results.bucketUpdates++;
    }
  }

  // Update global calibration
  const totalClosed = results.recordsAnalyzed;
  const avgAccuracy = results.accuracy;
  
  model.globalCalibration = {
    fallbackMultiplier: avgAccuracy > 0.5 ? 1 : 0.9,
    fallbackConfidence: Math.max(0.6, Math.min(0.9, avgAccuracy)),
    description: 'Auto-calibrated based on training data',
    derivedFrom: `${totalClosed} historical trades`,
    overallAccuracy: Math.round(avgAccuracy * 1000) / 1000
  };

  // Save model
  if (results.cityUpdates > 0 || results.sourceUpdates > 0 || results.bucketUpdates > 0) {
    saveModel(model);
    log('INFO', 'Model saved', { 
      cityUpdates: results.cityUpdates,
      sourceUpdates: results.sourceUpdates,
      bucketUpdates: results.bucketUpdates
    });
  }

  return { results, model, cityStats, sourceStats, bucketStats };
}

// Run if called directly
if (import.meta.url === `file://${process.argv[1]}`) {
  trainModel()
    .then(({ results, cityStats, sourceStats, bucketStats }) => {
      console.log('\n=== MODEL TRAINING SUMMARY ===');
      console.log(`Records analyzed: ${results.recordsAnalyzed}`);
      console.log(`Wins: ${results.wins}`);
      console.log(`Losses: ${results.losses}`);
      console.log(`Overall accuracy: ${(results.accuracy * 100).toFixed(1)}%`);
      console.log('');
      console.log(`City biases updated: ${results.cityUpdates}`);
      console.log(`Source weights updated: ${results.sourceUpdates}`);
      console.log(`Bucket performance updated: ${results.bucketUpdates}`);
      
      if (Object.keys(cityStats).length > 0) {
        console.log('\n--- City Performance ---');
        for (const [city, stats] of Object.entries(cityStats).sort((a, b) => b[1].samples - a[1].samples)) {
          const acc = (stats.wins / stats.samples * 100).toFixed(1);
          console.log(`  ${city}: ${stats.wins}/${stats.samples} wins (${acc}%)`);
        }
      }

      if (Object.keys(sourceStats).length > 0) {
        console.log('\n--- Source Performance ---');
        for (const [source, stats] of Object.entries(sourceStats).sort((a, b) => b[1].samples - a[1].samples)) {
          const acc = (stats.wins / stats.samples * 100).toFixed(1);
          console.log(`  ${source}: ${stats.wins}/${stats.samples} wins (${acc}%)`);
        }
      }

      if (Object.keys(bucketStats).length > 0) {
        console.log('\n--- Bucket Performance ---');
        for (const [bucket, stats] of Object.entries(bucketStats).sort((a, b) => b[1].samples - a[1].samples)) {
          const acc = (stats.wins / stats.samples * 100).toFixed(1);
          console.log(`  ${bucket}: ${stats.wins}/${stats.samples} wins (${acc}%)`);
        }
      }

      process.exit(0);
    })
    .catch(e => {
      log('ERROR', 'Fatal error', e.message);
      console.error('Training failed:', e.message);
      process.exit(1);
    });
}

export { trainModel };
