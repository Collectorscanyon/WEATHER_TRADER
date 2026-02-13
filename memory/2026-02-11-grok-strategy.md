# Grok Daily Temperature Strategy - 2026-02-11

## Overview
Enhanced weather trading strategy for daily high temperature markets on Polymarket.

## Strategy Parameters
- **Edge Threshold:** 15% (vs 20% for monthly markets)
- **Profit Target:** 45% exit
- **Time Exit:** 24 hours before market resolution
- **Scan Frequency:** Every 6 hours
- **Position Size:** $20 per trade (10% of $200 bankroll)

## Cities to Monitor
| City | Airport Code | Lat | Lon | Timezone |
|------|-------------|-----|-----|----------|
| New York | KLGA | 40.779 | -73.88 | America/New_York |
| Seattle | KSEA | 47.449 | -122.309 | America/Los_Angeles |
| Chicago | KORD | 41.978 | -87.904 | America/Chicago |
| Miami | KMIA | 25.795 | -80.287 | America/New_York |
| Dallas | KDFW | 32.897 | -97.038 | America/Chicago |
| Atlanta | KATL | 33.641 | -84.427 | America/New_York |
| London | EGLC | 51.505 | 0.055 | Europe/London |
| Seoul | RKSI | 37.469 | 126.451 | Asia/Seoul |
| Toronto | CYYZ | 43.677 | -79.625 | America/Toronto |
| Buenos Aires | SABE | -34.822 | -58.536 | America/Argentina/Buenos_Aires |

## APIs
- **Geocoding:** Open-Meteo Geocoding API
- **Forecast:** Open-Meteo Forecast API (models=ukmo_seamless or best_match)
- **Markets:** Polymarket Gamma API + CLOB WebSocket for live pricing
- **Execution:** Bankr API

## Market Types to Scan
- "Highest temperature in [City]"
- "Max temp in [City]"
- "Daily high temperature"
- Temperature bucket markets (e.g., "45-50°F", "12-15°C")

## Execution Flow
1. Scan Gamma API for active temperature markets
2. Parse location from market description
3. Get lat/lon from geocoding API
4. Fetch hourly max temp forecast (temp_2m_max)
5. Calculate probability for each bucket via cumulative distribution
6. Compare forecast prob vs market implied prob
7. Buy when edge > 15%
8. Monitor for 45% profit or 24h pre-end exit

## Files Created
- `scripts/temp-daily-scanner.sh` - Scanner for daily temp markets
- `scripts/temp-edge-calc.js` - Edge calculator for temp buckets
- Cron job: Every 6 hours

## Current Status
- Infrastructure: ✅ Ready
- Markets: ⏳ Waiting for daily temp markets to go live on Polymarket
- Paper testing: Recommended before live trading

## Notes
Daily markets have:
- More frequent opportunities
- Faster resolution (daily vs monthly)
- Lower edge threshold viable (15% vs 20%)
- Need precise airport station coordinates from market rules
- CLOB WebSocket essential for live entry timing
