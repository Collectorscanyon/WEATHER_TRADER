#!/usr/bin/env node
/**
 * Auto-Trading Daemon - 24/7 Weather Edge Detection with Bankr Execution
 * 
 * Scans every 30 minutes for edges > 20% with confidence > 70%
 * Auto-executes trades via Bankr when conditions met
 * Logs all activity, sends Telegram alerts
 * 
 * Usage: node auto-trader-daemon.js [--daemon] [--test]
 */

require('dotenv').config();
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const STATE_FILE = path.join(ROOT, 'state', 'auto-trader-state.json');
const LOG_FILE = path.join(ROOT, 'logs', `auto-trader-${new Date().toISOString().split('T')[0]}.log`);

// Configuration
const CONFIG = {
  minEdge: parseFloat(process.env.MIN_EDGE_PERCENT) || 20,
  minConfidence: parseFloat(process.env.MIN_CONFIDENCE_PERCENT) || 70,
  maxTrade: parseFloat(process.env.MAX_TRADE_SIZE_USD) || 10,
  checkInterval: parseInt(process.env.CHECK_INTERVAL_MS) || 30 * 60 * 1000, // 30 min
  bankrApiKey: process.env.BANKR_API_KEY,
  telegramBotToken: process.env.TELEGRAM_BOT_TOKEN,
  telegramChatId: process.env.TELEGRAM_CHAT_ID,
  dryRun: process.argv.includes('--test') || process.env.AUTO_TRADER_DRY_RUN === 'true',
  isDaemon: process.argv.includes('--daemon')
};

const LEGACY_AUTOTRADER_ALLOWED = String(process.env.ALLOW_LEGACY_AUTO_TRADER || 'false').toLowerCase() === 'true';
const LEGACY_AUTOTRADER_ACK = process.argv.includes('--allow-legacy');

function enforceLegacyAutotraderGuard() {
  if (LEGACY_AUTOTRADER_ALLOWED && LEGACY_AUTOTRADER_ACK) return;

  const msg = [
    'LEGACY_PATH_BLOCKED: auto-trader-daemon.js is deprecated for production execution.',
    'Canonical live path is dashboard/server.js.',
    'To run this legacy daemon intentionally, set ALLOW_LEGACY_AUTO_TRADER=true and pass --allow-legacy.'
  ].join(' ');

  console.error(`\n❌ ${msg}\n`);
  process.exit(1);
}

// City coordinates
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
  'ankara': [39.9334, 32.8597],
  'chicago': [41.8781, -87.6298]
};

// Markets to track
const MARKETS = [
  { id: '1369001', city: 'atlanta', question: 'Atlanta 58-59°F Feb 14', threshold: '58-59', type: 'range' },
  { id: '1368888', city: 'london', question: 'London 8°C Feb 14', threshold: 8, type: 'single' },
  { id: '1368911', city: 'buenos aires', question: 'Buenos Aires 28°C Feb 14', threshold: 28, type: 'single' },
  { id: '1368992', city: 'dallas', question: 'Dallas 62-63°F Feb 14', threshold: '62-63', type: 'range' },
  { id: '1368884', city: 'london', question: 'London 6°C Feb 14', threshold: 6, type: 'single' },
  { id: '1368977', city: 'seattle', question: 'Seattle 50-51°F Feb 14', threshold: '50-51', type: 'range' },
  { id: '1369038', city: 'wellington', question: 'Wellington 17°C Feb 14', threshold: 17, type: 'single' },
  { id: '1369011', city: 'miami', question: 'Miami 84-85°F Feb 14', threshold: '84-85', type: 'range' },
  { id: '1368920', city: 'buenos aires', question: 'Buenos Aires 32°C Feb 14', threshold: 32, type: 'single' },
  { id: '1369000', city: 'atlanta', question: 'Atlanta 56-57°F Feb 14', threshold: '56-57', type: 'range' },
  { id: '1369031', city: 'ankara', question: 'Ankara 11°C Feb 14', threshold: 11, type: 'single' },
  { id: '1368984', city: 'new york city', question: 'NYC 44-45°F Feb 14', threshold: '44-45', type: 'range' },
  { id: '1368948', city: 'seoul', question: 'Seoul 11°C+ Feb 14', threshold: 11, type: 'above' },
  { id: '1368987', city: 'new york city', question: 'NYC 50°F+ Feb 14', threshold: 50, type: 'above_f' },
  { id: '1369020', city: 'chicago', question: 'Chicago 48-49°F Feb 14', threshold: '48-49', type: 'range' }
];

