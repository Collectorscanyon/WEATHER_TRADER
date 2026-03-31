/**
 * Merged Market View — CLOB enrichment layer
 *
 * Takes an array of Gamma-discovered market objects and enriches each one
 * with Polymarket CLOB orderbook data where available.
 *
 * Enrichment is best-effort: markets with no token IDs, or markets where
 * the CLOB call fails, are returned unchanged with clobEnriched: false.
 * The caller's flow is never blocked by CLOB failures.
 *
 * Output fields added to each market (when clobEnriched === true):
 *   clobBestBid            - best bid price (0-1)
 *   clobBestAsk            - best ask price (0-1)
 *   clobMidpoint           - (bestBid + bestAsk) / 2
 *   clobSpreadPct          - spread as % of midpoint (0-100 scale)
 *   clobVisibleDepthUsd    - USD depth in top 3 levels each side
 *   clobExecutableEntryPrice  - VWAP buy price walking asks for targetUsd
 *   clobExecutableExitPrice   - VWAP sell price walking bids for targetUsd
 *   clobSlippageEstimatePct   - slippage from best ask as % (0-100 scale)
 *   clobTimestamp          - ms epoch when orderbook was fetched
 *   clobStalenessSeconds   - seconds since fetch (0 when just fetched)
 *   clobTokenId            - the token ID used for CLOB lookup (YES side)
 *   clobEnriched           - true when CLOB data was added
 *
 * Env vars:
 *   CLOB_ENRICH_BATCH_DELAY_MS  - ms between batches (default 200)
 *   CLOB_ENRICH_TARGET_USD      - USD for executable price calc (default 5)
 *   CLOB_ENRICH_ENABLED         - set to 'false' to disable entirely (default enabled)
 */

'use strict';

const axios = require('axios');
const clobAdapter = require('./clob-adapter');

const BATCH_DELAY_MS = Number(process.env.CLOB_ENRICH_BATCH_DELAY_MS) > 0
  ? Number(process.env.CLOB_ENRICH_BATCH_DELAY_MS)
  : 200;
const TARGET_USD = Number(process.env.CLOB_ENRICH_TARGET_USD) > 0
  ? Number(process.env.CLOB_ENRICH_TARGET_USD)
  : 5;
const ENRICH_ENABLED = String(process.env.CLOB_ENRICH_ENABLED || 'true').toLowerCase() !== 'false';

// Gamma hydration cache: market id -> { fields, expiresAt }
const _hydrateCache = new Map();
const HYDRATE_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes — covers one full scan
const GAMMA_MARKET_URL = 'https://gamma-api.polymarket.com/markets';

// Debug instrumentation state (Pass 1.5 — remove after diagnosis)
let _lastDebugInfo = null;

function getLastDebugInfo() {
  return _lastDebugInfo;
}

/**
 * Returns true when a market is missing all token-related fields needed
 * for CLOB enrichment.
 */
function _needsHydration(m) {
  return m.clobTokenIds == null &&
    m.clob_token_ids == null &&
    !Array.isArray(m.tokens) &&
    m.conditionId == null;
}

/**
 * Fetch token fields from Gamma for a single market by ID or slug.
 * Returns only the five fields we care about; null on any failure.
 * Results are cached for HYDRATE_CACHE_TTL_MS.
 *
 * @param {object} market
 * @returns {object|null}
 */
async function _hydrateTokenFields(market) {
  const cacheKey = String(market.id || market.slug || '');
  if (!cacheKey) return null;

  const cached = _hydrateCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.fields;

  try {
    const params = market.id ? { id: market.id } : { slug: market.slug };
    const resp = await axios.get(GAMMA_MARKET_URL, { params, timeout: 8000 });
    const data = Array.isArray(resp.data) ? resp.data[0] : resp.data;
    if (!data) return null;

    const fields = {
      clobTokenIds: data.clobTokenIds ?? null,
      clob_token_ids: data.clob_token_ids ?? null,
      conditionId: data.conditionId ?? null,
      outcomes: data.outcomes ?? null,
      tokens: data.tokens ?? null
    };

    _hydrateCache.set(cacheKey, { fields, expiresAt: Date.now() + HYDRATE_CACHE_TTL_MS });
    return fields;
  } catch (_) {
    return null;
  }
}

function _sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

/**
 * Extract the YES-side token ID from a Gamma market object.
 * Gamma markets carry token/outcome info in several possible shapes.
 *
 * @param {object} market
 * @returns {string|null}
 */
