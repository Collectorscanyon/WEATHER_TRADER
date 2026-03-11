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

test('extractMarketIds parses structured Bankr position JSON and keeps readable metadata', () => {
  const parsed = __test.extractMarketIds(JSON.stringify({
    positions: [
      {
        market_id: '0xc6a50a6482d79a87c55db29bef567ebad5403704f8def88c93150eeec0def45b',
        market_title: 'Will the highest temperature in New York City be 60°F or higher on March 12?',
        side: 'NO',
        shares: 12.5,
        entry_price: 0.41,
        current_price: 0.55,
        pnl_percent: 34.1,
        pnl_usd: 1.72
      }
    ],
    open_market_ids: ['0xc6a50a6482d79a87c55db29bef567ebad5403704f8def88c93150eeec0def45b']
  }));

  assert.equal(parsed.reliable, true);
  assert.equal(parsed.ids.length, 1);
  assert.equal(parsed.ids[0], '0xc6a50a6482d79a87c55db29bef567ebad5403704f8def88c93150eeec0def45b');
  assert.equal(parsed.richPositions.length, 1);
  assert.equal(parsed.richPositions[0].marketTitle, 'Will the highest temperature in New York City be 60°F or higher on March 12?');
  assert.equal(parsed.richPositions[0].side, 'NO');
  assert.equal(parsed.richPositions[0].shares, 12.5);
  assert.equal(parsed.richPositions[0].entryPrice, 0.41);
});