// State tracking
function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    }
  } catch (e) {}
  return { 
    lastAlerted: {}, 
    positions: [], 
    totalTrades: 0,
    dailyTrades: 0,
    lastTradeDate: new Date().toISOString().split('T')[0],
    stopLossHit: false,
    dailyPnl: 0
  };
}

function saveState(state) {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
  } catch (e) {
    log('ERROR', 'Failed to save state', e.message);
  }
}

// Logging
function log(level, message, data) {
  const timestamp = new Date().toISOString();
  const entry = `[${timestamp}] [${level}] ${message}${data ? ' ' + JSON.stringify(data) : ''}`;
  console.log(entry);
  
  try {
    fs.appendFileSync(LOG_FILE, entry + '\n');
  } catch (e) {}
}

// Telegram alert
async function sendTelegramAlert(message) {
  if (!CONFIG.telegramBotToken || !CONFIG.telegramChatId) {
    log('WARN', 'Telegram not configured');
    return;
  }
  
  try {
    await axios.post(`https://api.telegram.org/bot${CONFIG.telegramBotToken}/sendMessage`, {
      chat_id: CONFIG.telegramChatId,
      text: message,
      parse_mode: 'Markdown'
    });
    log('INFO', 'Telegram alert sent');
  } catch (err) {
    log('ERROR', 'Telegram alert failed', err.message);
  }
}

// Weather forecast
async function getForecast(city) {
  const coords = CITY_COORDS[city.toLowerCase()];
  if (!coords) return null;
  
  try {
    const res = await axios.get('https://api.open-meteo.com/v1/forecast', {
      params: {
        latitude: coords[0],
        longitude: coords[1],
        daily: 'temperature_2m_max',
        forecast_days: 3,
        timezone: 'auto'
      },
      timeout: 10000
    });
    return {
      max: res.data.daily.temperature_2m_max[1], // Feb 14
      confidence: 0.85
    };
  } catch (e) {
    log('ERROR', `Forecast failed for ${city}`, e.message);
    return null;
  }
}

// Market data
async function getMarketData(marketId) {
  try {
    const res = await axios.get(`https://gamma-api.polymarket.com/markets/${marketId}`, {
      timeout: 10000
    });
    return res.data;
  } catch (e) {
    log('ERROR', `Market data failed for ${marketId}`, e.message);
    return null;
  }
}

// Calculate edge
function calcEdge(forecast, market, midPrice) {
  let forecastProb = 0.5;
  let confidence = 0.7;
  
  if (market.type === 'range') {
    const [min, max] = market.threshold.split('-').map(x => parseInt(x));
    const minC = (min - 32) * 5/9;
    const maxC = (max - 32) * 5/9;
    const avgTarget = (minC + maxC) / 2;
    const diff = Math.abs(forecast.max - avgTarget);
    forecastProb = diff < 1 ? 0.7 : (diff < 2 ? 0.5 : (diff < 3 ? 0.3 : 0.15));
    confidence = diff < 1 ? 0.85 : (diff < 2 ? 0.75 : 0.65);
  } else if (market.type === 'above_f') {
    const targetC = (market.threshold - 32) * 5/9;
    forecastProb = forecast.max >= targetC ? 0.8 : 0.2;
    confidence = forecast.max >= targetC ? 0.9 : 0.8;
  } else if (market.type === 'above') {
    forecastProb = forecast.max >= market.threshold ? 0.75 : 0.25;
    confidence = Math.abs(forecast.max - market.threshold) < 2 ? 0.85 : 0.75;
  } else {
    const diff = Math.abs(forecast.max - market.threshold);
    forecastProb = diff < 1 ? 0.75 : (diff < 2 ? 0.5 : 0.2);
    confidence = diff < 1 ? 0.9 : (diff < 2 ? 0.75 : 0.6);
  }
  
  const edge = Math.abs(forecastProb - midPrice);
  return {
    edge,
    forecastProb,
    confidence,
    direction: forecastProb > midPrice ? 'BUY_YES' : 'BUY_NO'
  };
}

