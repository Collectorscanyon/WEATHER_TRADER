#!/usr/bin/env node
/**
 * weather-trader.js — WeatherClaw Full Pipeline
 * 
 * Chains: Market Scan → Forecast Fetch → Edge Calc → Trade Execute
 * 
 * Usage:
 *   node weather-trader.js                  # Full pipeline (dry run by default)
 *   node weather-trader.js --live           # Live trading
 *   node weather-trader.js --scan-only      # Just scan markets
 *   node weather-trader.js --status         # Show positions & P/L
 *   DRY_RUN=false node weather-trader.js    # Live via env
 */

const { execSync, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

// Paths
const ROOT = path.join(__dirname, '..');
const SCRIPTS = path.join(ROOT, 'scripts');
const CONFIG_PATH = path.join(ROOT, 'config', 'thresholds.json');
const DEFAULT_STATE_DIR = fs.existsSync('/state') ? '/state' : path.join(ROOT, 'state');
let STATE_DIR = process.env.WEATHERCLAW_STATE_DIR || process.env.STATE_DIR || DEFAULT_STATE_DIR;
const LOG_DIR = process.env.WEATHERCLAW_LOG_DIR || process.env.LOG_DIR || path.join(ROOT, 'logs');
const POSITIONS_PATH = path.join(STATE_DIR, 'positions.json');
const HISTORY_PATH = path.join(STATE_DIR, 'trade-history.json');

// Ensure dirs exist
[STATE_DIR, LOG_DIR].forEach(d => {
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
});

// Load config
let config;
try {
  config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
} catch (err) {
  console.error(`Failed to load config: ${err.message}`);
  process.exit(1);
}

// Load state
function loadJSON(filepath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filepath, 'utf8'));
  } catch {
    return fallback;
  }
}

function saveJSON(filepath, data) {
  fs.writeFileSync(filepath, JSON.stringify(data, null, 2) + '\n');
}

// Logging
const today = new Date().toISOString().split('T')[0];
const LOG_FILE = path.join(LOG_DIR, `${today}.log`);

function log(level, msg, data = null) {
  const ts = new Date().toISOString();
  const entry = `[${ts}] [${level}] ${msg}${data ? ' ' + JSON.stringify(data) : ''}`;
  console.log(entry);
  fs.appendFileSync(LOG_FILE, entry + '\n');
}

// Risk checks
function checkRisk(positions) {
  const totalExposure = positions.reduce((sum, p) => sum + (p.sizeUSD || 0), 0);
  const openCount = positions.filter(p => p.status === 'open').length;

  if (openCount >= config.risk.maxConcurrentPositions) {
    return { ok: false, reason: `Max concurrent positions reached (${openCount}/${config.risk.maxConcurrentPositions})` };
  }

  // Check daily trade count
  const history = loadJSON(HISTORY_PATH, { trades: [] });
  const todayTrades = history.trades.filter(t =>
    t.timestamp && t.timestamp.startsWith(today)
  );
  if (todayTrades.length >= config.risk.maxDailyTrades) {
    return { ok: false, reason: `Max daily trades reached (${todayTrades.length}/${config.risk.maxDailyTrades})` };
  }

  return { ok: true, exposure: totalExposure, openPositions: openCount, tradesToday: todayTrades.length };
}

// Run a script and capture JSON output
function runScript(scriptPath, input = null, args = []) {
  try {
    const opts = {
      cwd: SCRIPTS,
      timeout: 60000,
      maxBuffer: 5 * 1024 * 1024,
      encoding: 'utf8',
    };
    if (input) {
      opts.input = typeof input === 'string' ? input : JSON.stringify(input);
    }
    const result = spawnSync('bash', [scriptPath, ...args], opts);
    if (result.error) throw result.error;
    if (result.stderr) log('WARN', `stderr from ${path.basename(scriptPath)}`, result.stderr.trim().slice(0, 200));
    const stdout = result.stdout.trim();
    if (!stdout) return null;
    return JSON.parse(stdout);
  } catch (err) {
    log('ERROR', `Script ${path.basename(scriptPath)} failed: ${err.message}`);
    return null;
  }
}

// Run edge-calc.js with node
function runEdgeCalc(input) {
  try {
    const result = spawnSync('node', [path.join(SCRIPTS, 'edge-calc.js')], {
      input: JSON.stringify(input),
      cwd: SCRIPTS,
      timeout: 30000,
      maxBuffer: 5 * 1024 * 1024,
      encoding: 'utf8',
    });
    if (result.error) throw result.error;
    const stdout = result.stdout.trim();
    if (!stdout) return null;
    return JSON.parse(stdout);
  } catch (err) {
    log('ERROR', `Edge calc failed: ${err.message}`);
    return null;
  }
}

