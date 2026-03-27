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

const clobAdapter = require('./clob-adapter');

const BATCH_DELAY_MS = Number(process.env.CLOB_ENRICH_BATCH_DELAY_MS) > 0
  ? Number(process.env.CLOB_ENRICH_BATCH_DELAY_MS)
  : 200;
const TARGET_USD = Number(process.env.CLOB_ENRICH_TARGET_USD) > 0
  ? Number(process.env.CLOB_ENRICH_TARGET_USD)
  : 5;
const ENRICH_ENABLED = String(process.env.CLOB_ENRICH_ENABLED || 'true').toLowerCase() !== 'false';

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
async function enrichMarketsWithClob(markets) {
  if (!ENRICH_ENABLED) return markets;
  if (!Array.isArray(markets) || markets.length === 0) return markets;

  const result = [];
  for (let i = 0; i < markets.length; i++) {
    const enriched = await enrichSingleMarket(markets[i]);
    result.push(enriched);
    // Add delay between requests (except after last one)
    if (i < markets.length - 1 && BATCH_DELAY_MS > 0) {
      await _sleep(BATCH_DELAY_MS);
    }
  }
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
  updateStaleness
};
