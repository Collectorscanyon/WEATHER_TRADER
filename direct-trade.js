#!/usr/bin/env node
/**
 * direct-trade.js - Direct REST API trading (bypasses clob-client bugs)
 */

require('dotenv').config();
const axios = require('axios');
const { Wallet } = require('ethers');

const HOST = 'https://clob.polymarket.com';
const CHAIN_ID = 137;

// Load credentials
const API_KEY = process.env.CLOB_API_KEY;
const API_SECRET = process.env.CLOB_API_SECRET;
const API_PASSPHRASE = process.env.CLOB_API_PASSPHRASE;
const PRIVATE_KEY = process.env.POLYMARKET_PRIVATE_KEY;

async function getOrderBook(tokenId) {
  try {
    const response = await axios.get(`${HOST}/book?token_id=${tokenId}`, {
      headers: {
        'POLYMARKET_API_KEY': API_KEY,
        'POLYMARKET_API_SECRET': API_SECRET,
        'POLYMARKET_API_PASSPHRASE': API_PASSPHRASE
      },
      timeout: 10000
    });
    return response.data;
  } catch (e) {
    console.error('Order book error:', e.message);
    return null;
  }
}

async function getMidPrice(tokenId) {
  try {
    const response = await axios.get(`${HOST}/price?token_id=${tokenId}&side=buy`, {
      headers: {
        'POLYMARKET_API_KEY': API_KEY,
        'POLYMARKET_API_SECRET': API_SECRET,
        'POLYMARKET_API_PASSPHRASE': API_PASSPHRASE
      },
      timeout: 10000
    });
    return parseFloat(response.data.price);
  } catch (e) {
    console.error('Price error:', e.message);
    return null;
  }
}

async function placeOrder(tokenId, side, price, size) {
  console.log(`\n🎯 PLACING ORDER:`);
  console.log(`  Token: ${tokenId.substring(0, 30)}...`);
  console.log(`  Side: ${side}`);
  console.log(`  Price: $${price}`);
  console.log(`  Size: ${size} shares`);
  console.log(`  Total: $${(price * size).toFixed(2)}`);
  
  const wallet = new Wallet(PRIVATE_KEY);
  const timestamp = Math.floor(Date.now() / 1000);
  
  // Build order payload
  const orderPayload = {
    token_id: tokenId,
    side: side,
    price: Math.round(price * 100), // Convert to cents
    size: Math.floor(size),
    type: 'GTC',
    timestamp: timestamp,
    maker: wallet.address,
    signature_type: 0
  };
  
  // Sign the order
  const message = JSON.stringify(orderPayload);
  const signature = await wallet.signMessage(message);
  orderPayload.signature = signature;
  
  console.log('  Submitting to CLOB...');
  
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
    
    console.log('\n✅ ORDER PLACED SUCCESSFULLY!');
    console.log('  Order ID:', response.data.order_id || response.data.orderID);
    console.log('  Hash:', response.data.hash);
    console.log('  Status:', response.data.status);
    
    return response.data;
  } catch (e) {
    console.error('\n❌ ORDER FAILED:', e.message);
    if (e.response) {
      console.error('  Status:', e.response.status);
      console.error('  Error:', e.response.data);
    }
    throw e;
  }
}

async function main() {
  // Toronto -1°C Feb 13 - YES token
  const TOKEN_ID = '101026866739966152882692779344311604623722099276615560614964229519623017589962';
  
  console.log('🔍 Checking Toronto market...');
  
  // Get order book
  const book = await getOrderBook(TOKEN_ID);
  if (!book) {
    console.error('Failed to get order book');
    process.exit(1);
  }
  
  console.log('\n📊 ORDER BOOK:');
  console.log('  Best BID:', book.bids?.[0] ? `$${book.bids[0].price} x ${book.bids[0].size}` : 'None');
  console.log('  Best ASK:', book.asks?.[0] ? `$${book.asks[0].price} x ${book.asks[0].size}` : 'None');
  
  // Get mid price
  const midPrice = await getMidPrice(TOKEN_ID);
  if (!midPrice) {
    console.error('Failed to get mid price');
    process.exit(1);
  }
  
  console.log(`  Mid Price: $${midPrice}`);
  
  // Calculate trade
  const tradePrice = midPrice;
  const tradeSize = Math.floor(5.30 / tradePrice); // $5.30 total
  
  console.log(`\n💰 TRADE DETAILS:`);
  console.log(`  Entry Price: $${tradePrice.toFixed(3)}`);
  console.log(`  Size: ${tradeSize} shares`);
  console.log(`  Total Cost: $${(tradePrice * tradeSize).toFixed(2)}`);
  
  // Place order
  await placeOrder(TOKEN_ID, 'BUY', tradePrice, tradeSize);
}

main().catch(console.error);
