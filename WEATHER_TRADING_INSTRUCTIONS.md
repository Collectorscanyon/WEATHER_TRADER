# WeatherClaw — Instructions for Building a Successful Weather Trading App with Bankr

## What Is This App?

**WeatherClaw** is an automated weather prediction market trading system. It:
1. Scans active temperature/weather markets on Polymarket
2. Fetches multi-source weather forecasts and computes an ensemble prediction
3. Detects mispricings (where the market probability diverges from the forecast probability)
4. Executes trades via the Bankr API when edge meets quality thresholds

The app is a Node.js system with:
- A backend server (`dashboard/server.js`) that runs the scanner, risk engine, and execution loop
- A frontend dashboard (`dashboard/frontend/index.html` + `app.js`) for monitoring trades, signals, and status
- A weather edge scanner (`dashboard/quick-edge.js`) that does the heavy lifting of forecast aggregation and edge computation
- A Bankr executor (`src/bankr-executor.js`) that wraps the Bankr async job API

---

## How Bankr Integration Works

Bankr uses an **async job API**, not a direct REST trade endpoint. Every action goes through two steps:

```
POST /agent/prompt   → returns { jobId }
GET  /agent/job/{jobId}  → poll until status === "completed"
```

### Placing a Trade

The prompt format that works:
```
Place $<amount> on <YES|NO> for Polymarket market "<market title>" (Market ID: <id>)
```

Example:
```
Place $2 on YES for Polymarket market "Will the high temperature in Atlanta exceed 58°F on May 8?" (Market ID: 0xabc123)
```

### Checking Balance / Positions

Ask in plain English:
```
What is my wallet address and USDC balance?
What are my currently open positions?
```

### Key Auth Headers

Use `X-API-Key: <your key>` in request headers. The API key comes from env var `BANKR_API_KEY` or `BANKRBOT_API_KEY`.

### Status Normalization

Raw Bankr statuses map to: `pending | completed | failed | timeout`

- `queued`, `running`, `processing` → `pending`
- `completed` → `completed`
- `failed`, `error`, `cancelled` → `failed`
- `timed_out` → `timeout`

Poll every 5s, max 60 attempts (5 minutes). If timeout, treat as **unknown** — do not assume success.

---

## Weather Data Sources

The scanner (`dashboard/quick-edge.js`) uses a weighted ensemble:

| Source | Weight | Notes |
|--------|--------|-------|
| Open-Meteo | 40% | Primary, global coverage |
| ECMWF via Open-Meteo | 30% | Higher accuracy premium model |
| NOAA/NWS | 20% | US cities only, uses hourly data |
| Xweather | 5% | When `XWEATHER_CLIENT_ID` + `XWEATHER_CLIENT_SECRET` are set |
| wttr.in | 5% | Simple HTTP fallback |

City coordinates are hardcoded in `CITY_COORDS`. Currently supported: Atlanta, London, Buenos Aires, Dallas, Seattle, Wellington, Miami, Seoul, New York City, Ankara, Chicago, Toronto, Paris, Tokyo, Sydney, Auckland.

### Edge Calculation

For each market:
1. Fetch all source forecasts and compute weighted mean temperature
2. Map to probability using a normal CDF with empirical sigma (uncertainty estimate)
3. Compare to market mid-price to get `edge = |forecastProb - marketProb| * 100`
4. Direction: `BUY YES` if forecastProb > marketProb, else `BUY NO`

---

## The Trade Pipeline (3 Agents)

```
forecast-agent → mispricing-agent → execution-agent
```

### 1. forecast-agent (`src/agents/forecast-agent.js`)
- Calls `quick-edge.js --json --all`
- Returns: `{ ok, marketsFetched, temperatureCandidates, weatherCandidates, firstTemperatureMarkets, rawScan }`

### 2. mispricing-agent (`src/agents/mispricing-agent.js`)
- Filters `rawScan.allEdges` by quality thresholds:
  - `minEdge`: 25 (min edge percentage)
  - `minConfidence`: 80 (0-100 scale)
  - `maxSpreadPct`: 20 (max bid-ask spread %)
  - `maxSlippagePct`: 5
  - `minLiquidity`: $500
- Returns sorted list of tradeable signals

### 3. execution-agent (`src/agents/execution-agent.js`)
- Takes top N signals (default: 1 per cycle)
- Hard skips any signal where implied entry price ≥ 0.89
- In dry-run mode: returns simulated result
- In live mode: calls `placeBankrOrder()` from bankr-executor

**Important**: `ENFORCE_CANONICAL_PATH=true` blocks this agent from live execution — the canonical execution path is `dashboard/server.js`. To use the agent pipeline live, set `ALLOW_LEGACY_AGENT_EXECUTION=true`.

---

## Canonical Execution Path

