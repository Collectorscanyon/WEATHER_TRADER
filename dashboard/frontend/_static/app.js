const WS_URL = (new URLSearchParams(location.search).get('ws')) || localStorage.getItem('weatherclaw_ws_url') || `wss://${btoa('admin:5151')}@${location.host}`;
if (new URLSearchParams(location.search).get('ws')) localStorage.setItem('weatherclaw_ws_url', WS_URL);
const ws = new WebSocket(WS_URL);
let edgeChart, calImpactChart, sourceChart;

function initCharts(){
  edgeChart = new Chart(document.getElementById('edgeChart'), {type:'line',data:{labels:[],datasets:[{label:'Top Edge',data:[],borderColor:'#22d3ee'},{label:'Top Conf',data:[],borderColor:'#a78bfa'},{label:'Qualifying',data:[],borderColor:'#34d399'}]}});
  calImpactChart = new Chart(document.getElementById('calImpactChart'), {type:'line',data:{labels:[],datasets:[{label:'Pre',data:[],borderColor:'#f59e0b'},{label:'Post',data:[],borderColor:'#22c55e'}]}});
  sourceChart = new Chart(document.getElementById('sourceChart'), {type:'bar',data:{labels:[],datasets:[{label:'MAE proxy',data:[],backgroundColor:'#60a5fa'}]}});
}

function setText(id,v){const e=document.getElementById(id); if(e)e.textContent=v;}
function updatePositions(data){
  const rows=(data.positions||[]).map(p=>`<tr><td>${(p.marketTitle||p.marketId||'').slice(0,34)}</td><td>${p.action||'-'}</td><td>$${p.sizeUSD||0}</td><td>${p.entryYesProb!=null?(p.entryYesProb*100).toFixed(1)+'%':'-'}</td><td>${p.exitPriceYesProb!=null?(p.exitPriceYesProb*100).toFixed(1)+'%':'-'}</td><td>${p.pnlPercent!=null?Number(p.pnlPercent).toFixed(1)+'%':'-'}</td><td>${p.status||'-'}</td></tr>`).join('');
  document.getElementById('positions-body').innerHTML = rows || '<tr><td colspan="7">No positions</td></tr>';
}
function updateLogs(lines){document.getElementById('log-container').innerHTML=(lines||[]).slice(-80).map(l=>`<div>${l}</div>`).join('');}
function updateTicker(data){document.getElementById('ticker').textContent=(data||[]).map(x=>`${x.city}: ${x.f}°F`).join(' • ')}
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
// Load data via API on page load
async function loadDashboardData() {
  try {
    const [posRes, mlRes, trainRes] = await Promise.all([
      fetch('/api/positions', { headers: { 'Authorization': 'Basic ' + btoa('perry:5151') } }),
      fetch('/api/ml-model', { headers: { 'Authorization': 'Basic ' + btoa('perry:5151') } }),
      fetch('/api/training-data', { headers: { 'Authorization': 'Basic ' + btoa('perry:5151') } })
    ]);
    const positions = await posRes.json();
    const mlModel = await mlRes.json();
    const trainingData = await trainRes.json();
    updatePositions(positions);
    console.log('ML Model loaded:', mlModel);
    console.log('Training data loaded:', trainingData);
  } catch(e) { console.error('Load error:', e); }
}
loadDashboardData();

ws.onmessage=(ev)=>{
  const msg=JSON.parse(ev.data);
  setText('last-update',`Last update: ${new Date().toLocaleTimeString()}`);
  if(msg.type==='positions') updatePositions(msg.data);
  if(msg.type==='log') updateLogs(msg.data);
  if(msg.type==='ticker') updateTicker(msg.data);
  if(msg.type==='edges') updateEdges(msg.data);
  if(msg.type==='calibration_diagnostics') updateCalibration(msg.data);
  if(msg.type==='ml_model') { console.log('ML Model received:', msg.data); window.mlModel = msg.data; }
  if(msg.type==='training_data') { console.log('Training data received:', msg.data); window.trainingData = msg.data; }
  if(msg.type==='new_markets_alert'){
    const el=document.getElementById('alerts');
    el.classList.remove('hidden');
    el.textContent=`🚨 New markets: ${msg.data.count} | ${msg.data.dates.join(', ')}`;
  }
};

document.getElementById('run-scan').onclick=()=>ws.send(JSON.stringify({type:'run_scan'}));
document.getElementById('refresh-positions').onclick=()=>ws.send(JSON.stringify({type:'refresh_positions'}));
document.getElementById('load-bankr-positions').onclick=()=>ws.send(JSON.stringify({type:'load_bankr_positions'}));
document.getElementById('auto-trading-toggle').onchange=(e)=>ws.send(JSON.stringify({type:'toggle_auto_trading',data:{enabled:e.target.checked}}));
document.getElementById('execute-trade').onclick=()=>ws.send(JSON.stringify({type:'manual_trade',data:{marketId:document.getElementById('manual-market-id').value,marketTitle:document.getElementById('manual-market-title').value,outcome:document.getElementById('manual-outcome').value,amount:Number(document.getElementById('manual-amount').value||5)}}));

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(()=>{});
