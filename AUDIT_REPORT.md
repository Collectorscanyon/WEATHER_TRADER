# WeatherClaw Audit Report

Date: 2026-03-23
Auditor: OpenClaw subagent
Scope: `/home/perry/clawd/WEATHER_TRADER`

## Executive Summary

Brutally honest version: **this is not a production-safe real-money trading system yet**.

There are some legitimately good ideas here:
- canonical market discovery and fail-closed thinking in `dashboard/quick-edge.js`
- an ensemble forecast concept instead of blindly trusting one source
- some attempt at reconciliation, decision ledgers, and execution telemetry in `dashboard/server.js`
- better Bankr polling/status handling in the dashboard than in the legacy daemon

But the core problems are serious:
- the **ML layer is effectively non-existent in live use**
- the historical "training" and evaluation data is **corrupted / mis-labeled / structurally unreliable**
- risk management is **partial and inconsistent**, with important limits missing from actual execution paths
- the reconciliation system can clean up some stale local state, but **it does not fully protect against bad assumptions, stale caches, or ambiguous execution outcomes**
- there are signs of **logic drift**, duplicate systems, missing config files, stale state, and dead/legacy code paths
- most importantly, the recorded performance data is ugly: `state/training-data.json` currently shows **10 wins / 36 losses = 21.7% win rate** across resolved records, with obvious data quality issues mixed in

My bottom line:
- **Do not trust autonomous live trading here without major cleanup.**
- The dashboard path is much stronger than the legacy daemon, but it still needs hardening before real capital should rely on it.

---

## What I Reviewed

Primary files reviewed:
- `dashboard/server.js`
- `dashboard/quick-edge.js`
- `src/bankr-executor.js`
- `auto-trader-daemon.js`
- `src/agents/*.js`
- `scripts/train-model.js`
- config/state files including:
  - `.env`
  - `dashboard/.env`
  - `state/ml-forecaster.json`
  - `state/training-data.json`
  - `dashboard/state/training-data.json`
  - `dashboard/state/source-reliability.json`
  - `state/reconciliation.json`
  - `state/positions.json`
  - `dashboard/state/last-scan.json`

---

# 1. Weather Data Sources and Forecast Accuracy Methodology

## What the code does

`dashboard/quick-edge.js` builds a forecast ensemble from:
- Open-Meteo
- Open-Meteo ECMWF model (`models=ecmwf_ifs04`)
- NOAA/NWS for US cities
- Xweather if credentials exist
- wttr.in fallback

It assigns fixed base weights:
- Open-Meteo: 40%
- ECMWF: 30%
- NOAA: 20%
- Xweather: 5%
- wttr.in: 5%

It then:
- resolves city coordinates from a static hardcoded mapping
- fetches per-source forecast data
- builds a weighted average temperature forecast
- reduces confidence when sources disagree (`agreementFactor` based on temp spread)
- estimates uncertainty (`sigmaC`) from hardcoded per-source MAE plus model spread

### Strengths

- **Ensemble approach is directionally correct.** This is much better than a single API forecast.
- **Provider diagnostics are fairly rich.** The scanner carries source status, provider failures, cache hits, and source contribution metadata through the pipeline.
- **NOAA special handling for US cities is sensible.** Using NWS hourly data where possible is better than pretending global APIs are equally accurate everywhere.
- **Canonical market discovery is a real strength.** The temperature page / Gamma reconciliation flow is the most serious engineering in this codebase.
- **The code fails closed on some market discovery issues.** That matters more than it sounds.

### Weaknesses

- **Weights are arbitrary, not learned.** The ensemble weights are hardcoded. They are not trained, validated, or recalibrated from reliable outcome data.
- **Confidence numbers are mostly invented.** Source confidences like 0.90, 0.88, 0.83, 0.75, 0.65 are hand-assigned constants, not empirically derived.
- **City coordinate resolution is hardcoded and brittle.** If a city is missing from `CITY_COORDS`, the market is just skipped. This is not scalable.
- **Airport/station proxy coordinates may be wrong for settlement basis.** Many cities map to airport coordinates, which may not match the exchange's settlement source/location exactly.
- **No settlement-source normalization layer.** I do not see a robust mapping from market settlement rules to the actual weather station / archive source used at resolution time.
- **No true historical forecast-vs-outcome backtest pipeline.** The code talks about MAE/reliability, but the actual stored training data often lacks the predicted temperature itself.
- **Forecast cache is in-memory only.** `forecastCache` is a process-local `Map`. Restarts flush it; parallel processes do not share it; stale scans can persist inside the process TTL.
- **No freshness guard at trade decision time.** I do not see a hard rule like “reject trade if forecast data older than X minutes” embedded into execution gating.
- **Legacy daemon forecasting is toy-grade.** `auto-trader-daemon.js` uses only Open-Meteo max temp and hardcoded confidence heuristics. That is not serious enough for production.

