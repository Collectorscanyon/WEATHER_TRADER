# CLOB Trader - Usage Guide

## Overview
`clob-trader.js` is the main autonomous trading bot using Polymarket's CLOB for limit orders.

## Commands

### Scan Markets (Temperature Filter)
```bash
node scripts/clob-trader.js --scan
```

### Scan ALL Active Markets
```bash
node scripts/clob-trader.js --scan-all
```
Shows **all active markets** with subcategory breakdown. Use this to see what's available on Polymarket.

### Debug Available Tags
```bash
node scripts/clob-trader.js --debug-tags
```
Shows all available tags from Gamma API, highlighting weather/climate related ones.

### Dry Run (Simulate, No Real Orders)
```bash
node scripts/clob-trader.js
# or explicitly
node scripts/clob-trader.js --execute
```

### Live Trading (REAL MONEY)
```bash
node scripts/clob-trader.js --live
```

### Monitor Open Orders
```bash
node scripts/clob-trader.js --monitor
```

### Emergency Cancel All
```bash
node scripts/clob-trader.js --cancel-all
```

### WebSocket Real-Time Watcher
```bash
node scripts/clob-trader.js --ws-watch
```

### Show Daily P&L
```bash
node scripts/clob-trader.js --pnl
```

### Check Stop-Loss
```bash
node scripts/clob-trader.js --stop-loss
```

### Test Mode (Simulation)
```bash
node scripts/clob-trader.js --test-mode
```

### Poll for New Markets (Every 5 min)
```bash
node scripts/clob-trader.js --poll
```

### Poll + Auto-Enter New Markets
```bash
node scripts/clob-trader.js --poll --auto-enter
```

### Scan + Auto-Enter
```bash
node scripts/clob-trader.js --scan --auto-enter
```

## Phase 1: New Market Detection

The bot detects **new temperature markets** as soon as they go live (typically 24-72 hours before event):

### How It Works
1. Polls Gamma API every 5 minutes (configurable via `POLL_INTERVAL_MS`)
2. Sorts by `created_at` descending (newest markets first)
3. Filters for **temperature markets specifically**:
   - Must contain "highest temperature in" or similar
   - Must have temperature buckets (e.g., "45°C", "between 40-50°C")
   - Excludes non-weather (volcanos, earthquakes, etc.)
4. Tracks seen market IDs in `state/seen_markets.json`
5. Alerts via Telegram when new markets detected
6. Auto-evaluates and enters if edge > 20% (with `--auto-enter`)

### Temperature Market Detection (Relaxed Filter)

The bot now uses a **relaxed filter** to catch more temperature markets:

**Must have:**
- Temperature keywords: "temperature", "°C", "°F", "celsius", "fahrenheit"
- High/max keywords: "high", "highest", "max", "maximum"
- Numbers (temperature values)

**Excludes:**
- Volcanos, earthquakes, tsunamis, hurricanes, tornadoes, floods

**Example matches:**
```
"Will the highest temperature in NYC be 45°C on Feb 13?" ✅
"Will the high temperature in Seattle be between 40-50°F?" ✅
"Will Chicago's max temperature be below 30°C?" ✅
```

**Debug mode** - If 0 markets found, first 10 markets are shown with filter analysis.
```javascript
// Catches:
"Will the highest temperature in NYC be 45°C on Feb 13?"
"Will the high temperature in Seattle be between 40-50°F?"
"Will Chicago's max temperature be below 30°C?"

// Excludes:
"Will Ukraine rain affect the war?"
"Will volcano X erupt?"
"Will earthquake hit Japan?"
```

### Example Output
```
🔥 NEW TEMPERATURE MARKETS DETECTED: 2

  • Will the highest temperature in NYC be 45°C on Feb 13?
    ID: 12345 | Volume: $5,000 | End Date: 2026-02-13

  • Will Seattle's high temperature exceed 60°F tomorrow?
    ID: 12346 | Volume: $3,000 | End Date: 2026-02-13

✅ Entered NYC: 0x... at 42¢ (Edge: 25.3%)
```

## Phase 2: Optimized Entry with Weather Forecasts

The bot now uses **real weather forecasts** to calculate probabilistic edge and executes a **laddering strategy**:

