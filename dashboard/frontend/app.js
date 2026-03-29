const DEFAULT_WS = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;
const AUTH_WS_FALLBACK = location.host.includes('weatherclaw-backend.onrender.com')
  ? `${location.protocol === 'https:' ? 'wss' : 'ws'}://cGVycnk6NTE1MQ==@weatherclaw-backend.onrender.com`
  : DEFAULT_WS;
const WS_URL = (new URLSearchParams(location.search).get('ws')) || localStorage.getItem('weatherclaw_ws_url') || AUTH_WS_FALLBACK;
if (new URLSearchParams(location.search).get('ws')) localStorage.setItem('weatherclaw_ws_url', WS_URL);
if (!localStorage.getItem('weatherclaw_ws_url') && WS_URL !== DEFAULT_WS) localStorage.setItem('weatherclaw_ws_url', WS_URL);
const ws = new WebSocket(WS_URL);
let edgeChart, calImpactChart, sourceChart;
let manualTradeInFlight = false;
let activeManualJobId = null;
let scanInFlight = false;
let lastOpportunities = [];
let hasActionableEdges = false;
// Bankr health state: idle | submitting | pending | completed | completed_empty | timeout | failed | stale_cache | terminal_error
let bankrHealthStatus = 'idle';

function getScanBuckets(scan){
  const primaryEdges = Array.isArray(scan?.edges) ? scan.edges : [];
  const allEdges = Array.isArray(scan?.allEdges) ? scan.allEdges : primaryEdges;
  const primaryIds = new Set(primaryEdges.map(e => String(e?.id)));
  return {
    primaryEdges,
    allEdges,
    actionableEdges: primaryEdges,
    watchlistEdges: allEdges.filter(e => !primaryIds.has(String(e?.id)))
  };
}

function classifyTradeResult(result){
  if (!result?.success) {
    return { tone: 'error', text: `❌ Buy failed: ${result?.error || 'Unknown error'}` };
  }
  if (
    result?.dryRun ||
    /order not sent|dry-run|safety harness|canonical path lock/i.test(
      `${result?.message || ''} ${result?.error || ''}`
    )
  ) {
    return { tone: 'warn', text: `🟠 Order not sent — ${result?.message || 'dry-run / safety lock active'}` };
  }
  return { tone: 'success', text: `✅ Manual buy submitted${result?.jobId ? ` — ${result.jobId}` : ''}.` };
}

function shouldShowScanFailureAlert(result){
  if (result?.success !== false) return false;
  const scope = result?.scope || 'run_scan';
  const error = String(result?.error || '');
  return !(scope === 'auto_scan' && /scan already running/i.test(error));
}

function showAlert(text){
  const el=document.getElementById('alerts');
  if(!el) return;
  el.classList.remove('hidden');
  el.textContent = text;
}

/**
 * Update the dedicated Bankr health banner — separate from the generic scan alerts.
 * @param {string} status  - normalized status enum
 * @param {object} data    - bankr_positions payload
 */
function updateBankrHealthBanner(status, data) {
  const banner = document.getElementById('bankr-health-banner');
  if (!banner) return;
  bankrHealthStatus = status;

  let text = '';
  let classes = 'rounded-xl border p-3 text-sm';

  switch (status) {
    case 'completed':
      text = `✅ Bankr: ${data.count || 0} position(s) loaded (${data.source || 'bankr'})${data.fetchedAt ? ' · ' + new Date(data.fetchedAt).toLocaleTimeString() : ''}`;
      if (isUntrustedEmptyBankrPayload(data)) {
        text = '⚠️ Bankr response contained untrusted/rejected IDs; empty result not trusted.';
      }
      classes += ' border-emerald-500/40 bg-emerald-500/10 text-emerald-200';
      break;
    case 'completed_empty':
      text = `✅ Bankr: Verified — no open positions${data.fetchedAt ? ' · ' + new Date(data.fetchedAt).toLocaleTimeString() : ''}`;
      if (Number(data?.parseDiagnostics?.rejectedIdsCount || 0) > 0) {
        text = `⚠️ Bankr parser rejected ${data.parseDiagnostics.rejectedIdsCount} id(s); response not trusted as empty.`;
      }
      classes += ' border-emerald-500/40 bg-emerald-500/10 text-emerald-200';
      break;
    case 'pending':
      text = `⏳ Bankr: Loading positions…${data.jobId ? ' [Job: ' + String(data.jobId).slice(-8) + ']' : ''}`;
      classes += ' border-cyan-500/40 bg-cyan-500/10 text-cyan-200';
      break;
    case 'stale_cache':
      text = `⚠️ Bankr degraded — using stale cache${data.warning ? ': ' + data.warning : ''}${data.fetchedAt ? ' · cached at ' + new Date(data.fetchedAt).toLocaleTimeString() : ''}`;
      if (data?.budgetBlocked) text = `⚠️ Bankr prompt budget blocked — serving stale cache${data.fetchedAt ? ' · cached at ' + new Date(data.fetchedAt).toLocaleTimeString() : ''}`;
      classes += ' border-amber-500/40 bg-amber-500/10 text-amber-200';
      break;
    case 'timeout':
      text = `🔴 Bankr timeout — position data unavailable${data.verificationSummary ? ' · ' + data.verificationSummary : ''}`;
      classes += ' border-rose-500/40 bg-rose-500/10 text-rose-200';
      break;
    case 'failed':
    case 'terminal_error':
      text = `🔴 Bankr error: ${data.error || 'Unknown failure'}${data.verificationSummary ? ' · ' + data.verificationSummary : ''}`;
      classes += ' border-rose-500/40 bg-rose-500/10 text-rose-200';
      break;
    case 'idle':
    default:
      banner.className = 'hidden';
      return;
  }

  banner.className = classes;
  banner.textContent = text;
  banner.classList.remove('hidden');
}

function setScanLoading(loading){
  const btn=document.getElementById('run-scan');
  const spinner=document.getElementById('scan-spinner');
  const label=document.getElementById('scan-label');
  if(!btn || !label) return;
  scanInFlight = loading;
  btn.disabled = loading;
  btn.classList.toggle('opacity-60', loading);
  btn.classList.toggle('cursor-not-allowed', loading);
  if (spinner) spinner.classList.toggle('hidden', !loading);
  label.textContent = loading ? 'Scanning…' : 'Scan';
}

function setBuyLoading(loading, label='Submit Buy'){
  const btn=document.getElementById('execute-trade');
  if(!btn) return;
  manualTradeInFlight = loading;
  btn.disabled = loading;
  btn.classList.toggle('opacity-60', loading);
  btn.classList.toggle('cursor-not-allowed', loading);
  btn.textContent = loading ? label : 'Submit Buy';
}

function initCharts(){
  edgeChart = new Chart(document.getElementById('edgeChart'), {type:'line',data:{labels:[],datasets:[{label:'Top Edge',data:[],borderColor:'#22d3ee'},{label:'Top Conf',data:[],borderColor:'#a78bfa'},{label:'Qualifying',data:[],borderColor:'#34d399'}]}});
  calImpactChart = new Chart(document.getElementById('calImpactChart'), {type:'line',data:{labels:[],datasets:[{label:'Pre',data:[],borderColor:'#f59e0b'},{label:'Post',data:[],borderColor:'#22c55e'}]}});
  sourceChart = new Chart(document.getElementById('sourceChart'), {type:'bar',data:{labels:[],datasets:[{label:'MAE proxy',data:[],backgroundColor:'#60a5fa'}]}});
}

