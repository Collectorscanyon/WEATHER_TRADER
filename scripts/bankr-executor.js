#!/usr/bin/env node
/**
 * bankr-executor.js - Bankr Trade Execution Script
 * 
 * Reads trade decisions from stdin, executes via Bankr API
 * Usage: echo '{"opportunities": [...]}' | node bankr-executor.js [--live]
 */

const { placeBankrOrder, checkBankrStatus } = require('../src/bankr-executor.js');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const LOG_FILE = path.join(ROOT, 'logs', `bankr-trades-${new Date().toISOString().split('T')[0]}.log`);

// Ensure log dir
if (!fs.existsSync(path.dirname(LOG_FILE))) {
  fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
}

function log(level, msg, data) {
  const entry = `[${new Date().toISOString()}] [${level}] ${msg}${data ? ' ' + JSON.stringify(data) : ''}`;
  console.error(entry);
  fs.appendFileSync(LOG_FILE, entry + '\n');
}

async function main() {
  const args = process.argv.slice(2);
  const live = args.includes('--live');
  const dryRun = !live;

  // Check Bankr status first
  log('INFO', 'Checking Bankr API status...');
  const status = await checkBankrStatus();
  if (!status.configured) {
    log('ERROR', 'Bankr not configured', status);
    console.log(JSON.stringify({ error: 'Bankr not configured', status }));
    process.exit(1);
  }
  log('INFO', 'Bankr status', status);

  // Read trade decisions from stdin
  let input = '';
  process.stdin.setEncoding('utf8');
  
  for await (const chunk of process.stdin) {
    input += chunk;
  }

  let decisions;
  try {
    decisions = JSON.parse(input);
  } catch (err) {
    log('ERROR', 'Failed to parse input', { error: err.message });
    console.log(JSON.stringify({ error: 'Invalid JSON input' }));
    process.exit(1);
  }

  if (!decisions.opportunities || decisions.opportunities.length === 0) {
    log('INFO', 'No opportunities to execute');
    console.log(JSON.stringify({ executed: [], status: 'no_opportunities' }));
    return;
  }

  log('INFO', `Executing ${decisions.opportunities.length} opportunities (${dryRun ? 'DRY RUN' : 'LIVE'})`);

  const results = [];
  const executed = [];

  for (const opp of decisions.opportunities.slice(0, 3)) { // Top 3 only
    log('INFO', `Executing trade: ${opp.marketTitle?.substring(0, 50)}`, {
      edge: opp.edge?.percent,
      direction: opp.edge?.direction,
      size: opp.trade?.suggestedSizeUSD
    });

    const result = await placeBankrOrder({
      marketId: opp.marketId,
      outcome: opp.edge?.direction === 'BUY' ? 'yes' : 'no',
      amountUSD: opp.trade?.suggestedSizeUSD || 5,
      marketTitle: opp.marketTitle,
      edge: opp.edge?.percent
    });

    results.push(result);

    if (result.success) {
      executed.push({
        marketId: opp.marketId,
        marketTitle: opp.marketTitle,
        action: opp.edge?.direction,
        sizeUSD: opp.trade?.suggestedSizeUSD,
        edgePercent: opp.edge?.percent,
        timestamp: new Date().toISOString(),
        transactionHash: result.tx || result.orderId,
        status: dryRun ? 'simulated' : 'success',
        provider: 'bankr'
      });
      log('INFO', 'Trade executed', { marketId: opp.marketId, tx: result.tx });
    } else {
      log('ERROR', 'Trade failed', { marketId: opp.marketId, error: result.error });
    }

    // Small delay between trades
    await new Promise(r => setTimeout(r, 1000));
  }

  const summary = {
    status: 'complete',
    dryRun,
    timestamp: new Date().toISOString(),
    totalOpportunities: decisions.opportunities.length,
    executed: executed.length,
    failed: results.length - executed.length,
    trades: executed
  };

  log('INFO', 'Execution complete', summary);
  console.log(JSON.stringify(summary));
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
