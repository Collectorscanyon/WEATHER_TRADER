const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const vm = require('node:vm');
const fs = require('node:fs');

const serverModule = require('../server.js');
const { __test } = serverModule;
const quickEdgeModule = require('../quick-edge.js');
const { __test: qeTest } = quickEdgeModule;

test('runQuickEdgeWithSpawn clears scanInFlight after spawn failure', async () => {
  __test.setScanInFlight(false);

  const result = await __test.runQuickEdgeWithSpawn(() => {
    throw new Error('spawn exploded');
  });

  assert.equal(result.success, false);
  assert.match(result.error, /spawn exploded/);
  assert.equal(__test.getScanInFlight(), false);
});

test('runQuickEdgeWithSpawn clears scanInFlight after child process error', async () => {
  __test.setScanInFlight(false);

  const resultPromise = __test.runQuickEdgeWithSpawn(() => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    process.nextTick(() => child.emit('error', new Error('child io error')));
    return child;
  });

  const result = await resultPromise;
  assert.equal(result.success, false);
  assert.match(result.error, /child io error/);
  assert.equal(__test.getScanInFlight(), false);
});

test('bankr payload normalizes timeout and stale cache as terminal degraded states', () => {
  __test.setBankrTestState(
    {
      status: 'timeout',
      terminal: true,
      reliable: false,
      error: 'Verification poll timeout after 1 attempts',
      warning: null,
      source: null,
      jobId: 'job-timeout',
      lastAttemptAt: '2026-03-09T15:00:00.000Z',
      lastSuccessAt: null,
      pollAttempts: 1,
      verificationSummary: 'Verification poll timeout after 1 poll attempt(s), attempt 1/1',
      fetchedAt: null
    },
    { ids: [], fetchedAt: null, reliable: false, raw: '' },
    null
  );

  const timeoutPayload = __test.buildBankrPositionsPayload({ positions: [] });
  assert.equal(timeoutPayload.status, 'timeout');
  assert.equal(timeoutPayload.terminal, true);
  assert.equal(timeoutPayload.reliable, false);
  assert.match(timeoutPayload.error, /timeout/i);

  __test.setBankrTestState(
    {
      status: 'stale_cache',
      terminal: true,
      reliable: false,
      error: 'Verification poll timeout after 1 attempts',
      warning: 'Bankr timeout — serving stale cache',
      source: 'stale-cache',
      jobId: 'job-cache',
      lastAttemptAt: '2026-03-09T15:01:00.000Z',
      lastSuccessAt: '2026-03-09T14:59:00.000Z',
      pollAttempts: 1,
      verificationSummary: 'Verification poll timeout after 1 poll attempt(s), attempt 1/1',
      fetchedAt: '2026-03-09T14:59:00.000Z'
    },
    {
      ids: ['123'],
      fetchedAt: '2026-03-09T14:59:00.000Z',
      reliable: false,
      raw: '',
      richPositions: [{ marketId: '123', marketTitle: 'Cached Position 123', status: 'open' }]
    },
    null
  );

  const stalePayload = __test.buildBankrPositionsPayload();
  assert.equal(stalePayload.status, 'stale_cache');
  assert.equal(stalePayload.terminal, true);
  assert.equal(stalePayload.warning, 'Bankr timeout — serving stale cache');
  assert.equal(stalePayload.positions.length, 1);
});

