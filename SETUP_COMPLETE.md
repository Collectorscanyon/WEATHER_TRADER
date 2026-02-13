# WeatherClaw Dashboard & Auto-Trader Setup Complete ✅

## What's Been Fixed/Updated

### 1. Dashboard Buttons Now Working
- **Quick Edge Scan** - Runs quick-edge.js and populates clickable results
- **Enhanced Eval** - Runs enhanced-eval.js for detailed analysis
- **CLOB Trader Scan** - Runs clob-trader.js --scan for full market discovery
- **Auto Scan + Alert** - Runs scan with Telegram notifications

### 2. Clickable Scan Results → Auto-Fill Manual Trade
When you run Quick Edge Scan:
1. Results appear in the **Scan Results** panel
2. Click any market card to **auto-fill** the Manual Trade form:
   - Market ID
   - Market Title
   - Recommended amount ($5-10 based on edge)
   - Edge % and confidence
   - Best side (YES/NO) pre-selected
3. Click "Execute Trade via Bankr" to submit

### 3. Auto-Trading Toggle
- New toggle switch in Scan Results panel
- When enabled, automatically executes trades when:
  - Edge ≥ 20%
  - Confidence ≥ 70%
  - Risk limits not exceeded
- Sends Telegram alerts for all auto-trades
- Respects position limits (max 3 positions, 5 daily trades)

### 4. Auto-Trader Daemon (24/7)
New file: `auto-trader-daemon.js`
- Runs continuously in background
- Scans every 30 minutes
- Auto-executes via Bankr when conditions met
- Logs to `logs/auto-trader-YYYY-MM-DD.log`
- State tracked in `state/auto-trader-state.json`

## Quick Start

### Start the Dashboard
```bash
cd /home/perry/clawd/WEATHER_TRADER
npm start
# Open http://localhost:3000
```

### Run One-Time Scan
```bash
npm run scan
```

### Test Auto-Trader (Dry Run)
```bash
npm run auto-trader-test
```

### Start Auto-Trader Daemon
```bash
# Option 1: Using systemd (recommended)
sudo systemctl start weatherclaw-auto-trader

# Option 2: Manual
npm run auto-trader
```

### Check Auto-Trader Status
```bash
sudo systemctl status weatherclaw-auto-trader
sudo journalctl -u weatherclaw-auto-trader -f
```

## Dashboard Features

### Live Updates
- WebSocket connection for real-time data
- Auto-refreshes positions, history, logs
- Edge detection chart updates every 30s

### Risk Management
- Daily loss cap: $40 (20% of $200 bankroll)
- Max positions: 3
- Max daily trades: 5
- Stop-loss: -20% triggers trading halt for day
- Position sizes: $5-10 based on edge strength

### Telegram Integration
- Alerts for high-edge opportunities (≥20%)
- Trade execution confirmations
- Daily summary reports
- Error notifications

## Environment Variables

Create/edit `.env` file:
```bash
# Bankr API (for trade execution)
BANKR_API_KEY=your_bankr_api_key_here

# Telegram (for alerts)
TELEGRAM_BOT_TOKEN=your_bot_token_here
TELEGRAM_CHAT_ID=your_chat_id_here

# Trading thresholds
MIN_EDGE_PERCENT=20
MIN_CONFIDENCE_PERCENT=70
MAX_TRADE_SIZE_USD=10

# Auto-trader settings
CHECK_INTERVAL_MS=1800000  # 30 minutes
AUTO_TRADER_DRY_RUN=false   # Set to true for testing
```

## File Structure

```
WEATHER_TRADER/
├── dashboard/
│   ├── index.html          # Updated with clickable results
│   ├── server.js           # Updated with auto-trading logic
│   └── style.css           # Dashboard styles
├── scripts/
│   ├── clob-trader.js      # CLOB integration
│   ├── bankr-executor.js   # Bankr execution
│   └── telegram-commands.js # Telegram bot
├── quick-edge.js           # Fast edge scanner (JSON output)
├── enhanced-eval.js        # Detailed analysis
├── auto-trader-daemon.js   # 24/7 daemon
├── auto-trader.js          # Original auto-trader
├── config/
│   └── thresholds.json     # Risk thresholds
├── state/                  # Position tracking
├── logs/                   # Activity logs
└── memory/                 # Trading memory
```

## Systemd Service

The auto-trader can run as a systemd service:

```bash
# Install service
sudo cp weatherclaw-auto-trader.service /etc/systemd/system/
sudo systemctl daemon-reload

# Start/stop/restart
sudo systemctl start weatherclaw-auto-trader
sudo systemctl stop weatherclaw-auto-trader
sudo systemctl restart weatherclaw-auto-trader

# Enable on boot
sudo systemctl enable weatherclaw-auto-trader

# View logs
sudo journalctl -u weatherclaw-auto-trader -f
```

## Troubleshooting

### Bankr API Key Issues
1. Check `.env` file has `BANKR_API_KEY` set
2. Verify key is valid at Bankr dashboard
3. Check logs: `tail -f logs/auto-trader-*.log`

### Telegram Not Working
1. Verify `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`
2. Make sure bot is added to chat
3. Test with manual message

### Dashboard Not Loading
1. Check port 3000 is free: `lsof -i :3000`
2. Restart: `npm start`
3. Check for errors in console

### Auto-Trader Not Executing
1. Check if dry-run mode: `AUTO_TRADER_DRY_RUN=false`
2. Verify thresholds are met (edge ≥20%, confidence ≥70%)
3. Check risk limits not exceeded
4. Review logs: `cat logs/auto-trader-*.log`

## Next Steps

1. **Test the dashboard**: Open http://localhost:3000 and run Quick Edge Scan
2. **Click a result**: See it auto-fill the Manual Trade form
3. **Enable auto-trading**: Toggle the switch in Scan Results
4. **Start the daemon**: Run `npm run auto-trader` or use systemd
5. **Monitor Telegram**: Watch for alerts and trade confirmations

## Safety Features

- ✅ Dry-run mode for testing
- ✅ Daily loss caps
- ✅ Position limits
- ✅ Stop-loss protection
- ✅ Manual approval option
- ✅ Full audit logging

---

**WeatherClaw is ready to trade!** 🌧️🤖
