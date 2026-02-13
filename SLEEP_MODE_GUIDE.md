# 🌙 Sleep Mode Guide - Make Money While You Sleep

## Quick Start (30 seconds)

```bash
# Start full automation
cd /home/perry/clawd/WEATHER_TRADER
./scripts/auto-trader.sh start

# Go to bed 💤
```

## What Happens While You Sleep

### Every 10 Seconds
- **Dip-buyer bot** scans all temperature markets
- Detects -15% price drops from recent highs
- Alerts if edge >20% (buy opportunity)

### Every 5 Minutes  
- **Profit monitor** checks your 4 positions
- Alerts at +30% (sell 50%)
- Alerts at +45% (sell 75%)
- Alerts at -30% (stop loss)

### Every 15 Minutes
- **Market scan** finds new opportunities
- Checks 1000+ active markets
- Logs high-volume temp markets

### Every Hour
- **Temp market scan** looks for new city/date listings
- Scans Polymarket climate-science category
- Alerts on new "Highest temperature" markets

### Every 6 Hours
- **Deep scan** cross-checks with weather APIs
- Validates market prices vs Open-Meteo forecasts
- Finds edge opportunities

### Every Morning at 8am
- **Morning report** sent to Telegram
- Overnight P&L summary
- New alerts from last 24 hours
- Current positions status

## Telegram Commands (From Bed)

| Command | What It Does |
|---------|--------------|
| `/sleepmode` | Activate everything |
| `/wakeup` | Check overnight profits |
| `/autostatus` | Make sure it's running |
| `/stopauto` | Turn off (if needed) |

## Expected Overnight Activity

**Your Current Positions:**
- NYC precip: $20 deployed, +23% unrealized
- Seattle precip: $40 deployed, +16.5% unrealized  
- Buenos Aires 32°C: $5 deployed, -18% (but forecast still valid)
- Atlanta 58-59°F: $5 deployed, -46% (but forecast still valid)

**What Could Happen:**
- 🟢 Price rises → Profit alert at +30% or +45%
- 🔴 Price drops → Dip-buyer finds re-entry opportunity
- 🆕 New markets → Hourly scan detects and alerts

## Morning Routine

1. **Wake up** ☀️
2. **Check Telegram** for `/wakeup` report
3. **See overnight P&L** and any alerts
4. **Decide on actions** (take profit, hold, re-enter)
5. **Go back to sleep** or start your day richer 💰

## Safety Features

- **Manual control**: You can stop anytime with `/stopauto`
- **No auto-execution**: Alerts only, you decide to trade
- **Conservative sizing**: Max $5 per temp market (Kelly criterion)
- **Stop losses**: -30% alerts protect downside

## Troubleshooting

**If alerts stop coming:**
```bash
/autostatus          # Check if running
/startauto           # Restart if needed
```

**If you want to pause:**
```bash
/stopauto            # Stop all monitoring
```

## Files & Logs

- `logs/dip-buyer.log` - Price drop alerts
- `logs/profit-monitor.log` - Profit/loss alerts
- `logs/alerts.json` - All alerts (last 100)
- `logs/morning-report.log` - Daily summaries

---

**Sweet dreams! 🌙💰**