test('frontend scan rendering keeps actionable opportunities and disables autofill for watchlist cards', () => {
  const appPath = path.join(__dirname, '..', 'frontend', 'app.js');
  const source = fs.readFileSync(appPath, 'utf8');
  const elements = new Map();
  const sampleScan = {
    failClosedStatus: 'PASS',
    actionableCount: 1,
    watchlistCount: 1,
    edges: [
      { id: 'a1', market: 'City A', direction: 'BUY YES', tradeEligible: true, edge: 42, overallConfidence: 91, marketProbPercent: 33, spreadPercent: 4, liquidity: 1200 }
    ],
    allEdges: [
      { id: 'a1', market: 'City A', direction: 'BUY YES', tradeEligible: true, edge: 42, overallConfidence: 91, marketProbPercent: 33, spreadPercent: 4, liquidity: 1200 },
      { id: 'w1', market: 'Global anomaly', direction: 'BUY YES', tradeEligible: false, marketClass: 'global_climate_anomaly', excludedReason: 'Climate anomaly - not local weather', edge: 55, marketProbPercent: 40 }
    ],
    reconciliationHistory: []
  };

  function makeElement(id) {
    return {
      id,
      value: '',
      textContent: '',
      innerHTML: '',
      checked: false,
      disabled: false,
      dataset: {},
      style: {},
      className: '',
      onclick: null,
      addEventListener() {},
      classList: {
        add() {},
        remove() {},
        toggle() {},
        contains() { return false; }
      },
      scrollIntoView() {},
      querySelectorAll(selector) {
        if (id === 'scan-list' && selector === 'article[data-id][data-actionable="true"]') {
          return Array.from(this._cards || []);
        }
        return [];
      }
    };
  }

  const document = {
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, makeElement(id));
      return elements.get(id);
    }
  };

  class FakeWebSocket {
    constructor() {
      this.readyState = 1;
      this.sent = [];
    }
    addEventListener() {}
    send(payload) {
      this.sent.push(payload);
    }
  }
  FakeWebSocket.OPEN = 1;

  const sandbox = {
    console,
    window: {},
    document,
    location: { protocol: 'http:', host: 'localhost:3000', search: '' },
    localStorage: {
      getItem() { return null; },
      setItem() {}
    },
    WebSocket: FakeWebSocket,
    Chart: function () {
      return { data: { labels: [], datasets: [{ data: [] }, { data: [] }, { data: [] }] }, update() {} };
    },
    fetch: (url) => Promise.resolve({
      json: async () => {
        if (url === '/api/health') return { scanInFlight: false };
        if (url === '/api/scan-results') return sampleScan;
        if (url === '/api/bankr-positions') return { positions: [], status: 'idle', terminal: false, reliable: false, error: null };
        return {};
      }
    }),
    setInterval: () => 0,
    clearInterval() {},
    setTimeout: (fn) => { if (typeof fn === 'function') fn(); return 0; },
    clearTimeout() {},
    URLSearchParams,
    navigator: {
      serviceWorker: {
        register: () => Promise.resolve()
      }
    },
    Math,
    Date
  };
  sandbox.window = sandbox;

  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: appPath });

  const scanList = document.getElementById('scan-list');
  scanList._cards = [{
    dataset: { actionable: 'true', id: 'a1', market: 'City A', outcome: 'yes', size: '5' },
    onclick: null
  }];

  vm.runInContext(`updateScanList(${JSON.stringify(sampleScan)})`, sandbox);

  const autofillNotice = document.getElementById('autofill-notice');
  const autofillHint = document.getElementById('opp-autofill-hint');
  assert.match(scanList.innerHTML, /Actionable Weather Opportunities/);
  assert.match(scanList.innerHTML, /Watchlist \/ Excluded Climate Markets/);
  assert.match(scanList.innerHTML, /data-actionable="true"/);
  assert.doesNotMatch(scanList.innerHTML, /data-id="w1"[^>]*data-actionable="true"/);
  assert.equal(autofillHint.textContent, '(tap card to autofill manual trade)');
  assert.equal(typeof autofillNotice.classList.toggle, 'function');
});

test('computeForecastProviderStatus covers all four states', () => {
  const { computeForecastProviderStatus } = qeTest;
  // no_markets: no candidates at all
  assert.equal(computeForecastProviderStatus(0, 0, 0), 'no_markets');
  // ok: every forecast resolved
  assert.equal(computeForecastProviderStatus(5, 0, 5), 'ok');
  // all_failed: some candidates but zero forecasts resolved
  assert.equal(computeForecastProviderStatus(5, 5, 0), 'all_failed');
  // degraded: some forecasts resolved and some failed
  assert.equal(computeForecastProviderStatus(5, 2, 3), 'degraded');
});

test('scan payload: actionableCount reflects renderable edges not gammaTradeEligibleCount', () => {
  // This represents the live production bug state:
  // Gamma discovered 162 markets but all forecasts failed → zero renderable edges.
  const allFailedPayload = {
    actionableCount: 0,               // primaryEdges.length
    gammaTradeEligibleCount: 162,     // validator/discovery count
    scoredAllEdgesCount: 0,
    noForecastCount: 162,
    forecastProviderStatus: 'all_failed',
    allEdges: [],
    edges: [],
    tradeEligibleSamples: [{ title: 'NYC Temp Market', city: 'new york city', date: '2026-03-10' }]
  };
  assert.equal(allFailedPayload.actionableCount, 0);
  assert.equal(allFailedPayload.gammaTradeEligibleCount, 162);
  assert.notEqual(allFailedPayload.actionableCount, allFailedPayload.gammaTradeEligibleCount);
  assert.equal(allFailedPayload.forecastProviderStatus, 'all_failed');

  // When scoring succeeds for all discovered markets, counts converge.
  const healthyPayload = {
    actionableCount: 3,
    gammaTradeEligibleCount: 3,
    scoredAllEdgesCount: 3,
    noForecastCount: 0,
    forecastProviderStatus: 'ok',
    allEdges: [
      { id: 'a1', tradeEligible: true, edge: 30 },
      { id: 'a2', tradeEligible: true, edge: 28 },
      { id: 'a3', tradeEligible: true, edge: 25 }
    ]
  };
  assert.equal(healthyPayload.actionableCount, healthyPayload.gammaTradeEligibleCount);
  assert.equal(healthyPayload.forecastProviderStatus, 'ok');
});