function setText(id,v){const e=document.getElementById(id); if(e)e.textContent=v;}
function escapeHtml(value){
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
function formatPercent(value){
  const n = Number(value);
  return Number.isFinite(n) ? `${Math.round(n * 10) / 10}%` : '—';
}
function normalizeManualOutcome(edge, fallbackOutcome='yes'){
  const direction = String(edge?.direction || '').toUpperCase();
  if (direction.includes('NO')) return 'no';
  if (direction.includes('YES')) return 'yes';
  return fallbackOutcome;
}
function hydrateManualTrade(edge, fallback={}){
  if (!edge && !fallback) return;
  const marketId = edge?.id ?? fallback.id ?? '';
  const marketTitle = edge?.market || edge?.question || fallback.market || '';
  const amountRaw = edge?.recommendedSize ?? fallback.size ?? document.getElementById('manual-amount')?.value ?? 5;
  const outcome = normalizeManualOutcome(edge, fallback.outcome || 'yes');
  const marketIdEl = document.getElementById('manual-market-id');
  if (marketIdEl) {
    marketIdEl.value = marketId;
    marketIdEl.dataset.autofilled = 'true';
  }
  const titleEl = document.getElementById('manual-market-title');
  if (titleEl) titleEl.value = marketTitle;
  const outcomeEl = document.getElementById('manual-outcome');
  if (outcomeEl) outcomeEl.value = outcome;
  const amountEl = document.getElementById('manual-amount');
  if (amountEl) amountEl.value = Math.min(10, Number(amountRaw || 5));
  setText('manual-direction', edge?.direction || '—');
  setText('manual-confidence', formatPercent(edge?.overallConfidence ?? edge?.confidence));
  setText('manual-market-prob', formatPercent(edge?.marketProbPercent ?? edge?.marketProb));
  setText('manual-forecast-prob', formatPercent(edge?.forecastProbPercent ?? edge?.forecastProb));
  marketIdEl?.scrollIntoView({behavior:'smooth', block:'center'});
}
function isUntrustedEmptyBankrPayload(payload){
  return (payload?.status === 'completed')
    && ((payload?.positions?.length || 0) === 0)
    && (Number(payload?.parseDiagnostics?.rejectedIdsCount || 0) > 0);
}
function getBankrPositionsUiState(payload) {
  const status = payload?.status || 'idle';
  if (status === 'completed' && (payload?.positions?.length || 0) > 0) {
    return { showPositions: true, closeEnabled: true, message: null };
  }
  if (isUntrustedEmptyBankrPayload(payload)) {
    return { showPositions: false, closeEnabled: false, message: '<div class="text-amber-300 text-sm">⚠️ Bankr response contained untrusted/rejected IDs; empty result not trusted.</div>' };
  }
  if (status === 'completed_empty') {
    if (Number(payload?.parseDiagnostics?.rejectedIdsCount || 0) > 0) {
      return { showPositions: false, closeEnabled: false, message: `<div class="text-amber-300 text-sm">⚠️ Bankr parser rejected ${payload.parseDiagnostics.rejectedIdsCount} id(s). Empty result not trusted.</div>` };
    }
    return { showPositions: false, closeEnabled: false, message: '<div class="text-slate-400 text-sm">✅ Verified — no open positions.</div>' };
  }
  if (status === 'pending') {
    return { showPositions: false, closeEnabled: false, message: '<div class="text-slate-400 text-sm">⏳ Loading positions from Bankr…</div>' };
  }
  if (status === 'timeout' || status === 'failed' || status === 'terminal_error') {
    const errText = payload?.error ? ` — ${payload.error}` : '';
    return { showPositions: false, closeEnabled: false, message: `<div class="text-rose-400 text-sm">⚠️ Positions unavailable${errText}</div>` };
  }
  if (status === 'stale_cache') {
    return { showPositions: true, closeEnabled: false, message: null };
  }
  // idle / unknown
  return { showPositions: false, closeEnabled: false, message: null };
}

function shortPositionId(id=''){
  const raw = String(id || '');
  if (!raw) return '';
  if (raw.length <= 18) return raw;
  return `${raw.slice(0,8)}…${raw.slice(-6)}`;
}

function isUnresolvedPosition(p = {}){
  const title = String(p.marketTitle || p.market || '').trim();
  const side = String(p.side || p.action || p.direction || '').toUpperCase();
  const source = String(p.source || '').toLowerCase();
  return (!title || /^open position\s+0x[a-f0-9]{16,}$/i.test(title) || /^position\s+0x[a-f0-9]{16,}$/i.test(title))
    && (side === '' || side === 'UNKNOWN')
    && (source.includes('stale-cache') || source.includes('bankr-cache') || source.includes('bankr'));
}

function renderPositionCards(positions){
  const wrap=document.getElementById('positions-cards');
  if(!wrap) { console.error('positions-cards element not found'); return; }
  const rows=(positions||[]);
  console.log('Rendering positions:', rows.length, rows.slice(0,2));
  if(!rows.length){ wrap.innerHTML='<div class="text-slate-400 text-sm">No open positions.</div>'; return; }

  try {
  wrap.innerHTML = rows.map((p)=>{
    const mid = p.marketId||p.conditionId||'';
    const unresolved = isUnresolvedPosition(p);
    const fallbackTitle = unresolved ? `Open Position ${shortPositionId(mid)}` : (p.marketTitle||p.market||mid||'');
    const titleRaw = fallbackTitle || mid || '';
    const title = escapeHtml(titleRaw);
    const fullMid = escapeHtml(mid);
    const pnlPct = (p.pnlPercent!=null)?Number(p.pnlPercent).toFixed(1):null;
    const pnlUsd = (p.pnlUsd!=null)?Number(p.pnlUsd).toFixed(2):null;
    const side = p.side || p.action || p.direction || '-';
    const date = p.dateBucket || p.date || (p.endDate?String(p.endDate).slice(0,10):'');
    const source = String(p.source || '');
    const sourceLabel = source ? escapeHtml(source.replace(/-/g, ' ')) : null;

    // size may be null/unknown if Bankr doesn't compute notional; display shares-based estimate when possible
    const size = (p.sizeUSD==null ? null : Number(p.sizeUSD));
    const shares = (p.shares==null ? null : Number(p.shares));
    const entry = (p.entryPrice!=null ? Number(p.entryPrice) : (p.avgEntryPrice!=null ? Number(p.avgEntryPrice) : null));
    const current = (p.currentPrice!=null ? Number(p.currentPrice) : null);
    const estNotional = (size==null || size===0) && shares!=null && entry!=null ? (shares*entry) : null;

    return `<article class="rounded-xl border border-slate-700 bg-slate-900 p-3 space-y-2" data-mid="${fullMid}" data-title="${title}" data-side="${escapeHtml(side)}">
      <div class="flex items-start justify-between gap-2">
        <div>
          <div class="font-semibold text-sm leading-5">${title}</div>
          ${unresolved ? `<div class="text-[11px] text-amber-300 mt-1">unresolved position id · ${fullMid}</div>` : ''}
          ${sourceLabel ? `<div class="text-[11px] text-slate-500 mt-1">source: ${sourceLabel}</div>` : ''}
        </div>
        <span class="text-[11px] px-2 py-1 rounded bg-slate-700 whitespace-nowrap">${date || '-'}</span>
      </div>
      <div class="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
        <div><span class="text-slate-400">Side:</span> ${escapeHtml(side)}</div>
        <div><span class="text-slate-400">Shares:</span> ${shares!=null?shares.toFixed(2):'-'}</div>
        <div><span class="text-slate-400">Entry:</span> ${entry!=null ? (entry*100).toFixed(2)+'%' : '-'}</div>
        <div><span class="text-slate-400">Current:</span> ${current!=null ? (current*100).toFixed(2)+'%' : '-'}</div>
        <div><span class="text-slate-400">Notional:</span> ${size && size>0 ? ('$'+size.toFixed(2)) : (estNotional!=null ? ('~$'+estNotional.toFixed(2)) : '-')}</div>
        <div><span class="text-slate-400">PnL:</span> ${pnlUsd!=null?('$'+pnlUsd):'-'} (${pnlPct!=null?(pnlPct+'%'):'-'})</div>
      </div>
      <div class="flex items-center justify-between gap-2 pt-1">
        <label class="flex items-center gap-2 text-xs"><input type="checkbox" class="pos-select" data-mid="${fullMid}" data-title="${title}" data-side="${escapeHtml(side)}"/> Select</label>
        <div class="flex items-center gap-2 text-xs">
          <span class="text-slate-400">Close %</span>
          <input class="pos-percent bg-slate-800 border border-slate-700 rounded px-2 py-1 w-20" type="number" min="1" max="100" value="100" data-mid="${fullMid}" />
        </div>
      </div>
    </article>`;
  }).join('');
  } catch(e) {
    console.error('Error in renderPositionCards:', e);
    wrap.innerHTML='<div class="text-rose-400 text-sm">Error rendering positions. Check console.</div>';
  }
}

function updatePositions(data){
  // legacy local positions updates - now just refresh the view
  renderPositionCards(getFilteredPositions());
}

let lastBankrPositions = [];
let posWeatherOnly = true;

function isWeatherPosition(p){
  const t = String(p.marketTitle||p.market||'').toLowerCase();
  // Always show Bankr-sourced stub positions (they have generic titles like "Open Position 12345")
  if (p.source === 'bankr' || p.source === 'bankr-direct' || p.source === 'bankr-cache' || p.source === 'direct-api') return true;
  if (/open position\s+\d{4,}/.test(t)) return true;
  if (/position\s+\d{4,}/.test(t)) return true;
  return /(highest temperature|temperature|°c|°f|precipitation|inches|rain|snow|weather|polymarket)/.test(t);
}

function getFilteredPositions(){
  const rows=[...lastBankrPositions];
  return posWeatherOnly ? rows.filter(isWeatherPosition) : rows;
}

function updateBankrPositions(data){
  lastBankrPositions = data?.positions || data || [];
  renderPositionCards(getFilteredPositions());
}
function updateLogs(lines){document.getElementById('log-container').innerHTML=(lines||[]).slice(-80).map(l=>`<div>${l}</div>`).join('');}

function applyBankrPayload(data){
  setLoadPositionsLoading(false);
  if (_posLoadTimeout) { clearTimeout(_posLoadTimeout); _posLoadTimeout = null; }
  const count = data?.count ?? data?.positions?.length ?? 0;
  const status = data?.status || ((data?.error) ? 'failed' : (count === 0 ? 'completed_empty' : 'completed'));
  const normalizedPayload = { ...data, status, count };
  updateBankrHealthBanner(status, normalizedPayload);
  const uiState = getBankrPositionsUiState(normalizedPayload);
  const wrap = document.getElementById('positions-cards');
  const closeBtn = document.getElementById('close-selected');
  if (closeBtn) {
    closeBtn.disabled = !uiState.closeEnabled;
    closeBtn.classList.toggle('opacity-60', !uiState.closeEnabled);
    closeBtn.classList.toggle('cursor-not-allowed', !uiState.closeEnabled);
  }
  if (!uiState.showPositions) {
    if (uiState.message && wrap) wrap.innerHTML = uiState.message;
  } else {
    updateBankrPositions(normalizedPayload);
  }
}

// Governance status
let recentDecisions = [];
function updateGovernanceStatus(data) {
  const mode = document.getElementById('gov-mode');
  const dryrun = document.getElementById('gov-dryrun-badge');
  const count = document.getElementById('gov-decision-count');
  const autoBadge = document.getElementById('gov-auto-badge');
  if (mode) mode.textContent = data.canonicalExecutor || 'dashboard';
  if (dryrun) {
    if (data.dryRunMode) {
      dryrun.textContent = 'DRY-RUN';
      dryrun.className = 'px-2 py-0.5 rounded text-xs bg-yellow-600/20 text-yellow-400 border border-yellow-600/30';
    } else {
      dryrun.textContent = 'LIVE';
      dryrun.className = 'px-2 py-0.5 rounded text-xs bg-red-600/20 text-red-400 border border-red-600/30';
    }
  }
  if (autoBadge) {
    if (data.circuitBreakerTripped) {
      autoBadge.textContent = '🔴 CIRCUIT BREAKER';
      autoBadge.className = 'px-2 py-0.5 rounded text-xs bg-red-600/20 text-red-400 border border-red-600/30';
      autoBadge.title = data.circuitBreakerReason || 'Daily loss limit hit';
    } else if (!data.autonomousTradingEnabled) {
      autoBadge.textContent = '🔒 SAFE MODE';
      autoBadge.className = 'px-2 py-0.5 rounded text-xs bg-blue-600/20 text-blue-400 border border-blue-600/30';
    } else {
      autoBadge.textContent = '🤖 AUTO';
      autoBadge.className = 'px-2 py-0.5 rounded text-xs bg-orange-600/20 text-orange-400 border border-orange-600/30';
    }
  }
  // Paper trading badge
  const paperBadge = document.getElementById('gov-paper-badge');
  if (paperBadge) {
    if (data.paperTradingMode) {
      paperBadge.textContent = '📝 PAPER';
      paperBadge.className = 'px-2 py-0.5 rounded text-xs bg-purple-600/20 text-purple-400 border border-purple-600/30';
    } else {
      paperBadge.textContent = '';
    }
  }
  if (count) count.textContent = 'Decisions: ' + (data.decisionCount || 0);
}

// Decision feed
function updateDecisionFeed(data) {
  recentDecisions.unshift({
    decisionId: data.decisionId,
    status: data.status,
    marketId: data.marketId,
    side: data.side,
    source: data.source,
    timestamp: data.timestamp
  });
  // Keep only last 20
  recentDecisions = recentDecisions.slice(0, 20);
  updateDecisionFeedUI();
}

function updateDecisionFeedUI() {
  const container = document.getElementById('decision-feed');
  if (!container) return;
  container.innerHTML = recentDecisions.slice(0, 10).map(d => {
    const statusColor = d.status.includes('BLOCKED') || d.status.includes('FAILED') ? 'text-red-400' : 
                       d.status.includes('COMMITTED') || d.status.includes('CONFIRMED') ? 'text-green-400' : 'text-yellow-400';
    return '<div class="text-xs border-b border-slate-700 py-1">' +
      '<span class="' + statusColor + '">[' + d.status + ']</span> ' +
      (d.marketId || 'unknown') + ' ' + (d.side || '') +
      ' <span class="text-slate-500">' + (d.timestamp ? new Date(d.timestamp).toLocaleTimeString() : '') + '</span>' +
    '</div>';
  }).join('');
}

// Poll governance status every 30 seconds
setInterval(async () => {
  try {
    const res = await fetch('/api/governance');
    const data = await res.json();
    updateGovernanceStatus(data);
  } catch (e) {
    console.error('Governance status error:', e);
  }
}, 30000);

// Initial fetch
fetch('/api/governance').then(r => r.json()).then(updateGovernanceStatus).catch(() => {});

// Paper Trading & Backtest
function updateBacktest(data) {
  if (!data) return;
  const s = data.summary || {};
  const p = data.paperTrades || {};
  document.getElementById('bt-pending').textContent = p.pending ?? s.pendingTrades ?? '--';
  document.getElementById('bt-resolved').textContent = p.resolved ?? '--';
  document.getElementById('bt-winrate').textContent = s.winRate ? s.winRate + '%' : (p.wins + p.losses > 0 ? Math.round(p.wins / (p.wins + p.losses) * 100) + '%' : '--');
  document.getElementById('bt-pnl').textContent = p.totalPnl != null ? '$' + p.totalPnl.toFixed(2) : '--';
  document.getElementById('bt-hist-markets').textContent = s.marketsWouldTrade ?? '--';
  document.getElementById('bt-hist-winrate').textContent = s.winRate ? s.winRate + '%' : '--';
  document.getElementById('bt-brier').textContent = s.avgBrier ?? '--';
  document.getElementById('bt-hist-pnl').textContent = s.totalPnl != null ? '$' + s.totalPnl.toFixed(2) : '--';
  
  // Render trades table
  const trades = (data.historicalResults || []).concat(data.trades || []);
  const tbody = document.getElementById('bt-trades-body');
  if (trades.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" class="text-slate-500">No trades yet — waiting for paper trades or resolved markets</td></tr>';
    return;
  }
  tbody.innerHTML = trades.slice(-20).reverse().map(t => {
    const outcomeClass = t.outcome === 'WIN' || t.resolvedOutcome === 'YES' ? 'text-green-400' : t.outcome === 'LOSS' || t.resolvedOutcome === 'NO' ? 'text-red-400' : 'text-yellow-400';
    const outcomeText = t.outcome || (t.resolvedOutcome ? (t.resolvedOutcome === 'YES' ? 'WIN' : 'LOSS') : 'PENDING');
    const pnlVal = t.pnl != null ? '$' + t.pnl.toFixed(2) : '--';
    return `<tr class="border-b border-slate-800">
      <td>${(t.city || '--').slice(0, 10)}</td>
      <td>${t.direction || '--'}</td>
      <td>${t.edge ?? '--'}%</td>
      <td>${t.forecastProb ?? '--'}%</td>
      <td>${t.marketProb ?? '--'}%</td>
      <td>${t.entryPrice != null ? '$' + t.entryPrice.toFixed(2) : (t.marketProb != null ? '$' + (t.marketProb / 100).toFixed(2) : '--')}</td>
      <td class="${outcomeClass}">${outcomeText}</td>
      <td class="${(t.pnl || 0) >= 0 ? 'text-green-400' : 'text-red-400'}">${pnlVal}</td>
    </tr>`;
  }).join('');
}

function fetchBacktest() {
  fetch('/api/backtest').then(r => r.json()).then(updateBacktest).catch(e => console.error('Backtest fetch failed:', e));
}
fetchBacktest();
setInterval(fetchBacktest, 60000); // refresh every 60s
document.getElementById('refresh-backtest')?.addEventListener('click', fetchBacktest);
function updateTicker(data){
  const txt=(data||[]).map(x=>`${x.city}: ${x.f}°F`).join(' • ') || 'Waiting for ticker…';
  document.getElementById('ticker').innerHTML=`<div class="ticker-track"><span class="ticker-item">${txt}</span><span class="ticker-item">${txt}</span></div>`;
}

function renderOpportunities(rows){
  const list=document.getElementById('scan-list');
  
  // Also get watchlist edges for split display
  const scan = window.lastScanData;
  const { watchlistEdges, allEdges } = getScanBuckets(scan);
  const actionableEdges = rows; // Already filtered to actionable

  // Gamma fallback: markets discovered but forecast scoring failed
  const gammaSamples = Array.isArray(scan?.tradeEligibleSamples) ? scan.tradeEligibleSamples : [];
  const noForecastCount = Number(scan?.noForecastCount || 0);
  const hasGammaFallback = gammaSamples.length > 0 && noForecastCount > 0 && allEdges.length === 0;

  if(!actionableEdges.length && !watchlistEdges.length && !hasGammaFallback){ 
    list.innerHTML='<div class="text-slate-400 text-sm">No opportunities yet.</div>'; 
    return; 
  }

  const badgeFor=(edge,i)=>{
    if(i===0) return '⭐ Best Pick';
    if(edge>=60) return '🔥🔥🔥 Triple Fire';
    if(edge>=40) return '🔥🔥 Double Fire';
    if(edge>=25) return '🔥 Fire';
    return '🧊 Watch';
  };

  let html = '';
  const failClosed = scan?.failClosedStatus || scan?.summary?.failClosedStatus || 'FAIL';
  const reconciliation = scan?.reconciliationSummary || scan?.summary?.reconciliationSummary || null;
  const reconHistory = scan?.reconciliationHistory || scan?.summary?.reconciliationHistory || window.lastReconciliationHistory || [];
  const drift = reconHistory.length >= 2 ? Number(reconHistory[reconHistory.length-1]?.officialPageMarketCount||0) - Number(reconHistory[reconHistory.length-2]?.officialPageMarketCount||0) : 0;
  const gammaDiscoveredSnippet = (scan?.gammaTradeEligibleCount != null && scan.gammaTradeEligibleCount !== actionableEdges.length)
    ? ` <span class="text-slate-500">|</span> <span class="text-slate-400">Gamma discovered:</span> <span class="text-slate-300">${scan.gammaTradeEligibleCount}</span>`
    : '';
  const forecastFailureSnippet = scan?.noForecastCount > 0
    ? `<div><span class="text-slate-400">Forecast failures:</span> <span class="text-amber-400">${scan.noForecastCount}</span> <span class="text-slate-500">markets skipped (no forecast data)${scan?.forecastProviderStatus ? ' · status: ' + scan.forecastProviderStatus : ''}</span></div>`
    : '';
  html += `<div class="mb-4 rounded-xl border ${failClosed==='PASS'?'border-emerald-700':'border-rose-700'} bg-slate-900 p-3 text-xs space-y-1">`
    + `<div><span class="text-slate-400">Fail-closed:</span> <span class="${failClosed==='PASS'?'text-emerald-400':'text-rose-400'} font-semibold">${failClosed}</span></div>`
    + `<div><span class="text-slate-400">Actionable:</span> ${actionableEdges.length} <span class="text-slate-500">|</span> <span class="text-slate-400">Watchlist:</span> ${watchlistEdges.length}${gammaDiscoveredSnippet}</div>`
    + forecastFailureSnippet
    + (reconciliation ? `<div><span class="text-slate-400">Reconciliation:</span> page ${reconciliation.officialPageMarketCount||0} <span class="text-slate-500">|</span> slug matches ${reconciliation.matchedPageSeedSlugCount||0} <span class="text-slate-500">|</span> past-dated ${reconciliation.pastDatedPageSeedSlugCount||0} <span class="text-slate-500">|</span> true missing ${reconciliation.trueMissingPageSeedSlugCount||0} <span class="text-slate-500">|</span> delta ${reconciliation.reconciliationDelta||0}</div><div><span class="text-slate-400">Delta reason:</span> ${reconciliation.reconciliationDeltaReason||'n/a'}</div>` : '')
    + (reconHistory.length ? `<div><span class="text-slate-400">Page drift:</span> <span class="${drift===0?'text-slate-300':(Math.abs(drift)>=5?'text-amber-300':'text-sky-300')}">${drift>0?'+':''}${drift}</span> <span class="text-slate-500">(vs previous snapshot)</span></div><div class="pt-1"><span class="text-slate-400">Last 5 snapshots:</span><div class="mt-1 space-y-1">${reconHistory.slice(-5).reverse().map(s=>`<div class="text-[11px] text-slate-300">#${s.seq||'?'} ${new Date(s.timestamp).toLocaleTimeString()} · page ${s.officialPageMarketCount} · gamma ${s.gammaHydratedActiveFutureMarketCount} · actionable ${s.actionableCount} · watchlist ${s.watchlistCount} · Δ ${s.reconciliationDelta} · ${s.hash||'nohash'}</div>`).join('')}</div></div>` : '')
    + `</div>`;
  
  // Section 1: Actionable Weather Opportunities
  if (actionableEdges.length > 0) {
    html += '<h2 class="text-lg font-bold text-green-400 mb-3">🌡️ Actionable Weather Opportunities</h2>';
    html += '<div class="grid gap-3 mb-6">' + actionableEdges.map((m,i)=>`<article class="cursor-pointer rounded-xl border border-green-800 bg-slate-900 hover:bg-slate-800 p-3 space-y-2" data-id="${m.id}" data-actionable="true" data-market="${(m.market||'').replace(/"/g,'&quot;')}" data-outcome="${(m.direction||'').includes('YES')?'yes':'no'}" data-size="${m.recommendedSize||5}" data-group="actionable" data-idx="${i}">
    <div class="flex items-start justify-between gap-2">
      <h3 class="text-sm font-semibold leading-5">${m.market||''}</h3>
      <span class="text-[11px] px-2 py-1 rounded bg-slate-700 whitespace-nowrap">${m.dateBucket||m.date||'-'}</span>
    </div>
    <div class="text-xs text-amber-300 font-semibold">${badgeFor(Number(m.edge||0), i)}</div>
    <div class="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
      <div><span class="text-slate-400">Side:</span> ${m.direction||'-'}</div>
      <div><span class="text-slate-400">Edge:</span> ${m.edge||0}%</div>
      <div><span class="text-slate-400">Confidence:</span> ${m.overallConfidence||m.confidence||0}%</div>
      <div><span class="text-slate-400">Current Odds:</span> ${m.marketProbPercent??m.marketProb??'-'}%</div>
      <div><span class="text-slate-400">Spread:</span> ${m.spreadPercent??'-'}%</div>
      <div><span class="text-slate-400">Liquidity:</span> ${m.liquidity??m.volume??'-'}</div>
    </div>
  </article>`).join('') + '</div>';
  }
  
  // Section 2: Watchlist / Excluded Climate Markets
  if (watchlistEdges.length > 0) {
    html += '<h2 class="text-lg font-bold text-amber-400 mb-3">📋 Watchlist / Excluded Climate Markets</h2>';
    html += '<div class="grid gap-3">' + watchlistEdges.slice(0,10).map((m,i)=>`<article class="cursor-pointer rounded-xl border border-amber-800 bg-slate-900 hover:bg-slate-800 p-3 space-y-2" data-id="${m.id}" data-market="${(m.market||'').replace(/"/g,'&quot;')}" data-outcome="${(m.direction||'').includes('YES')?'yes':'no'}" data-size="${m.recommendedSize||5}" data-group="watchlist" data-idx="${i}">
    <div class="flex items-start justify-between gap-2">
      <h3 class="text-sm font-semibold leading-5">${m.market||''}</h3>
      <span class="text-[11px] px-2 py-1 rounded bg-slate-700 whitespace-nowrap">${m.dateBucket||m.date||'-'}</span>
    </div>
    <div class="text-xs text-amber-400">📋 ${m.marketClass || 'excluded'} ⏸️</div>
    <div class="text-xs text-slate-400">${m.excludedReason ? m.excludedReason.slice(0,50) + '...' : 'Climate anomaly - not local weather'}</div>
    <div class="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
      <div><span class="text-slate-400">Edge:</span> ${m.edge||0}%</div>
      <div><span class="text-slate-400">Current Odds:</span> ${m.marketProbPercent??m.marketProb??'-'}%</div>
    </div>
  </article>`).join('') + '</div>';
  }
  
  // Section 3: Gamma-backed markets discovered, forecast unavailable
  if (hasGammaFallback) {
    html += '<h2 class="text-lg font-bold text-slate-500 mb-2 mt-4">⚠️ Gamma-backed markets discovered, forecast unavailable</h2>';
    html += `<div class="mb-3 text-xs text-slate-600">${gammaSamples.length} market(s) found by Gamma validator — forecast scoring failed (${noForecastCount} no forecast). Scoring cannot proceed without forecast data. Manual trading only via Polymarket directly.</div>`;
    html += '<div class="grid gap-2">' + gammaSamples.slice(0, 10).map(m => {
      const title = (m.title || m.market || m.question || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      return `<article class="rounded-xl border border-slate-700 bg-slate-900/60 p-3 space-y-1 opacity-50">
  <div class="flex items-start justify-between gap-2">
    <h3 class="text-sm font-semibold leading-5 text-slate-400">${title}</h3>
    <span class="text-[11px] px-2 py-1 rounded bg-slate-800 whitespace-nowrap text-slate-500">${m.date || '-'}</span>
  </div>
  <div class="text-xs text-slate-500">🚫 No forecast available — autofill disabled</div>
  <div class="text-xs text-slate-700">City: ${m.city || '-'}</div>
</article>`;
    }).join('') + '</div>';
  }

  list.innerHTML = html;

  list.querySelectorAll('article[data-id]').forEach(card=>card.onclick=()=>{
    const group = card.dataset.group;
    const idx = Number(card.dataset.idx || -1);
    const selectedEdge = Number.isInteger(idx) && idx >= 0
      ? (group === 'watchlist' ? watchlistEdges[idx] : actionableEdges[idx])
      : null;
    if (selectedEdge) {
      renderEnsembleWeights(selectedEdge);
      hydrateManualTrade(selectedEdge, {
        id: card.dataset.id,
        market: card.dataset.market,
        outcome: card.dataset.outcome,
        size: card.dataset.size
      });
      return;
    }

    hydrateManualTrade(null, {
      id: card.dataset.id,
      market: card.dataset.market,
      outcome: card.dataset.outcome,
      size: card.dataset.size
    });
  });
}

function applyOppSort(sortKey){
  const rows=[...lastOpportunities];
  const num = (v)=>{ const n=Number(v); return Number.isFinite(n)?n:0; };
  if(sortKey==='edge') rows.sort((a,b)=>num(b.edge)-num(a.edge));
  else if(sortKey==='conf') rows.sort((a,b)=>num(b.overallConfidence||b.confidence)-num(a.overallConfidence||a.confidence));
  else if(sortKey==='soonest') rows.sort((a,b)=>new Date(a.endDate||a.endDateIso||a.end||a.date||0)-new Date(b.endDate||b.endDateIso||b.end||b.date||0));
  else if(sortKey==='latest') rows.sort((a,b)=>new Date(b.endDate||b.endDateIso||b.end||b.date||0)-new Date(a.endDate||a.endDateIso||a.end||a.date||0));
  else if(sortKey==='liq') rows.sort((a,b)=>num(b.liquidity||b.volume)-num(a.liquidity||a.volume));
  else if(sortKey==='spread') rows.sort((a,b)=>num(a.spreadPercent)-num(b.spreadPercent));
  // rank: keep existing order
  renderOpportunities(rows.slice(0,30));
}

function updateScanList(scan){
  window.lastScanData = scan; // Store for UI split
  window.lastReconciliationHistory = scan?.reconciliationHistory || scan?.summary?.reconciliationHistory || window.lastReconciliationHistory || [];
  const { allEdges, actionableEdges } = getScanBuckets(scan);
  const hasPrefillableEdges = allEdges.length > 0;
  lastOpportunities = actionableEdges;
  hasActionableEdges = actionableEdges.length > 0;
  setScanLoading(false);

  // Manage autofill notice and hint text based on visible opportunity availability
  const autofillNotice = document.getElementById('autofill-notice');
  const autofillHint = document.getElementById('opp-autofill-hint');
  if (autofillNotice) autofillNotice.classList.toggle('hidden', hasPrefillableEdges);
  if (autofillHint) {
    autofillHint.textContent = hasPrefillableEdges
      ? '(tap card to prefill manual trade)'
      : '(no opportunities — prefill disabled)';
    autofillHint.classList.toggle('text-slate-500', !hasPrefillableEdges);
    autofillHint.classList.toggle('text-slate-400', hasPrefillableEdges);
  }

  // If no visible opportunities remain, clear stale autofill values from the manual trade form
  if (!hasPrefillableEdges) {
    const mktId = document.getElementById('manual-market-id');
    const mktTitle = document.getElementById('manual-market-title');
    if (mktId && mktTitle && mktId.dataset.autofilled === 'true') {
      mktId.value = '';
      mktTitle.value = '';
      delete mktId.dataset.autofilled;
      setText('manual-direction', '—');
      setText('manual-confidence', '—');
      setText('manual-market-prob', '—');
      setText('manual-forecast-prob', '—');
    }
  }

  const alerts = document.getElementById('alerts');
  if (alerts && allEdges.length > 0 && /scan failed:\s*scan already running/i.test(alerts.textContent || '')) {
    alerts.classList.add('hidden');
  }

  const sortKey = document.getElementById('opp-sort')?.value || 'rank';
  applyOppSort(sortKey);
  renderEnsembleWeights(actionableEdges[0] || allEdges[0] || null);
}
function updateEdges(data){
  const d=(data||[]).slice(-80);
  edgeChart.data.labels=d.map(x=>new Date(x.timestamp).toLocaleTimeString());
  edgeChart.data.datasets[0].data=d.map(x=>x.topEdge||0);
  edgeChart.data.datasets[1].data=d.map(x=>x.topConfidence||0);
  edgeChart.data.datasets[2].data=d.map(x=>x.qualifyingCount||0);
  edgeChart.update();
}
function updateCalibration(diag){
  if(!diag) return;
  setText('cal-impact', `${diag.overview?.confidenceImpact||0}%`);
  setText('cal-mae', diag.overview?.maeReduction||0);
  setText('cal-cities', diag.overview?.activeCities||0);
  setText('cal-samples', diag.overview?.totalSamples||0);

  const per=diag.perCity||[];
  document.getElementById('cal-body').innerHTML=per.slice(0,25).map(r=>`<tr><td>${r.city}</td><td>${r.samples}</td><td>${r.preConfidence}%</td><td class="${r.calibrationDelta>=0?'text-emerald-400':'text-rose-400'}">${r.calibrationDelta}</td><td>${r.postConfidence}%</td><td>${Number(r.mae||0).toFixed(2)}</td><td>${r.notes||''}</td></tr>`).join('');

  const series=diag.impactSeries||[];
  calImpactChart.data.labels=series.slice(-80).map(x=>new Date(x.timestamp).toLocaleTimeString());
  calImpactChart.data.datasets[0].data=series.slice(-80).map(x=>x.pre||0);
  calImpactChart.data.datasets[1].data=series.slice(-80).map(x=>x.post||0);
  calImpactChart.update();

  const src=diag.sourceReliability||[];
  sourceChart.data.labels=src.map(x=>x.source);
  sourceChart.data.datasets[0].data=src.map(x=>x.mae);
  sourceChart.update();
}

function renderEnsembleWeights(edge){
  const el = document.getElementById('ensemble-weights');
  if (!el) return;
  if (!edge) {
    el.innerHTML = 'No edge selected yet.';
    return;
  }

  const sourceStatus = edge.sourceStatus || {};
  const sourceValues = edge.sourceValues || {};
  const sourceReasons = edge.sourceReasons || {};
  const activeWeights = edge.activeWeights || edge.activeSourceWeights || {};
  const providerLabels = { ecmwf: 'ECMWF', openmeteo: 'Open-Meteo', noaa: 'NOAA', xweather: 'Xweather', wttr: 'wttr.in' };
  const providerKeys = [...new Set([
    'ecmwf', 'openmeteo', 'noaa', 'xweather', 'wttr',
    ...Object.keys(sourceStatus),
    ...Object.keys(sourceValues),
    ...Object.keys(sourceReasons),
    ...Object.keys(activeWeights)
  ])].filter(key => sourceStatus[key] || sourceValues[key] || sourceReasons[key] || activeWeights[key] != null);

  if (providerKeys.length) {
    el.innerHTML = providerKeys.map((key) => {
      const status = sourceStatus[key] || sourceValues[key]?.status || (activeWeights[key] != null ? 'ok' : 'unknown');
      const reason = sourceReasons[key] || sourceValues[key]?.reason || null;
      const provider = sourceValues[key]?.provider || null;
      const tempC = sourceValues[key]?.tempC;
      const minTempC = sourceValues[key]?.minTempC;
      const maxTempC = sourceValues[key]?.maxTempC;
      const weight = activeWeights[key];
      const tempSnippet = tempC != null
        ? ` · temp=${Number(tempC).toFixed(1)}°C${minTempC != null && maxTempC != null ? ` (${Number(minTempC).toFixed(1)}→${Number(maxTempC).toFixed(1)})` : ''}`
        : '';
      const reasonSnippet = reason ? ` · reason=${escapeHtml(reason)}` : '';
      const providerSnippet = provider ? ` · provider=${escapeHtml(provider)}` : '';
      const weightSnippet = weight != null ? ` · w=${Number(weight).toFixed(3)}` : '';
      return `<div class="mb-1"><span class="text-slate-200">${providerLabels[key] || escapeHtml(key)}</span>: <span class="${status==='ok'?'text-emerald-300':(status==='na'?'text-slate-400':'text-amber-300')}">${escapeHtml(status)}</span>${weightSnippet}${tempSnippet}${providerSnippet}${reasonSnippet}</div>`;
    }).join('');
    return;
  }

  const weights = edge.ensembleWeights || {};
  const detailed = edge.ensembleSourcesDetailed || [];
  if (!Object.keys(weights).length && !detailed.length) {
    el.innerHTML = 'No ensemble breakdown available for this edge.';
    return;
  }
  const rows = (detailed.length ? detailed : Object.entries(weights).map(([name, normalizedWeight]) => ({ name, normalizedWeight, temp: null, confidence: null })))
    .sort((a,b)=>Number(b.normalizedWeight||0)-Number(a.normalizedWeight||0));
  el.innerHTML = rows.map(r => `<div class="mb-1"><span class="text-slate-200">${escapeHtml(r.name)}</span>: w=${Number(r.normalizedWeight||0).toFixed(3)}${r.temp!=null ? ` · temp=${Number(r.temp).toFixed(1)}°C` : ''}${r.confidence!=null ? ` · conf=${Math.round(Number(r.confidence||0)*100)}%` : ''}</div>`).join('');
}

initCharts();
setLoadPositionsLoading(true);

async function bootstrapDashboardState(){
  try {
    const [healthRes, scanRes, bankrRes, calRes] = await Promise.all([
      fetch('/api/health'),
      fetch('/api/scan-results'),
      fetch('/api/bankr-positions'),
      fetch('/api/calibration')
    ]);
    const [health, scan, bankr, calibration] = await Promise.all([
      healthRes.json(),
      scanRes.json(),
      bankrRes.json(),
      calRes.json()
    ]);
    if (scan) updateScanList(scan);
    if (calibration) updateCalibration(calibration);
    setScanLoading(!!health?.scanInFlight);
    if (bankr) applyBankrPayload(bankr);
  } catch (e) {
    console.error('Dashboard bootstrap error:', e);
  }
}

bootstrapDashboardState();

ws.addEventListener('open', ()=>{
  setText('last-update',`Connected at ${new Date().toLocaleTimeString()}`);
  const el=document.getElementById('alerts');
  if (el) el.classList.add('hidden');
});
ws.addEventListener('error', ()=>{
  showAlert('WebSocket connection issue. Trying to recover...');
});
ws.addEventListener('close', ()=>{
  setText('last-update',`Disconnected at ${new Date().toLocaleTimeString()}`);
  setScanLoading(false);
  setLoadPositionsLoading(false);
  showAlert('WebSocket disconnected. Auto-retrying in 3s...');
  setTimeout(()=>location.reload(), 3000);
});
ws.onmessage=(ev)=>{
  const msg=JSON.parse(ev.data);
  setText('last-update',`Last update: ${new Date().toLocaleTimeString()}`);
  if(msg.type==='positions') updatePositions(msg.data);
  if(msg.type==='bankr_positions') {
    try {
      applyBankrPayload(msg.data);
    } catch(e) {
      const el=document.getElementById('alerts');
      console.error('Error rendering positions:', e);
      if (el) el.textContent='Error rendering positions. Check console.';
    }
  }
  if(msg.type==='log') updateLogs(msg.data);
  if(msg.type==='ticker') updateTicker(msg.data);
  if(msg.type==='decision') updateDecisionFeed(msg.data);
  if(msg.type==='scan_results') updateScanList(msg.data);
  if(msg.type==='reconciliation_history') window.lastReconciliationHistory = msg.data || [];
  if(msg.type==='command_result') {
    if (msg.data?.scope === 'load_bankr_positions') {
      if (msg.data?.status) {
        updateBankrHealthBanner(msg.data.status, msg.data);
      }
      if (msg.data?.success === false) {
        setLoadPositionsLoading(false);
        if (_posLoadTimeout) { clearTimeout(_posLoadTimeout); _posLoadTimeout = null; }
      }
    } else {
      setScanLoading(false);
      const el=document.getElementById('alerts');
      if(shouldShowScanFailureAlert(msg.data)){
        el.classList.remove('hidden');
        el.textContent = `⚠️ Scan failed: ${msg.data?.error||'unknown'}`;
      }
    }
  }
  if(msg.type==='edges') updateEdges(msg.data);
  if(msg.type==='calibration_diagnostics') updateCalibration(msg.data);
  if(msg.type==='auto_trading_status') {
    const el=document.getElementById('auto-trading-toggle');
    if(el) el.checked=!!msg.data?.enabled;
  }
  if(msg.type==='trade_result') {
    const el=document.getElementById('alerts'); el.classList.remove('hidden');
    const classified = classifyTradeResult(msg.data);
    el.textContent = classified.text;
    el.classList.remove('text-red-400', 'text-amber-400', 'text-green-400');
    if (classified.tone === 'error') el.classList.add('text-red-400');
    else if (classified.tone === 'warn') el.classList.add('text-amber-400');
    else el.classList.add('text-green-400');
    setBuyLoading(false);
    activeManualJobId = null;
  }
  if(msg.type==='manual_cancel_result') {
    const el=document.getElementById('alerts'); el.classList.remove('hidden');
    el.textContent = msg.data?.success ? '🛑 Cancel request sent.' : `⚠️ Cancel issue: ${msg.data?.error||'unknown'}`;
    setBuyLoading(false);
    activeManualJobId = null;
  }
  if(msg.type==='exit_result') {
    const el=document.getElementById('alerts'); el.classList.remove('hidden');
    el.textContent = msg.data?.success ? '✅ Manual exit submitted.' : `❌ Exit failed: ${msg.data?.error||'unknown'}`;
  }
  if(msg.type==='bankr_status' && msg.data?.scope==='manual') {
    console.log('[Trade] Bankr status update:', msg.data);
    if(msg.data?.phase==='submitted' && msg.data?.jobId) {
      activeManualJobId = msg.data.jobId;
      // Button already disabled, just update label with job ID
      const btn = document.getElementById('execute-trade');
      if (btn) {
        btn.textContent = `Job: ${activeManualJobId.slice(-8)}...`;
      }
    }
    if(msg.data?.phase === 'completed' || msg.data?.phase === 'filled') {
      // Job completed - re-enable button
      manualTradeInFlight = false;
      activeManualJobId = null;
      const btn = document.getElementById('execute-trade');
      if (btn) {
        btn.disabled = false;
        btn.classList.remove('opacity-60', 'cursor-not-allowed');
        btn.textContent = 'Submit Buy';
      }
    }
  }
  // Handle explicit trade_result message too
  if(msg.type === 'trade_result') {
    manualTradeInFlight = false;
    activeManualJobId = null;
    const btn = document.getElementById('execute-trade');
    if (btn) {
      btn.disabled = false;
      btn.classList.remove('opacity-60', 'cursor-not-allowed');
      btn.textContent = 'Submit Buy';
    }
  }
  if(msg.type==='bankr_status') {
    if (msg.data?.scope === 'load-positions') {
      // Show progress in the dedicated Bankr banner, not the generic alerts
      updateBankrHealthBanner('pending', { jobId: msg.data?.jobId, count: 0 });
      const jobNote = msg.data?.jobId ? ` [Job: ${String(msg.data.jobId).slice(-8)}]` : '';
      const banner = document.getElementById('bankr-health-banner');
      if (banner) {
        const progressText = (msg.data?.message || 'Fetching positions...') + jobNote;
        banner.textContent = `⏳ Bankr: ${progressText}`;
      }
    }
  }
  if(msg.type==='close_selected_result') {
    const el=document.getElementById('alerts');
    el.classList.remove('hidden');
    const results = msg.data?.results || [];
    const ok = results.filter(r=>r.success).length;
    const fail = results.length - ok;
    el.textContent = fail ? `Closed ${ok} position(s); ${fail} failed.` : `Closed ${ok} position(s).`;
    setLoadPositionsLoading(false);
  }
  if(msg.type==='ml_model') {
    window.latestMlModel = msg.data;
  }
  if(msg.type==='training_data') {
    window.latestTrainingData = msg.data;
  }

  if(msg.type==='new_markets_alert'){
    const el=document.getElementById('alerts');
    el.classList.remove('hidden');
    el.textContent=`🚨 New markets: ${msg.data.count} | ${msg.data.dates.join(', ')}`;
  }
};

document.getElementById('run-scan').onclick=()=>{
  if (scanInFlight) return;
  if (ws.readyState !== WebSocket.OPEN) {
    showAlert('Scanner unavailable: WebSocket not connected. Refresh dashboard.');
    return;
  }
  setScanLoading(true);
  ws.send(JSON.stringify({type:'run_scan'}));
};
document.getElementById('auto-trading-toggle').onchange=(e)=>ws.send(JSON.stringify({type:'toggle_auto_trading',data:{enabled:e.target.checked}}));
document.getElementById('opp-sort').onchange=()=>applyOppSort(document.getElementById('opp-sort').value);

document.getElementById('pos-filter-weather').onchange=(e)=>{
  posWeatherOnly = !!e.target.checked;
  localStorage.setItem('weatherclaw_pos_weather_only', posWeatherOnly ? '1' : '0');
  renderPositionCards(getFilteredPositions());
};

// Restore weather-only preference
try {
  const saved = localStorage.getItem('weatherclaw_pos_weather_only');
  if (saved !== null) {
    posWeatherOnly = saved === '1';
    const cb = document.getElementById('pos-filter-weather');
    if (cb) cb.checked = posWeatherOnly;
  }
} catch(e) {}

function setLoadPositionsLoading(loading){
  const btn=document.getElementById('load-bankr-positions');
  if(!btn) return;
  btn.disabled=loading;
  btn.classList.toggle('opacity-60', loading);
  btn.classList.toggle('cursor-not-allowed', loading);
  btn.innerHTML=loading
    ? '<span class="inline-block w-3 h-3 border-2 border-white/40 border-t-white rounded-full animate-spin mr-2"></span>Loading…'
    : 'Load Current Positions';
}

let _posLoadTimeout = null;

document.getElementById('load-bankr-positions').onclick=()=>{
  if (ws.readyState !== WebSocket.OPEN) {
    showAlert('Load positions unavailable: WebSocket not connected. Refresh dashboard.');
    return;
  }
  setLoadPositionsLoading(true);
  // Show pending state in the Bankr banner immediately
  updateBankrHealthBanner('pending', { jobId: null, count: 0 });
  // Always force a fresh load and mark as user-initiated
  ws.send(JSON.stringify({type:'load_bankr_positions', data:{ force:true }}));

  // Client-side safety timeout: if no bankr_positions response in 260s, reset button and show timeout state
  if (_posLoadTimeout) clearTimeout(_posLoadTimeout);
  _posLoadTimeout = setTimeout(()=>{
    setLoadPositionsLoading(false);
    updateBankrHealthBanner('timeout', { error: 'Position load timed out (260s). Bankr may be slow — try again in 30s.', verificationSummary: 'Client-side 260s timeout' });
  }, 260000);
};

document.getElementById('close-selected').onclick=()=>{
  const selected=[...document.querySelectorAll('.pos-select:checked')];
  const payload = selected.map(cb=>{
    const mid = cb.dataset.mid;
    const pctEl = document.querySelector(`.pos-percent[data-mid="${mid}"]`);
    const pct = Math.max(1, Math.min(100, Number(pctEl?.value || 100)));
    return { marketId: mid, marketTitle: cb.dataset.title || '', side: cb.dataset.side || '', percent: pct };
  });
  if(!payload.length) {
    const el=document.getElementById('alerts'); el.classList.remove('hidden'); el.textContent='Select at least one position to close.';
    return;
  }
  ws.send(JSON.stringify({type:'close_selected_positions', data:{ positions: payload }}));
};
document.getElementById('execute-trade').onclick=()=>{
  if (manualTradeInFlight) {
    console.log('[Trade] Blocked - trade already in flight');
    return;
  }
  // Immediately disable button before sending to prevent double-clicks
  const btn = document.getElementById('execute-trade');
  if (btn) {
    btn.disabled = true;
    btn.classList.add('opacity-60', 'cursor-not-allowed');
    btn.textContent = 'Submitting…';
  }
  manualTradeInFlight = true;
  
  const payload = {
    marketId: document.getElementById('manual-market-id').value,
    marketTitle: document.getElementById('manual-market-title').value,
    outcome: document.getElementById('manual-outcome').value,
    amount: Number(document.getElementById('manual-amount').value || 5)
  };
  console.log('[Trade] Sending manual trade:', payload);
  ws.send(JSON.stringify({type:'manual_trade', data: payload}));
};

// Clear autofill tracking when user manually edits market-id
(function() {
  const mktIdEl = document.getElementById('manual-market-id');
  if (mktIdEl) mktIdEl.addEventListener('input', () => { delete mktIdEl.dataset.autofilled; });
})();
document.getElementById('cancel-trade').onclick=()=>{
  if (!manualTradeInFlight) return;
  ws.send(JSON.stringify({type:'manual_cancel',data:{jobId:activeManualJobId}}));
};
document.getElementById('execute-exit').onclick=()=>ws.send(JSON.stringify({type:'manual_exit',data:{marketId:document.getElementById('exit-market-id').value,marketTitle:document.getElementById('exit-market-title').value,amount:Number(document.getElementById('exit-amount').value||5),reason:document.getElementById('exit-reason').value||'manual exit'}}));

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(()=>{});

// ═══════════════════════════════════════════════
// WEATHERCLAW ELITE — NEW FEATURES
// ═══════════════════════════════════════════════

// ── City Heatmap ──
function updateCityHeatmap(edges) {
  const container = document.getElementById('city-heatmap');
  if (!container) return;
  if (!edges || edges.length === 0) return; // Don't clear on empty data
  
  const cityMap = {};
  (edges || []).forEach(e => {
    const city = (e.city || 'unknown').toLowerCase();
    if (!cityMap[city] || e.edge > cityMap[city].edge) {
      cityMap[city] = e;
    }
  });
  
  const cities = Object.entries(cityMap).sort((a, b) => b[1].edge - a[1].edge);
  
  if (cities.length === 0) {
    container.innerHTML = '<div class="text-slate-500 col-span-5 text-center py-4">No edges found</div>';
    return;
  }
  
  container.innerHTML = cities.map(([city, data]) => {
    const edge = data.edge || 0;
    const bg = edge >= 25 ? 'bg-emerald-500/30 border-emerald-500/50 text-emerald-300' :
               edge >= 15 ? 'bg-cyan-500/20 border-cyan-500/40 text-cyan-300' :
               edge >= 8 ? 'bg-yellow-500/20 border-yellow-500/40 text-yellow-300' :
               'bg-slate-800 border-slate-700 text-slate-400';
    const dir = (data.direction || '').includes('YES') ? '▲' : '▼';
    return `<div class="heatmap-cell ${bg} border rounded p-1.5 text-center" title="${city}: ${edge}% edge ${data.direction}" onclick="prefillFromHeatmap('${data.id}','${city}','${data.direction}')">
      <div class="font-semibold truncate">${city.slice(0, 6)}</div>
      <div class="font-mono">${edge}%${dir}</div>
    </div>`;
  }).join('');
}

function prefillFromHeatmap(id, city, direction) {
  document.getElementById('manual-market-id').value = id || '';
  document.getElementById('manual-outcome').value = (direction || '').includes('YES') ? 'yes' : 'no';
}

// ── Risk Sidebar ──
function updateRiskSidebar(govData) {
  if (!govData) return;
  const pnl = govData.todayPnl || 0;
  const pnlEl = document.getElementById('risk-daily-pnl');
  if (pnlEl) {
    pnlEl.textContent = '$' + pnl.toFixed(2);
    pnlEl.className = 'font-mono ' + (pnl >= 0 ? 'text-emerald-400' : 'text-red-400');
  }
  const bar = document.getElementById('risk-daily-bar');
  if (bar) {
    const pct = Math.min(100, Math.abs(pnl) / 300 * 100);
    bar.style.width = pct + '%';
    bar.className = 'h-2 rounded-full transition-all ' + (pnl >= 0 ? 'bg-emerald-500' : 'bg-red-500');
  }
  const limit = document.getElementById('risk-loss-limit');
  if (limit) limit.textContent = '-$300 / 3%';
  const trades = document.getElementById('risk-today-trades');
  if (trades) trades.textContent = govData.todayTrades || 0;
  const circuit = document.getElementById('risk-circuit');
  if (circuit) {
    if (govData.circuitBreakerTripped) {
      circuit.textContent = '🔴 TRIPPED';
      circuit.className = 'font-mono text-red-400';
    } else {
      circuit.textContent = '🟢 OK';
      circuit.className = 'font-mono text-emerald-400';
    }
  }
}

// ── Edge Distribution Chart ──
let edgeDistChart = null;
function initEdgeDistChart() {
  const el = document.getElementById('edgeDistChart');
  if (!el) return;
  edgeDistChart = new Chart(el, {
    type: 'bar',
    data: {
      labels: ['0-5%', '5-10%', '10-15%', '15-20%', '20%+'],
      datasets: [{ label: 'Edges', data: [0, 0, 0, 0, 0], backgroundColor: ['#475569', '#0ea5e9', '#22d3ee', '#10b981', '#34d399'] }]
    },
    options: { responsive: true, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, ticks: { color: '#94a3b8' } }, x: { ticks: { color: '#94a3b8', font: { size: 10 } } } } }
  });
}

function updateEdgeDistChart(edges) {
  if (!edgeDistChart) return;
  const buckets = [0, 0, 0, 0, 0];
  (edges || []).forEach(e => {
    const edge = e.edge || 0;
    if (edge < 5) buckets[0]++;
    else if (edge < 10) buckets[1]++;
    else if (edge < 15) buckets[2]++;
    else if (edge < 20) buckets[3]++;
    else buckets[4]++;
  });
  edgeDistChart.data.datasets[0].data = buckets;
  edgeDistChart.update('none');
}

// ── P&L Chart ──
let pnlChart = null;
function initPnlChart() {
  const el = document.getElementById('pnlChart');
  if (!el) return;
  pnlChart = new Chart(el, {
    type: 'line',
    data: { labels: [], datasets: [{ label: 'Cumulative P&L', data: [], borderColor: '#22d3ee', fill: true, backgroundColor: 'rgba(34,211,238,0.1)', tension: 0.3 }] },
    options: { responsive: true, plugins: { legend: { display: false }, title: { display: true, text: 'Cumulative P&L', color: '#94a3b8', font: { size: 11 } } }, scales: { y: { ticks: { color: '#94a3b8', callback: v => '$' + v } }, x: { ticks: { color: '#94a3b8', font: { size: 9 } } } } }
  });
}

function updatePnlChart(dailyPnl) {
  if (!pnlChart || !dailyPnl?.length) return;
  let cumulative = 0;
  const labels = dailyPnl.map(d => d.date?.slice(5) || '');
  const data = dailyPnl.map(d => { cumulative += d.pnl || 0; return Math.round(cumulative * 100) / 100; });
  pnlChart.data.labels = labels;
  pnlChart.data.datasets[0].data = data;
  pnlChart.update('none');
}

// ── Brier Chart ──
let brierChart = null;
function initBrierChart() {
  const el = document.getElementById('brierChart');
  if (!el) return;
  brierChart = new Chart(el, {
    type: 'bar',
    data: { labels: [], datasets: [{ label: 'Brier Score', data: [], backgroundColor: [] }] },
    options: { responsive: true, indexAxis: 'y', plugins: { legend: { display: false }, title: { display: true, text: 'Brier Score by City (lower = better)', color: '#94a3b8', font: { size: 11 } } }, scales: { x: { max: 0.25, ticks: { color: '#94a3b8' } }, y: { ticks: { color: '#94a3b8', font: { size: 9 } } } } }
  });
}

function updateBrierChart(brierData) {
  if (!brierChart || !brierData?.cities) return;
  const entries = Object.entries(brierData.cities).filter(([_, v]) => v.brier != null).sort((a, b) => a[1].brier - b[1].brier).slice(0, 15);
  brierChart.data.labels = entries.map(([city]) => city);
  brierChart.data.datasets[0].data = entries.map(([_, v]) => v.brier);
  brierChart.data.datasets[0].backgroundColor = entries.map(([_, v]) => v.brier < 0.15 ? '#10b981' : v.brier < 0.20 ? '#eab308' : '#ef4444');
  brierChart.update('none');
}

// ── CSV Export ──
document.getElementById('export-csv')?.addEventListener('click', () => {
  fetch('/api/backtest').then(r => r.json()).then(data => {
    const trades = (data.historicalResults || []).concat(data.trades || []);
    if (trades.length === 0) { alert('No data to export'); return; }
    const headers = ['city', 'direction', 'edge', 'forecastProb', 'marketProb', 'entryPrice', 'outcome', 'pnl', 'brier', 'resolvedOutcome'];
    const csv = [headers.join(','), ...trades.map(t => headers.map(h => t[h] ?? '').join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'weatherclaw-backtest-' + new Date().toISOString().split('T')[0] + '.csv';
    a.click();
  });
});

// ── Minimax Chat Terminal ──
const chatToggle = document.getElementById('chat-toggle');
const chatPanel = document.getElementById('chat-panel');
const chatClose = document.getElementById('chat-close');
const chatInput = document.getElementById('chat-input');
const chatSend = document.getElementById('chat-send');
const chatMessages = document.getElementById('chat-messages');

chatToggle?.addEventListener('click', () => {
  chatPanel?.classList.toggle('hidden');
  if (!chatPanel?.classList.contains('hidden')) chatInput?.focus();
});
chatClose?.addEventListener('click', () => chatPanel?.classList.add('hidden'));

function addChatMessage(role, text, isStreaming = false) {
  const div = document.createElement('div');
  div.className = 'chat-stream ' + (role === 'user' ? 'text-right' : 'text-left');
  const bubble = document.createElement('div');
  bubble.className = 'inline-block max-w-[85%] rounded-xl px-3 py-2 text-sm ' + 
    (role === 'user' ? 'bg-cyan-600/30 text-cyan-100' : 'bg-slate-800 text-slate-200');
  bubble.innerHTML = text.replace(/\n/g, '<br>');
  if (isStreaming) bubble.innerHTML += '<span class="animate-pulse">▊</span>';
  div.appendChild(bubble);
  
  // Add copy button for assistant messages with JSON
  if (role === 'assistant' && text.includes('refinedProb')) {
    const copyBtn = document.createElement('button');
    copyBtn.className = 'ml-2 text-xs text-slate-500 hover:text-cyan-400';
    copyBtn.textContent = '📋 Copy';
    copyBtn.onclick = () => navigator.clipboard.writeText(text);
    div.appendChild(copyBtn);
  }
  
  chatMessages?.appendChild(div);
  chatMessages.scrollTop = chatMessages.scrollHeight;
  return div;
}

function sendChatPrompt(prompt) {
  if (!prompt?.trim()) return;
  addChatMessage('user', prompt);
  chatInput.value = '';
  
  // Send via WebSocket
  if (ws?.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'minimax_chat', data: { prompt } }));
  } else {
    addChatMessage('assistant', '⚠️ WebSocket not connected. Refresh the dashboard.');
  }
}

