#!/usr/bin/env node
const path = require('path');
const forecastAgent = require('./forecast-agent');
const mispricingAgent = require('./mispricing-agent');
const executionAgent = require('./execution-agent');
const positionManagerAgent = require('./position-manager-agent');
const riskGuardianAgent = require('./risk-guardian-agent');

async function runPipeline(opts = {}) {
  const root = opts.root || path.join(__dirname, '..', '..');

  const forecast = await forecastAgent.run({ mode: opts.mode || 'research' }, { root });
  if (!forecast.ok) return { ok: false, stage: 'forecast', forecast };

  const mispricing = await mispricingAgent.run(forecast, {
    minEdge: opts.minEdge ?? 25,
    minConfidence: opts.minConfidence ?? 80,
    maxSpreadPct: opts.maxSpreadPct ?? 20,
    maxSlippagePct: opts.maxSlippagePct ?? 5,
    minLiquidity: opts.minLiquidity ?? 500
  });
  if (!mispricing.ok) return { ok: false, stage: 'mispricing', forecast, mispricing };

  const execution = await executionAgent.run(mispricing, {
    dryRun: opts.dryRun !== false,
    maxTrades: opts.maxTrades ?? 1,
    fixedSizeUsd: opts.fixedSizeUsd ?? 2
  });

  return {
    ok: !!execution.ok,
    stage: execution.ok ? 'complete' : 'execution',
    forecast,
    mispricing,
    execution
  };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const dryRun = !args.includes('--live');
  runPipeline({ dryRun })
    .then(r => console.log(JSON.stringify(r, null, 2)))
    .catch(e => {
      console.error(e);
      process.exit(1);
    });
}

module.exports = {
  runPipeline,
  forecastAgent,
  mispricingAgent,
  executionAgent,
  positionManagerAgent,
  riskGuardianAgent
};