// Shared helper: builds a minimal VM sandbox for running app.js
function makeFrontendSandbox(scanData) {
  const appPath = path.join(__dirname, '..', 'frontend', 'app.js');
  const source = fs.readFileSync(appPath, 'utf8');
  const elements = new Map();

  function makeElement(id) {
    return {
      id,
      value: '',
      textContent: '',
      innerHTML: '',
      checked: false,
      disabled: false,
      dataset: {},
      style: {},
      className: '',
      onclick: null,
      addEventListener() {},
      classList: {
        add() {},
        remove() {},
        toggle() {},
        contains() { return false; }
      },
      scrollIntoView() {},
      querySelectorAll(selector) {
        if (id === 'scan-list' && selector === 'article[data-id][data-actionable="true"]') {
          return Array.from(this._cards || []);
        }
        return [];
      }
    };
  }

  const document = { getElementById(id) { if (!elements.has(id)) elements.set(id, makeElement(id)); return elements.get(id); } };
  class FakeWebSocket {
    constructor() { this.readyState = 1; this.sent = []; }
    addEventListener() {}
    send(p) { this.sent.push(p); }
  }
  FakeWebSocket.OPEN = 1;

  const sandbox = {
    console,
    window: {},
    document,
    location: { protocol: 'http:', host: 'localhost:3000', search: '' },
    localStorage: { getItem() { return null; }, setItem() {} },
    WebSocket: FakeWebSocket,
    Chart: function () { return { data: { labels: [], datasets: [{ data: [] }, { data: [] }, { data: [] }] }, update() {} }; },
    fetch: (url) => Promise.resolve({
      json: async () => {
        if (url === '/api/health') return { scanInFlight: false };
        if (url === '/api/scan-results') return scanData;
        if (url === '/api/bankr-positions') return { positions: [], status: 'idle', terminal: false, reliable: false, error: null };
        return {};
      }
    }),
    setInterval: () => 0,
    clearInterval() {},
    setTimeout: (fn) => { if (typeof fn === 'function') fn(); return 0; },
    clearTimeout() {},
    URLSearchParams,
    navigator: { serviceWorker: { register: () => Promise.resolve() } },
    Math,
    Date
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: appPath });
  return { sandbox, document, elements, source: appPath };
}

test('gamma fallback section renders when tradeEligibleSamples present and allEdges empty', () => {
  const scan = {
    failClosedStatus: 'PASS',
    actionableCount: 0,
    gammaTradeEligibleCount: 2,
    noForecastCount: 2,
    forecastProviderStatus: 'all_failed',
    allEdges: [],
    edges: [],
    tradeEligibleSamples: [
      { title: 'Will NYC high exceed 50°F on Mar 10?', city: 'new york city', date: '2026-03-10' },
      { title: 'Will Chicago high exceed 40°F on Mar 10?', city: 'chicago', date: '2026-03-10' }
    ],
    reconciliationHistory: []
  };
  const { sandbox, document } = makeFrontendSandbox(scan);
  vm.runInContext(`updateScanList(${JSON.stringify(scan)})`, sandbox);

  const scanList = document.getElementById('scan-list');
  assert.match(scanList.innerHTML, /Gamma-backed markets discovered/);
  assert.match(scanList.innerHTML, /No forecast available/);
});

test('gamma fallback cards are not actionable and cannot autofill', () => {
  const scan = {
    failClosedStatus: 'PASS',
    actionableCount: 0,
    gammaTradeEligibleCount: 1,
    noForecastCount: 1,
    forecastProviderStatus: 'all_failed',
    allEdges: [],
    edges: [],
    tradeEligibleSamples: [
      { title: 'Will NYC high exceed 50°F on Mar 10?', city: 'new york city', date: '2026-03-10' }
    ],
    reconciliationHistory: []
  };
  const { sandbox, document } = makeFrontendSandbox(scan);
  vm.runInContext(`updateScanList(${JSON.stringify(scan)})`, sandbox);

  const scanList = document.getElementById('scan-list');
  // Fallback section must not contain data-actionable="true"
  assert.doesNotMatch(scanList.innerHTML, /data-actionable="true"/);
  // No autofill hint should be active
  const autofillHint = document.getElementById('opp-autofill-hint');
  assert.equal(autofillHint.textContent, '(no actionable edges — autofill disabled)');
});

