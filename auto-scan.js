#!/usr/bin/env node
/**
 * WeatherClaw Auto-Scan with Telegram Alerts
 * Runs quick-edge.js and sends Telegram alerts when edges are found
 */

const { execSync } = require('child_process');
const path = require('path');

const ROOT = path.join(__dirname, '.');
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '8540594069:AAGhgftM8lWoLMyeAh3l_Dx4Ph2DrZon0cA';
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID || '6166335177';

function sendTelegramAlert(message) {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) {
    console.log('Telegram not configured, logging only:');
    console.log(message);
    return;
  }

  try {
    const https = require('https');
    const data = JSON.stringify({
      chat_id: TELEGRAM_CHAT_ID,
      text: message,
      parse_mode: 'Markdown'
    });

    const options = {
      hostname: 'api.telegram.org',
      port: 443,
      path: `/bot${TELEGRAM_BOT_TOKEN}/sendMessage`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': data.length
      }
    };

    const req = https.request(options, (res) => {
      console.log('Telegram alert sent:', res.statusCode);
    });

    req.on('error', (e) => {
      console.error('Telegram alert failed:', e.message);
    });

    req.write(data);
    req.end();
  } catch (err) {
    console.error('Failed to send Telegram alert:', err.message);
  }
}

function runScan() {
  console.log('╔════════════════════════════════════════════════════════╗');
  console.log('║  🌧️  WEATHERCLAW AUTO-SCAN - ' + new Date().toLocaleString());
  console.log('╚════════════════════════════════════════════════════════╝\n');

  try {
    const output = execSync('node quick-edge.js', {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 60000
    });

    console.log(output);

    // Parse for edges >= 20%
    const edges = [];
    const lines = output.split('\n');
    
    for (const line of lines) {
      const match = line.match(/(\d+)% EDGE/);
      if (match) {
        const edge = parseInt(match[1]);
        if (edge >= 20) {
          edges.push({ edge, line: line.trim() });
        }
      }
    }

    if (edges.length > 0) {
      console.log(`\n✅ Found ${edges.length} opportunities with edge ≥20%!`);
      
      const topEdge = edges[0];
      const alertMessage = `🌧️ **WeatherClaw Alert**\n\n` +
        `Found ${edges.length} opportunities with edge ≥20%!\n\n` +
        `Top edge: ${topEdge.edge}%\n` +
        `\nDashboard: http://localhost:3000\n` +
        `\n_Run: cd /home/perry/clawd/WEATHER_TRADER && node quick-edge.js_`;

      sendTelegramAlert(alertMessage);
      
      // Also log to file
      const fs = require('fs');
      const logDir = path.join(ROOT, 'logs');
      if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });
      
      const logFile = path.join(logDir, `alerts-${new Date().toISOString().split('T')[0]}.log`);
      fs.appendFileSync(logFile, `[${new Date().toISOString()}] ALERT: ${edges.length} edges found\n`);
      
    } else {
      console.log('\n❌ No edges ≥20% found this scan.');
    }

  } catch (err) {
    console.error('Scan failed:', err.message);
    sendTelegramAlert(`⚠️ WeatherClaw scan failed: ${err.message}`);
  }
}

// Run immediately if called directly
if (require.main === module) {
  runScan();
}

module.exports = { runScan, sendTelegramAlert };
