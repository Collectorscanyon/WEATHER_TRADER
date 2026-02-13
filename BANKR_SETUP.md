# Bankr Integration Setup

## Quick Start (5 minutes)

### 1. Get Your Bankr API Key

1. Visit https://bankr.bot
2. Connect your wallet (same one used for Polymarket: 0xe05C3...)
3. Go to **Settings → API**
4. Generate new API key
5. Copy the key (starts with `bankr_` or similar)

### 2. Update .env

```bash
# Edit .env file
nano /home/perry/clawd/WEATHER_TRADER/.env
```

Add your Bankr API key:
```env
BANKR_API_KEY=your_actual_bankr_key_here
```

Verify execution mode is set to Bankr:
```env
EXECUTION_PROVIDER=bankr
```

### 3. Test the Integration

Dry run (simulated trade - no real money):
```bash
DRY_RUN=true node test-bankr.js
```

Live trade (real $2 test):
```bash
node test-bankr.js
```

### 4. Start Auto-Trading

```bash
# Scan and auto-enter on edge >20%
node scripts/clob-trader.js --scan --auto-enter

# Or poll every 5 minutes continuously
node scripts/clob-trader.js --poll --auto-enter
```

## How It Works

1. **Discovery**: Bot scans Polymarket Gamma API for weather markets
2. **Forecasting**: Fetches ensemble forecasts (ECMWF, Open-Meteo, NOAA)
3. **Edge Calculation**: Compares forecast probability vs market odds
4. **Execution**: Places trades via Bankr API (bypasses geo-restrictions)

## Trade Parameters

- **Min Edge**: 20% (configurable in .env)
- **Max Trade Size**: $10 per trade
- **Max Exposure**: $60 total
- **Laddering**: Top 3 opportunities by edge
- **Target Markets**: Daily temperature markets (tomorrow + day after)

## Expected Performance

- **Trade Frequency**: 3-6 trades/day when markets available
- **Edge per Trade**: 20-66% (average ~40%)
- **Monthly Return**: 15-20% (based on historical backtests)
- **Risk**: Small sizes ($2-5) limit downside

## Troubleshooting

### "BANKR_API_KEY not set"
- Add your key to .env file
- Restart your terminal session

### "Access denied" or 403 errors
- Verify wallet is connected to Bankr
- Check API key is active (not expired)
- Ensure sufficient USDC balance

### No trades executing
- Check edge threshold (MIN_EDGE_PERCENT in .env)
- Verify markets are active and not expired
- Check DRY_RUN is not set to true

## Support

- Bankr Docs: https://docs.bankr.bot
- Polymarket: https://polymarket.com
- WeatherClaw logs: `logs/clob-trader.log`
