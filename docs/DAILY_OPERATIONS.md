# Weather Trader Bot - Daily Operations Guide

## Overview
24/7 automated weather market trading with minimal intervention. The bot runs on cron/systemd triggers, prioritizing efficiency through batched API calls, smart caching, and local state management.

## Daily API Budget
| Source | Daily Calls | Rate Limit |
|--------|-------------|------------|
| Polymarket Gamma | ~50-100 | ~100 req/min |
| Weather APIs | ~20-40 | Free tier |
| CLOB (orders) | ~10-20 | Standard |
| **Total** | **~80-160** | Well within limits |

## Cron Schedule

### 00:00 - Midnight Reset (Daily)
```cron
0 0 * * * cd /home/perry/clawd/WEATHER_TRADER && node scripts/clob-trader.js --daily-report >> logs/autonomous.log 2>&1
```

**Tasks:**
- Rotate logs (keep 14 days)
- Reset daily loss cap
- Calculate P&L from positions.json
- Send daily report via Telegram
- Aggregate getTrades() (1 API call)

**Why:** Aligns with market resolutions (temps resolve ~midnight EST)

### */30 * * * * - Overnight Monitoring (00:00-06:00)
```cron
*/30 * * * * cd /home/perry/clawd/WEATHER_TRADER && node scripts/clob-trader.js --check-exits >> logs/autonomous.log 2>&1
```

**Tasks:**
- Check 3-6 open positions
- Re-fetch minimal data (1-2 token order books)
- Check gas (>200 gwei = pause)
- Exit if: edge <5%, PNL >50%, PNL <-10%, <12h to resolution
- Balance YES/NO skew <2

**Data Strategy:**
- Load positions.json
- Quick ensemble refresh only if >12h to resolution
- Batch 1-3 forecasts per position
- Cache in state/forecast_cache.json (1h TTL)

**API Calls:** 2-5 per run (~20 overnight)

### */15 * * * * - Morning Scan & Entry (06:00-12:00)
```cron
*/15 * * * * cd /home/perry/clawd/WEATHER_TRADER && node scripts/clob-trader.js --scan --auto-enter >> logs/autonomous.log 2>&1
```

**Tasks:**
- Full Gamma scan (1000-3000 markets, paginated)
- Filter for temp markets (70+ cities)
- Detect new markets via seen_markets.json
- Auto-evaluate if new:
  - Batch ensemble forecasts (ECMWF/Open-Meteo/NOAA/wttr.in)
  - Calculate edge (>20% threshold)
  - Place bulletproof orders:
    - Liquidity check (>2x size)
    - Gas check (<200 gwei)
    - Kelly sizing ($1-5)
    - GTC limits at 5% dip
    - postOnly=true
  - Ladder 2-3 buckets if confidence >70%

**Data Strategy:**
- Batch Gamma fetches (1-2 calls for all active)
- Group by city/date, fetch ensemble once per group
- Weighted avg temp with spread penalty
- Store in forecast_cache.json

**Alert Example:**
> "🚨 New NYC 44°F+ market; Entered SELL No @0.40, Edge 30%, Kelly $3"

**API Calls:** 2-4 per scan (~50 morning)

### 12:00-18:00 - Afternoon Maintenance (Every 30 Min)
```cron
*/30 * * * * cd /home/perry/clawd/WEATHER_TRADER && node scripts/clob-trader.js --check-exits >> logs/autonomous.log 2>&1
```

**Tasks:**
- Continue exit monitoring
- Refresh forecasts for near-resolution markets
- Update source performance weights
- Check inventory limits

### 18:00-00:00 - Evening Wrap (Every 30 Min)
```cron
*/30 * * * * cd /home/perry/clawd/WEATHER_TRADER && node scripts/clob-trader.js --check-exits >> logs/autonomous.log 2>&1
```

**Tasks:**
- Final exit checks before midnight
- Prepare for daily reset
- Log summary stats

## State Management

### Core Files
| File | Purpose | TTL |
|------|---------|-----|
| `state/positions.json` | Open positions, orders, exposure | Persistent |
| `state/seen_markets.json` | Track discovered markets | Persistent |
| `state/clob-positions.json` | CLOB-specific positions | Persistent |
| `state/forecast_cache.json` | Cached weather forecasts | 1 hour |
| `state/.clob-creds.json` | API credentials | Persistent |
| `state/ml-forecaster.json` | ML model state | Persistent |
| `state/daily-pnl.json` | Daily P&L tracking | Daily reset |
| `logs/autonomous-YYYY-MM-DD.log` | Daily logs | 14 days |

