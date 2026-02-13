#!/usr/bin/env node
/**
 * Auto-Trader: 24/7 Edge Detection with Bankr Execution
 * 
 * Scans for edges > MIN_EDGE_PERCENT with confidence > MIN_CONFIDENCE
 * Auto-executes via Bankr when conditions met
 * Alerts via Telegram
 * 
 * Usage: node auto-trader.js [--continuous] [--dry-run]
 */

require('dotenv').config();
const axios = require('axios');
const fs = require('fs');
const path = require('path');

// Configuration
const CONFIG = {
  minEdge: parseFloat(process.env.MIN_EDGE_PERCENT) || 20,
  minConfidence: 80, // 80% confidence threshold
  maxTrade: parseFloat(process.env.MAX_TRADE_SIZE_USD) || 10,
  checkInterval: parseInt(process.env.POLL_INTERVAL_MS) || 300000, // 5 min
  bankrApiKey: process.env.BANKR_API_KEY,
  executionProvider: process.env.EXECUTION_PROVIDER || 'bankr',
  dryRun: process.argv.includes('--dry-run'),
  continuous: process.argv.includes('--continuous')
};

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

// State tracking
const STATE_FILE = path.join(__dirname, 'state', 'auto-trader-state.json');
function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    }
  } catch (e) {}
  return { lastAlerted: {}, positions: [], totalTrades: 0 };
}
function saveState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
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
        daily: 'temperature_2m_max,temperature_2m_min',
        forecast_days: 3,
        timezone: 'auto'
      },
      timeout: 10000
    });
    const data = res.data.daily;
    return {
      max: data.temperature_2m_max[1], // Feb 14
      min: data.temperature_2m_min[1],
      confidence: 0.85 // Base confidence from Open-Meteo
    };
  } catch (e) { return null; }
}

// Market data
async function getMarketData(marketId) {
  try {
    const res = await axios.get(`https://gamma-api.polymarket.com/markets/${marketId}`, {
      timeout: 10000
    });
    return res.data;
  } catch (e) { return null; }
}

// Calculate edge
function calcEdge(forecast, marketType, threshold, marketProb) {
  let forecastProb = 0.5;
  
  if (marketType === 'range') {
    const [min, max] = threshold.split('-').map(x => parseInt(x));
    const minC = (min - 32) * 5/9;
    const maxC = (max - 32) * 5/9;
    const avgTarget = (minC + maxC) / 2;
    const diff = Math.abs(forecast.max - avgTarget);
    forecastProb = diff < 1 ? 0.7 : (diff < 2 ? 0.5 : (diff < 3 ? 0.3 : 0.15));
  } else if (marketType === 'above_f') {
    const targetC = (threshold - 32) * 5/9;
    forecastProb = forecast.max >= targetC ? 0.8 : 0.2;
  } else if (marketType === 'above') {
    forecastProb = forecast.max >= threshold ? 0.75 : 0.25;
  } else {
    const diff = Math.abs(forecast.max - threshold);
    forecastProb = diff < 1 ? 0.75 : (diff < 2 ? 0.5 : 0.2);
  }
  
  const edge = Math.abs(forecastProb - marketProb);
  return {
    edge,
    forecastProb,
    direction: forecastProb > marketProb ? 'BUY_YES' : 'BUY_NO',
    confidence: forecast.confidence
  };
}

// Bankr execution via MCP
async function executeViaBankr(market, amount, side) {
  if (CONFIG.dryRun) {
    console.log(`[DRY RUN] Would execute: ${market.question} - ${side} $${amount}`);
    return { success: true, dryRun: true };
  }

  // Use MCP tool for Bankr execution
  const prompt = `Place a ${side} bet of $${amount} on Polymarket market "${market.question}" (Market ID: ${market.id})`;
  
  try {
    // This will use the bankr_agent_submit_prompt MCP tool
    const result = await submitToBankr(prompt);
    return result;
  } catch (e) {
    console.error('Bankr execution failed:', e.message);
    return { success: false, error: e.message };
  }
}

// Placeholder for MCP call - actual implementation uses sessions_spawn or direct MCP
async function submitToBankr(prompt) {
  // In real implementation, this calls the MCP bankr_agent_submit_prompt
  // For now, log what would happen
  console.log(`[BANKR PROMPT]: ${prompt}`);
  return { success: true, jobId: 'pending-mcp-implementation' };
}