// Bankr execution via async job API
async function executeViaBankr(market, amount, side) {
  const bankrApiUrl = process.env.BANKRBOT_API_URL || 'https://api.bankr.bot';
  
  if (CONFIG.dryRun) {
    log('INFO', `[DRY RUN] Would execute: ${market.question} - ${side} $${amount}`);
    return { 
      success: true, 
      dryRun: true,
      marketId: market.id,
      side,
      amount
    };
  }

  if (!CONFIG.bankrApiKey) {
    log('ERROR', 'BANKR_API_KEY not configured');
    return { success: false, error: 'BANKR_API_KEY not configured' };
  }

  try {
    // Step 1: Submit prompt to Bankr
    const prompt = `Place a ${side.includes('YES') ? 'YES' : 'NO'} bet of $${amount} on Polymarket market "${market.question}" (Market ID: ${market.id})`;
    
    log('INFO', 'Submitting to Bankr', { prompt });
    
    const submitResponse = await axios.post(`${bankrApiUrl}/agent/prompt`, {
      prompt: prompt
    }, {
      headers: {
        'Authorization': `Bearer ${CONFIG.bankrApiKey}`,
        'Content-Type': 'application/json'
      },
      timeout: 30000
    });

    if (!submitResponse.data.success) {
      return { 
        success: false, 
        error: submitResponse.data.error || 'Failed to submit job'
      };
    }

    const jobId = submitResponse.data.jobId;
    const threadId = submitResponse.data.threadId;
    log('INFO', 'Bankr job submitted', { jobId, threadId });

    // Step 2: Poll for result (every 60 seconds, max 15 minutes)
    let attempts = 0;
    const maxAttempts = 15; // 15 * 60 seconds = 15 minutes
    const startTime = Date.now();
    
    log('INFO', `Bankr job ${jobId} - starting poll (max ${maxAttempts} attempts, 15min timeout)`);
    
    while (attempts < maxAttempts) {
      const elapsedSec = Math.round((Date.now() - startTime) / 1000);
      log('INFO', `Bankr job ${jobId} still pending — attempt ${attempts + 1}/${maxAttempts} (${elapsedSec}s elapsed)`);
      await new Promise(resolve => setTimeout(resolve, 60000)); // Wait 60 seconds
      
      const statusResponse = await axios.get(`${bankrApiUrl}/agent/job/${jobId}`, {
        headers: {
          'Authorization': `Bearer ${CONFIG.bankrApiKey}`
        },
        timeout: 10000
      });

      const status = statusResponse.data;
      log('INFO', `Bankr job ${jobId} status: ${status.status}`, { 
        attempt: attempts + 1,
        elapsedSec,
        statusDetails: status.statusUpdates?.[status.statusUpdates?.length - 1]?.message || 'no details'
      });

      if (status.status === 'completed') {
        log('INFO', `Bankr job ${jobId} completed successfully`, { 
          marketId: market.id, 
          elapsedSec,
          response: status.response?.substring(0, 200) || 'no response text'
        });
        return { 
          success: true, 
          data: status,
          jobId: jobId,
          threadId: threadId,
          response: status.response,
          elapsedSec
        };
      }

      if (status.status === 'failed') {
        log('ERROR', `Bankr job ${jobId} failed`, { error: status.error, response: status.response });
        return { 
          success: false, 
          error: status.error || 'Job failed',
          jobId: jobId,
          response: status.response
        };
      }

      if (status.status === 'cancelled') {
        log('WARN', `Bankr job ${jobId} was cancelled`);
        return { 
          success: false, 
          error: 'Job was cancelled',
          jobId: jobId
        };
      }

      attempts++;
    }

    // Timeout
    const totalElapsed = Math.round((Date.now() - startTime) / 1000);
    log('ERROR', `Bankr job ${jobId} timed out after ${totalElapsed}s (${maxAttempts} attempts)`);
    return { 
      success: false, 
      error: `Timeout waiting for Bankr job completion (${Math.round(totalElapsed/60)} minutes)`,
      jobId: jobId,
      elapsedSec: totalElapsed
    };

  } catch (err) {
    log('ERROR', 'Bankr execution failed', err.response?.data || err.message);
    return { success: false, error: err.response?.data?.error || err.response?.data?.message || err.message };
  }
}

