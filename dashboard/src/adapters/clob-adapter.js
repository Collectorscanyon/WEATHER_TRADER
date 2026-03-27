/**
 * Polymarket CLOB Adapter — READ-ONLY
 *
 * Provides read-only access to Polymarket's Central Limit Order Book (CLOB).
 * Used for market intelligence (best bid/ask, depth, spread, slippage) only.
 *
 * COMPLIANCE NOTE (US users):
 *   Direct Polymarket order submission is DISABLED by default.
 *   This adapter has NO buy/sell/order functions — reads only.
 *   Writes remain blocked per POLYMARKET_WRITE_ALLOWED policy.
 *
 * Public endpoints require no credentials.
 * Authenticated endpoints (account state) require API key/secret/passphrase.
 *
 * Env vars:
 *   POLYMARKET_CLOB_API_URL     = https://clob.polymarket.com (default)
 *   POLYMARKET_CLOB_API_KEY     = optional, for authenticated reads
 *   POLYMARKET_CLOB_SECRET      = optional
 *   POLYMARKET_CLOB_PASSPHRASE  = optional
 *   CLOB_CACHE_TTL_MS           = 30000 (30s default)
 *   CLOB_REQUEST_TIMEOUT_MS     = 8000 (8s default)
 */

'use strict';

const axios = require('axios');

const CLOB_BASE_URL = (process.env.POLYMARKET_CLOB_API_URL || 'https://clob.polymarket.com').replace(/\/+$/, '');
const CACHE_TTL_MS = Number(process.env.CLOB_CACHE_TTL_MS) > 0
  ? Number(process.env.CLOB_CACHE_TTL_MS)
  : 30000;
const REQUEST_TIMEOUT_MS = Number(process.env.CLOB_REQUEST_TIMEOUT_MS) > 0
  ? Number(process.env.CLOB_REQUEST_TIMEOUT_MS)
  : 8000;

// Internal cache: tokenId -> { data, expiresAt }
const _cache = new Map();

// Naive rate-limiter: track last request time
let _lastRequestAt = 0;
const MIN_REQUEST_INTERVAL_MS = 1000; // max 1 req/sec across all tokens

function _getCacheKey(endpoint, tokenId) {
  return `${endpoint}:${tokenId}`;
}

function _getCached(key) {
  const entry = _cache.get(key);
  if (entry && entry.expiresAt > Date.now()) return entry.data;
  return null;
}

function _setCache(key, data) {
  _cache.set(key, { data, expiresAt: Date.now() + CACHE_TTL_MS });
}

async function _throttle() {
  const now = Date.now();
  const elapsed = now - _lastRequestAt;
  if (elapsed < MIN_REQUEST_INTERVAL_MS) {
    await new Promise(r => setTimeout(r, MIN_REQUEST_INTERVAL_MS - elapsed));
  }
  _lastRequestAt = Date.now();
}

function _buildHeaders() {
  const headers = { 'Accept': 'application/json' };
  const key = process.env.POLYMARKET_CLOB_API_KEY;
  if (key) {
    // CLOB API uses key in Authorization header for authenticated reads
    headers['Authorization'] = `Bearer ${key}`;
  }
  return headers;
}

/**
 * Walk an orderbook side to compute VWAP fill price for a given USD amount.
 * levels: array of { price, size } sorted best-first (bids: desc, asks: asc)
 * Returns { fillPrice, fillableUsd, fullyFillable, levels }
 */
function _computeExecutablePrice(levels, targetUsd = 5) {
  if (!Array.isArray(levels) || levels.length === 0) {
    return { fillPrice: null, fillableUsd: 0, fullyFillable: false };
  }
  let remaining = targetUsd;
  let totalCost = 0;
  let totalShares = 0;
  for (const level of levels) {
    const price = Number(level.price);
    const size = Number(level.size);
    if (!Number.isFinite(price) || !Number.isFinite(size) || price <= 0 || size <= 0) continue;
    const levelUsd = price * size; // USD value of this level
    const take = Math.min(remaining, levelUsd);
    const shares = take / price;
    totalCost += take;
    totalShares += shares;
    remaining -= take;
    if (remaining <= 0) break;
  }
  if (totalShares === 0) return { fillPrice: null, fillableUsd: 0, fullyFillable: false };
  return {
    fillPrice: Math.round((totalCost / totalShares) * 10000) / 10000,
    fillableUsd: Math.round((targetUsd - remaining) * 100) / 100,
    fullyFillable: remaining <= 0.01
  };
}

/**
 * Compute visible top-of-book depth in USD (sum of top N levels).
 */
function _computeVisibleDepth(bids = [], asks = [], topN = 3) {
  let depth = 0;
  for (const level of bids.slice(0, topN)) {
    const price = Number(level.price);
    const size = Number(level.size);
    if (Number.isFinite(price) && Number.isFinite(size)) depth += price * size;
  }
  for (const level of asks.slice(0, topN)) {
    const price = Number(level.price);
    const size = Number(level.size);
    if (Number.isFinite(price) && Number.isFinite(size)) depth += price * size;
  }
  return Math.round(depth * 100) / 100;
}

/**
 * Fetch the raw orderbook for a token.
 * GET /book?token_id=<tokenId>
 *
 * @param {string} tokenId - Polymarket token ID (YES or NO side)
 * @returns {object|null} raw response or null on failure
 */