// ─── Commands ───

async function scanOnly() {
  log('INFO', 'Starting market scan (scan-only mode)');
  const markets = runScript(path.join(SCRIPTS, 'polly-weather-scan.sh'));
  if (!markets || !markets.markets) {
    log('WARN', 'No markets returned from scan');
    return { markets: [], status: 'no_markets' };
  }
  log('INFO', `Found ${markets.markets.length} weather markets`);
  console.log(JSON.stringify(markets, null, 2));
  return markets;
}

async function scanTempDaily() {
  log('INFO', 'Starting daily temperature market scan (Grok strategy)');
  
  // 1. Scan for daily temp markets
  const markets = runScript(path.join(SCRIPTS, 'temp-daily-scanner.sh'));
  if (!markets || !markets.markets || markets.markets.length === 0) {
    log('INFO', 'No daily temperature markets found');
    return { markets: [], status: 'no_markets' };
  }
  log('INFO', `Found ${markets.markets.length} daily temperature markets`);
  
  // 2. Fetch forecasts for each airport
  const forecasts = runScript(path.join(SCRIPTS, 'openmeteo-forecast.sh'), markets);
  if (!forecasts || !forecasts.forecasts) {
    log('WARN', 'No forecast data retrieved');
    return { markets, forecasts: [], status: 'no_forecasts' };
  }
  log('INFO', `Retrieved forecasts for ${forecasts.forecasts.length} locations`);
  
  // 3. Calculate edge
  const edgeInput = { markets: markets.markets, forecasts: forecasts.forecasts };
  const edgeResults = runScript(path.join(SCRIPTS, 'temp-edge-calc.js'), edgeInput);
  
  if (!edgeResults || edgeResults.opportunities.length === 0) {
    log('INFO', 'No temperature opportunities above 15% threshold');
    return { markets, forecasts, opportunities: 0, status: 'no_opportunities' };
  }
  
  log('INFO', `Found ${edgeResults.opportunities.length} temperature opportunities`);
  
  // 4. Connect to CLOB WebSocket for real-time pricing
  const tokenIds = edgeResults.opportunities.map(o => o.tokenId).filter(Boolean);
  if (tokenIds.length > 0) {
    log('INFO', 'Connecting to CLOB WebSocket for real-time pricing...');
    // WebSocket runs separately - would integrate here for live trading
  }
  
  console.log(JSON.stringify(edgeResults, null, 2));
  return edgeResults;
}

async function showStatus() {
  const positions = loadJSON(POSITIONS_PATH, { positions: [] });
  const history = loadJSON(HISTORY_PATH, { trades: [] });
  const risk = checkRisk(positions.positions);

  const status = {
    timestamp: new Date().toISOString(),
    positions: positions.positions,
    risk,
    todayTrades: history.trades.filter(t => t.timestamp && t.timestamp.startsWith(today)).length,
    totalTrades: history.trades.length,
    config: {
      minEdge: config.trading.minEdgePercent + '%',
      maxBet: config.trading.maxBetPercent + '%',
      stopLoss: config.trading.stopLossPercent + '%',
      dryRun: config.execution.dryRun,
    }
  };

  console.log(JSON.stringify(status, null, 2));
  return status;
}