function extractYesTokenId(market) {
  if (!market) return null;

  // Shape 1a: market.clobTokenIds = { yes: '...', no: '...' }
  if (market.clobTokenIds?.yes) return String(market.clobTokenIds.yes);

  // Shape 1b: market.clobTokenIds = '["tokenId1","tokenId2"]' (JSON-encoded string from Gamma API)
  if (typeof market.clobTokenIds === 'string' && market.clobTokenIds.trim().startsWith('[')) {
    try {
      const parsed = JSON.parse(market.clobTokenIds);
      if (Array.isArray(parsed) && parsed[0]) return String(parsed[0]);
    } catch (_) { /* ignore parse errors, fall through */ }
  }

  // Shape 2: market.tokens = [{ outcome: 'Yes', token_id: '...' }, ...]
  if (Array.isArray(market.tokens)) {
    const yesToken = market.tokens.find(t =>
      String(t.outcome || '').toLowerCase() === 'yes' ||
      String(t.name || '').toLowerCase() === 'yes'
    );
    if (yesToken?.token_id) return String(yesToken.token_id);
    // Fallback: first token
    if (market.tokens[0]?.token_id) return String(market.tokens[0].token_id);
  }

  // Shape 3: market.clob_token_ids = ['yesId', 'noId']
  if (Array.isArray(market.clob_token_ids) && market.clob_token_ids[0]) {
    return String(market.clob_token_ids[0]);
  }

  // Shape 4: flat field
  if (market.yesTokenId) return String(market.yesTokenId);
  if (market.tokenId) return String(market.tokenId);

  return null;
}

/**
 * Enrich a single market object with CLOB data.
 *
 * @param {object} market
 * @returns {object} market with CLOB fields added (or unchanged if unavailable)
 */
async function enrichSingleMarket(market) {
  const tokenId = extractYesTokenId(market);
  if (!tokenId) {
    return { ...market, clobEnriched: false, clobSkipReason: 'no_token_id' };
  }

  let ob;
  try {
    ob = await clobAdapter.fetchOrderbook(tokenId, { targetUsd: TARGET_USD });
  } catch (e) {
    return { ...market, clobEnriched: false, clobSkipReason: `fetch_error: ${e.message}` };
  }

  if (!ob) {
    return { ...market, clobEnriched: false, clobSkipReason: 'fetch_returned_null' };
  }

  return {
    ...market,
    clobEnriched: true,
    clobTokenId: tokenId,
    clobBestBid: ob.bestBid,
    clobBestAsk: ob.bestAsk,
    clobMidpoint: ob.midpoint,
    clobSpreadPct: ob.spreadPct,
    clobVisibleDepthUsd: ob.visibleDepthUsd,
    clobExecutableEntryPrice: ob.executableEntryPrice,
    clobExecutableExitPrice: ob.executableExitPrice,
    clobSlippageEstimatePct: ob.slippageEstimatePct,
    clobTimestamp: ob.timestamp,
    clobStalenessSeconds: 0, // just fetched
    clobTopBids: ob.topBids,
    clobTopAsks: ob.topAsks
  };
}

/**
 * Enrich an array of markets with CLOB orderbook data.
 * Processes serially with a small delay between calls to respect rate limits.
 *
 * @param {object[]} markets - array of Gamma market objects
 * @returns {object[]} same array with CLOB fields added where available
 */
