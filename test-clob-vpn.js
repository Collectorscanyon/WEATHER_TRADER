#!/usr/bin/env node
/**
 * test-clob-vpn.js - Test CLOB order placement with VPN
 * 
 * This tests if the VPN is routing traffic correctly and
 * if CLOB order placement works (bypassing regional restrictions)
 */

require('dotenv').config();
const { ClobClient, Side, OrderType } = require('@polymarket/clob-client');
const { Wallet } = require('ethers');
const axios = require('axios');

const HOST = process.env.CLOB_API_URL || 'https://clob.polymarket.com';
const CHAIN_ID = 137;

async function checkIP() {
  console.log('🌍 Checking IP location...');
  try {
    const response = await axios.get('https://ipinfo.io/json', { timeout: 10000 });
    console.log('  IP:', response.data.ip);
    console.log('  City:', response.data.city);
    console.log('  Region:', response.data.region);
    console.log('  Country:', response.data.country);
    
    const allowedCountries = ['CA', 'CH', 'ES', 'GB', 'DE', 'US', 'AU', 'SG', 'JP'];
    if (allowedCountries.includes(response.data.country)) {
      console.log('  ✅ IP is in allowed region for Polymarket');
      return true;
    } else {
      console.log('  ⚠️  IP may be in restricted region');
      return false;
    }
  } catch (e) {
    console.error('  Failed to check IP:', e.message);
    return false;
  }
}

async function initClobClient() {
  const privateKey = process.env.POLYMARKET_PRIVATE_KEY;
  const apiKey = process.env.CLOB_API_KEY;
  const apiSecret = process.env.CLOB_API_SECRET;
  const apiPassphrase = process.env.CLOB_API_PASSPHRASE;
  
  if (!privateKey || !apiKey || apiKey === 'undefined') {
    throw new Error('Missing CLOB credentials in .env');
  }
  
  const signer = new Wallet(privateKey);
  
  const creds = {
    apiKey: apiKey,
    apiSecret: apiSecret,
    apiPassphrase: apiPassphrase
  };
  
  return new ClobClient(HOST, CHAIN_ID, signer, creds);
}

async function testClobRead(client) {
  console.log('\n📖 Testing CLOB READ (order book)...');
  
  const TOKEN_ID = '101026866739966152882692779344311604623722099276615560614964229519623017589962';
  
  try {
    const book = await client.getOrderBook(TOKEN_ID);
    console.log('  ✅ Order book fetched successfully');
    console.log('  Best Bid:', book.bids?.[0]?.price || 'None');
    console.log('  Best Ask:', book.asks?.[0]?.price || 'None');
    return true;
  } catch (e) {
    console.error('  ❌ Failed:', e.message);
    return false;
  }
}

async function testClobWrite(client) {
  console.log('\n✍️  Testing CLOB WRITE (order placement)...');
  
  const TOKEN_ID = '101026866739966152882692779344311604623722099276615560614964229519623017589962';
  const PRICE = 0.15; // $0.15 (as decimal, not cents)
  const SIZE = 2;     // 2 shares (small test)
  
  console.log('  Market: Toronto -1°C Feb 13');
  console.log('  Token:', TOKEN_ID.substring(0, 30) + '...');
  console.log('  Price: $' + PRICE);
  console.log('  Size:', SIZE, 'shares');
  console.log('  Total:', `$${(PRICE * SIZE / 100).toFixed(2)}`);
  
  if (process.env.DRY_RUN === 'true') {
    console.log('  🏃 DRY RUN - Not placing real order');
    return { success: true, dryRun: true };
  }
  
  try {
    const order = await client.createAndPostOrder({
      tokenID: TOKEN_ID,
      price: PRICE,
      size: SIZE,
      side: Side.BUY,
      type: OrderType.GTC
    });
    
    console.log('  ✅ ORDER PLACED SUCCESSFULLY!');
    console.log('  Order ID:', order.orderId || order.orderID);
    console.log('  Hash:', order.hash);
    console.log('  Status:', order.status);
    
    return { success: true, order };
  } catch (e) {
    console.error('  ❌ ORDER FAILED:', e.message);
    if (e.response?.data) {
      console.error('  Response:', JSON.stringify(e.response.data, null, 2));
    }
    return { success: false, error: e.message };
  }
}

async function main() {
  console.log('🌩️ CLOB VPN Test');
  console.log('=================\n');
  
  // Check IP first
  const ipOK = await checkIP();
  
  console.log('\n🔌 Initializing CLOB client...');
  let client;
  try {
    client = await initClobClient();
    console.log('  ✅ CLOB client initialized');
  } catch (e) {
    console.error('  ❌ Failed:', e.message);
    process.exit(1);
  }
  
  // Test read operations
  const readOK = await testClobRead(client);
  
  if (!readOK) {
    console.log('\n⚠️  Read operations failed - VPN may not be working');
    console.log('Check your VPN connection and try again.');
    process.exit(1);
  }
  
  // Test write operations
  console.log('\n' + '='.repeat(50));
  const result = await testClobWrite(client);
  
  if (result.success) {
    console.log('\n' + '='.repeat(50));
    console.log('🎉 SUCCESS! CLOB trading is working with VPN!');
    console.log('');
    console.log('You can now run:');
    console.log('  node scripts/clob-trader.js --scan --auto-enter');
  } else {
    console.log('\n' + '='.repeat(50));
    console.log('❌ CLOB write failed');
    
    if (result.error?.includes('regional') || result.error?.includes('Access restricted')) {
      console.log('\nVPN is not routing traffic correctly.');
      console.log('Check:');
      console.log('  1. VPN is connected to allowed country (CA, CH, ES, etc.)');
      console.log('  2. All traffic is going through VPN (not just browser)');
      console.log('  3. Try different VPN server/location');
    }
  }
}

main().catch(console.error);