async function fullPipeline(live = false) {
  const dryRun = live ? false : (process.env.DRY_RUN !== 'false' && config.execution.dryRun !== false);
  log('INFO', `Starting full pipeline (${dryRun ? 'DRY RUN' : 'LIVE'})`, { dryRun });

  // 1. Risk check
  const positions = loadJSON(POSITIONS_PATH, { positions: [] });
  const risk = checkRisk(positions.positions);
  if (!risk.ok) {
    log('WARN', `Risk check failed: ${risk.reason}`);
    console.log(JSON.stringify({ status: 'halted', reason: risk.reason }));
    return;
  }
  log('INFO', 'Risk check passed', risk);

  // 2. Scan markets
  log('INFO', 'Step 1/4: Scanning Polymarket for weather markets...');
  const marketData = runScript(path.join(SCRIPTS, 'polly-weather-scan.sh'));
  if (!marketData || !marketData.markets || marketData.markets.length === 0) {
    log('INFO', 'No weather markets found. Pipeline complete.');
    console.log(JSON.stringify({ status: 'complete', markets: 0, opportunities: 0 }));
    return;
  }
  log('INFO', `Found ${marketData.markets.length} weather markets`);

  // 3. Fetch forecasts for market locations
  const locations = [...new Set(marketData.markets.map(m => m.location).filter(Boolean))];
  log('INFO', `Step 2/4: Fetching forecasts for ${locations.length} locations...`, { locations });

  let forecastData;
  if (locations.length > 0) {
    forecastData = runScript(path.join(SCRIPTS, 'noaa-fetch.sh'), null, locations);
  }
  if (!forecastData || !forecastData.forecasts || forecastData.forecasts.length === 0) {
    log('WARN', 'No forecast data retrieved. Attempting with default cities...');
    forecastData = runScript(path.join(SCRIPTS, 'noaa-fetch.sh'));
  }
  if (!forecastData || !forecastData.forecasts) {
    log('ERROR', 'Failed to fetch any forecast data. Aborting.');
    return;
  }
  log('INFO', `Got forecasts for ${forecastData.forecasts.length} locations`);

  // 4. Calculate edge
  log('INFO', 'Step 3/4: Calculating edge...');
  const edgeInput = {
    markets: marketData.markets,
    forecasts: forecastData.forecasts,
  };
  const edgeResults = runEdgeCalc(edgeInput);
  if (!edgeResults) {
    log('ERROR', 'Edge calculation failed. Aborting.');
    return;
  }
  log('INFO', `Edge calc complete`, edgeResults.summary);

  if (edgeResults.opportunities.length === 0) {
    log('INFO', 'No opportunities found above threshold. Pipeline complete.');
    console.log(JSON.stringify({
      status: 'complete',
      markets: marketData.markets.length,
      opportunities: 0,
      skipped: edgeResults.skipped.length,
      summary: edgeResults.summary,
    }, null, 2));
    return;
  }

  log('INFO', `Found ${edgeResults.opportunities.length} opportunities!`);
  edgeResults.opportunities.forEach(opp => {
    log('INFO', `  → ${opp.marketTitle}: edge=${opp.edge.percent}% side=${opp.edge.direction} size=$${opp.trade.suggestedSizeUSD}`);
  });

  // 5. Execute trades
  log('INFO', `Step 4/4: Executing trades (${dryRun ? 'DRY RUN' : 'LIVE'})...`);
  const execEnv = { ...process.env, DRY_RUN: dryRun.toString() };
  let execResults;
  try {
    const result = spawnSync('bash', [path.join(SCRIPTS, 'trade-executor.sh')], {
      input: JSON.stringify(edgeResults),
      cwd: SCRIPTS,
      timeout: 120000,
      maxBuffer: 5 * 1024 * 1024,
      encoding: 'utf8',
      env: execEnv,
    });
    if (result.stdout.trim()) {
      execResults = JSON.parse(result.stdout.trim());
    }
  } catch (err) {
    log('ERROR', `Trade execution failed: ${err.message}`);
  }

  // 6. Update state
  if (execResults && execResults.executed) {
    const history = loadJSON(HISTORY_PATH, { trades: [] });
    execResults.executed.forEach(trade => {
      history.trades.push(trade);
      if (trade.status === 'success' || trade.status === 'simulated') {
        positions.positions.push({
          marketId: trade.marketId,
          marketTitle: trade.marketTitle,
          action: trade.action,
          sizeUSD: trade.sizeUSD,
          edgePercent: trade.edgePercent,
          entryTime: trade.timestamp,
          txHash: trade.transactionHash,
          status: dryRun ? 'simulated' : 'open',
        });
      }
    });
    saveJSON(HISTORY_PATH, history);
    saveJSON(POSITIONS_PATH, positions);
    log('INFO', 'State updated', { newPositions: execResults.executed.length });
  }

  // Final summary
  const summary = {
    status: 'complete',
    dryRun,
    timestamp: new Date().toISOString(),
    marketsScanned: marketData.markets.length,
    locationsChecked: forecastData.forecasts.length,
    opportunities: edgeResults.opportunities.length,
    tradesExecuted: execResults ? execResults.executed.length : 0,
    summary: edgeResults.summary,
  };
  log('INFO', 'Pipeline complete', summary);
  console.log(JSON.stringify(summary, null, 2));
}

// ─── CLI ───

const args = process.argv.slice(2);

if (args.includes('--scan-only')) {
  scanOnly();
} else if (args.includes('--temp-daily')) {
  scanTempDaily();
} else if (args.includes('--status')) {
  showStatus();
} else if (args.includes('--help') || args.includes('-h')) {
  console.log(`
WeatherClaw Trading Pipeline

Usage:
  node weather-trader.js                  Full pipeline (dry run)
  node weather-trader.js --live           Full pipeline (live trading)
  node weather-trader.js --scan-only      Scan markets only
  node weather-trader.js --temp-daily     Scan daily temperature markets (Grok strategy)
  node weather-trader.js --status         Show positions & risk status

Environment:
  DRY_RUN=false                           Enable live trading via env
  BANKR_API_URL=http://...                Override Bankr endpoint
`);
} else {
  fullPipeline(args.includes('--live'));
}
