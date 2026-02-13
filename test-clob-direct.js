#!/usr/bin/env node
/**
 * test-clob-direct.js - Direct CLOB REST API with VPN
 * Bypasses clob-client library issues
 */

require('dotenv').config();
const axios = require('axios');
const { Wallet } = require('ethers');

const HOST = 'https://clob.polymarket.com';

// Credentials
const API_KEY = process.env.CLOB_API_KEY;
const API_SECRET = process.env.CLOB_API_SECRET;
const API_PASSPHRASE = process.env.CLOB_API_PASSPHRASE;
const PRIVATE_KEY = process.env.POLYMARKET_PRIVATE_KEY;

async function checkIP() {
  console.log('🌍 Checking IP location...');
  try {
    const response = await axios.get('https://ipinfo.io/json', { timeout: 10000 });
    console.log('  IP:', response.data.ip);
    console.log('  City:', response.data.city);
    console.log('  Country:', response.data.country);
    
    if (response.data.country === 'CA') {
      console.log('  ✅ Canada IP - Polymarket should work!');
      return true;
    }
    return false;
  } catch (e) {
    console.error('  Failed:', e.message);
    return false;
  }
}

async function getOrderBook(tokenId) {
  console.log('\n📖 Fetching order book...');
  try {
    const response = await axios.get(`${HOST}/book?token_id=${tokenId}`, {
      headers: {
        'POLYMARKET_API_KEY': API_KEY,
        'POLYMARKET_API_SECRET': API_SECRET,
        'POLYMARKET_API_PASSPHRASE': API_PASSPHRASE
      },
      timeout: 10000
    });
    
    console.log('  ✅ Order book fetched');
    console.log('  Bids:', response.data.bids?.length || 0);
    console.log('  Asks:', response.data.asks?.length || 0);
    return response.data;
  } catch (e) {
    console.error('  ❌ Failed:', e.message);
    return null;
  }
}

async function placeOrder() {
  console.log('\n✍️  Placing order via direct API...');
  
  const wallet = new Wallet(PRIVATE_KEY);
  const timestamp = Math.floor(Date.now() / 1000);
  
  // Toronto -1°C YES token
  const TOKEN_ID = '101026866739966152882692779344311604623722099276615560614964229519623017589962';
  const PRICE = 0.15;  // $0.15
  const SIZE = 2;      // 2 shares
  
  console.log('  Market: Toronto -1°C Feb 13');
  console.log('  Side: BUY (YES)');
  console.log('  Price: $' + PRICE);
  console.log('  Size:', SIZE);
  console.log('  Wallet:', wallet.address);
  
  // Build order payload
  const orderPayload = {
    token_id: TOKEN_ID,
    side: 'BUY',
    price: PRICE,
    size: SIZE,
    type: 'GTC',
    timestamp: timestamp,
    maker: wallet.address,
    signature_type: 0
  };
  
  // Sign the order
  const message = JSON.stringify(orderPayload);
  const signature = await wallet.signMessage(message);
  orderPayload.signature = signature;
  
  console.log('\n  Sending to CLOB...');
  
  try {
    const response = await axios.post(`${HOST}/order`, orderPayload, {
      headers: {
        'Content-Type': 'application/json',
        'POLYMARKET_API_KEY': API_KEY,
        'POLYMARKET_API_SECRET': API_SECRET,
        'POLYMARKET_API_PASSPHRASE': API_PASSPHRASE
      },
      timeout: 30000
    });
    
    console.log('\n  ✅ ORDER PLACED!');
    console.log('  Order ID:', response.data.order_id);
    console.log('  Hash:', response.data.hash);
    console.log('  Status:', response.data.status);
    
    return response.data;
  } catch (e) {
    console.error('\n  ❌ FAILED:', e.message);
    if (e.response) {
      console.error('  Status:', e.response.status);
      console.error('  Error:', JSON.stringify(e.response.data, null, 2));
    }
    throw e;
  }
}

async function main() {
  console.log('🌩️ CLOB Direct API Test (with VPN)');
  console.log('====================================\n');
  
  // Check IP
  await checkIP();
  
  // Get order book
  const TOKEN_ID = '101026866739966152882692779344311604623722099276615560614964229519623017589962';
  await getOrderBook(TOKEN_ID);
  
  // Place order
  console.log('\n' + '='.repeat(50));
  try {
    await placeOrder();
    console.log('\n' + '='.repeat(50));
    console.log('🎉 SUCCESS! VPN + CLOB is working!');
  } catch (e) {
    console.log('\n' + '='.repeat(50));
    console.log('❌ Order placement failed');
    
    if (e.response?.status === 403) {
      console.log('\nVPN may not be routing all traffic.');
      console.log('Check that your VPN is active for all applications.');
    }
  }
}

main().catch(console.error);