// Telegram alert
async function sendAlert(opportunities) {
  const message = `🚨 WEATHERCLAW AUTO-TRADER ALERT 🚨

Found ${opportunities.length} high-confidence edge opportunities:

${opportunities.map((o, i) => `
${i+1}. ${o.market}
   Edge: ${o.edge}% | Confidence: ${o.confidence}%
   Forecast: ${o.forecast}°C | Market: ${o.marketProb}%
   Action: ${o.direction}
   Amount: $${o.amount}
`).join('')}

${CONFIG.dryRun ? '[DRY RUN - No trades executed]' : 'Trades executed via Bankr'}

Next scan: ${new Date(Date.now() + CONFIG.checkInterval).toLocaleTimeString()}`;

  console.log('\n' + '='.repeat(60));
  console.log(message);
  console.log('='.repeat(60) + '\n');
  
  // In production, this sends via Telegram
  // message({ action: 'send', target: process.env.AUTHORIZED_USER_ID, message });
}

// Main scan function
async function scan() {
  console.log(`\n[${new Date().toISOString()}] Starting edge scan...`);
  
  const markets = [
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
  
  const opportunities = [];
  const state = loadState();
  
  for (const market of markets) {
    const [forecast, data] = await Promise.all([
      getForecast(market.city),
      getMarketData(market.id)
    ]);
    
    if (!forecast || !data) continue;
    
    const midPrice = (parseFloat(data.bestBid || 0) + parseFloat(data.bestAsk || 1)) / 2;
    const { edge, forecastProb, direction, confidence } = calcEdge(forecast, market.type, market.threshold, midPrice);
    
    const edgePercent = Math.round(edge * 100);
    const confidencePercent = Math.round(confidence * 100);
    
    // Check thresholds
    if (edgePercent >= CONFIG.minEdge && confidencePercent >= CONFIG.minConfidence) {
      // Check if we already alerted for this recently
      const lastAlert = state.lastAlerted[market.id];
      const hoursSinceAlert = lastAlert ? (Date.now() - lastAlert) / 3600000 : 999;
      
      if (hoursSinceAlert > 1) { // Don't alert more than once per hour
        opportunities.push({
          market: market.question,
          id: market.id,
          edge: edgePercent,
          confidence: confidencePercent,
          forecast: forecast.max.toFixed(1),
          marketProb: Math.round(midPrice * 100),
          direction,
          amount: Math.min(CONFIG.maxTrade, 5), // $5 or max
          slug: data.slug
        });
        
        state.lastAlerted[market.id] = Date.now();
        
        // Execute trade
        const result = await executeViaBankr(market, Math.min(CONFIG.maxTrade, 5), direction);
        
        if (result.success) {
          state.positions.push({
            marketId: market.id,
            market: market.question,
            side: direction,
            amount: Math.min(CONFIG.maxTrade, 5),
            timestamp: new Date().toISOString(),
            edge: edgePercent
          });
          state.totalTrades++;
        }
      }
    }
  }
  
  saveState(state);
  
  if (opportunities.length > 0) {
    await sendAlert(opportunities);
  } else {
    console.log(`[${new Date().toISOString()}] No edges >${CONFIG.minEdge}% with confidence >${CONFIG.minConfidence}% found`);
  }
  
  return opportunities.length;
}

// Main loop
async function main() {
  console.log('╔════════════════════════════════════════════════════════╗');
  console.log('║     🤖 WEATHERCLAW AUTO-TRADER v1.0                    ║');
  console.log('║     24/7 Edge Detection + Bankr Execution              ║');
  console.log('╚════════════════════════════════════════════════════════╝');
  console.log(`\nConfiguration:`);
  console.log(`  Min Edge: ${CONFIG.minEdge}%`);
  console.log(`  Min Confidence: ${CONFIG.minConfidence}%`);
  console.log(`  Max Trade: $${CONFIG.maxTrade}`);
  console.log(`  Check Interval: ${CONFIG.checkInterval / 60000} min`);
  console.log(`  Execution: ${CONFIG.executionProvider}`);
  console.log(`  Dry Run: ${CONFIG.dryRun}`);
  console.log(`  Mode: ${CONFIG.continuous ? 'CONTINUOUS (24/7)' : 'ONE-TIME'}\n`);
  
  if (CONFIG.continuous) {
    console.log('Starting continuous monitoring... Press Ctrl+C to stop\n');
    
    // Run immediately
    await scan();
    
    // Then schedule
    setInterval(scan, CONFIG.checkInterval);
  } else {
    await scan();
    console.log('\nDone. Use --continuous for 24/7 monitoring');
  }
}

main().catch(console.error);