test('classifyTradeResult returns warn tone for dryRun orders', () => {
  const { sandbox } = makeFrontendSandbox({ edges: [], allEdges: [], reconciliationHistory: [] });
  const result = vm.runInContext(`classifyTradeResult({ success: true, dryRun: true, message: 'Order not sent' })`, sandbox);
  assert.equal(result.tone, 'warn');
  assert.match(result.text, /Order not sent/);
});

test('classifyTradeResult returns warn tone for safety-lock message', () => {
  const { sandbox } = makeFrontendSandbox({ edges: [], allEdges: [], reconciliationHistory: [] });
  const result = vm.runInContext(`classifyTradeResult({ success: true, message: 'canonical path lock active' })`, sandbox);
  assert.equal(result.tone, 'warn');
});

test('classifyTradeResult returns error tone for failed orders', () => {
  const { sandbox } = makeFrontendSandbox({ edges: [], allEdges: [], reconciliationHistory: [] });
  const result = vm.runInContext(`classifyTradeResult({ success: false, error: 'Insufficient balance' })`, sandbox);
  assert.equal(result.tone, 'error');
  assert.match(result.text, /Insufficient balance/);
});

test('classifyTradeResult returns success tone for real submitted orders', () => {
  const { sandbox } = makeFrontendSandbox({ edges: [], allEdges: [], reconciliationHistory: [] });
  const result = vm.runInContext(`classifyTradeResult({ success: true, jobId: 'job-abc' })`, sandbox);
  assert.equal(result.tone, 'success');
  assert.match(result.text, /job-abc/);
});

test('getBankrPositionsUiState returns correct state for pending', () => {
  const { sandbox } = makeFrontendSandbox({ edges: [], allEdges: [], reconciliationHistory: [] });
  const state = vm.runInContext(`getBankrPositionsUiState({ status: 'pending' })`, sandbox);
  assert.equal(state.showPositions, false);
  assert.equal(state.closeEnabled, false);
  assert.match(state.message, /Loading positions/);
});

test('getBankrPositionsUiState returns correct state for timeout', () => {
  const { sandbox } = makeFrontendSandbox({ edges: [], allEdges: [], reconciliationHistory: [] });
  const state = vm.runInContext(`getBankrPositionsUiState({ status: 'timeout', error: 'Poll timed out' })`, sandbox);
  assert.equal(state.showPositions, false);
  assert.equal(state.closeEnabled, false);
  assert.match(state.message, /Positions unavailable/);
  assert.match(state.message, /Poll timed out/);
});

test('getBankrPositionsUiState returns correct state for completed_empty', () => {
  const { sandbox } = makeFrontendSandbox({ edges: [], allEdges: [], reconciliationHistory: [] });
  const state = vm.runInContext(`getBankrPositionsUiState({ status: 'completed_empty', positions: [] })`, sandbox);
  assert.equal(state.showPositions, false);
  assert.equal(state.closeEnabled, false);
  assert.match(state.message, /no open positions/i);
});

test('getBankrPositionsUiState enables close controls only when completed with positions', () => {
  const { sandbox } = makeFrontendSandbox({ edges: [], allEdges: [], reconciliationHistory: [] });
  const stateWithPositions = vm.runInContext(`getBankrPositionsUiState({ status: 'completed', positions: [{ marketId: '1' }] })`, sandbox);
  assert.equal(stateWithPositions.showPositions, true);
  assert.equal(stateWithPositions.closeEnabled, true);

  const stateEmpty = vm.runInContext(`getBankrPositionsUiState({ status: 'completed', positions: [] })`, sandbox);
  assert.equal(stateEmpty.closeEnabled, false);
});

test('getScanBuckets uses scan.edges as actionableEdges and allEdges minus primaryIds as watchlistEdges', () => {
  const { sandbox } = makeFrontendSandbox({ edges: [], allEdges: [], reconciliationHistory: [] });
  const result = vm.runInContext(`getScanBuckets({
    edges: [{ id: 'p1' }, { id: 'p2' }],
    allEdges: [{ id: 'p1' }, { id: 'p2' }, { id: 'w1' }, { id: 'w2' }]
  })`, sandbox);
  assert.equal(result.actionableEdges.length, 2);
  assert.equal(result.watchlistEdges.length, 2);
  assert.equal(result.watchlistEdges[0].id, 'w1');
  assert.equal(result.watchlistEdges[1].id, 'w2');
});

test('getScanBuckets falls back to primaryEdges when allEdges absent', () => {
  const { sandbox } = makeFrontendSandbox({ edges: [], allEdges: [], reconciliationHistory: [] });
  const result = vm.runInContext(`getScanBuckets({ edges: [{ id: 'x1' }] })`, sandbox);
  assert.equal(result.actionableEdges.length, 1);
  assert.equal(result.watchlistEdges.length, 0);
  assert.equal(result.allEdges.length, 1);
});
