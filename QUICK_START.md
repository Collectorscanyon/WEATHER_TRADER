# ✅ WeatherClaw Setup Complete!

## 🎉 What's Now Working

### 1. Dashboard (http://localhost:3000)
All buttons now functional:
- ✅ **Quick Edge Scan** - Finds edges ≥20%, outputs clickable results
- ✅ **Enhanced Eval** - Detailed temperature market analysis  
- ✅ **CLOB Trader Scan** - Full market discovery
- ✅ **Auto Scan + Alert** - Scan with Telegram notifications

### 2. Click-to-Trade Feature
- Run Quick Edge Scan → Results appear in dashboard
- Click any market card → Auto-fills Manual Trade form with:
  - Market ID, Title, Edge %, Confidence
  - Recommended position size ($5-10)
  - Pre-selected YES/NO side
- Click "Execute Trade via Bankr" → Trade submitted!

### 3. Auto-Trading Toggle
- Toggle switch in Scan Results panel
- When ON: Automatically executes trades when:
  - Edge ≥ 20%
  - Confidence ≥ 70%
  - Risk limits OK
- Sends Telegram alerts for all trades

### 4. Auto-Trader Daemon (24/7)
- **File**: `auto-trader-daemon.js`
- Runs continuously, scans every 30 min
- Auto-executes via Bankr when conditions met
- Full risk management (max 3 positions, stop-loss, daily limits)

## 🚀 Quick Commands

```bash
# Start dashboard
npm start
# Open http://localhost:3000

# Run one-time scan
npm run scan

# Test auto-trader (dry run)
npm run auto-trader-test

# Start auto-trader daemon
npm run auto-trader
# OR use systemd:
sudo systemctl start weatherclaw-auto-trader

# Check logs
sudo journalctl -u weatherclaw-auto-trader -f
tail -f logs/auto-trader-*.log
```

## ⚙️ Environment Setup

Edit `.env` file:
```bash
BANKR_API_KEY=your_key_here
TELEGRAM_BOT_TOKEN=your_token
TELEGRAM_CHAT_ID=your_chat_id
MIN_EDGE_PERCENT=20
MIN_CONFIDENCE_PERCENT=70
MAX_TRADE_SIZE_USD=10
AUTO_TRADER_DRY_RUN=false  # Set true to test
```

## 📁 New Files Created

1. `dashboard/server.js` - Updated with auto-trading logic
2. `dashboard/index.html` - Clickable scan results + auto-fill
3. `quick-edge.js` - JSON output for dashboard
4. `auto-trader-daemon.js` - 24/7 auto-trading daemon
5. `weatherclaw-auto-trader.service` - Systemd service
6. `setup.sh` - Installation script
7. `SETUP_COMPLETE.md` - Full documentation

## 🛡️ Safety Features

- ✅ Dry-run mode for testing
- ✅ Daily loss cap ($40 / 20%)
- ✅ Max 3 concurrent positions
- ✅ Max 5 trades per day
- ✅ Stop-loss at -20%
- ✅ Manual approval option
- ✅ Full audit logging

## 📱 Telegram Commands

- `/weather status` - Show positions & P&L
- `/weather scan` - Run quick edge scan
- `/weather trade` - Execute highest edge trade

## 🔍 How to Use

### Manual Trading:
1. Open http://localhost:3000
2. Click "Quick Edge Scan"
3. Click a market with high edge
4. Review auto-filled form
5. Click "Execute Trade via Bankr"

### Auto-Trading:
1. Toggle "Enable auto-trading" ON
2. Or run: `npm run auto-trader`
3. System will scan every 30 min
4. Auto-executes when edge+confidence converge
5. Alerts sent to Telegram

### Systemd Service:
```bash
sudo systemctl start weatherclaw-auto-trader
sudo systemctl enable weatherclaw-auto-trader  # Start on boot
sudo systemctl status weatherclaw-auto-trader    # Check status
```

## 📝 Logs Location

- Dashboard: Console output
- Auto-trader: `logs/auto-trader-YYYY-MM-DD.log`
- State: `state/auto-trader-state.json`
- Positions: `state/positions.json`

---

**Dashboard running at: http://localhost:3000** 🌧️🤖