chatSend?.addEventListener('click', () => sendChatPrompt(chatInput?.value));
chatInput?.addEventListener('keydown', e => { if (e.key === 'Enter') sendChatPrompt(chatInput?.value); });

// Handle Minimax chat responses via WebSocket
const origOnMessage = ws?.onmessage;

// ── Hook into WebSocket for new features ──
function handleNewWsMessages(msg) {
  if (msg.type === 'minimax_chat_response') {
    addChatMessage('assistant', msg.data?.response || 'No response');
  }
  if (msg.type === 'minimax_chat_stream') {
    const el = document.getElementById('chat-streaming');
    if (el) {
      el.innerHTML += msg.data?.chunk || '';
    } else {
      addChatMessage('assistant', msg.data?.chunk || '', true);
    }
  }
  if (msg.type === 'minimax_chat_done') {
    const el = document.getElementById('chat-streaming');
    if (el) el.removeAttribute('id');
  }
  if (msg.type === 'scan_results') {
    const edges = msg.data?.edges || msg.data?.allEdges || [];
    if (edges.length > 0) {
      updateCityHeatmap(edges);
      updateEdgeDistChart(edges);
    }
  }
  // Update risk sidebar from governance data
  if (msg.type === 'governance_status' || msg.type === 'auto_trading_status') {
    updateRiskSidebar(msg.data);
  }
}