### Risks

- **Bad station mapping can create false edge.** If the market resolves off one station and you forecast another, you are trading noise.
- **Model spread is not enough uncertainty modeling.** Weather temperature markets, especially narrow ranges, are highly sensitive near thresholds. A crude Gaussian with a heuristic sigma will overstate confidence.
- **If one source silently degrades, fixed weights still trust it.** There is no reliable real-time source health degradation beyond dropping failed calls.
- **Cache staleness can create phantom edge.** A 10-minute TTL may already matter for fast-moving weather updates; there is no timestamp-based edge decay.

### Improvements

1. **Build a proper forecast verification dataset** with these required fields per trade candidate:
   - market id
   - city
   - settlement source/station
   - forecast timestamp
   - per-source predicted temp/range
   - ensemble predicted temp
   - actual settled temp
   - actual winning outcome
2. **Learn source weights from rolling out-of-sample error**, by city/region/lead time.
3. **Store forecast freshness and reject stale scans** (example: do not trade if source data older than 20-30 minutes near market close).
4. **Map each market to its actual settlement methodology** and station/source, rather than generic city airport coordinates.
5. **Add lead-time buckets** (48h, 24h, 12h, 6h, 3h) because forecast accuracy changes sharply with horizon.
6. **Retire or quarantine `auto-trader-daemon.js`** from any real-money usage.

---

# 2. How Weather Predictions Map to Market Positions (Edge Detection)

## What the code does

In `dashboard/quick-edge.js`:
- it translates the forecast into a probability using `calcEdge()`
- for range/single/above markets it assumes a normal distribution around the forecast mean
- it compares forecast probability vs market midprice
- direction is `BUY YES` if forecast probability > market probability, else `BUY NO`
- it computes edge, EV-ish score, confidence, spread/slippage heuristics, and recommended size

## Strengths

- **There is an explicit probabilistic mapping**, not just threshold crossing logic.
- **Price quality checks exist**: spread, slippage estimate, liquidity minimum.
- **Expected value ranking is better than raw edge ranking.**
- **Trade eligibility is tied to canonical discovery.** This reduces garbage market inclusion.

## Weaknesses

- **The probability model is simplistic and likely miscalibrated.** It uses a normal CDF with heuristic sigma. For narrow temperature bins, this is extremely sensitive and can be wildly wrong.
- **No calibration against realized probabilities.** There is no proof that a computed “70%” market probability is actually 70% out of sample.
- **No distribution asymmetry.** Weather errors are not always symmetric/normal around the mean.
- **No regime handling near cliffs.** When the forecast is close to the contract threshold, tiny model differences cause huge probability swings; I do not see special conservatism there.
- **No settlement granularity correction.** Range markets often need exact handling for degree unit, rounding, source, and interval inclusion. The code uses broad Gaussian approximations.
- **Mid-price use may be optimistic.** Tradable probability is not always the arithmetic midpoint when the book is thin.

## Risks

- **False precision.** A narrow range market can show a large “edge” purely because the sigma heuristic is too tight.
- **Threshold markets will be overtraded near forecast consensus.** This is where most temperature-market losses happen.
- **You can buy both sides across related markets without portfolio awareness.** The training data contains at least **7 market IDs where both BUY YES and BUY NO appear**, which is a huge red flag for either data integrity or execution discipline.

## Improvements

1. **Replace the single Gaussian heuristic** with an empirically calibrated distribution by city + lead time + forecast spread.
2. **Backtest contract probability calibration** across exact market types:
   - exact temp
   - range temp
   - above/below temp
   - precipitation