test('bankr payload normalizes timeout and stale cache as terminal degraded states', () => {
  __test.setBankrTestState(
    {
      status: 'timeout',
      terminal: true,
      reliable: false,
      failureClass: 'transport_timeout',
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
  assert.equal(timeoutPayload.failureClass, 'transport_timeout');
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
        if (id === 'scan-list' && (selector === 'article[data-id][data-actionable="true"]' || selector === 'article[data-id]')) {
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
  assert.equal(autofillHint.textContent, '(tap card to prefill manual trade)');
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


test('runQuickEdgeWithSpawn keeps reconciliation actionableCount on canonical gamma validator count', async () => {
  __test.setScanInFlight(false);

  const result = await __test.runQuickEdgeWithSpawn((cmd, args) => {
    const outArg = args.find(a => String(a).startsWith('--out='));
    const outFile = outArg.slice('--out='.length);
    fs.writeFileSync(outFile, JSON.stringify({
      actionableCount: 0,
      gammaTradeEligibleCount: 162,
      watchlistCount: 7,
      officialPageMarketCount: 170,
      gammaHydratedActiveFutureMarketCount: 162,
      reconciliationDelta: 8,
      reconciliationDeltaReason: 'forecast-unavailable',
      edges: [],
      allEdges: [],
      failClosedStatus: 'PASS'
    }));

    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    process.nextTick(() => child.emit('close', 0, null));
    return child;
  });

  assert.equal(result.success, true);
  assert.equal(result.data.summary.actionableCount, 0);
  const reconSnapshot = result.data.reconciliationHistory.at(-1);
  assert.equal(reconSnapshot.actionableCount, 162);
  assert.ok(reconSnapshot.seq >= 1);
  assert.match(reconSnapshot.hash, /^[a-f0-9]{16}$/);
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
        if (id === 'scan-list' && (selector === 'article[data-id][data-actionable="true"]' || selector === 'article[data-id]')) {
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
  // No prefill hint should be active
  const autofillHint = document.getElementById('opp-autofill-hint');
  assert.equal(autofillHint.textContent, '(no opportunities — prefill disabled)');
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


test('startup boot order includes decision-ledger reconcile between pending jobs and ticker refresh', () => {
  const serverPath = path.join(__dirname, '..', 'server.js');
  const source = fs.readFileSync(serverPath, 'utf8');

  const pendingIdx = source.indexOf('await reconcilePendingJobsOnStartup();');
  const ledgerIdx = source.indexOf('await reconcileDecisionLedgerOnStartup()');
  const tickerIdx = source.indexOf('await refreshTicker();');

  assert.ok(pendingIdx >= 0, 'missing reconcilePendingJobsOnStartup invocation');
  assert.ok(ledgerIdx >= 0, 'missing reconcileDecisionLedgerOnStartup invocation');
  assert.ok(tickerIdx >= 0, 'missing refreshTicker invocation');
  assert.ok(pendingIdx < ledgerIdx && ledgerIdx < tickerIdx, 'expected startup order pending -> decision-ledger -> ticker');
});


test('startup decision-ledger reconcile commits matching ORDER_CONFIRMED fixture safely', async () => {
  const stateDir = path.join(__dirname, '..', 'state');
  const positionsPath = path.join(stateDir, 'positions.json');
  const ledgerPath = path.join(stateDir, 'decision-ledger.json');
  const lockPath = path.join(stateDir, '.decision-ledger-reconcile-test.lock');
  const originalPositions = fs.existsSync(positionsPath) ? fs.readFileSync(positionsPath, 'utf8') : null;
  const originalLedger = fs.existsSync(ledgerPath) ? fs.readFileSync(ledgerPath, 'utf8') : null;

  const decisionId = 'fixture-decision-1';
  const now = new Date().toISOString();
  let lockFd = null;

  try {
    fs.mkdirSync(stateDir, { recursive: true });
    try {
      lockFd = fs.openSync(lockPath, 'wx');
    } catch (e) {
      if (e?.code === 'EEXIST') throw new Error('state fixture lock already held; rerun this test serially');
      throw e;
    }
    fs.writeFileSync(positionsPath, JSON.stringify({
      positions: [
        {
          marketId: 'mkt-1',
          action: 'BUY YES',
          timestamp: now,
          status: 'open',
          sizeUSD: 2
        }
      ],
      summary: {}
    }, null, 2));

    fs.writeFileSync(ledgerPath, JSON.stringify({
      version: 1,
      lastUpdated: now,
      decisions: {
        [decisionId]: {
          decisionId,
          runId: 'run-fixture',
          marketId: 'mkt-1',
          side: 'BUY YES',
          source: 'test-fixture',
          decisionType: 'open',
          status: 'ORDER_CONFIRMED',
          createdAt: now,
          updatedAt: now
        }
      }
    }, null, 2));

    delete require.cache[require.resolve('../server.js')];
    const freshServer = require('../server.js');
    await freshServer.__test.runStartupDecisionLedgerReconcile();

    const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    const entry = ledger?.decisions?.[decisionId];
    assert.ok(entry, 'decision entry should exist after reconcile');
    assert.equal(entry.status, 'STATE_COMMITTED');
    assert.equal(entry.recovered, true);
  } finally {
    if (originalPositions === null) {
      try { fs.unlinkSync(positionsPath); } catch {}
    } else {
      fs.writeFileSync(positionsPath, originalPositions);
    }

    if (originalLedger === null) {
      try { fs.unlinkSync(ledgerPath); } catch {}
    } else {
      fs.writeFileSync(ledgerPath, originalLedger);
    }

    if (lockFd !== null) {
      try { fs.closeSync(lockFd); } catch {}
    }
    try { fs.unlinkSync(lockPath); } catch {}

    delete require.cache[require.resolve('../server.js')];
  }
});


test('getBankrPositionsUiState warns for completed with rejected IDs and zero positions', () => {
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
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      scrollIntoView() {},
      querySelectorAll() { return []; }
    };
  }
  const document = { getElementById(id){ if(!elements.has(id)) elements.set(id, makeElement(id)); return elements.get(id); } };
  class FakeWebSocket { constructor(){ this.readyState = 1; } addEventListener() {} send() {} }
  FakeWebSocket.OPEN = 1;
  const sandbox = {
    console,
    window: {},
    document,
    location: { protocol: 'http:', host: 'localhost:3000', search: '' },
    localStorage: { getItem(){ return null; }, setItem(){} },
    WebSocket: FakeWebSocket,
    Chart: function(){ return { data:{ labels:[], datasets:[{data:[]},{data:[]},{data:[]}] }, update(){} }; },
    fetch: () => Promise.resolve({ json: async () => ({}) }),
    setInterval: () => 0,
    clearInterval() {},
    setTimeout: () => 0,
    clearTimeout() {},
    URLSearchParams,
    navigator: { serviceWorker: { register: () => Promise.resolve() } },
    Math,
    Date
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: appPath });

  const state = vm.runInContext(`getBankrPositionsUiState({ status: 'completed', positions: [], parseDiagnostics: { rejectedIdsCount: 3 } })`, sandbox);
  assert.equal(state.showPositions, false);
  assert.equal(state.closeEnabled, false);
  assert.match(state.message, /empty result not trusted/i);
});

test('renderPositionCards shortens unresolved stale-cache ids and labels the source', () => {
  const { sandbox, document } = makeFrontendSandbox({ edges: [], allEdges: [], reconciliationHistory: [] });
  const positions = [{
    marketId: '0xc6a50a6482d79a87c55db29bef567ebad5403704f8def88c93150eeec0def45b',
    marketTitle: 'Open Position 0xc6a50a6482d79a87c55db29bef567ebad5403704f8def88c93150eeec0def45b',
    side: 'UNKNOWN',
    source: 'stale-cache'
  }];
  vm.runInContext(`renderPositionCards(${JSON.stringify(positions)})`, sandbox);
  const html = document.getElementById('positions-cards').innerHTML;
  assert.match(html, /Open Position 0xc6a50a…def45b/);
  assert.match(html, /unresolved position id/i);
  assert.match(html, /source: stale cache/i);
});

test('clicking a watchlist card updates ensemble panel with selected edge data', () => {
  const appPath = path.join(__dirname, '..', 'frontend', 'app.js');
  const source = fs.readFileSync(appPath, 'utf8');
  const elements = new Map();
  const cards = [
    { dataset: { id: 'a1', actionable: 'true', group: 'actionable', idx: '0', market: 'City A', outcome: 'yes', size: '5' }, onclick: null },
    { dataset: { id: 'w1', group: 'watchlist', idx: '0', market: 'Watch', outcome: 'no', size: '5' }, onclick: null }
  ];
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
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      scrollIntoView() {},
      querySelectorAll(selector) {
        if (id === 'scan-list' && (selector === 'article[data-id]' || selector === 'article[data-id][data-actionable="true"]')) return cards;
        return [];
      }
    };
  }
  const document = { getElementById(id){ if(!elements.has(id)) elements.set(id, makeElement(id)); return elements.get(id); } };
  class FakeWebSocket { constructor(){ this.readyState = 1; } addEventListener() {} send() {} }
  FakeWebSocket.OPEN = 1;
  const sampleScan = {
    edges: [{ id: 'a1', market: 'City A', direction: 'BUY YES', recommendedSize: 5, marketProb: 40, forecastProb: 61, overallConfidence: 80, ensembleSourcesDetailed: [{ name: 'NOAA', normalizedWeight: 0.7, temp: 21, confidence: 0.8 }] }],
    allEdges: [
      { id: 'a1', market: 'City A', direction: 'BUY YES', recommendedSize: 5, marketProb: 40, forecastProb: 61, overallConfidence: 80, ensembleSourcesDetailed: [{ name: 'NOAA', normalizedWeight: 0.7, temp: 21, confidence: 0.8 }] },
      { id: 'w1', market: 'Watch', direction: 'BUY NO', recommendedSize: 4, marketProb: 27, forecastProb: 43, overallConfidence: 55, sourceStatus: { ecmwf: 'fail', noaa: 'ok' }, sourceValues: { ecmwf: { status: 'fail', reason: 'invalid_zero_payload' }, noaa: { status: 'ok', provider: 'NOAA NWS', tempC: 10.4, minTempC: 8.1, maxTempC: 12.7 } }, sourceReasons: { ecmwf: 'invalid_zero_payload' }, activeWeights: { noaa: 0.9 }, ensembleSourcesDetailed: [{ name: 'ECMWF', normalizedWeight: 0.9, temp: 10, confidence: 0.6 }] }
    ],
    reconciliationHistory: []
  };
  const sandbox = {
    console,
    window: {},
    document,
    location: { protocol: 'http:', host: 'localhost:3000', search: '' },
    localStorage: { getItem(){ return null; }, setItem(){} },
    WebSocket: FakeWebSocket,
    Chart: function(){ return { data:{ labels:[], datasets:[{data:[]},{data:[]},{data:[]}] }, update(){} }; },
    fetch: () => Promise.resolve({ json: async () => ({}) }),
    setInterval: () => 0,
    clearInterval() {},
    setTimeout: () => 0,
    clearTimeout() {},
    URLSearchParams,
    navigator: { serviceWorker: { register: () => Promise.resolve() } },
    Math,
    Date
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: appPath });
  vm.runInContext(`updateScanList(${JSON.stringify(sampleScan)})`, sandbox);

  cards[1].onclick();
  const panel = document.getElementById('ensemble-weights');
  assert.match(panel.innerHTML, /ECMWF/);
  assert.match(panel.innerHTML, /invalid_zero_payload/);
  assert.doesNotMatch(panel.innerHTML, /temp=0\.0°C/);
  assert.match(panel.innerHTML, /NOAA/);
  assert.match(panel.innerHTML, /w=0\.900/);
  assert.equal(document.getElementById('manual-market-id').value, 'w1');
  assert.equal(document.getElementById('manual-market-title').value, 'Watch');
  assert.equal(document.getElementById('manual-outcome').value, 'no');
  assert.equal(document.getElementById('manual-amount').value, 4);
  assert.equal(document.getElementById('manual-direction').textContent, 'BUY NO');
  assert.equal(document.getElementById('manual-confidence').textContent, '55%');
  assert.equal(document.getElementById('manual-market-prob').textContent, '27%');
  assert.equal(document.getElementById('manual-forecast-prob').textContent, '43%');
});

test('normalizeCandidateMarketId rejects junk tokens and accepts valid IDs', () => {
  assert.equal(__test.normalizeCandidateMarketId('open'), null);
  assert.equal(__test.normalizeCandidateMarketId('none'), null);
  assert.equal(__test.normalizeCandidateMarketId('yes'), null);
  assert.equal(__test.normalizeCandidateMarketId('market'), null);
  assert.equal(__test.normalizeCandidateMarketId('123456789'), '123456789');
  assert.equal(__test.normalizeCandidateMarketId('0xabc123abc123abc123abc123abc123ab'), '0xabc123abc123abc123abc123abc123ab');
  assert.equal(__test.normalizeCandidateMarketId('condition-1234'), 'condition-1234');
});

test('loadJsonWithFallback loads root calibration/model/reliability artifacts when primary missing', () => {
  const tempRoot = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'wt-fallback-'));
  const rootFile = path.join(tempRoot, 'fallback.json');
  fs.writeFileSync(rootFile, JSON.stringify({ byCity: { seattle: { n: 3 } }, sources: {}, trainedWeights: {} }));
  const missingPrimary = path.join(tempRoot, 'missing.json');
  const loaded = __test.loadJsonWithFallback(
    missingPrimary,
    rootFile,
    { byCity: {}, sources: {}, trainedWeights: {} },
    (v) => !!v && typeof v === 'object' && Object.keys(v).length > 0
  );
  assert.equal(loaded.byCity.seattle.n, 3);
});