### How It Works
1. **Fetches weather forecast** from Open-Meteo API for the target city/date
2. **Parses temperature buckets** from market outcomes (e.g., "33°C", "32-34°C", "below 30°C")
3. **Calculates forecast probability** for each bucket using normal distribution
4. **Compares to market probability** from CLOB order book mid-price
5. **Identifies highest edge buckets** (forecast vs market)
6. **Executes laddering**: Bets on top 3 buckets by edge

### Weather API Integration

**Open-Meteo** (Primary):
- Free, no API key required
- Global coverage with 23 supported cities
- 7-day forecast with max/min temperatures
- Probabilistic distribution with ±2°C variance

**Supported Cities** (23 total):
```javascript
'new york', 'seattle', 'chicago', 'boston', 'miami', 'dallas',
'atlanta', 'phoenix', 'denver', 'los angeles', 'london', 'paris',
'tokyo', 'sydney', 'buenos aires', 'toronto', 'vancouver', 'ankara',
'wellington', 'auckland', 'seoul'
```

### Temperature Bucket Parsing

```javascript
// Supports formats:
"33°C" → single value
"32-34°C" → range
"below 30°C" → below threshold
"above 35°C" → above threshold
"between 40-50°F" → range with Fahrenheit
```

### Laddering Strategy

```javascript
// For each market:
1. Calculate edge for ALL buckets
2. Sort by edge descending
3. Place orders on TOP 3 buckets:
   - $5 per bucket (max)
   - 5% below ask price (dip)
   - Total: $15 max per market
```

### Example Output

```
Weather forecast for NYC on 2026-02-13:
  Avg: 45.5°C | Min: 42.0°C | Max: 49.0°C

Found 5 opportunities:
  Top edge: 28.5% on "48°C" bucket
  Market prob: 15% | Forecast prob: 43.5%

🎯 Ladder 1/3: NYC 48°C at 22¢ (Edge: 28.5%)
🎯 Ladder 2/3: NYC 47°C at 25¢ (Edge: 22.3%)
🎯 Ladder 3/3: NYC 49°C at 18¢ (Edge: 19.1%)

Laddering complete: 3 orders executed, $15 total exposure
```

### Profit Tips
- **Enter early** when liquidity is low—odds often mispriced initially
- **Update forecasts** every 30-60 min for latency edge
- **Ladder across buckets** to diversify and capture multiple edges
- **Act on forecast updates** before market catches up

## How It Works

1. **Initialize CLOB Client**
   - Loads private key from `POLYMARKET_PRIVATE_KEY`
   - Derives API credentials via L1 auth
   - Creates full CLOB client with credentials

2. **Scan Weather Markets**
   - Fetches **ALL active markets** from Gamma API (no tag filter)
   - **Filters for Weather** using question keywords (temperature, rain, snow, °C, °F)
   - Then filters for **temperature markets** specifically (high/max + numbers)
   - **Excludes markets ending within 24h** (avoid near-resolution volatility)
   - Sorts by newest first
   - Gets order book for each market

3. **Calculate Edge (Phase 2)**
   - Fetches **weather forecast** from Open-Meteo API
   - Parses **temperature buckets** from market outcomes
   - Calculates **forecast probability** for each bucket
   - Gets **market probability** from CLOB order book
   - Identifies **highest edge buckets** (top 3)

4. **Execute Laddering Strategy**
   - Places orders on **top 3 buckets** by edge
   - **$5 per bucket** (max)
   - **5% below ask** for dip entry
   - Total: **$15 max per market**
   - Retries with exponential backoff

5. **Monitor Orders**
   - Tracks open orders in `state/clob-positions.json`
   - Cancels if forecasts change
   - Executes stop-loss if loss > 10%
   - Updates P&L tracking

## Risk Management

- **$10 max per trade**
- **$60 max total exposure**
- **3 max concurrent positions**
- **20% min edge threshold**
- **70% min forecast confidence**
- **10% stop-loss** - auto-cancel if loss exceeds

## Configuration

Edit `.env`:
```bash
POLYMARKET_PRIVATE_KEY=your_key
POLYMARKET_FUNDER_ADDRESS=your_address
POLYMARKET_SIGNATURE_TYPE=0

MIN_EDGE_PERCENT=20
MAX_TRADE_SIZE_USD=10
MAX_EXPOSURE_USD=60
MAX_POSITIONS=3
STOP_LOSS_PERCENT=10

# Test mode
TEST_MODE=false
```