3. **Add a “near-threshold uncertainty buffer.”** If forecast mean is within, say, 1 sigma of the threshold/range edge, downweight or reject.
4. **Use executable price, not just midpoint**, especially for low-liquidity markets.
5. **Portfolio-aware market selection:** avoid contradictory positions across correlated markets for the same city/date unless explicitly optimized as a ladder/book.

---

# 3. Risk Management

## Dashboard/server.js

### Strengths

- `AUTO_RULES` includes:
  - min edge
  - min confidence
  - max spread
  - max slippage
  - min liquidity
  - size percentage
  - max per trade
  - max concurrent positions
- There is a **re-entry lock/cooldown** mechanism.
- There is some **decision ledgering** for dedupe and state reconciliation.
- There is a **real Bankr balance check** before auto-trading.
- There is an attempt to prevent execution when:
  - dry-run mode is on
  - canonical execution path is not allowed
  - Bankr prompt budget is exhausted

### Weaknesses

- **No true portfolio exposure cap in the main dashboard auto-trader.** I see `maxConcurrent` and `maxPerTrade`, but not a strong aggregate exposure limit enforced before each order.
- **No mark-to-market portfolio risk model.** I do not see VaR-style limits, correlated exposure caps, or daily drawdown enforcement in the main dashboard path.
- **Stop loss logic is weak / fragmented.** The dashboard has exit checking, but the older `state/positions.json` shows a stop loss exit from a totally different lifecycle model. Risk logic appears inconsistent across generations.
- **Recommended size is heuristic and not tied to uncertainty quality.** Size is mostly based on edge bands, not calibrated edge confidence or bankroll fraction from expected value.
- **No hard “do not trade if state/reconciliation is unreliable” global kill switch.** There are partial blocks, but not a clean systemwide safety halt on degraded infra.

## auto-trader-daemon.js

### Weaknesses

- **Very weak risk controls.**
  - daily loss cap is hardcoded assuming a $200 bankroll
  - max open positions hardcoded at 3
  - daily trade limit hardcoded at 5
  - no real exposure math
- **No robust stop-loss execution management.** It tracks `stopLossHit` only at daily level.
- **No portfolio correlation awareness.**
- **No freshness/reconciliation dependency before opening trades.**

## Risks

- **You can stack correlated exposure without realizing it.** Multiple same-city, same-date contracts can all be variants of one weather view.
- **A partially failed execution can leave local and actual exposure diverged.** Then the strategy may think it has room when it does not.
- **A stale balance or position cache can cause overtrading.**

## Improvements

1. Add hard limits enforced in one place:
   - max gross exposure USD
   - max net exposure per city/date
   - max correlated exposure per weather event cluster
   - daily realized + unrealized drawdown stop
2. Use **fractional Kelly with severe haircut**, or simpler fixed fraction sizing tied to calibrated edge quality.
3. If reconciliation/Bankr state is not authoritative, **block new entries**.
4. Remove legacy daemon from execution authority.
5. Add a global **circuit breaker** triggered by:
   - repeated API failures
   - stale forecast data
   - stale Bankr positions cache
   - abnormal fill verification failures
   - drawdown breach

---

# 4. ML Model: Real or Stub?

## Verdict

**Mostly stub / pseudo-ML. Not a credible trained model in current live use.**

## Evidence

### `dashboard/quick-edge.js`
- It tries to load `require('./src/ml-forecaster')`
- But `dashboard/src/ml-forecaster.js` is **missing**
- The code explicitly falls back to raw ensemble if the module is unavailable
- Therefore the advertised ML calibration is **not active** in the dashboard scanner unless that missing module is restored elsewhere

### `scripts/train-model.js`
This script is not training a forecasting model. It is doing lightweight post-hoc bookkeeping:
- counts wins/losses by city, source, bucket
- creates simple multiplicative “adjustment” values
- updates `state/ml-forecaster.json`

This is **not** a real predictive model. It is closer to:
- naive heuristics
- label-count aggregation
- confidence scaling based on win rate

### `state/ml-forecaster.json`
The model file confirms this:
- simple city/source/bucket adjustments
- small sample sizes
- global calibration derived from historical trade win rate
- no trained parameters for actual temperature prediction distribution

### Training data quality is bad
`dashboard/state/training-data.json`:
- 44 records
- **44/44 have `forecast.predictedTemp == null`** in the quick check
- confidence values are basically a few constants (`0.86`, `0.83`, `0.92`, `0.8`)