### Caching Strategy
```javascript
// Forecast cache structure
{
  "nyc_2026-02-13": {
    "temp": 38.1,
    "confidence": 0.75,
    "sources": [...],
    "cachedAt": "2026-02-12T08:00:00Z",
    "ttl": 3600  // 1 hour
  }
}
```

## Alert Schedule

### Telegram Alerts
| Event | Trigger | Frequency |
|-------|---------|-----------|
| New Markets | Detection | Immediate |
| Trade Entry | Order placed | Immediate |
| Trade Exit | Position closed | Immediate |
| Daily P&L | Midnight | Daily |
| Stop Loss | PNL <-10% | Immediate |
| Profit Target | PNL >50% | Immediate |
| Gas Warning | >200 gwei | Hourly |
| API Errors | Failure | Immediate |

### Alert Examples
```
🚨 New Temperature Markets: 3
   • NYC 44°F+ (Feb 13)
   • Seattle 46-47°F (Feb 13)
   • Buenos Aires 33°C+ (Feb 13)

🎯 Trade Entered: NYC
   Side: SELL (No)
   Price: 0.40¢
   Size: $3
   Edge: 30%
   Kelly: 0.15

📉 Trade Exited: NYC
   PNL: +$1.50 (50%)
   Reason: profit_target

💰 Daily P&L: +$12.50
   Win Rate: 60%
   Bankroll: $215
```

## Cost Optimization

### API Efficiency
1. **Batch Requests**: Group by city/date
2. **Smart Caching**: 1h TTL for forecasts
3. **Lazy Loading**: Only fetch when needed
4. **Fallback Chain**: Don't retry failed sources
5. **Pagination**: 200-500 markets per request

### Gas Optimization
- Monitor via Polygon RPC
- Pause if >200 gwei
- Use low-gas windows for non-urgent cancels
- Batch transactions when possible

### Compute Costs
- Run on existing VPS (no extra cost)
- Minimal CPU/memory usage
- Log rotation prevents disk fill

## Quiet vs Active Periods

### Quiet Periods (No Markets)
- **Activity**: Minimal logging
- **API Calls**: 2-4 per hour (exit checks)
- **Cost**: $0

### Active Periods (10-30 Markets)
- **Activity**: Full scanning, trading
- **API Calls**: 50-100 per day
- **Cost**: Still within free tiers

## Monitoring & Health Checks

### Systemd Service (Optional)
```ini
[Unit]
Description=Weather Trader Bot
After=network.target

[Service]
Type=simple
User=perry
WorkingDirectory=/home/perry/clawd/WEATHER_TRADER
ExecStart=/usr/bin/node scripts/clob-trader.js --poll --auto-enter
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
```

### Health Check Script
```bash
#!/bin/bash
# Check if bot is running
if ! pgrep -f "clob-trader.js --poll"; then
  echo "Bot down, restarting..."
  cd /home/perry/clawd/WEATHER_TRADER
  node scripts/clob-trader.js --poll --auto-enter &
fi
```

## Troubleshooting

### Common Issues
| Issue | Cause | Fix |
|-------|-------|-----|
| No markets found | Date filter too strict | Relax to >6h |
| API rate limit | Too many requests | Add delays, reduce frequency |
| Gas too high | Network congestion | Pause, wait for <200 gwei |
| Order not filling | Price too aggressive | Widen spread |
| Forecast failed | Source down | Fallback chain |

### Emergency Commands
```bash
# Cancel all orders immediately
node scripts/clob-trader.js --cancel-all

# Check current positions
node scripts/clob-trader.js --monitor

# Manual exit check
node scripts/clob-trader.js --check-exits

# View daily P&L
node scripts/clob-trader.js --pnl
```

## Performance Targets

### Daily Metrics
| Metric | Target | Alert If |
|--------|--------|----------|
| Win Rate | >55% | <50% |
| Avg Edge | >20% | <15% |
| PNL | >$5 | <-$20 |
| Open Positions | 3-6 | >6 or 0 |
| API Errors | <5 | >10 |

### Monthly Review
- Re-train ML model
- Adjust source weights
- Review city bias corrections
- Update Kelly fraction if needed
- Rotate API credentials

## Files
- `docs/DAILY_OPERATIONS.md` - This guide
- `scripts/cron-setup.sh` - Cron installation
- `scripts/health-check.sh` - Monitoring
- `scripts/emergency-stop.sh` - Kill switch

## Support
- Telegram: @PerryPrecise
- Logs: `tail -f logs/autonomous-$(date +%Y-%m-%d).log`
- Config: `.env` file
- State: `state/` directory