`dashboard/server.js` is the **single source of truth** for live trading. It has:
- Auto-trading scheduler (configurable interval)
- Risk rule engine (`AUTO_RULES`) with min edge, min confidence, max spread, max slippage, size limits, max concurrent positions
- Balance check before every trade cycle
- Decision ledger to deduplicate and prevent re-entry within cooldown window
- Pending job reconciliation on startup
- Bankr position sync with stale-cache fallback and reliability tracking
- Reconciliation system to detect and clean up stuck/phantom positions
- WebSocket-based dashboard UI communication

---

## Environment Variables Required

```bash
# Required
BANKR_API_KEY=your_bankr_api_key

# Weather APIs (optional but improves accuracy)
XWEATHER_CLIENT_ID=your_xweather_id
XWEATHER_CLIENT_SECRET=your_xweather_secret

# Execution control
DRY_RUN=true                    # set false for live trading
ENFORCE_CANONICAL_PATH=true     # keep true; use server.js for execution
CANONICAL_EXECUTOR=dashboard
ALLOW_LEGACY_AGENT_EXECUTION=false

# Operational
LOG_LEVEL=info
PORT=3000
```

---

## Running the App

```bash
cd dashboard
npm install
node server.js
```

Open `http://localhost:3000` for the dashboard UI.

For the scanner only (JSON output):
```bash
node quick-edge.js --json --all
```

Shadow comparison (validate agent pipeline vs canonical without trading):
```bash
node scripts/shadow-compare.js --light
node scripts/shadow-kpi-summary.js --hours=24
```

---

## What's Working Well

- **Ensemble forecasting** — multi-source weighted average is directionally correct and much better than trusting a single API
- **Market discovery** — canonical temperature page / Gamma reconciliation reliably finds active markets
- **Bankr polling wrapper** — `src/bankr-executor.js` handles the async job pattern cleanly with proper status normalization
- **Risk gates** — spread, slippage, liquidity, and confidence filters keep garbage signals out
- **Deduplication** — decision ledger prevents same market from being entered twice within cooldown
- **Dashboard server** — best-engineered component; has execution telemetry, pending-job recovery, reconciliation, and WebSocket UI

---

## Known Issues and What Needs Fixing

These are ordered by priority:

### P0 — Before any real-money automation

1. **ML layer is a stub.** `dashboard/src/ml-forecaster.js` is missing. The code falls back to raw ensemble silently. Do not advertise ML calibration until the module exists and is validated.

2. **Training data is corrupted.** All 44 records in `dashboard/state/training-data.json` have `predictedTemp: null`. Win rate from `state/training-data.json` is 21.7% (10W/36L) — this reflects data quality problems, not the true strategy edge.

3. **Execution confirmation is text-based.** `parseBankrExecutionResult()` parses natural language from Bankr to determine if a trade succeeded. Neutral responses are treated as "unverified success." This is fragile — ambiguous responses should be treated as `unknown/failed`, not success.

4. **Legacy daemon must stay disabled.** `auto-trader-daemon.js` has toy forecasting (single Open-Meteo source), a hardcoded Feb 14 market list, and weak risk logic. Keep it disabled or delete it.

5. **Secrets in plaintext.** `.env` files store API keys and private keys. Rotate exposed keys immediately and move to a proper secrets manager.

### P1 — Make the system honest and internally consistent

6. **No aggregate exposure cap.** `AUTO_RULES.maxConcurrent` limits open positions count but not total USD exposure. Add a hard gross exposure limit before each order.

7. **Correlated positions.** The system can buy YES on "Atlanta > 58°F" and NO on "Atlanta 56-57°F" simultaneously — these are correlated exposures from the same weather view. Add per-city/per-date exposure grouping.

8. **Stale forecast can trade.** There is no hard freshness gate: "refuse trade if forecast data older than X minutes." Add a timestamp check in the execution path.

9. **State file schema drift.** Files like `last-scan.json` can become semantically inconsistent (`actionable=304` with only a few edges). Add schema validation on load and reject corrupted files.

10. **Two Bankr execution stacks.** `src/bankr-executor.js` uses `X-API-Key` header; `dashboard/server.js` uses `Authorization: Bearer`. Consolidate to one canonical implementation.

### P2 — Improve edge quality

11. **Ensemble weights are arbitrary.** The 40/30/20/5/5 split is not learned from data. Build a calibration pipeline that adjusts source weights by city, lead time, and season.

12. **Sigma is heuristic.** The uncertainty model (normal CDF with hand-coded per-source MAE) is not empirically derived. For narrow temperature range markets near threshold, this causes false edge.

13. **No settlement-source mapping.** Each market resolves off a specific weather station. The code uses generic city coordinates which may not match the exchange's settlement source. Map market IDs to their actual resolution station.

