#!/usr/bin/env node
/**
 * test-bankr.js - Test Bankr API integration
 * 
 * Usage:
 *   export BANKR_API_KEY=your_key_here
 *   node test-bankr.js
 * 
 * Or with dry-run (no actual trade):
 *   DRY_RUN=true node test-bankr.js
 */

require('dotenv').config();
const { placeBankrOrder, checkBankrStatus } = require('./src/bankr-executor');

async function main() {
  console.log('🌩️ WeatherClaw Bankr Integration Test');
  console.log('=====================================\n');
  
  // Check configuration
  const apiKey = process.env.BANKR_API_KEY || process.env.BANKRBOT_API_KEY;
  
  if (!apiKey) {
    console.error('❌ ERROR: Bankr API key not configured');
    console.log('\nTo get your Bankr API key:');
    console.log('1. Go to https://bankr.bot');
    console.log('2. Connect your Polymarket wallet');
    console.log('3. Go to Settings → API');
    console.log('4. Generate API key');
    console.log('5. Add to .env: BANKR_API_KEY=your_key_here');
    process.exit(1);
  }
  
  console.log('✅ API Key configured');
  console.log('Key:', apiKey.substring(0, 10) + '...\n');
  
  // Check status
  console.log('🔍 Checking Bankr status...');
  const status = await checkBankrStatus();
  console.log('Status:', JSON.stringify(status, null, 2));
  console.log('');
  
  // Test trade parameters
  const TEST_MARKET = '1365594'; // Toronto -1°C Feb 13
  const TEST_AMOUNT = 2; // $2 test trade
  
  console.log('🎯 TEST TRADE PARAMETERS:');
  console.log('  Market ID:', TEST_MARKET);
  console.log('  Outcome: yes');
  console.log('  Amount: $' + TEST_AMOUNT);
  console.log('  Market: Toronto -1°C Feb 13');
  console.log('');
  
  if (process.env.DRY_RUN === 'true') {
    console.log('🏃 DRY RUN MODE - No actual trade will be placed\n');
  } else {
    console.log('⚠️  LIVE MODE - This will place a real $' + TEST_AMOUNT + ' trade!\n');
    console.log('Press Ctrl+C within 3 seconds to cancel...\n');
    await new Promise(r => setTimeout(r, 3000));
  }
  
  // Place test order
  console.log('📤 Sending order to Bankr...');
  const result = await placeBankrOrder({
    marketId: TEST_MARKET,
    outcome: 'yes',
    amountUSD: TEST_AMOUNT,
    marketTitle: 'Will the highest temperature in Toronto be -1°C on February 13?',
    edge: 0.66 // 66% edge
  });
  
  console.log('\n📊 RESULT:');
  console.log(JSON.stringify(result, null, 2));
  
  if (result.success) {
    console.log('\n✅ SUCCESS! Bankr integration working.');
    console.log('Next step: Update EXECUTION_PROVIDER=bankr in .env');
  } else {
    console.log('\n❌ FAILED:', result.error);
    if (result.details) {
      console.log('Details:', result.details);
    }
  }
}

main().catch(console.error);
