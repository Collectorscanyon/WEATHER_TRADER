# Bankr API Fix and Ensemble Status

## Session: 2026-02-12

### Bankr 404 Error - RESOLVED

**Problem**: Bankr executor was hitting `POST /v1/polymarket/bet` and getting 404 errors.

**Root Cause**: Bankr uses an **async job API**, not REST endpoints:
- `POST /agent/prompt` - Submit prompt, get jobId
- `GET /agent/job/{jobId}` - Poll until `status: "completed"`

**Fix Applied**: Updated `/home/perry/clawd/WEATHER_TRADER/src/bankr-executor.js` with:
- `submitBankrPrompt(prompt)` - Submits prompt, returns jobId
- `pollBankrJob(jobId)` - Polls every 5s until complete (max 60 attempts)
- `placeBankrOrder(params)` - Full flow: submit → poll → return result
- `checkBankrStatus()` - Uses prompt "What is my wallet address and USDC balance?"

**Status**: ✅ Fixed, ready for testing

---

### Ensemble + ML Forecasting - ALREADY EXISTS

**Discovery**: User wanted "ensemble plus ML" - it already exists in `clob-trader.js`!

**Current Setup**:
| Component | Location | Status |
|-----------|----------|--------|
| ECMWF forecast | `src/ecmwf-forecast.js` | ✅ Available |
| ML forecaster | `src/ml-forecaster.js` | ✅ 90 days historical data |
| Ensemble logic | `scripts/clob-trader.js` | ✅ 4-source weighted ensemble |
| ML calibration | `getMLCalibratedForecast()` | ✅ Learns city/source bias |

**Two Forecast Systems**:
1. **Simple** (`weather-trader.js`): Open-Meteo only → `temp-edge-calc.js`
2. **Advanced** (`clob-trader.js`): ECMWF (35%) + Open-Meteo (30%) + NOAA (20%) + wttr.in (15%) with ML calibration

**Issue**: Main pipeline (`weather-trader.js`) doesn't use the ensemble - it calls `openmeteo-forecast.sh` directly.

**Options**:
- A) Wire ensemble into `weather-trader.js`
- B) Use `clob-trader.js` directly for full ensemble
- C) Keep both (simple for quick scans, advanced for precision)

---

### ML State File

**Location**: `state/ml-forecaster.json`
- Tracks source performance (ECMWF, Open-Meteo, NOAA, wttr.in)
- City bias corrections (tempOffset, confidenceAdj)
- Initialized: 2026-02-12T21:00:00Z
- Updates from market resolutions via `update-ml-from-resolution.js`

---

### Next Steps

1. Test fixed Bankr executor with dry run
2. Decide on ensemble integration approach
3. Consider using `clob-trader.js` for daily temperature markets (already has ensemble)

---

**Source**: Bankr API Integration skill + code inspection