// Check risk limits
function checkRiskLimits(state, tradeSize) {
  // Reset daily counters if new day
  const today = new Date().toISOString().split('T')[0];
  if (state.lastTradeDate !== today) {
    state.dailyTrades = 0;
    state.dailyPnl = 0;
    state.lastTradeDate = today;
    state.stopLossHit = false;
    log('INFO', 'New day - reset daily counters');
  }

  // Check stop loss
  if (state.stopLossHit) {
    return { allowed: false, reason: 'Stop loss hit for today' };
  }

  // Check daily loss cap (-20%)
  if (state.dailyPnl < -40) { // Assuming $200 bankroll, 20% = $40
    state.stopLossHit = true;
    return { allowed: false, reason: 'Daily loss cap hit' };
  }

  // Check max positions
  const openPositions = state.positions.filter(p => p.status === 'open');
  if (openPositions.length >= 3) {
    return { allowed: false, reason: 'Max positions reached (3)' };
  }

  // Check daily trade limit
  if (state.dailyTrades >= 5) {
    return { allowed: false, reason: 'Daily trade limit reached (5)' };
  }

  // Check trade size
  if (tradeSize > CONFIG.maxTrade) {
    return { allowed: false, reason: `Trade size ${tradeSize} > max ${CONFIG.maxTrade}` };
  }

  return { allowed: true };
}

// Main scan function
async function scan() {
  log('INFO', `Starting edge scan... [${new Date().toISOString()}]`);
  
  const state = loadState();
  const opportunities = [];
  
  for (const market of MARKETS) {
    const [forecast, data] = await Promise.all([
      getForecast(market.city),
      getMarketData(market.id)
    ]);
    
    if (!forecast || !data) continue;
    
    const midPrice = (parseFloat(data.bestBid || 0) + parseFloat(data.bestAsk || 1)) / 2;
    const { edge, forecastProb, direction, confidence } = calcEdge(forecast, market, midPrice);
    
    const edgePercent = Math.round(edge * 100);
    const confidencePercent = Math.round(confidence * 100);
    
    // Check thresholds
    if (edgePercent >= CONFIG.minEdge && confidencePercent >= CONFIG.minConfidence) {
      // Check if we already traded this recently
      const lastTrade = state.positions.find(p => p.marketId === market.id && p.status === 'open');
      if (lastTrade) {
        log('INFO', `Skipping ${market.question} - already have position`);
        continue;
      }
      
      // Calculate recommended size
      const recommendedSize = edgePercent >= 30 ? 10 : edgePercent >= 25 ? 7 : 5;
      
      opportunities.push({
        market: market.question,
        id: market.id,
        edge: edgePercent,
        confidence: confidencePercent,
        forecast: forecast.max.toFixed(1),
        marketProb: Math.round(midPrice * 100),
        direction,
        recommendedSize: Math.min(recommendedSize, CONFIG.maxTrade),
        slug: data.slug
      });
    }
  }
  
  opportunities.sort((a, b) => b.edge - a.edge);
  
  log('INFO', `Scan complete: ${opportunities.length} opportunities found`);
  
  if (opportunities.length === 0) {
    return { opportunities: [], executed: [] };
  }
  
  // Log opportunities
  log('INFO', 'Opportunities found:', opportunities.map(o => ({
    market: o.market,
    edge: o.edge,
    confidence: o.confidence
  })));
  
  // Execute trades for top opportunities
  const executed = [];
  
  for (const opp of opportunities.slice(0, 3)) { // Top 3
    // Check risk limits
    const riskCheck = checkRiskLimits(state, opp.recommendedSize);
    if (!riskCheck.allowed) {
      log('WARN', `Skipping ${opp.market} - risk check failed: ${riskCheck.reason}`);
      continue;
    }
    
    log('INFO', `Executing trade: ${opp.market}`, { edge: opp.edge, confidence: opp.confidence });
    
    const result = await executeViaBankr(
      { id: opp.id, question: opp.market },
      opp.recommendedSize,
      opp.direction
    );
    
    if (result.success) {
      executed.push({
        ...opp,
        txHash: result.data?.txHash || result.data?.orderId || 'pending',
        timestamp: new Date().toISOString()
      });
      
      // Update state
      state.positions.push({
        marketId: opp.id,
        market: opp.market,
        side: opp.direction,
        size: opp.recommendedSize,
        edge: opp.edge,
        status: 'open',
        timestamp: new Date().toISOString()
      });
      state.totalTrades++;
      state.dailyTrades++;
      
      // Send Telegram
      await sendTelegramAlert(
        `🎯 **Auto-Trade Executed**\n\n` +
        `${opp.market}\n` +
        `Edge: ${opp.edge}% | Confidence: ${opp.confidence}%\n` +
        `Size: $${opp.recommendedSize} | Side: ${opp.direction}\n` +
        `${CONFIG.dryRun ? '[DRY RUN]' : 'Via Bankr ✅'}`
      );
    } else {
      log('ERROR', `Trade failed for ${opp.market}`, result.error);
    }
    
    // Small delay between trades
    await new Promise(r => setTimeout(r, 2000));
  }
  
  saveState(state);
  
  // Send summary if we found opportunities
  if (opportunities.length > 0) {
    await sendTelegramAlert(
      `🌧️ **WeatherClaw Scan Summary**\n\n` +
      `Found ${opportunities.length} high-confidence edges\n` +
      `Executed: ${executed.length} trades\n` +
      `Total Trades Today: ${state.dailyTrades}\n\n` +
      `Top Edge: ${opportunities[0].edge}% - ${opportunities[0].market}`
    );
  }
  
  return { opportunities, executed };
}

