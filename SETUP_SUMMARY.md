# WeatherClaw Setup Summary - 2026-02-12

## ✅ Completed

### 1. Dashboard (WebSocket Real-Time)
**Location:** `/home/perry/clawd/WEATHER_TRADER/dashboard/`

**Files Created:**
- `server.js` - WebSocket server with live data feeds
- `index.html` - Full UI with 7 sections
- `style.css` - Dark theme, responsive design
- `package.json` - Dependencies

**Features:**
- ✅ Real-time edge detection chart (Chart.js)
- ✅ Live market feed
- ✅ Position tracking with P&L
- ✅ Trade history table
- ✅ Alert panel (triggers on edge >20%)
- ✅ Manual trade override
- ✅ Live log tailing
- ✅ **Working command buttons** (quick-edge, enhanced-eval, clob-scan, auto-scan)

**To Start:**
```bash
cd /home/perry/clawd/WEATHER_TRADER/dashboard
npm start
# Open http://localhost:3000
```

### 2. Working Commands Identified

| Command | Purpose | Status |
|---------|---------|--------|
| `node quick-edge.js` | Fast edge scan (15 markets) | ✅ Works |
| `node enhanced-eval.js` | Detailed analysis (Buenos Aires, London) | ✅ Works |
| `node scripts/clob-trader.js --scan` | Full market scan | ✅ Works |
| `node scripts/telegram-commands.js` | Telegram bot | ✅ Works |
| `node auto-trader.js` | Autonomous trading | ✅ Works |

**Broken/Deprecated:**
- `src/weather-trader.js` - Uses old pipeline
- `scripts/trade-executor.sh` - References missing scripts
- Most scripts in `scripts/` that depend on CLOB (VPN failed)

### 3. Configuration Updated

**`config/thresholds.json`:**
- Min Edge: 20% ✅
- Min Confidence: 80% ✅ (updated from 70%)
- Execution Provider: Bankr ✅

**`.env`:**
- EXECUTION_PROVIDER=bankr ✅
- BANKR_API_KEY=your_bankr_api_key_here ⚠️ (needs real key)

### 4. Bankr Integration

**Files Updated:**
- `scripts/bankr-executor.js` - Created for trade execution
- `scripts/trade-executor.sh` - Updated to route to Bankr
- `src/bankr-executor.js` - Core Bankr API functions

## ⚠️ Still Needed

### 1. Bankr API Key
You need to provide your real Bankr API key:

```bash
# Option 1: Update .env file
export BANKR_API_KEY="your_actual_api_key_here"

# Option 2: Set in environment
export BANKR_API_KEY="your_actual_api_key_here"
```

### 2. Telegram Bot Setup
For alerts, you need:
- Bot token from @BotFather
- Your chat ID

```bash
export TELEGRAM_BOT_TOKEN="your_bot_token"
export TELEGRAM_CHAT_ID="your_chat_id"
```

### 3. 24/7 Cron Job
The automated scanning needs to be set up. Options:

**Option A: Cron job (preferred)**
```bash
# Add to crontab
crontab -e

# Add this line for every 30 minutes:
*/30 * * * * cd /home/perry/clawd/WEATHER_TRADER && node quick-edge.js >> logs/cron-edge.log 2>&1
```

**Option B: PM2 (process manager)**
```bash
npm install -g pm2
pm2 start dashboard/server.js --name weatherclaw-dashboard
pm2 start auto-trader.js --name weatherclaw-trader
pm2 save
pm2 startup
```

**Option C: Systemd service**
See `weatherclaw.service` template below.

### 4. Auto-Trade Decision
Currently configured for **alerts only** - it will notify you when edge >20% but won't auto-trade.

To enable auto-trading:
1. Confirm Bankr API key is working
2. Set `DRY_RUN=false` in environment
3. Test with small amount first ($1-2)

## 🚀 Quick Start Commands

```bash
# 1. Start dashboard
cd /home/perry/clawd/WEATHER_TRADER/dashboard && npm start

# 2. Run manual scan
node quick-edge.js

# 3. Run detailed analysis
node enhanced-eval.js

# 4. Full market scan
node scripts/clob-trader.js --scan

# 5. Check positions
node scripts/telegram-commands.js status $TELEGRAM_USER_ID
```

## 📊 Dashboard Sections

1. **Edge Detection Chart** - Historical edge % over time
2. **Live Market Feed** - Real-time market data
3. **Alert Panel** - 🔔 Telegram alerts when edge ≥20%
4. **Position Tracking** - Current exposure, P&L, risk
5. **Trade History** - Past trades with outcomes
6. **Working Commands** - Buttons to run working scripts
7. **Manual Override** - Place trades manually
8. **Live Logs** - Real-time log output

## 🔧 Systemd Service Template

Create `/etc/systemd/system/weatherclaw.service`:

```ini
[Unit]
Description=WeatherClaw Dashboard
After=network.target

[Service]
Type=simple
User=perry
WorkingDirectory=/home/perry/clawd/WEATHER_TRADER/dashboard
ExecStart=/usr/bin/node server.js
Restart=always
RestartSec=10
Environment=BANKR_API_KEY=your_key_here
Environment=TELEGRAM_BOT_TOKEN=your_token_here
Environment=TELEGRAM_CHAT_ID=your_chat_id_here

[Install]
WantedBy=multi-user.target
```

Enable:
```bash
sudo systemctl enable weatherclaw
sudo systemctl start weatherclaw
```

## 📝 Next Steps

1. **Provide Bankr API key** - Essential for trading
2. **Set up Telegram bot** - For alerts
3. **Choose 24/7 method** - Cron, PM2, or systemd
4. **Test dashboard** - Visit http://localhost:3000
5. **Run first scan** - Click "Quick Edge Scan" button
6. **Verify alerts** - Check Telegram notifications

## 🆘 Troubleshooting

**Dashboard won't start:**
```bash
cd dashboard
npm install  # Reinstall dependencies
```

**Scripts not working:**
```bash
# Check Node version
node --version  # Should be v18+

# Check dependencies
npm list axios dotenv
```

**Bankr not working:**
```bash
# Test Bankr API
curl -H "Authorization: Bearer $BANKR_API_KEY" \
  https://api.bankr.bot/v1/status
```

---
*Setup by WeatherClaw - 2026-02-12*