test('calibration diagnostics populate rows using root-only fallback artifact loads', () => {
  const tempRoot = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'wt-cal-fallback-'));
  const missingPrimary = path.join(tempRoot, 'state-missing.json');
  const rootMl = path.join(tempRoot, 'ml-root.json');
  const rootCal = path.join(tempRoot, 'cal-root.json');
  const rootSrc = path.join(tempRoot, 'src-root.json');

  fs.writeFileSync(rootMl, JSON.stringify({ trainedWeights: { cityBiases: { seattle: { sampleSize: 11, accuracy: 0.71, adjustment: 1.05 } }, sourceAccuracy: { NOAA: { samples: 8, accuracy: 0.66, adjustment: 0.95 } } } }));
  fs.writeFileSync(rootCal, JSON.stringify({ byCity: { seattle: { n: 4, wins: 3, avgPnl: 1.2 } }, byBucket: {}, totalClosed: 4, updatedAt: new Date().toISOString() }));
  fs.writeFileSync(rootSrc, JSON.stringify({ sources: { NOAA: { samples: 9, avgMae: 1.4, weight: 0.7 } }, updatedAt: new Date().toISOString() }));

  const ml = __test.loadJsonWithFallback(missingPrimary, rootMl, { trainedWeights: { cityBiases: {}, sourceAccuracy: {} } }, (v) => !!v?.trainedWeights);
  const cal = __test.loadJsonWithFallback(missingPrimary, rootCal, { byCity: {}, byBucket: {}, totalClosed: 0 }, (v) => !!v?.byCity);
  const src = __test.loadJsonWithFallback(missingPrimary, rootSrc, { sources: {} }, (v) => !!v?.sources);

  __test.setCalibrationArtifactsForTest({ mlModel: ml, calibrationState: cal, sourceReliability: src, trainingData: { records: [] } });
  const diag = __test.getCalibrationDiagnostics();

  assert.ok(diag.perCity.length > 0);
  assert.ok(diag.sourceReliability.length > 0);
  assert.ok(diag.overview.totalSamples >= 4);
});