async function enrichMarketsWithClob(markets, { deadline = Infinity } = {}) {
  if (!ENRICH_ENABLED) return markets;
  if (!Array.isArray(markets) || markets.length === 0) return markets;

  // --- BOUNDED TOKEN HYDRATION PASS ---
  // Only hydrate markets missing token metadata, ranked by trading priority,
  // capped at HYDRATE_BUDGET to keep scan time predictable.
  // Priority order: tradeEligible > eventQualified > liquidity+volume desc.
  const HYDRATE_BUDGET = Number(process.env.CLOB_HYDRATE_BUDGET) > 0
    ? Number(process.env.CLOB_HYDRATE_BUDGET)
    : 30;

  const needsHydrationIdxs = [];
  for (let i = 0; i < markets.length; i++) {
    if (_needsHydration(markets[i])) needsHydrationIdxs.push(i);
  }

  // Rank: tradeEligible first, then eventQualified, then by liquidity+volume desc
  needsHydrationIdxs.sort((a, b) => {
    const ma = markets[a], mb = markets[b];
    if (ma.tradeEligible !== mb.tradeEligible) return ma.tradeEligible ? -1 : 1;
    if (ma.eventQualified !== mb.eventQualified) return ma.eventQualified ? -1 : 1;
    const scoreA = Number(ma.liquidity || 0) + Number(ma.volume || 0);
    const scoreB = Number(mb.liquidity || 0) + Number(mb.volume || 0);
    return scoreB - scoreA;
  });

  const budgetedIdxs = needsHydrationIdxs.slice(0, HYDRATE_BUDGET);
  const hydrationEligible = needsHydrationIdxs.length;
  const hydrationCapped = hydrationEligible > HYDRATE_BUDGET;
  let hydratedCount = 0;

  for (let k = 0; k < budgetedIdxs.length; k++) {
    if (Date.now() > deadline) {
      console.log(`[CLOB-HYDRATE] Deadline reached after ${hydratedCount} hydrations — skipping remaining ${budgetedIdxs.length - k}`);
      break;
    }
    const i = budgetedIdxs[k];
    const fields = await _hydrateTokenFields(markets[i]);
    if (fields) {
      markets[i] = { ...markets[i], ...fields };
      hydratedCount++;
    }
    if (k < budgetedIdxs.length - 1) await _sleep(80); // 80 ms between hydration calls
  }

  console.log(
    `[CLOB-HYDRATE] eligible=${hydrationEligible} budget=${HYDRATE_BUDGET}` +
    ` hydrated=${hydratedCount} capped=${hydrationCapped}`
  );

  // --- DEBUG INSTRUMENTATION (Pass 1.5) ---
  const shapeCounters = {
    clobTokenIds_string: 0,
    clobTokenIds_array: 0,
    clobTokenIds_object: 0,
    clob_token_ids_string: 0,
    clob_token_ids_array: 0,
    tokens_array: 0,
    none: 0
  };
  const noTokenSamples = []; // first 3 markets with no_token_id

  const result = [];
  for (let i = 0; i < markets.length; i++) {
    if (Date.now() > deadline) {
      // Push remaining markets unenriched rather than blocking further
      for (let j = i; j < markets.length; j++) result.push(markets[j]);
      console.log(`[CLOB-ENRICH] Deadline reached after ${i} markets — skipped remaining ${markets.length - i}`);
      break;
    }
    const m = markets[i];

    // Classify shape before enrichment
    if (m.clobTokenIds != null) {
      if (typeof m.clobTokenIds === 'string') shapeCounters.clobTokenIds_string++;
      else if (Array.isArray(m.clobTokenIds)) shapeCounters.clobTokenIds_array++;
      else if (typeof m.clobTokenIds === 'object') shapeCounters.clobTokenIds_object++;
    } else if (m.clob_token_ids != null) {
      if (typeof m.clob_token_ids === 'string') shapeCounters.clob_token_ids_string++;
      else if (Array.isArray(m.clob_token_ids)) shapeCounters.clob_token_ids_array++;
    } else if (Array.isArray(m.tokens)) {
      shapeCounters.tokens_array++;
    } else {
      shapeCounters.none++;
    }

    const enriched = await enrichSingleMarket(m);

    // Capture samples for no_token_id markets
    if (enriched.clobSkipReason === 'no_token_id' && noTokenSamples.length < 3) {
      noTokenSamples.push({
        id: m.id || m.conditionId || '(no id)',
        slug: m.slug || m.question || '(no slug)',
        keys: Object.keys(m).sort(),
        typeof_clobTokenIds: typeof m.clobTokenIds,
        raw_clobTokenIds: m.clobTokenIds != null ? String(m.clobTokenIds).slice(0, 120) : '(undefined)',
        typeof_clob_token_ids: typeof m.clob_token_ids,
        raw_clob_token_ids: m.clob_token_ids != null ? String(m.clob_token_ids).slice(0, 120) : '(undefined)',
        hasTokens: Array.isArray(m.tokens),
        tokensLength: Array.isArray(m.tokens) ? m.tokens.length : 0,
        extractorResult: extractYesTokenId(m)
      });
    }

    result.push(enriched);
    if (i < markets.length - 1 && BATCH_DELAY_MS > 0) {
      await _sleep(BATCH_DELAY_MS);
    }
  }

  // Log to stdout for Render logs
  console.log('[CLOB-DEBUG] shapeCounters:', JSON.stringify(shapeCounters));
  if (noTokenSamples.length > 0) {
    console.log('[CLOB-DEBUG] noTokenSamples:', JSON.stringify(noTokenSamples, null, 2));
  }

  // Store on module for retrieval by quick-edge.js
  _lastDebugInfo = {
    shapeCounters, noTokenSamples,
    hydratedCount, hydrationEligible, hydrationCapped,
    ts: Date.now()
  };

  return result;
}

/**
 * Add staleness to already-enriched markets based on current time.
 * Useful when markets were enriched earlier in the same scan and
 * you want updated staleness values at use time.
 *
 * @param {object[]} markets
 * @returns {object[]}
 */
function updateStaleness(markets) {
  const now = Date.now();
  return markets.map(m => {
    if (!m.clobEnriched || !m.clobTimestamp) return m;
    return {
      ...m,
      clobStalenessSeconds: Math.round((now - m.clobTimestamp) / 1000)
    };
  });
}

module.exports = {
  enrichMarketsWithClob,
  enrichSingleMarket,
  extractYesTokenId,
  updateStaleness,
  getLastDebugInfo
};
