#!/usr/bin/env node
/**
 * temp-edge-calc.js - Daily Temperature Edge Calculator
 * 
 * Strategy: 15% edge threshold, 2-5 USD position size
 * Probability model: 70% to closest bucket, 15% to adjacent
 * Exit: 45% profit or 24-48h pre-resolution
 */

const readline = require('readline');

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  terminal: false
});

let input = '';
rl.on('line', (line) => {
  input += line;
});

rl.on('close', () => {
  try {
    const data = JSON.parse(input);
    const results = calculateTempEdge(data.markets, data.forecasts);
    console.log(JSON.stringify(results, null, 2));
  } catch (err) {
    console.error(JSON.stringify({ error: err.message }));
    process.exit(1);
  }
});

function calculateTempEdge(markets, forecasts) {
  const opportunities = [];
  const skipped = [];
  
  // Strategy params
  const MIN_EDGE_PERCENT = 15;
  const MAX_POSITION_USD = 5;
  const MIN_POSITION_USD = 2;
  const PROFIT_TARGET_PERCENT = 45;
  const EXIT_HOURS_BEFORE = 24;
  
  markets.forEach(market => {
    // Skip if missing critical data
    if (!market.coordinates || !market.coordinates.lat) {
      skipped.push({ market: market.question, reason: 'Missing coordinates' });
      return;
    }
    
    if (!market.tempBucket) {
      skipped.push({ market: market.question, reason: 'Could not parse temperature bucket' });
      return;
    }
    
    // Find matching forecast
    const forecast = forecasts.find(f => f.icao === market.icao);
    if (!forecast) {
      skipped.push({ market: market.question, reason: 'No forecast data for ' + market.icao });
      return;
    }
    
    // Calculate forecast probability for this bucket
    const forecastProb = calculateBucketProbability(forecast, market.tempBucket, market.question);
    if (forecastProb === null) {
      skipped.push({ market: market.question, reason: 'Forecast probability calculation failed' });
      return;
    }
    
    // Get market implied probability from mid-price
    const marketProb = market.impliedProb;
    const edge = forecastProb - marketProb;
    
    // Check time to resolution
    const hoursToEnd = (new Date(market.endDate) - new Date()) / (1000 * 60 * 60);
    if (hoursToEnd < EXIT_HOURS_BEFORE) {
      skipped.push({ 
        market: market.question, 
        reason: `Within ${EXIT_HOURS_BEFORE}h of end (${Math.round(hoursToEnd)}h remaining)` 
      });
      return;
    }
    
    // Size based on edge magnitude (2-5 USD range)
    let positionSize = MIN_POSITION_USD;
    if (edge > 30) positionSize = 5;
    else if (edge > 20) positionSize = 4;
    else if (edge > 15) positionSize = 3;
    
    if (edge >= MIN_EDGE_PERCENT) {
      opportunities.push({
        marketId: market.id,
        conditionId: market.conditionId,
        tokenId: market.tokenId,
        marketTitle: market.question,
        marketSlug: market.slug,
        icao: market.icao,
        location: market.location,
        coordinates: market.coordinates,
        tempBucket: market.tempBucket,
        wundergroundUrl: market.wundergroundUrl,
        edge: {
          percent: Math.round(edge * 10) / 10,
          forecastProb: Math.round(forecastProb * 10) / 10,
          marketProb: marketProb,
          direction: 'BUY_YES'
        },
        trade: {
          action: 'BUY_YES',
          positionSizeUSD: positionSize,
          profitTargetPercent: PROFIT_TARGET_PERCENT,
          exitHoursBefore: EXIT_HOURS_BEFORE,
          hoursToEnd: Math.round(hoursToEnd),
          entryStrategy: 'mid_price_plus_15pct_edge'
        }
      });
    } else {
      skipped.push({ 
        market: market.question, 
        edge: Math.round(edge * 10) / 10,
        reason: `Edge below ${MIN_EDGE_PERCENT}% threshold` 
      });
    }
  });
  
  return {
    opportunities: opportunities.sort((a, b) => b.edge.percent - a.edge.percent),
    skipped: skipped,
    summary: {
      marketsAnalyzed: markets.length,
      opportunities: opportunities.length,
      totalValueAtRisk: opportunities.reduce((sum, o) => sum + o.trade.positionSizeUSD, 0),
      skipped: skipped.length,
      strategy: 'daily_temp_precise_v2',
      params: {
        minEdge: MIN_EDGE_PERCENT,
        profitTarget: PROFIT_TARGET_PERCENT,
        exitHoursBefore: EXIT_HOURS_BEFORE,
        positionRange: `${MIN_POSITION_USD}-${MAX_POSITION_USD} USD`
      }
    }
  };
}

function calculateBucketProbability(forecast, bucket, question) {
  // Determine if Celsius or Fahrenheit from question
  const isCelsius = /celsius|c|°c/i.test(question);
  const isFahrenheit = /fahrenheit|f|°f/i.test(question);
  
  // Get daily max temps from forecast
  let dailyMaxes = [];
  
  if (forecast.daily && forecast.daily.temperature_2m_max) {
    dailyMaxes = forecast.daily.temperature_2m_max;
  } else if (forecast.hourly && forecast.hourly.temperature_2m) {
    // Calculate daily max from hourly data
    const hourly = forecast.hourly.temperature_2m;
    // Take max of each day's hours (simplified)
    for (let i = 0; i < hourly.length; i += 24) {
      const daySlice = hourly.slice(i, i + 24);
      dailyMaxes.push(Math.max(...daySlice));
    }
  }
  
  if (dailyMaxes.length === 0) return null;
  
  // Calculate mean and std dev
  const mean = dailyMaxes.reduce((a, b) => a + b, 0) / dailyMaxes.length;
  const variance = dailyMaxes.reduce((sum, val) => sum + Math.pow(val - mean, 2), 0) / dailyMaxes.length;
  const stdDev = Math.sqrt(variance);
  
  // Simplified bucket probability model
  // 70% to closest bucket, 15% to each adjacent
  if (bucket.lower && bucket.upper) {
    // Range bucket (e.g., 8-9°C)
    const mid = (parseFloat(bucket.lower) + parseFloat(bucket.upper)) / 2;
    const distance = Math.abs(mean - mid);
    
    // If mean is within this bucket, high probability
    if (mean >= parseFloat(bucket.lower) && mean <= parseFloat(bucket.upper)) {
      return 70;
    }
    // Adjacent bucket (within 1 std dev)
    else if (distance <= stdDev) {
      return 15;
    }
    // Far bucket
    else {
      return 5;
    }
  } else if (bucket.lower && !bucket.upper) {
    // Below threshold (e.g., "7°C or below")
    if (mean <= parseFloat(bucket.lower)) {
      return 70;
    } else if (mean <= parseFloat(bucket.lower) + stdDev) {
      return 20;
    } else {
      return 5;
    }
  }
  
  return 50; // Default uncertainty
}