If the training set lacks predicted temperatures, you are **not training forecast accuracy**. You are mostly scoring trade outcome labels.

## Strengths

- There is at least an attempt to close the loop from resolved trades back into model state.
- City/source/bucket segmentation is the right instinct.

## Weaknesses

- **Missing runtime ML module means the live path likely uses no ML at all.**
- **Training target is wrong.** Win/loss is not the same as forecast error.
- **Outcome labels are contaminated by execution and pricing effects.** A trade can lose even when the forecast was directionally fine, and vice versa.
- **Sample sizes are tiny.** Some adjustments are based on 1 sample.
- **The model can reward noise.** Example: 1/1 becomes a huge positive adjustment.
- **No train/validation split, no out-of-sample evaluation, no calibration plots.**

## Risks

- The system can present a false sense of sophistication (“ML-calibrated”) while actually trading off heuristics and broken history.
- Bad training labels can actively make the model worse.

## Improvements

1. **Stop calling this ML until it is real.** Rename it to calibration heuristics unless/until you have a real model.
2. Train on forecast error first, not trade PnL/win-loss.
3. Require minimum sample sizes before any adjustment is applied.
4. Add decay and shrinkage to global prior.
5. Version and evaluate models out of sample before deployment.
6. Restore the missing runtime module only if it is validated and reproducible.

---

# 5. Data Freshness and Cache Staleness Risk

## Findings

### Forecast cache
- `dashboard/quick-edge.js` uses in-memory cache with TTL default 10 minutes.
- There is no durable timestamp audit attached to each trade decision beyond whatever is embedded in scan outputs.

### Bankr balance cache
- `dashboard/server.js` caches balance for 15 minutes.

### Bankr positions cache
- `dashboard/server.js` caches positions for 10 minutes and may fall back to stale cache on failure.

### Last scan staleness
- `dashboard/state/last-scan.json` showed timestamp `2026-03-10T07:54:02.288Z`, materially stale relative to audit date.
- That same file showed an absurd inconsistency: `edges=10`, `allEdges=24`, but `actionable=304`.
- That suggests state drift, schema drift, or stale/partial writes.

## Strengths

- The system distinguishes between reliable and stale Bankr position sources better than many hobby bots do.
- It annotates some stale-cache states and failure classes.

## Weaknesses

- **Stale cache can still be used operationally.**
- **I do not see strict age-based invalidation before order placement.**
- **No monotonic scan/run versioning binding the forecast used for a trade to the exact execution record.**
- **State files can become semantically inconsistent.**

## Risks

- Trading on stale forecast or stale balance/position state can create duplicate or contradictory positions.
- The dashboard may display “known” state that is no longer true.

## Improvements

1. For every trade, persist:
   - scan id
   - scan timestamp
   - forecast source timestamps
   - market snapshot timestamp
   - execution submit timestamp
2. Refuse entry if any critical input exceeds freshness threshold.
3. Add schema validation for persisted state files on load.
4. Reject or quarantine obviously inconsistent files like `actionable=304` with only a few edges.

---

# 6. Error Handling / What Happens When APIs Fail Mid-Trade?

## Dashboard/server.js

### Strengths

- Better than the rest of the codebase.
- Bankr execution has:
  - prompt submission checks
  - polling
  - explicit timeout behavior
  - event logging
  - pending job persistence
  - startup reconciliation of pending jobs
- Position loading has both direct API and prompt fallback.
- Failure classes (`budget_blocked`, `poll_timeout`, etc.) are tracked.

### Weaknesses

- **Execution success parsing is soft and text-based.** `parseBankrExecutionResult()` treats vague success phrases as success and neutral responses as “submitted but unverified.” That is fragile.
- **Prompt-based execution itself is inherently ambiguous.** You are parsing natural language from an agent to confirm money movement.
- **No hard idempotency key at the Bankr execution layer.** Decision ledger helps locally, but the external side is still prompt-driven.
- **If submit succeeds and local state commit fails, exposure can exist with no local position record.** The code does try to reconcile this later, but this is still dangerous.

## `src/bankr-executor.js`

### Strengths

- Structured polling wrapper
- status normalization
- readable logging

### Weaknesses

- **Uses `X-API-Key` headers while dashboard/server.js uses `Authorization: Bearer`.** One of these may be wrong or at least inconsistent. That is a maintenance and reliability risk.
- **It does not parse execution confirmations robustly.** It mostly reports job completion.
- **The ladder order helper is sequential but simplistic and unguarded.**

