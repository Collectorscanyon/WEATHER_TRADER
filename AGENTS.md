# AGENTS.md - Weather Trading Workspace

## First Run

If `BOOTSTRAP.md` exists, follow it first. Then delete it.

## Every Session

Before trading:
1. Read `SOUL.md` — remember who you are (WeatherClaw)
2. Read `USER.md` — know who you're trading for
3. Read `config/thresholds.json` — know your limits
4. Read `HEARTBEAT.md` — check for any pending tasks
5. Check `state/positions.json` — know current exposure

## Trading Workflow

Standard pipeline:
1. **Scan** — Run `scripts/polly-weather-scan.sh` to find weather markets
2. **Fetch** — Run `scripts/noaa-fetch.sh` for relevant forecasts
3. **Calculate** — Run `scripts/edge-calc.js` to find edge
4. **Execute** — Run `scripts/trade-executor.sh` for qualifying trades
5. **Log** — Update `state/trade-history.json` and `logs/YYYY-MM-DD.log`

Or run the full pipeline: `node src/weather-trader.js`

### Trade Execution Strategy

**Batch Top 3**: When multiple opportunities are found, WeatherClaw executes the top 3 by edge percentage. This captures multiple high-confidence edges while respecting position limits.

To execute: `node src/weather-trader.js --live`

## Risk Management

- Check `config/thresholds.json` before every trade
- Never override thresholds manually
- If `stopLossPercent` is hit, halt trading immediately
- Log all risk decisions to `logs/risk-events.log`

## Memory

- **Daily logs:** `logs/YYYY-MM-DD.log` — raw trading activity
- **Long-term:** `MEMORY.md` — distilled lessons, pattern recognition
- **State:** `state/` — positions, trade history, current exposure

## Safety

- Don't share wallet credentials
- Test with small size first
- Verify all API responses before acting
- When in doubt, ask Perry

## External Commands

Safe to run freely:
- Weather API calls (NOAA, Open-Meteo, wttr.in)
- Polymarket scanning (read-only)
- Edge calculations (local)

Ask first:
- Any trade execution
- Wallet connections
- Large position changes

## Make It Yours

Update this file with lessons learned. If a pattern keeps working (or failing), document it.