14. **No lead-time buckets.** Forecast accuracy degrades sharply with time horizon. A 48h forecast is much less reliable than a 6h forecast; edge should be scaled accordingly.

---

## How to Build a Successful Version (Step-by-Step)

### Step 1 — Get the foundation running correctly
- Set `DRY_RUN=true`
- Configure `BANKR_API_KEY`
- Start `dashboard/server.js`
- Run `node dashboard/quick-edge.js --json --all` and verify you get market data back
- Check the dashboard at `localhost:3000` for scan results and signals

### Step 2 — Verify Bankr connectivity
- Use `checkBankrStatus()` from `src/bankr-executor.js` to confirm your API key works and get wallet balance
- Confirm the async job flow works: submit a test prompt, poll for completion

### Step 3 — Validate signals before going live
- Run the scanner in research mode for at least 7 days
- Record every signal: city, market, direction, edge, confidence, forecast temp, market prob
- Track outcomes manually: did the market resolve in the direction you predicted?
- Target at least 55% accuracy before trusting the edge calculation

### Step 4 — Fix the execution ambiguity
- Replace "neutral completion = success" logic with: require an explicit success marker OR a verified position delta (position appears in open positions after trade) before recording success
- Treat anything ambiguous as `unknown` and log it for manual review

### Step 5 — Add hard risk limits
- Max gross exposure: e.g., $20 total across all open positions
- Max per-city exposure: e.g., $5 per city/date cluster
- Daily loss limit: halt auto-trading if realized P&L < -$10 for the day
- Freshness gate: refuse to trade if forecast data is >20 minutes old

### Step 6 — Calibrate source weights
- After collecting 3+ months of outcome data, fit source weights by city using rolling MAE
- Apply shrinkage (blend toward equal weights) for cities with <20 samples

### Step 7 — Map settlement sources
- For each active market, identify the exact weather station or data source used for settlement (this is usually in the market description or Gamma docs)
- Build a `marketId → settlementStation` mapping and fetch forecast data from or closest to that station

---

## Bankr Prompt Patterns That Work

```
# Place a trade
Place $2 on YES for Polymarket market "Will the high temperature in Miami exceed 85°F on May 8?" (Market ID: 0x...)

# Check balance
What is my USDC balance?

# Check open positions
List all my currently open Polymarket positions

# Check a specific position
Is market 0x... currently open or closed in my portfolio?
```

Keep prompts short and unambiguous. The more specific the market ID + title, the less chance of wrong execution.

---

## Architecture Diagram

```
Weather APIs (Open-Meteo, ECMWF, NOAA, Xweather, wttr.in)
         ↓
  dashboard/quick-edge.js  (ensemble forecast + edge calc)
         ↓
  dashboard/server.js      (canonical orchestrator)
    ├── Risk engine (AUTO_RULES)
    ├── Decision ledger (dedup / cooldown)
    ├── Bankr position sync
    ├── Reconciliation
    └── Trade executor
              ↓
       Bankr async job API
              ↓
         Polymarket
```

---

## Files Reference

| File | Role |
|------|------|
| `dashboard/server.js` | Canonical backend — execution, risk, reconciliation, WebSocket server |
| `dashboard/quick-edge.js` | Weather scanner — fetches forecasts, computes edge, discovers markets |
| `dashboard/frontend/index.html` | Dashboard UI entry point |
| `dashboard/frontend/app.js` | Dashboard UI logic |
| `src/bankr-executor.js` | Bankr async job API wrapper |
| `src/agents/forecast-agent.js` | Agent: runs quick-edge scanner |
| `src/agents/mispricing-agent.js` | Agent: filters signals by quality thresholds |
| `src/agents/execution-agent.js` | Agent: submits trades (blocked by canonical guard) |
| `scripts/shadow-compare.js` | Compares agent pipeline signals vs canonical scanner |
| `scripts/shadow-kpi-summary.js` | KPI watchdog for shadow mode |
| `AUDIT_REPORT.md` | Full technical audit of the codebase |
| `docs/BANKR_RECOVERY_PLAN.md` | Bankr execution reliability analysis |
| `docs/SHADOW_PROMOTION_PLAN.md` | Shadow mode promotion criteria |

---

## Bottom Line

WeatherClaw has the right bones:
- ensemble forecasting is the correct approach
- canonical market discovery works
- the Bankr integration pattern is sound
- the dashboard server has real execution infrastructure

What it needs to become a genuinely profitable, trustworthy app:
1. Real outcome data collection (not corrupted training labels)
2. Empirically calibrated source weights and probability estimates
3. Hard execution verification (not text parsing)
4. Portfolio-level exposure caps
5. Settlement-source mapping per market

**Do not run live with meaningful size until the P0/P1 issues above are addressed.** Paper trade first, validate accuracy, then scale slowly.