## `auto-trader-daemon.js`

### Weaknesses

- **Much weaker execution handling than dashboard path.**
- Polling is every 60 seconds for up to 15 minutes, which is slow and operationally crude.
- It treats completed jobs as success without deeper validation of actual fill semantics.

## Risks

- Mid-trade API failures can leave you in limbo with:
  - order maybe sent
  - maybe not filled
  - maybe partially filled
  - local state not matching broker state
- Natural-language execution confirmation is not enough for real-money reliability.

## Improvements

1. Prefer structured execution/positions APIs over prompt semantics wherever possible.
2. Require post-trade verification before considering exposure authoritative.
3. Add explicit idempotency metadata to prompts and local ledgers.
4. Treat ambiguous completion as **unsafe**, not “good enough.”
5. Add a global “execution degraded” flag that blocks new trades after repeated ambiguous fills.

---

# 7. Reconciliation System: Does It Actually Protect Against Stuck Positions?

## Verdict

**Partially. Better than nothing, but not enough to fully trust.**

## What works

In `dashboard/server.js` there is genuine effort:
- sync open positions from Bankr
- compare local open vs Bankr open
- auto-close stale local positions if Bankr no longer shows them
- create mismatch locks with TTL
- reconcile pending jobs on startup
- reconcile decision ledger entries on startup
- clear stuck positions by re-querying Bankr

These are all good instincts.

## Weaknesses

- **It relies on Bankr open-position visibility being authoritative.** If that endpoint/prompt is stale or incomplete, reconciliation can make the wrong call.
- **Local auto-close after 4 hours can be wrong.** A position can disappear from the open list for reasons other than a clean close.
- **Stuck-position cleaner asks a prompt “OPEN or CLOSED”.** That is not robust enough for final settlement authority.
- **Mismatch locks decay after 6 hours, which may unlock trading before the real cause is fixed.**
- **Reconciliation is only as good as the parsing.** If the Bankr response format shifts, the protection weakens quickly.

## Risks

- False negative: open exposure exists but system thinks it is closed.
- False positive: local state blocks trading even though exposure is actually gone.
- If stale cache is served during failure, reconciliation confidence drops while the bot can still behave as if it knows something.

## Improvements

1. Reconciliation should distinguish:
   - authoritative API truth
   - prompt-derived soft truth
   - stale cache fallback
2. Only auto-close positions on authoritative sources.
3. If only soft truth is available, set `requires_manual_review` instead of closing automatically.
4. Add reconciliation confidence score and use it as an entry gate.
5. Persist exact evidence used for reconciliation (response ids, timestamps, source type).

---

# 8. File-by-File Assessment

## A. `dashboard/server.js`

### Strengths
- Best-engineered component in repo
- better execution telemetry and state handling
- pending-job and decision-ledger recovery are solid ideas
- richer Bankr position sync logic than legacy code
- decent operational observability

### Weaknesses
- too large and overloaded; forecasting, execution, reconciliation, websocket UI, and state management all live together
- missing config file path (`dashboard/config/thresholds.json`) suggests configuration drift
- risk logic is not centralized enough
- uses prompt-based execution confirmation, which is inherently weak
- stale-cache fallback may preserve uptime at the cost of truth

### Risks
- complexity itself becomes risk; hard to reason about corner cases
- bug fixes in one subsystem can silently affect another

### Improvements
- split into modules: scan, risk, execution, reconciliation, persistence, ui
- enforce schema validation on all loaded state
- add authoritative-state requirement for new entries

## B. `dashboard/quick-edge.js`

### Strengths
- strongest forecasting/discovery logic in repo
- real multi-source design
- fail-closed discovery validation
- useful provider diagnostics

### Weaknesses
- ML advertised but effectively absent
- simplistic probability model
- static coords / brittle city coverage
- hardcoded weights and confidences
- monolithic script with mixed concerns

### Risks
- false edge due to bad uncertainty modeling
- silent degradation if source assumptions stop matching reality

### Improvements
- modularize forecast providers and probability engine
- add empirical calibration layer
- tie market settlement source explicitly to forecast source

## C. `src/bankr-executor.js`

### Strengths
- simple wrapper for async Bankr jobs
- reusable polling helper

