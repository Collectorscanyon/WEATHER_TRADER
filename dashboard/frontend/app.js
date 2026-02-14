const WS_URL = (new URLSearchParams(location.search).get('ws')) || localStorage.getItem('weatherclaw_ws_url') || `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;
if (new URLSearchParams(location.search).get('ws')) localStorage.setItem('weatherclaw_ws_url', WS_URL);
const ws = new WebSocket(WS_URL);
let edgeChart, calImpactChart, sourceChart;
let manualTradeInFlight = false;
let activeManualJobId = null;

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
function updatePositions(data){
  const rows=(data.positions||[]).map(p=>`<tr class="${String(p.status||'').toLowerCase()==='open'?'cursor-pointer hover:bg-slate-800':''}" data-mid="${p.marketId||''}" data-title="${(p.marketTitle||'').replace(/"/g,'&quot;')}" data-size="${p.sizeUSD||5}" data-open="${String(p.status||'').toLowerCase()==='open'}"><td>${(p.marketTitle||p.marketId||'').slice(0,34)}</td><td>${p.action||'-'}</td><td>$${p.sizeUSD||0}</td><td>${p.entryYesProb!=null?(p.entryYesProb*100).toFixed(1)+'%':'-'}</td><td>${p.exitPriceYesProb!=null?(p.exitPriceYesProb*100).toFixed(1)+'%':'-'}</td><td>${p.pnlPercent!=null?Number(p.pnlPercent).toFixed(1)+'%':'-'}</td><td>${p.status||'-'}</td></tr>`).join('');
  document.getElementById('positions-body').innerHTML = rows || '<tr><td colspan="7">No positions</td></tr>';
  document.querySelectorAll('#positions-body tr[data-open="true"]').forEach(row=>row.onclick=()=>{
    document.getElementById('exit-market-id').value=row.dataset.mid||'';
    document.getElementById('exit-market-title').value=row.dataset.title||'';
    document.getElementById('exit-amount').value=row.dataset.size||5;
    document.getElementById('exit-reason').value='manual position close';
    document.getElementById('exit-market-id')?.scrollIntoView({behavior:'smooth', block:'center'});
  });
}
function updateLogs(lines){document.getElementById('log-container').innerHTML=(lines||[]).slice(-80).map(l=>`<div>${l}</div>`).join('');}
function updateTicker(data){
  const txt=(data||[]).map(x=>`${x.city}: ${x.f}°F`).join(' • ') || 'Waiting for ticker…';
  document.getElementById('ticker').innerHTML=`<div class="ticker-track"><span class="ticker-item">${txt}</span><span class="ticker-item">${txt}</span></div>`;
}

function updateScanList(scan){
  const list=document.getElementById('scan-list');
  const rows=(scan?.allEdges||scan?.edges||[]).slice(0,30);
  if(!rows.length){ list.innerHTML='<tr><td colspan="8" class="text-slate-400">No opportunities yet.</td></tr>'; return; }
  list.innerHTML=rows.map(m=>`<tr class="cursor-pointer hover:bg-slate-800 align-top" data-id="${m.id}" data-market="${(m.market||'').replace(/"/g,'&quot;')}" data-outcome="${(m.direction||'').includes('YES')?'yes':'no'}" data-size="${m.recommendedSize||5}"><td class="py-1 pr-2 whitespace-normal break-words max-w-[260px]">${m.market||''}</td><td class="whitespace-nowrap">${m.dateBucket||m.date||'-'}</td><td>${m.direction||'-'}</td><td>${m.edge||0}%</td><td>${m.overallConfidence||m.confidence||0}%</td><td>${m.evScore??'-'}</td><td>${m.spreadPercent??'-'}%</td><td>${m.liquidity??m.volume??'-'}</td></tr>`).join('');
  list.querySelectorAll('tr[data-id]').forEach(row=>row.onclick=()=>{
    document.getElementById('manual-market-id').value=row.dataset.id||'';
    document.getElementById('manual-market-title').value=row.dataset.market||'';
    document.getElementById('manual-outcome').value=row.dataset.outcome||'yes';
    document.getElementById('manual-amount').value=Math.min(10, Number(row.dataset.size||5));
    document.getElementById('manual-market-id')?.scrollIntoView({behavior:'smooth', block:'center'});
  });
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

initCharts();
ws.onopen=()=>{ setText('last-update',`Connected at ${new Date().toLocaleTimeString()}`); };
ws.onclose=()=>{ setText('last-update',`Disconnected at ${new Date().toLocaleTimeString()}`); };
ws.onmessage=(ev)=>{
  const msg=JSON.parse(ev.data);
  setText('last-update',`Last update: ${new Date().toLocaleTimeString()}`);
  if(msg.type==='positions') updatePositions(msg.data);
  if(msg.type==='log') updateLogs(msg.data);
  if(msg.type==='ticker') updateTicker(msg.data);
  if(msg.type==='scan_results') updateScanList(msg.data);
  if(msg.type==='edges') updateEdges(msg.data);
  if(msg.type==='calibration_diagnostics') updateCalibration(msg.data);
  if(msg.type==='auto_trading_status') {
    const el=document.getElementById('auto-trading-toggle');
    if(el) el.checked=!!msg.data?.enabled;
  }
  if(msg.type==='trade_result') {
    const el=document.getElementById('alerts'); el.classList.remove('hidden');
    el.textContent = msg.data?.success ? '✅ Manual buy submitted.' : `❌ Buy failed: ${msg.data?.error||'unknown'}`;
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
    if(msg.data?.phase==='submitted' && msg.data?.jobId) {
      activeManualJobId = msg.data.jobId;
      setBuyLoading(true, `Processing… ${activeManualJobId.slice(-6)}`);
    }
  }
  if(msg.type==='new_markets_alert'){
    const el=document.getElementById('alerts');
    el.classList.remove('hidden');
    el.textContent=`🚨 New markets: ${msg.data.count} | ${msg.data.dates.join(', ')}`;
  }
};

document.getElementById('run-scan').onclick=()=>ws.send(JSON.stringify({type:'run_scan'}));
document.getElementById('auto-trading-toggle').onchange=(e)=>ws.send(JSON.stringify({type:'toggle_auto_trading',data:{enabled:e.target.checked}}));
document.getElementById('execute-trade').onclick=()=>{
  if (manualTradeInFlight) return;
  setBuyLoading(true, 'Submitting…');
  ws.send(JSON.stringify({type:'manual_trade',data:{marketId:document.getElementById('manual-market-id').value,marketTitle:document.getElementById('manual-market-title').value,outcome:document.getElementById('manual-outcome').value,amount:Number(document.getElementById('manual-amount').value||5)}}));
};
document.getElementById('cancel-trade').onclick=()=>{
  if (!manualTradeInFlight) return;
  ws.send(JSON.stringify({type:'manual_cancel',data:{jobId:activeManualJobId}}));
};
document.getElementById('execute-exit').onclick=()=>ws.send(JSON.stringify({type:'manual_exit',data:{marketId:document.getElementById('exit-market-id').value,marketTitle:document.getElementById('exit-market-title').value,amount:Number(document.getElementById('exit-amount').value||5),reason:document.getElementById('exit-reason').value||'manual exit'}}));

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(()=>{});