// Main loop
async function main() {
  console.log('╔════════════════════════════════════════════════════════╗');
  console.log('║     🤖 WEATHERCLAW AUTO-TRADER DAEMON v2.0              ║');
  console.log('║     24/7 Edge Detection + Bankr Auto-Execution        ║');
  console.log('╚════════════════════════════════════════════════════════╝');
  console.log(`\nConfiguration:`);
  console.log(`  Min Edge: ${CONFIG.minEdge}%`);
  console.log(`  Min Confidence: ${CONFIG.minConfidence}%`);
  console.log(`  Max Trade: $${CONFIG.maxTrade}`);
  console.log(`  Check Interval: ${CONFIG.checkInterval / 60000} min`);
  console.log(`  Dry Run: ${CONFIG.dryRun}`);
  console.log(`  Mode: ${CONFIG.isDaemon ? 'DAEMON (24/7)' : 'ONE-TIME'}\n`);
  
  // Ensure log directory exists
  const logDir = path.dirname(LOG_FILE);
  if (!fs.existsSync(logDir)) {
    fs.mkdirSync(logDir, { recursive: true });
  }
  
  // Send startup notification
  await sendTelegramAlert(
    `🤖 **WeatherClaw Auto-Trader Started**\n\n` +
    `Mode: ${CONFIG.isDaemon ? '24/7 Daemon' : 'One-time Scan'}\n` +
    `Edge Threshold: ${CONFIG.minEdge}%\n` +
    `Confidence Threshold: ${CONFIG.minConfidence}%\n` +
    `Dry Run: ${CONFIG.dryRun ? 'YES' : 'NO'}`
  );
  
  if (CONFIG.isDaemon) {
    log('INFO', 'Starting daemon mode...');
    
    // Run immediately
    await scan();
    
    // Then schedule
    setInterval(async () => {
      try {
        await scan();
      } catch (err) {
        log('ERROR', 'Scan error', err.message);
      }
    }, CONFIG.checkInterval);
    
    log('INFO', `Daemon running - next scan in ${CONFIG.checkInterval / 60000} minutes`);
    
    // Keep process alive
    process.stdin.resume();
    
    // Handle graceful shutdown
    process.on('SIGINT', async () => {
      log('INFO', 'Shutting down...');
      await sendTelegramAlert('🛑 **WeatherClaw Auto-Trader Stopped**');
      process.exit(0);
    });
    
  } else {
    // One-time scan
    const result = await scan();
    console.log('\n📊 Results:', JSON.stringify(result, null, 2));
    process.exit(0);
  }
}

enforceLegacyAutotraderGuard();

main().catch(err => {
  log('FATAL', 'Main error', err.message);
  console.error(err);
  process.exit(1);
});