## State Files

### Positions
`state/clob-positions.json`:
```json
{
  "positions": [
    {
      "orderId": "...",
      "marketId": "...",
      "marketTitle": "...",
      "tokenId": "...",
      "side": "BUY",
      "price": 45.0,
      "size": 20,
      "edge": 0.25,
      "city": "Seattle",
      "status": "open",
      "entryTime": "2026-02-12T11:00:00Z"
    }
  ],
  "totalExposure": 45.0,
  "marketCache": {}
}
```

### Daily P&L
`state/daily-pnl.json`:
```json
{
  "daily": {
    "2026-02-12": {
      "realized": 15.50,
      "unrealized": 8.20,
      "total": 23.70
    }
  }
}
```

## Logs

- `logs/clob-trader.log` - Main trading log
- `logs/security-*.log` - Security events
- `logs/derive-keys.log` - Key derivation

## Systemd Service

```bash
# Install service
sudo cp systemd/clob-trader.service /etc/systemd/system/
sudo systemctl daemon-reload

# Start
sudo systemctl start clob-trader
sudo systemctl enable clob-trader

# Check status
sudo systemctl status clob-trader
sudo journalctl -u clob-trader -f
```

## WebSocket Real-Time Monitoring

The `--ws-watch` flag starts a real-time WebSocket connection for 24/7 monitoring without polling.

### How It Works
- Subscribes to CLOB WebSocket for live order book updates
- Detects dips instantly when market odds drop
- Places limit orders automatically when edge > 20%
- Auto-reconnects on disconnect (5s delay)

### Prerequisites
1. Run `--scan` first to populate market cache
2. Then start `--ws-watch` for continuous monitoring

### Usage
```bash
# One-time scan to populate cache
node scripts/clob-trader.js --scan

# Start real-time watcher
node scripts/clob-trader.js --ws-watch
```

### Output
```
✅ WebSocket watcher started. Monitoring order books in real-time.
Press Ctrl+C to stop.

🚨 Dip Buy: Seattle at 42.5¢ (Edge: 23.5%). Order: 0x...
```

## Test Mode

Run in simulation mode to test without real orders:

```bash
# Via flag
node scripts/clob-trader.js --test-mode

# Or set in .env
TEST_MODE=true
```

In test mode:
- Orders are simulated (not placed on CLOB)
- Test order IDs generated
- Safe for development
- Logs show "TEST MODE"

## Retry Logic

All API calls use exponential backoff:
- 3 retries by default
- Delays: 1s, 2s, 4s
- Special handling for rate limits (429)
- Logs each retry attempt

## Stop-Loss

Automatically monitors positions:
```bash
# Check and execute stop-loss
node scripts/clob-trader.js --stop-loss
```

- Polls open orders
- Calculates current P&L
- Cancels if loss > 10%
- Sends Telegram alert

## P&L Tracking

View daily profit/loss:
```bash
node scripts/clob-trader.js --pnl
```

Output:
```
📊 Daily P&L for 2026-02-12:
  Realized: $15.50
  Unrealized: $8.20
  Total: $23.70
```

## Authentication Fix

The 400 "Could not create api key" error is now fixed. The bot:
1. Tries to **derive** existing key first
2. Only **creates** if no key exists
3. **Caches** credentials in `state/.clob-creds.json`
4. Reuses cached credentials on subsequent runs

If you still see 400 errors:
```bash
# Clear cache and retry
rm state/.clob-creds.json
node scripts/clob-trader.js --scan
```

## To Do / Improvements

- [x] Implement actual weather forecast fetching (Open-Meteo integration)
- [x] Add city-to-coordinates mapping
- [x] Implement forecast change detection for order cancellation
- [x] Add Telegram alerts for fills
- [x] Add P&L tracking
- [x] Implement retry logic for rate limits
- [x] Add test mode with mock data
- [x] Add stop-loss monitoring
- [x] Implement laddering strategy
- [ ] Add NOAA API for US cities (higher accuracy)
- [ ] Update forecasts every 30-60 min
- [ ] Implement forecast latency edge
- [ ] Add more cities to coordinates dict