### Weaknesses
- inconsistent auth/header behavior vs dashboard path
- weaker validation than dashboard path
- basically another parallel execution stack to maintain

### Risks
- drift between execution paths causes subtle bugs

### Improvements
- retire or make dashboard/server.js the single execution authority

## D. `auto-trader-daemon.js`

### Strengths
- simple to understand
- has an explicit legacy guard now

### Weaknesses
- obsolete architecture
- static Feb 14 market list is absurdly stale for production use
- toy forecasting logic
- simplistic risk logic
- not suitable for real money

### Risks
- if accidentally enabled, it can trade on dead assumptions

### Improvements
- decommission it, or keep as a sandbox/demo only

## E. ML/model files in `src/` and related

### Strengths
- almost none beyond intent

### Weaknesses
- no actual runtime `dashboard/src/ml-forecaster.js`
- “training” is heuristic aggregation, not model training
- training data lacks critical predictors

### Risks
- false confidence in a fake ML layer

### Improvements
- either build a real model pipeline or remove ML claims

## F. Config files

### Strengths
- env vars cover many parameters

### Weaknesses
- configuration is fragmented and inconsistent
- missing referenced config file (`dashboard/config/thresholds.json`)
- plaintext secrets are present in `.env`

### Risks
- severe security exposure if repo or machine is compromised
- config drift between dashboard and root environment

### Improvements
- rotate secrets immediately
- move secrets to secure secret management
- validate required config at boot
- delete dead config references

---

# 9. Performance / Historical Data Audit

## Hard numbers from current state

Quick audit of `state/training-data.json`:
- total resolved records: **46**
- wins: **10**
- losses: **36**
- win rate: **21.7%**

By source:
- `open-meteo`: 2W / 1L (tiny sample)
- `bankr-import`: 8W / 35L

Other red flags:
- `dashboard/state/training-data.json` shows **all 44 records with null predicted temperatures**
- multiple records have `sizeUSD: 0`
- multiple records show `result: LOSS` while `tradePnl` is positive, or otherwise semantically confusing
- duplicate same-market opposite-side entries exist

This dataset is **not reliable enough to train or validate anything important**.

---

# 10. Most Dangerous Specific Issues

1. **ML layer missing at runtime but system still speaks like it exists.**
2. **Historical training/eval data is low-quality and possibly self-contradictory.**
3. **Legacy daemon remains in repo and could be misused.**
4. **Execution confirmation relies on Bankr natural language.**
5. **Risk management is incomplete for correlated weather books.**
6. **State/config drift exists (`thresholds.json` missing, stale `last-scan.json`, duplicate paths).**
7. **Secrets are stored in plaintext environment files.**

---

# 11. Priority Fix Plan

## P0 - before any more real-money automation
- Rotate all exposed API keys / tokens / private keys.
- Disable any legacy execution paths permanently unless explicitly sandboxed.
- Require authoritative position sync before new trades.
- Stop labeling the calibration layer as ML.
- Freeze autonomous live trading until historical data integrity is repaired.

## P1 - make the system honest and internally consistent
- Build one canonical execution path only.
- Add schema validation for every state file.
- Clean and re-label training/outcome history.
- Attach exact forecast values and timestamps to every recorded trade.
- Add total exposure and per-city/date exposure limits.

## P2 - improve forecasting and edge quality
- Learn per-source weights by city and lead time.
- Calibrate probability outputs out of sample.
- Add near-threshold uncertainty rejection.
- Build settlement-source mapping.

## P3 - real production readiness
- real monitoring / alerting on degraded state
- formal backtest + shadow-live validation
- authoritative reconciliation evidence trail
- portfolio-level risk engine

---

# Final Verdict

**WeatherClaw has some good bones, especially in the dashboard scanner and reconciliation scaffolding, but it is not yet a trustworthy autonomous real-money weather trading system.**

If I had to summarize in one sentence:

> The codebase contains serious engineering effort, but the forecasting calibration, historical data integrity, and live risk/execution guarantees are not strong enough to justify blind real-money automation.

If this were my money, I would only use the current system in one of these modes:
- research / paper trading
- human-in-the-loop trade suggestions
- extremely small exploratory capital with manual verification

I would **not** let it run autonomously with meaningful size until the P0/P1 issues above are fixed.
