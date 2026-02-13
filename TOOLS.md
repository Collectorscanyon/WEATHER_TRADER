# TOOLS.md - Weather Trading Tools

## APIs Used

### Weather Data
- **wttr.in** — Simple HTTP weather API, no key needed
  - Format: `https://wttr.in/{city}?format=j1` (JSON)
  - Good for: Current conditions, short-term forecasts

- **Open-Meteo** — Free weather forecast API, no key needed
  - URL: `https://api.open-meteo.com/v1/forecast`
  - Good for: Precipitation probability, temperature ranges, 7-day forecasts

### Market Data
- **Polymarket** — Prediction market platform
  - Gamma API for market data
  - CLOB API for orderbook/pricing

### Execution
- **Bankr** — Wallet/execution layer
  - API endpoint: Configurable (default: localhost)
  - Used for: Trade execution, balance checks

## Script Reference

| Script | Purpose | Output |
|--------|---------|--------|
| `polly-weather-scan.sh` | Find weather markets on Polymarket | JSON array of markets |
| `noaa-fetch.sh` | Get weather forecasts | JSON forecast data |
| `edge-calc.js` | Calculate edge vs market | Trade decision + size |
| `trade-executor.sh` | Execute highest-edge trade via Bankr | Transaction result |
| `telegram-bot.js` | Telegram command handler | Formatted messages |

## Telegram Commands

| Command | Action |
|---------|--------|
| `/weather status` | Show positions, P&L, risk limits |
| `/weather scan` | Scan Polymarket for weather markets |
| `/weather dryrun` | Full pipeline test (no trades) |
| `/weather trade` | 🔴 **LIVE** - Execute highest edge trade |
| `/weather config` | Show thresholds & settings |

**Trade Strategy**: Executes the top 3 opportunities by edge percentage (batch execution for maximum alpha).

## File Locations

- Config: `config/thresholds.json`
- Logs: `logs/YYYY-MM-DD.log`
- State: `state/positions.json`, `state/trade-history.json`
- Memory: `memory/YYYY-MM-DD.md`

## Environment Variables

Optional overrides (set in shell or .env):
- `BANKR_API_URL` — Bankr endpoint (default: http://localhost:3000)
- `MIN_EDGE_PERCENT` — Override config threshold
- `MAX_BET_PERCENT` — Override config threshold
- `DRY_RUN` — Set to "true" to simulate trades without execution