// Patch into existing WS message handler
const _origHandler = ws?.onmessage;
if (ws) {
  ws.addEventListener('message', (event) => {
    try {
      const msg = JSON.parse(event.data);
      handleNewWsMessages(msg);
    } catch (e) {}
  });
}

// ── Enhanced Backtest Display ──
function updateBacktest(data) {
  if (!data) return;
  const s = data.summary || {};
  const p = data.paperTrades || {};
  document.getElementById('bt-pending').textContent = p.pending ?? s.pendingTrades ?? '--';
  document.getElementById('bt-resolved').textContent = p.resolved ?? '--';
  const wr = s.winRate || (p.wins + p.losses > 0 ? Math.round(p.wins / (p.wins + p.losses) * 100) : null);
  document.getElementById('bt-winrate').textContent = wr ? wr + '%' : '--';
  const pnlEl = document.getElementById('bt-pnl');
  pnlEl.textContent = p.totalPnl != null ? '$' + p.totalPnl.toFixed(2) : '--';
  pnlEl.className = 'font-bold text-lg ' + ((p.totalPnl || 0) >= 0 ? 'text-emerald-400' : 'text-red-400');
  document.getElementById('bt-hist-markets').textContent = s.marketsWouldTrade ?? '--';
  document.getElementById('bt-hist-winrate').textContent = s.winRate ? s.winRate + '%' : '--';
  document.getElementById('bt-brier').textContent = s.avgBrier ?? '--';
  const histPnl = document.getElementById('bt-hist-pnl');
  histPnl.textContent = s.totalPnl != null ? '$' + s.totalPnl.toFixed(2) : '--';
  histPnl.className = 'font-bold text-lg ' + ((s.totalPnl || 0) >= 0 ? 'text-emerald-400' : 'text-red-400');
  
  // Update PnL chart
  updatePnlChart(data.dailyPnl);
  
  // Update Brier chart
  updateBrierChart(data.brierScores);
  
  // Trades table — paper trades first (newest-first), then historical simulations
  const paperTrades = (data.trades || []);
  const historicalTrades = (data.historicalResults || []);
  const trades = paperTrades.concat(historicalTrades);
  const tbody = document.getElementById('bt-trades-body');
  if (trades.length === 0) {
    tbody.innerHTML = '<tr><td colspan="14" class="text-slate-500 text-center py-4">No trades yet — waiting for paper trades or resolved markets</td></tr>';
    return;
  }
  tbody.innerHTML = trades.slice(0, 100).map(t => {
    const isPaper = !!t.decisionId;
    const outcomeClass = t.outcome === 'WIN' || t.resolvedOutcome === 'YES' ? 'text-emerald-400'
      : t.outcome === 'LOSS' || t.resolvedOutcome === 'NO' ? 'text-red-400'
      : t.outcome === 'VOID' ? 'text-slate-500' : 'text-yellow-400';
    const outcomeText = t.outcome || (t.resolvedOutcome ? (t.resolvedOutcome === 'YES' ? 'WIN' : 'LOSS') : '⏳');
    const pnlVal = t.pnl != null ? '$' + t.pnl.toFixed(2) : '--';
    const timeStr = t.timestamp
      ? new Date(t.timestamp).toLocaleDateString('en-US', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
      : '--';
    const marketLabel = t.marketTitle || t.market || t.city || '--';
    const dirStr = String(t.direction || '--');
    const dirClass = dirStr.includes('NO') ? 'text-red-400' : 'text-emerald-400';
    const dirShort = dirStr.replace('BUY ', '');
    const entryDisplay = t.entryPrice != null
      ? (t.entryPrice * 100).toFixed(1) + '¢'
      : (t.marketProb != null ? t.marketProb.toFixed(1) + '¢' : '--');
    const nowDisplay = t.currentPrice != null ? (t.currentPrice * 100).toFixed(1) + '¢' : '--';
    const mtm = t.markToMarket;
    const mtmDisplay = mtm != null ? (mtm >= 0 ? '+$' : '-$') + Math.abs(mtm).toFixed(2) : '--';
    const mtmClass = mtm == null ? 'text-slate-500' : mtm >= 0 ? 'text-emerald-400' : 'text-red-400';
    const statusText = t.resolved ? '' : (t.status || '').replace(/_/g, ' ').toLowerCase();
    return `<tr class="border-b border-slate-800 hover:bg-slate-800/50 text-xs">
      <td class="py-1 text-slate-500 whitespace-nowrap pr-2">${timeStr}</td>
      <td class="max-w-[160px] truncate pr-2" title="${marketLabel}">${isPaper ? '📝 ' : '📊 '}${marketLabel.slice(0, 30)}</td>
      <td class="${dirClass} font-semibold">${dirShort}</td>
      <td class="font-mono">${t.amount != null ? '$' + Number(t.amount).toFixed(0) : '--'}</td>
      <td class="font-mono">${t.edge ?? '--'}%</td>
      <td class="font-mono">${t.forecastProb ?? '--'}%</td>
      <td class="font-mono">${t.marketProb ?? '--'}%</td>
      <td class="font-mono">${entryDisplay}</td>
      <td class="font-mono">${t.confidence != null ? Math.round(t.confidence) + '%' : '--'}</td>
      <td class="font-mono text-slate-300">${nowDisplay}</td>
      <td class="font-mono ${mtmClass}">${mtmDisplay}</td>
      <td class="${outcomeClass} font-semibold">${outcomeText}</td>
      <td class="font-mono ${(t.pnl || 0) >= 0 ? 'text-emerald-400' : 'text-red-400'}">${pnlVal}</td>
      <td class="text-slate-500">${statusText}</td>
    </tr>`;
  }).join('');
}

function fetchBacktest() {
  fetch('/api/backtest').then(r => r.json()).then(updateBacktest).catch(e => console.error('Backtest fetch failed:', e));
}

// ── Init Charts ──
initEdgeDistChart();
initPnlChart();
initBrierChart();

// ── Live Confidence Banner ──
function updateLiveConfidence(data) {
  const banner = document.getElementById('live-confidence-banner');
  const dot = document.getElementById('live-confidence-dot');
  const text = document.getElementById('live-confidence-text');
  if (!banner || !data) return;

  banner.classList.remove('hidden');
  const bandColors = { green: 'border-emerald-600 bg-emerald-950/40', orange: 'border-orange-600 bg-orange-950/40', yellow: 'border-yellow-600 bg-yellow-950/40' };
  const dots = { green: '🟢', orange: '🟠', yellow: '🟡' };
  const band = data.band || 'yellow';
  banner.className = `mb-4 rounded-lg border px-4 py-3 text-sm ${bandColors[band] || bandColors.yellow}`;
  dot.textContent = dots[band] || '🟡';
  text.textContent = data.recommendation || 'Gathering data...';

  const r = el => document.getElementById(el);
  if (r('lc-resolved')) r('lc-resolved').textContent = data.resolvedTrades ?? '--';
  if (r('lc-winrate')) r('lc-winrate').textContent = data.winRate != null ? data.winRate + '%' : '--';
  if (r('lc-brier')) r('lc-brier').textContent = data.brierScore != null ? data.brierScore.toFixed(3) : '--';
  if (r('lc-avgpnl')) {
    const el = r('lc-avgpnl');
    el.textContent = data.avgPnl != null ? '$' + data.avgPnl.toFixed(2) : '--';
    el.className = data.avgPnl == null ? 'text-white' : (data.avgPnl >= 0 ? 'text-emerald-400' : 'text-red-400');
  }
}

function fetchPaperPerformance() {
  fetch('/api/paper-performance').then(r => r.json()).then(updateLiveConfidence).catch(() => {});
}

// ── Init Data ──
fetchBacktest();
fetchPaperPerformance();
setInterval(fetchBacktest, 60000);
setInterval(fetchPaperPerformance, 120000);
document.getElementById('refresh-backtest')?.addEventListener('click', () => { fetchBacktest(); fetchPaperPerformance(); });

// Update risk sidebar from governance polling
const origGovUpdate = window.updateGovernanceStatus;
window.updateGovernanceStatus = function(data) {
  if (origGovUpdate) origGovUpdate(data);
  updateRiskSidebar(data);
};

// Update heatmap when scan results come in
const origUpdateScanList = window.updateScanList;
window.updateScanList = function(data) {
  if (origUpdateScanList) origUpdateScanList(data);
  const edges = data?.edges || data?.allEdges || [];
  updateCityHeatmap(edges);
  updateEdgeDistChart(edges);
  // Update open positions count
  const openEl = document.getElementById('risk-open-pos');
  if (openEl) openEl.textContent = data?.positionCount || '--';
};

