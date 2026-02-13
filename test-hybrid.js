#!/usr/bin/env node
/**
 * test-hybrid.js - Test hybrid CLOB + Bankr trading
 * 
 * Uses CLOB for market data (works fine)
 * Uses Bankr for execution (bypasses geo-restrictions)
 */

require('dotenv').config();
const { executeHybridTrade, getOrderBook, getMidPrice } = require('./src/hybrid-executor');

async function main() {
  console.log('🌩️ WeatherClaw Hybrid Trading Test');
  console.log('===================================\n');
  console.log('Mode: CLOB for market data + Bankr for execution\n');
  
  // Check Bankr API key
  const bankrKey = process.env.BANKR_API_KEY || process.env.BANKRBOT_API_KEY;
  if (!bankrKey || bankrKey === 'your_bankr_api_key_here') {
    console.error('❌ ERROR: Bankr API key not configured');
    console.log('\nPlease add your Bankr API key to .env:');
    console.log('BANKR_API_KEY=your_actual_key_here\n');
    process.exit(1);
  }
  
  console.log('✅ Bankr API key configured');
  console.log('Key:', bankrKey.substring(0, 15) + '...\n');
  
  // Toronto market
  const MARKET_ID = '1365594';
  const TOKEN_ID = '101026866739966152882692779344311604623722099276615560614964229519623017589962';
  
  console.log('🧪 Testing market data fetch from CLOB...');
  
  // Test CLOB data fetch
  const book = await getOrderBook(TOKEN_ID);
  const mid = await getMidPrice(TOKEN_ID);
  
  if (!book || !mid) {
    console.error('❌ Failed to fetch CLOB data');
    process.exit(1);
  }
  
  console.log('\n📊 CLOB Market Data (Toronto -1°C Feb 13):');
  console.log(`  Best Bid: $${book.bestBid.toFixed(3)} x ${book.bids[0]?.size || 0}`);
  console.log(`  Best Ask: $${book.bestAsk.toFixed(3)} x ${book.asks[0]?.size || 0}`);
  console.log(`  Mid Price: $${mid.toFixed(3)}`);
  console.log(`  Spread: ${((book.bestAsk - book.bestBid) * 100).toFixed(1)}%`);
  console.log('');
  
  // Test trade
  const TEST_AMOUNT = 5; // $5
  const TEST_EDGE = 0.66; // 66%
  
  console.log('🎯 TEST TRADE PARAMETERS:');
  console.log('  Market: Toronto -1°C Feb 13');
  console.log('  Outcome: YES');
  console.log('  Amount: $' + TEST_AMOUNT);
  console.log('  Edge: ' + (TEST_EDGE * 100).toFixed(0) + '%');
  console.log('');
  
  if (process.env.DRY_RUN === 'true') {
    console.log('🏃 DRY RUN MODE - No real trade\n');
  } else {
    console.log('⚠️  LIVE MODE - Will place real trade!\n');
    console.log('Cancel with Ctrl+C in 3 seconds...\n');
    await new Promise(r => setTimeout(r, 3000));
  }
  
  // Execute hybrid trade
  const result = await executeHybridTrade({
    marketId: MARKET_ID,
    tokenId: TOKEN_ID,
    outcome: 'yes',
    amountUSD: TEST_AMOUNT,
    marketTitle: 'Toronto -1°C Feb 13',
    edge: TEST_EDGE
  });
  
  console.log('\n📋 FINAL RESULT:');
  console.log(JSON.stringify(result, null, 2));
  
  if (result.success) {
    console.log('\n✅ HYBRID TRADING WORKING!');
    console.log('Next: Update clob-trader.js to use hybrid mode');
  } else {
    console.log('\n❌ Failed:', result.error);
    if (result.details) {
      console.log('Details:', result.details);
    }
  }
}

main().catch(console.error);
