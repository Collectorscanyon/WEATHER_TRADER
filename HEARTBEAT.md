# HEARTBEAT.md - Trading Checks

## On Heartbeat

When you receive a heartbeat, check:

1. **Open Positions** — Read `state/positions.json`
   - Any positions nearing resolution?
   - Any that need monitoring?

2. **Market Scan** — Run quick weather market check
   - New markets listed?
   - Edge opportunities present?

3. **Risk Status** — Check if stop-loss hit
   - If down >20%, DO NOT TRADE
   - Log risk status

4. **Pipeline Run** — If conditions met:
   - Run full pipeline: `node src/weather-trader.js`
   - Log results

## Conditions for Trading

✅ All must be true:
- [ ] No open positions at max exposure
- [ ] Stop loss not triggered
- [ ] Edge > 20% on at least one market
- [ ] Forecast confidence > 70%

## Response

If nothing to do: `HEARTBEAT_OK`

If trading: Summarize positions, edge found, trades executed

If risk halt: Report stop-loss status, when trading will resume
