import test from 'node:test';
import assert from 'node:assert/strict';

import { createPacket } from './packet-contract.mjs';
import { reduceCouncilDecision, reduceCouncilState, COUNCIL_PRECEDENCE } from './council-reducer.mjs';

const NOW = Date.parse('2026-03-10T16:00:00.000Z');

function packet(overrides) {
  return createPacket({
    generatedAt: '2026-03-10T15:59:30.000Z',
    ttlMs: 10 * 60 * 1000,
    confidence: 'high',
    authoritative: 'yes',
    recommendation: 'APPROVED',
    blockers: [],
    ...overrides
  });
}

function healthySet(overrides = {}) {
  return {
    forecast: packet({ packetType: 'forecast_packet', agentId: 'wc-forecast', lane: 'forecast', role: 'wc-forecast', claim: 'forecast clean', handoff: 'wc-mispricing', payload: { forecastDegraded: false }, ...(overrides.forecast || {}) }),
    mispricing: packet({ packetType: 'mispricing_packet', agentId: 'wc-mispricing', lane: 'mispricing', role: 'wc-mispricing', claim: 'edge board strong', handoff: 'wc-risk', payload: { candidateCount: 2 }, ...(overrides.mispricing || {}) }),
    risk: packet({ packetType: 'risk_gate_packet', agentId: 'wc-risk', lane: 'risk', role: 'wc-risk', claim: 'risk okay', handoff: 'wc-execution', payload: { veto: false, sizeClass: 'normal' }, ...(overrides.risk || {}) }),
    execution: packet({ packetType: 'execution_readiness_packet', agentId: 'wc-execution', lane: 'execution', role: 'wc-execution', claim: 'send-path ready', handoff: 'wc-position', payload: { canonicalExecutor: 'dashboard/server.js', liveTradingEnabled: true, executionEnabled: true, bankrReachable: true, sendPathReady: true }, ...(overrides.execution || {}) }),
    position: packet({ packetType: 'position_recon_packet', agentId: 'wc-position', lane: 'position', role: 'wc-position', claim: 'positions clean', handoff: 'agent-council', payload: { truthSplit: false, reconciliationStatus: 'clean' }, ...(overrides.position || {}) })
  };
}

test('reducer precedence is stable', () => {
  assert.deepEqual(COUNCIL_PRECEDENCE, ['BLOCKED_INFRA', 'BLOCKED_DATA', 'REJECTED', 'WATCHLIST', 'APPROVED_SMALL', 'APPROVED']);
});

test('reducer returns APPROVED when all packets are fresh and green', () => {
  const result = reduceCouncilDecision(healthySet(), { now: NOW });
  assert.equal(result.finalState, 'APPROVED');
  assert.equal(reduceCouncilState(healthySet(), { now: NOW }), 'APPROVED');
});

test('reducer returns APPROVED_SMALL when a lane limits size', () => {
  const result = reduceCouncilDecision(healthySet({ risk: { recommendation: 'APPROVED_SMALL', payload: { veto: false, sizeClass: 'small' } } }), { now: NOW });
  assert.equal(result.finalState, 'APPROVED_SMALL');
});

test('reducer returns WATCHLIST when any required lane is watchlist', () => {
  const result = reduceCouncilDecision(healthySet({ mispricing: { recommendation: 'WATCHLIST' } }), { now: NOW });
  assert.equal(result.finalState, 'WATCHLIST');
});

test('reducer returns REJECTED when risk veto is active', () => {
  const result = reduceCouncilDecision(healthySet({ risk: { recommendation: 'REJECTED', failureClass: 'RISK_VETO', payload: { veto: true } } }), { now: NOW });
  assert.equal(result.finalState, 'REJECTED');
  assert.equal(result.derived.riskVeto, true);
});

test('reducer returns BLOCKED_INFRA when execution says canonical executor is wrong', () => {
  const result = reduceCouncilDecision(healthySet({ execution: { payload: { canonicalExecutor: 'sidecar-runner', liveTradingEnabled: true, executionEnabled: true, bankrReachable: true, sendPathReady: true } } }), { now: NOW });
  assert.equal(result.finalState, 'BLOCKED_INFRA');
});

test('reducer returns BLOCKED_DATA when position truth is split', () => {
  const result = reduceCouncilDecision(healthySet({ position: { recommendation: 'BLOCKED_DATA', failureClass: 'TRUTH_SPLIT', payload: { truthSplit: true } } }), { now: NOW });
  assert.equal(result.finalState, 'BLOCKED_DATA');
});

test('reducer returns BLOCKED_DATA for stale required packets', () => {
  const result = reduceCouncilDecision(healthySet({ forecast: { generatedAt: '2026-03-10T15:00:00.000Z', ttlMs: 60_000 } }), { now: NOW });
  assert.equal(result.finalState, 'BLOCKED_DATA');
});
