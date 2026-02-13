#!/usr/bin/env node
/**
 * weatherclaw-telegram.js - Telegram command handler for WeatherClaw
 * 
 * Commands:
 * /weather status    - Show positions, P&L, risk limits
 * /weather scan      - Scan for weather markets now
 * /weather dryrun    - Full pipeline test (no real trades)
 * /weather trade     - LIVE TRADING - execute with edge
 * /weather positions - List open trades
 * /weather halt      - Emergency stop all trading
 * /weather config    - Show current thresholds
 */

const { spawn } = require('child_process');
const path = require('path');

const WORKSPACE = '/home/perry/clawd/WEATHER_TRADER';
const SCRIPT = path.join(WORKSPACE, 'src/weather-trader.js');

function runCommand(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn('node', [SCRIPT, ...args], {
      cwd: WORKSPACE,
      env: { ...process.env, DRY_RUN: args.includes('--live') ? 'false' : 'true' }
    });

    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', (data) => stdout += data.toString());
    proc.stderr.on('data', (data) => stderr += data.toString());

    proc.on('close', (code) => {
      // Find the last JSON object in stdout
      const lines = stdout.trim().split('\n');
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i].trim();
        if (line.startsWith('{') && line.endsWith('}')) {
          try {
            resolve(JSON.parse(line));
            return;
          } catch {}
        }
      }
      resolve({ error: 'No JSON found', stdout: stdout.slice(-500), stderr: stderr.slice(-200) });
    });

    proc.on('error', (err) => resolve({ error: err.message }));
  });
}

function formatStatus(data) {
  if (data.error) return `❌ Error: ${data.error}`;
  
  return `🌤️ **WeatherClaw Status**

📊 **Risk Check:** ${data.risk?.ok ? '✅ PASS' : '❌ HALTED'}
💰 **Exposure:** $${data.risk?.exposure || 0} | **Open:** ${data.risk?.openPositions || 0} positions
📈 **Trades Today:** ${data.todayTrades || 0} | **Total:** ${data.totalTrades || 0}

⚙️ **Config:**
• Min Edge: ${data.config?.minEdge || '20%'}
• Max Bet: ${data.config?.maxBet || '10%'}
• Stop Loss: ${data.config?.stopLoss || '20%'}
• Mode: ${data.config?.dryRun === false ? '🔴 LIVE' : '🟡 DRY RUN'}

_Last updated: ${new Date(data.timestamp).toLocaleTimeString()}_`;
}

function formatScan(data) {
  if (data.error) return `❌ Scan failed: ${data.error}`;
  if (!data.markets || data.markets.length === 0) {
    return `🌤️ **Weather Scan Complete**

No weather markets found on Polymarket right now.

_Tip: Weather markets are seasonal. Check back during extreme weather events._`;
  }
  
  let msg = `🌤️ **Weather Scan Complete**\n\n📊 **Found ${data.markets.length} weather markets:**\n\n`;
  data.markets.slice(0, 5).forEach(m => {
    const prob = m.impliedProbability || 50;
    msg += `• **${m.title?.substring(0, 50)}${m.title?.length > 50 ? '...' : ''}**\n`;
    msg += `  📍 ${m.location || 'Unknown'} | 🎯 ${prob}% implied | 💰 $${Math.round(m.volume || 0).toLocaleString()} vol\n\n`;
  });
  
  msg += `\n_Run \`/weather dryrun\` to check for trading edge._`;
  return msg;
}

function formatTrade(data) {
  if (data.error) return `❌ Trade execution failed: ${data.error}`;

  const dryRun = data.dryRun !== false;
  const mode = dryRun ? '🟡 DRY RUN' : '🔴 LIVE TRADES';
  const strategy = data.summary?.strategy || 'batch_top_3';

  let msg = `🌤️ **WeatherClaw Trading Complete - ${mode}**\n\n`;
  msg += `📊 **Markets Scanned:** ${data.marketsScanned || 0}\n`;
  msg += `🎯 **Opportunities Found:** ${data.opportunities || 0}\n`;
  msg += `💰 **Trades Executed:** ${data.tradesExecuted || 0} (top 3 edge)\n\n`;

  if (data.summary?.totalEdgeAvailable) {
    msg += `📈 **Total Edge Available:** ${data.summary.totalEdgeAvailable}%\n\n`;
  }

  msg += `_${dryRun ? 'No real trades made. Use /weather trade for live execution.' : 'Live trades executed! Check positions with /weather positions'}_`;

  return msg;
}

function formatConfig() {
  return `🌤️ **WeatherClaw Config**

**Risk Thresholds:**
• Min Edge: 20% (forecast - market implied)
• Max Bet: 10% of wallet per trade
• Stop Loss: 20% drawdown = halt
• Max Positions: 3 concurrent
• Max Daily Trades: 5

**APIs:**
• Polymarket (markets)
• Open-Meteo (forecasts)
• wttr.in (backup weather)
• Bankr (trade execution)

_See \`/home/perry/clawd/WEATHER_TRADER/config/thresholds.json\`_`;
}

async function main() {
  const command = process.argv[2];

  switch (command) {
    case 'status': {
      const data = await runCommand(['--status']);
      console.log(formatStatus(data));
      break;
    }
    case 'scan': {
      const data = await runCommand(['--scan-only']);
      console.log(formatScan(data));
      break;
    }
    case 'dryrun': {
      console.log('🌤️ **Running dry run...**\n');
      const data = await runCommand([]);  // Default is dry run
      console.log(formatTrade(data));
      break;
    }
    case 'trade': {
      console.log('🔴 **EXECUTING LIVE TRADES...**\n');
      const data = await runCommand(['--live']);
      console.log(formatTrade(data));
      break;
    }
    case 'config':
      console.log(formatConfig());
      break;
    default:
      console.log(`🌤️ **WeatherClaw Commands**

/weather status    - Positions, P&L, risk limits
/weather scan      - Scan Polymarket for weather markets  
/weather dryrun    - Test full pipeline (no trades)
/weather trade     - 🔴 LIVE TRADING
/weather config    - Show thresholds & settings

_WeatherClaw finds edge between forecast models and prediction market odds._`);
  }
}

main();
