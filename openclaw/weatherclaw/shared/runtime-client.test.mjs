import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getScanResults,
  getGovernance,
  getPositions,
  getBankrPositions,
  getRuntimeSnapshot,
  RUNTIME_ENDPOINTS
} from './runtime-client.mjs';

function makeJsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

test('runtime client returns AUTH_MISSING before network calls when password is absent', async () => {
  let called = false;
  const result = await getScanResults({
    config: { baseUrl: 'https://example.test', user: 'perry', password: '', timeoutMs: 1000, scanStaleMs: 1000, healthStaleMs: 1000, bankrStaleMs: 1000, reconStaleMs: 1000 },
    fetchImpl: async () => {
      called = true;
      throw new Error('should not fetch');
    }
  });

  assert.equal(called, false);
  assert.equal(result.failureClass, 'AUTH_MISSING');
  assert.equal(result.authoritative, false);
});

test('scan-results becomes non-authoritative when stale', async () => {
  const now = Date.parse('2026-03-10T16:00:00.000Z');
  const staleTimestamp = '2026-03-10T15:00:00.000Z';
  const result = await getScanResults({
    config: { baseUrl: 'https://example.test', user: 'perry', password: 'secret', timeoutMs: 1000, scanStaleMs: 5 * 60 * 1000, healthStaleMs: 1000, bankrStaleMs: 1000, reconStaleMs: 1000 },
    now,
    fetchImpl: async () => makeJsonResponse({ timestamp: staleTimestamp, failClosedStatus: 'PASS', edges: [] })
  });

  assert.equal(result.authoritative, false);
  assert.equal(result.failureClass, 'STALE_SCAN');
  assert.equal(result.summary.ageMs, 60 * 60 * 1000);
});

test('/api/positions is always supportive and non-authoritative', async () => {
  const result = await getPositions({
    config: { baseUrl: 'https://example.test', user: 'perry', password: 'secret', timeoutMs: 1000, scanStaleMs: 1000, healthStaleMs: 1000, bankrStaleMs: 1000, reconStaleMs: 1000 },
    fetchImpl: async () => makeJsonResponse({ positions: [{ marketId: '1' }], summary: { bankrollBase: 200 } })
  });

  assert.equal(result.endpoint, RUNTIME_ENDPOINTS.positions);
  assert.equal(result.authoritative, false);
  assert.equal(result.failureClass, 'NON_AUTHORITATIVE_LOCAL');
  assert.equal(result.summary.positionCount, 1);
});

test('/api/bankr-positions is authoritative only when reliable and error-free', async () => {
  const authoritative = await getBankrPositions({
    config: { baseUrl: 'https://example.test', user: 'perry', password: 'secret', timeoutMs: 1000, scanStaleMs: 1000, healthStaleMs: 1000, bankrStaleMs: 30 * 60 * 1000, reconStaleMs: 1000 },
    now: Date.parse('2026-03-10T16:00:00.000Z'),
    fetchImpl: async () => makeJsonResponse({ positions: [{ marketId: '1' }], fetchedAt: '2026-03-10T15:59:00.000Z', reliable: true, error: null })
  });
  assert.equal(authoritative.authoritative, true);
  assert.equal(authoritative.failureClass, 'NONE');

  const degraded = await getBankrPositions({
    config: { baseUrl: 'https://example.test', user: 'perry', password: 'secret', timeoutMs: 1000, scanStaleMs: 1000, healthStaleMs: 1000, bankrStaleMs: 30 * 60 * 1000, reconStaleMs: 1000 },
    now: Date.parse('2026-03-10T16:00:00.000Z'),
    fetchImpl: async () => makeJsonResponse({ positions: [{ marketId: '1' }], fetchedAt: '2026-03-10T15:59:00.000Z', reliable: false, error: 'cache stale' })
  });
  assert.equal(degraded.authoritative, false);
  assert.equal(degraded.failureClass, 'BANKR_DEGRADED');
});

test('governance normalization maps dashboard canonical executor to dashboard/server.js', async () => {
  const result = await getGovernance({
    config: { baseUrl: 'https://example.test', user: 'perry', password: 'secret', timeoutMs: 1000, scanStaleMs: 1000, healthStaleMs: 1000, bankrStaleMs: 1000, reconStaleMs: 1000 },
    fetchImpl: async () => makeJsonResponse({
      canonicalExecutor: 'dashboard',
      enforceCanonicalPath: true,
      dryRunMode: false,
      liveTradingEnabled: true,
      executionEnabled: true,
      recentDecisions: []
    })
  });

  assert.equal(result.authoritative, true);
  assert.equal(result.summary.canonicalExecutionAuthority, 'dashboard/server.js');
});

test('runtime snapshot merges normalized endpoint state', async () => {
  const now = Date.parse('2026-03-10T16:00:00.000Z');
  const responses = {
    '/api/scan-results': { timestamp: '2026-03-10T15:59:00.000Z', failClosedStatus: 'PASS', edges: [{ slug: 'x' }], actionableCount: 1, watchlistCount: 0 },
    '/api/governance': { canonicalExecutor: 'dashboard', enforceCanonicalPath: true, dryRunMode: true, liveTradingEnabled: false, executionEnabled: false, recentDecisions: [] },
    '/api/health': { ok: true, wsClients: 1, scanInFlight: false, bankrSyncInFlight: false, lastScanAt: '2026-03-10T15:59:00.000Z', bankrFetchedAt: '2026-03-10T15:58:00.000Z' },
    '/api/positions': { positions: [], summary: {} },
    '/api/bankr-positions': { positions: [], fetchedAt: '2026-03-10T15:58:00.000Z', reliable: true, error: null },
    '/api/reconciliation-history': []
  };

  const snapshot = await getRuntimeSnapshot({
    config: { baseUrl: 'https://example.test', user: 'perry', password: 'secret', timeoutMs: 1000, scanStaleMs: 10 * 60 * 1000, healthStaleMs: 10 * 60 * 1000, bankrStaleMs: 10 * 60 * 1000, reconStaleMs: 10 * 60 * 1000 },
    now,
    fetchImpl: async (url) => {
      const pathname = new URL(url).pathname;
      return makeJsonResponse(responses[pathname]);
    }
  });

  assert.equal(snapshot.summary.canonicalExecutionAuthority, 'dashboard/server.js');
  assert.equal(snapshot.summary.scanAuthoritative, true);
  assert.equal(snapshot.summary.bankrAuthoritative, true);
  assert.equal(snapshot.summary.localPositionsSupportive, true);
});
