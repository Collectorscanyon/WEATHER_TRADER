const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const vm = require('node:vm');
const fs = require('node:fs');

const serverModule = require('../server.js');
const { __test } = serverModule;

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
