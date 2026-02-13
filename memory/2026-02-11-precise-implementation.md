# Precise Temperature Trading Implementation - 2026-02-11

## Complete System Update

### Files Created/Updated

#### 1. Airport Coordinates Config
**File:** `config/airport-coordinates.json`
- Precise coordinates for 14 airports per user spec
- Includes: KLGA, KSEA, KDFW, KMIA, KORD, KATL, EGLC, RKSI, GMP, CYYZ, SABE, LTAC, NZWN, NZAA
- Each with lat/lon/timezone for accurate forecasting

#### 2. Daily Temperature Scanner
**File:** `scripts/temp-daily-scanner.sh`
- Gamma API: `https://gamma-api.polymarket.com/markets?active=true&closed=false&order=volume&ascending=false&offset=0&limit=100&category=weather`
- Parses ICAO codes from market descriptions
- Extracts temperature buckets (e.g., "7°C or below", "8-9°C")
- Captures Wunderground URLs from descriptions
- Filters for "highest temperature|max temp|daily high|maximum"

#### 3. Open-Meteo Forecast Fetcher
**File:** `scripts/openmeteo-forecast.sh`
- API: `https://api.open-meteo.com/v1/forecast`
- Parameters: `models=ukmo_seamless,best_match`
- Fetches: `daily=temperature_2m_max&hourly=temperature_2m`
- 3-day forecast horizon
- Forecast days: 3

#### 4. Temperature Edge Calculator
**File:** `scripts/temp-edge-calc.js`
- Probability model: 70% closest bucket, 15% adjacent
- Edge threshold: 15%
- Position sizing: 2-5 USD based on edge magnitude
  - 15-20% edge = $2
  - 20-30% edge = $3
  - 30%+ edge = $5
- Exit triggers:
  - 45% profit target
  - 24 hours pre-resolution
  - Price convergence to forecast

#### 5. CLOB WebSocket Listener
**File:** `scripts/clob-websocket.js`
- Endpoint: `wss://ws-subscriptions-clob.polymarket.com/ws`
- Subscribes to `market_updates` channel per token ID
- Real-time bid/ask/mid-price calculations
- Spread monitoring
- 60-second connection window

#### 6. Updated Main Pipeline
**File:** `src/weather-trader.js`
- New command: `--temp-daily`
- Integrates all components:
  1. Scan Gamma API
  2. Fetch Open-Meteo forecasts
  3. Calculate edge per bucket
  4. Connect CLOB WebSocket for live pricing
  5. Output opportunities

### Execution Flow

```
Every 6 hours:
  ↓
temp-daily-scanner.sh
  → Query Gamma API (weather category, volume desc)
  → Parse ICAO from market text
  → Extract temp buckets
  → Output markets.json
  ↓
openmeteo-forecast.sh
  → Load airport coordinates
  → Query Open-Meteo for each ICAO
  → Fetch ukmo_seamless + best_match
  → Output forecasts.json
  ↓
temp-edge-calc.js
  → Match markets to forecasts
  → Calculate bucket probabilities
  → Compare to market mid-price
  → Filter >15% edge
  → Size positions 2-5 USD
  → Output opportunities.json
  ↓
clob-websocket.js (if opportunities exist)
  → Connect to CLOB WS
  → Subscribe to token IDs
  → Monitor real-time bid/ask
  → Alert on entry/exit triggers
  ↓
Bankr API
  → Execute buy orders
  → Monitor positions
  → Sell on 45% profit or 24h pre-end
```

### API Endpoints

| Service | URL | Purpose |
|---------|-----|---------|
| Gamma API | `https://gamma-api.polymarket.com/markets?category=weather` | Market discovery |
| Open-Meteo Forecast | `https://api.open-meteo.com/v1/forecast` | Temperature forecasts |
| Open-Meteo Geocode | `https://geocoding-api.open-meteo.com/v1/search` | City→lat/lon (fallback) |
| CLOB WebSocket | `wss://ws-subscriptions-clob.polymarket.com/ws` | Real-time pricing |

### Probability Model

```javascript
// Simplified bucket probability
if (mean within bucket bounds) {
  return 70%;  // Primary bucket
} else if (distance <= stdDev) {
  return 15%;  // Adjacent bucket
} else {
  return 5%;   // Far bucket
}
```

### Position Sizing

| Edge Range | Position Size |
|------------|--------------|
| 15-20% | $2 |
| 20-30% | $3-4 |
| 30%+ | $5 |

### Exit Strategy

1. **Profit Target:** 45% gain → sell
2. **Time Exit:** 24 hours before market end → sell
3. **Convergence:** Market price reaches forecast probability → sell

### Commands

```bash
# Daily temperature scan
node src/weather-trader.js --temp-daily

# With live trading
DRY_RUN=false node src/weather-trader.js --temp-daily

# WebSocket listener for specific token
node scripts/clob-websocket.js <token_id>

# Full monthly precipitation pipeline
node src/weather-trader.js --live
```

### Current Active Trades

| Market | Position | Entry | Current | P&L |
|--------|----------|-------|---------|-----|
| NYC <2" precip | 103.33 shares @ 36.5¢ | $40 | ~40¢ | +$3.63 |
| Seattle 3-4" precip | 150.15 shares @ 26.6¢ | $40 | ~28¢ | +$2.10 |

### Next Steps

1. ⏳ Wait for daily temperature markets to list on Polymarket
2. 🧪 Paper test the pipeline with mock data
3. 📊 Monitor CLOB WebSocket for latency
4. 🔧 Fine-tune probability model with historical data
5. ⚡ Optimize 6-hour scan timing (before market open?)

### Risk Management

- Max 2-5 USD per position (vs 40 USD for monthly)
- More frequent, smaller trades
- Faster resolution = faster feedback loop
- 14 cities = diversified exposure
- 24h pre-end exit protects against late surprises

## Gamma API Polling Implementation (Option 2)

### Files Added
- `scripts/gamma-poller.js` - Real-time polling without WebSocket auth
- `config/watchlist.json` - Active market watchlist

### Polling Spec (Per Your Instructions)

**Cadence:**
- Default: 10 seconds
- Hot mode: 5 seconds
- Error backoff: 10s → 20s → 40s (cap)

**Logged Per Tick:**
- timestamp
- marketId / tokenId
- bestBid / bestAsk / mid
- spread %
- volume / liquidity
- signal (BUY/SELL/HOLD)
- signalReason
- actionTaken

**Signal Logic:**
- Mid moves >5% → BUY/SELL
- Spread tightens >2% → GO
- Liquidity >$1000 required

**Fail-Closed:**
- 5 errors → pause execution
- No blind trades

### Usage
```bash
# Standard polling (10s)
node scripts/gamma-poller.js 1299197 1299204

# Hot mode (5s)
node scripts/gamma-poller.js 1299197 1299204 --hot-mode

# From watchlist
node scripts/gamma-poller.js --watchlist-file config/watchlist.json
```

### Architecture
```
Gamma Poller → Signal Detected → Bankr Execution → Log Result
     ↑                              ↓
   10s poll                    Existing Bankr Flow
```

**No CLOB WebSocket auth needed** - works within Bankr limitations.

### Future WebSocket (Option 1)
When ready:
1. Manual sign with MetaMask/Rabby
2. Store credentials
3. Switch poller to WebSocket mode
4. Unlock user-channel events + faster updates

*System ready. Awaiting daily temperature markets.* 🌡️