async function fetchRawOrderbook(tokenId) {
  if (!tokenId) return null;
  const key = _getCacheKey('book', tokenId);
  const cached = _getCached(key);
  if (cached) return cached;

  await _throttle();
  try {
    const res = await axios.get(`${CLOB_BASE_URL}/book`, {
      params: { token_id: tokenId },
      headers: _buildHeaders(),
      timeout: REQUEST_TIMEOUT_MS
    });
    const data = res.data;
    _setCache(key, data);
    return data;
  } catch (e) {
    return null;
  }
}

/**
 * Fetch orderbook and return enriched view.
 * Includes: bestBid, bestAsk, midpoint, spreadPct, visibleDepthUsd,
 *           executableEntryPrice, executableExitPrice, slippageEstimatePct,
 *           timestamp, staleness.
 *
 * @param {string} tokenId
 * @param {object} opts
 * @param {number} opts.targetUsd  - USD size for executable price calc (default 5)
 * @returns {object|null}
 */
async function fetchOrderbook(tokenId, opts = {}) {
  if (!tokenId) return null;
  const targetUsd = Number(opts.targetUsd || 5);

  const raw = await fetchRawOrderbook(tokenId);
  if (!raw) return null;

  const bids = Array.isArray(raw.bids) ? raw.bids : [];
  const asks = Array.isArray(raw.asks) ? raw.asks : [];

  const bestBid = bids.length > 0 ? Number(bids[0].price) : null;
  const bestAsk = asks.length > 0 ? Number(asks[0].price) : null;
  const midpoint = (bestBid !== null && bestAsk !== null)
    ? Math.round(((bestBid + bestAsk) / 2) * 10000) / 10000
    : null;

  const spreadRaw = (bestBid !== null && bestAsk !== null) ? (bestAsk - bestBid) : null;
  // Spread percent: relative to midpoint, expressed as 0-100
  const spreadPct = (spreadRaw !== null && midpoint && midpoint > 0)
    ? Math.round((spreadRaw / midpoint) * 10000) / 100
    : null;

  const visibleDepthUsd = _computeVisibleDepth(bids, asks, 3);

  // Entry price = walking asks (buying YES)
  const entryResult = _computeExecutablePrice(asks, targetUsd);
  // Exit price = walking bids (selling YES back)
  const exitResult = _computeExecutablePrice(bids, targetUsd);

  // Slippage: difference between executable entry and best ask, as pct of best ask
  const slippagePct = (entryResult.fillPrice !== null && bestAsk !== null && bestAsk > 0)
    ? Math.round(Math.abs((entryResult.fillPrice - bestAsk) / bestAsk) * 10000) / 100
    : null;

  const timestamp = Date.now();

  return {
    tokenId,
    bestBid,
    bestAsk,
    midpoint,
    spreadPct,
    visibleDepthUsd,
    executableEntryPrice: entryResult.fillPrice,
    executableExitPrice: exitResult.fillPrice,
    slippageEstimatePct: slippagePct,
    entryFillableUsd: entryResult.fillableUsd,
    exitFillableUsd: exitResult.fillableUsd,
    topBids: bids.slice(0, 5).map(l => ({ price: Number(l.price), size: Number(l.size) })),
    topAsks: asks.slice(0, 5).map(l => ({ price: Number(l.price), size: Number(l.size) })),
    timestamp,
    staleness: 0, // freshly fetched
    source: 'clob_api'
  };
}

/**
 * Fetch midpoint price for a token.
 * GET /midpoint?token_id=<tokenId>
 *
 * @param {string} tokenId
 * @returns {number|null}
 */
async function fetchMidpoint(tokenId) {
  if (!tokenId) return null;
  const key = _getCacheKey('midpoint', tokenId);
  const cached = _getCached(key);
  if (cached !== null) return cached;

  await _throttle();
  try {
    const res = await axios.get(`${CLOB_BASE_URL}/midpoint`, {
      params: { token_id: tokenId },
      headers: _buildHeaders(),
      timeout: REQUEST_TIMEOUT_MS
    });
    const mid = Number(res.data?.mid);
    const val = Number.isFinite(mid) ? mid : null;
    _setCache(key, val);
    return val;
  } catch (e) {
    return null;
  }
}

/**
 * Fetch spread for a token.
 * GET /spread?token_id=<tokenId>
 *
 * @param {string} tokenId
 * @returns {number|null} spread as decimal (not percent)
 */
async function fetchSpread(tokenId) {
  if (!tokenId) return null;
  const key = _getCacheKey('spread', tokenId);
  const cached = _getCached(key);
  if (cached !== null) return cached;

  await _throttle();
  try {
    const res = await axios.get(`${CLOB_BASE_URL}/spread`, {
      params: { token_id: tokenId },
      headers: _buildHeaders(),
      timeout: REQUEST_TIMEOUT_MS
    });
    const spread = Number(res.data?.spread);
    const val = Number.isFinite(spread) ? spread : null;
    _setCache(key, val);
    return val;
  } catch (e) {
    return null;
  }
}

/**
 * Returns status/config info about this adapter.
 */
function getClobStatus() {
  return {
    baseUrl: CLOB_BASE_URL,
    cacheTtlMs: CACHE_TTL_MS,
    requestTimeoutMs: REQUEST_TIMEOUT_MS,
    authenticated: !!(process.env.POLYMARKET_CLOB_API_KEY),
    writeOperations: false, // adapter is read-only by design
    cacheSize: _cache.size
  };
}

/**
 * Clear internal cache (useful for testing).
 */
function clearCache() {
  _cache.clear();
}

module.exports = {
  fetchOrderbook,
  fetchRawOrderbook,
  fetchMidpoint,
  fetchSpread,
  getClobStatus,
  clearCache,
  // internal helpers exposed for testing
  _computeExecutablePrice,
  _computeVisibleDepth
};
