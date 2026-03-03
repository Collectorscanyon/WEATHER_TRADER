#!/usr/bin/env node
/**
 * Shadow comparison runner
 * Compares legacy quick-edge candidate set vs modular agent pipeline candidate set.
 * Writes one JSONL record per run to state/shadow-compare.jsonl
 *
 * Modes:
 *   --light (default): fast scan, no --all fanout
 *   --full: deep scan, includes --all fanout
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DEFAULT_STATE_DIR = fs.existsSync('/state') ? '/state' : path.join(ROOT, 'state');
let STATE_DIR = process.env.WEATHERCLAW_STATE_DIR || process.env.STATE_DIR || DEFAULT_STATE_DIR;
try {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.accessSync(STATE_DIR, fs.constants.W_OK);
} catch {
  STATE_DIR = path.join(ROOT, 'state');
  fs.mkdirSync(STATE_DIR, { recursive: true });
}
const OUT_FILE = path.join(STATE_DIR, 'shadow-compare.jsonl');

const AUTO_RULES = {
  minEdge: Number(process.env.AUTO_MIN_EDGE || 25),
  minConfidence: Number(process.env.AUTO_MIN_CONFIDENCE || 80),
  maxSpreadPct: Number(process.env.AUTO_MAX_SPREAD_PCT || 20),
  maxSlippagePct: Number(process.env.AUTO_MAX_SLIPPAGE_PCT || 5),
  minLiquidity: Number(process.env.AUTO_MIN_LIQUIDITY || 500)
};

function parseMode(argv = process.argv.slice(2)) {
  const modeArg = argv.find(a => a.startsWith('--mode='));
  const modeFromArg = modeArg ? modeArg.split('=')[1] : null;
  const envMode = String(process.env.SHADOW_COMPARE_MODE || '').toLowerCase().trim();

  if (argv.includes('--full') || modeFromArg === 'full' || envMode === 'full') return 'full';
  if (argv.includes('--light') || modeFromArg === 'light' || envMode === 'light') return 'light';
  return 'light';
}

function appendJsonl(file, record) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(record) + '\n');
}

function normalizeAgentSignal(sig = {}) {
  const conf = Number(sig.confidence || 0);
  const liq = Number(sig.liquidity || 0);
  return {
    id: String(sig.marketId || ''),
    market: sig.market || sig.marketTitle || `Market ${sig.marketId || ''}`,
    edge: Number(sig.edge || 0),
    overallConfidence: conf,
    confidence: conf,
    spreadPercent: Number(sig.spreadPercent || 0),
    slippageEstimatePercent: Number(sig.slippageEstimatePercent || 0),
    liquidity: liq,
    volume: liq,
    marketProb: Number(sig.marketProb || 0)
  };
}

function goodPrice(edge) {
  return Number(edge.spreadPercent || 100) <= AUTO_RULES.maxSpreadPct &&
    Number(edge.slippageEstimatePercent || 100) <= AUTO_RULES.maxSlippagePct &&
    Math.max(Number(edge.volume || 0), Number(edge.liquidity || 0)) >= AUTO_RULES.minLiquidity;
}

async function runAgents({ includeAll = false, mode = 'research' } = {}) {
  const forecastAgent = require(path.join(ROOT, 'src', 'agents', 'forecast-agent'));
  const mispricingAgent = require(path.join(ROOT, 'src', 'agents', 'mispricing-agent'));

  const forecast = await forecastAgent.run({ mode, all: includeAll }, { root: ROOT });
  if (!forecast?.ok) throw new Error(forecast?.error || 'forecast agent failed');

  const mispricing = await mispricingAgent.run(forecast, {
    minEdge: AUTO_RULES.minEdge,
    minConfidence: AUTO_RULES.minConfidence,
    maxSpreadPct: AUTO_RULES.maxSpreadPct,
    maxSlippagePct: AUTO_RULES.maxSlippagePct,
    minLiquidity: AUTO_RULES.minLiquidity
  });
  if (!mispricing?.ok) throw new Error(mispricing?.error || 'mispricing agent failed');

  return {
    forecast,
    mispricing,
    quickRaw: forecast.rawScan || {},
    edges: (mispricing.signals || []).map(normalizeAgentSignal)
  };
}

function topN(arr = [], n = 5) {
  return arr
    .slice()
    .sort((a, b) => Number(b.edge || 0) - Number(a.edge || 0))
    .slice(0, n)
    .map(e => ({
      id: String(e.id || e.marketId || ''),
      market: String(e.market || e.marketTitle || ''),
      edge: Number(e.edge || 0),
      confidence: Number(e.overallConfidence || e.confidence || 0),
      marketProb: Number(e.marketProb || 0)
    }));
}

(async () => {
  const startedAt = Date.now();
  const scanMode = parseMode();
  const includeAll = scanMode === 'full';

  fs.mkdirSync(STATE_DIR, { recursive: true });

  try {
    const ag = await runAgents({ includeAll, mode: 'research' });
    const quick = ag.quickRaw || {};
    const quickAll = Array.isArray(quick.allEdges) ? quick.allEdges : (quick.edges || []);
    const quickCandidates = quickAll.filter(e =>
      Number(e.edge) >= AUTO_RULES.minEdge &&
      Number(e.overallConfidence || e.confidence || 0) >= AUTO_RULES.minConfidence &&
      goodPrice(e)
    );

    const agentAll = ag.edges || [];
    const agentCandidates = agentAll.filter(e =>
      Number(e.edge) >= AUTO_RULES.minEdge &&
      Number(e.overallConfidence || e.confidence || 0) >= AUTO_RULES.minConfidence &&
      goodPrice(e)
    );

    const quickIds = new Set(quickCandidates.map(e => String(e.id || '')));
    const agentIds = new Set(agentCandidates.map(e => String(e.id || '')));

    const overlap = [...quickIds].filter(id => agentIds.has(id)).length;
    const quickOnly = [...quickIds].filter(id => !agentIds.has(id)).length;
    const agentOnly = [...agentIds].filter(id => !quickIds.has(id)).length;
    const union = overlap + quickOnly + agentOnly;
    const overlapPct = union > 0 ? Number((100 * overlap / union).toFixed(1)) : 100;

    const rec = {
      ts: new Date().toISOString(),
      ok: true,
      scanMode,
      includeAll,
      durationMs: Date.now() - startedAt,
      host: os.hostname(),
      rules: AUTO_RULES,
      quick: {
        fetched: Number(quick?.diagnostics?.totalFetched || quick?.totalMarkets || 0),
        weatherCandidates: Number(quick?.diagnostics?.weatherFilterPassed || 0),
        scored: quickAll.length,
        qualifying: quickCandidates.length,
        top: topN(quickCandidates)
      },
      agents: {
        fetched: Number(ag?.forecast?.marketsFetched || 0),
        weatherCandidates: Number(ag?.forecast?.weatherCandidates || 0),
        scored: Number(ag?.mispricing?.candidatesTotal || agentAll.length || 0),
        qualifying: Number(ag?.mispricing?.candidatesTradeable || agentCandidates.length || 0),
        top: topN(agentCandidates)
      },
      diff: {
        overlap,
        quickOnly,
        agentOnly,
        overlapPct
      }
    };

    appendJsonl(OUT_FILE, rec);
    console.log(JSON.stringify(rec, null, 2));
  } catch (e) {
    const rec = {
      ts: new Date().toISOString(),
      ok: false,
      scanMode,
      includeAll,
      durationMs: Date.now() - startedAt,
      host: os.hostname(),
      error: e.message
    };
    appendJsonl(OUT_FILE, rec);
    console.error(JSON.stringify(rec));
    process.exit(1);
  }
})();
