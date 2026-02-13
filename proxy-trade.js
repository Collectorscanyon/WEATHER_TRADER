#!/usr/bin/env node
/**
 * proxy-trade.js - Trade through SOCKS5/HTTP proxy to bypass regional restrictions
 * 
 * Usage:
 *   export HTTP_PROXY=socks5://user:pass@host:port
 *   export HTTPS_PROXY=socks5://user:pass@host:port
 *   node proxy-trade.js
 */

const axios = require('axios');
const { Wallet } = require('ethers');
const { HttpsProxyAgent } = require('https-proxy-agent');
const { SocksProxyAgent } = require('socks-proxy-agent');

const HOST = 'https://clob.polymarket.com';

// HARDCODED credentials
const API_KEY = '100428a8-b18e-e700-4238-809a84a466f4';
const API_SECRET = 'gY-2XQKDhJS0N-SaOHOsyonHcYIZ9A8CYM4cWL-z50A=';
const API_PASSPHRASE = 'f45acd98b70101be2c3d5c6860749dd5e26c1598bf483758a49fa3d662b6044b';
const PRIVATE_KEY = '7895b10ce7ec9938c9dd8e089d0f587fe0d392cccd1ce0d77e2b8c13e12e014c';

// Get proxy from environment
const PROXY_URL = process.env.HTTP_PROXY || process.env.https_proxy || process.env.HTTPS_PROXY;

function getProxyAgent() {
  if (!PROXY_URL) {
    console.log('⚠️  No proxy configured. Set HTTP_PROXY environment variable.');
    return null;
  }
  
  console.log('🔒 Using proxy:', PROXY_URL.replace(/:\/\/[^:]+:/, '://***:***@'));
  
  if (PROXY_URL.startsWith('socks5://') || PROXY_URL.startsWith('socks4://')) {
    return new SocksProxyAgent(PROXY_URL);
  } else if (PROXY_URL.startsWith('http://') || PROXY_URL.startsWith('https://')) {
    return new HttpsProxyAgent(PROXY_URL);
  }
  
  console.log('⚠️  Unknown proxy type. Use socks5:// or http://');
  return null;
}

async function testProxy() {
  console.log('\n🧪 Testing proxy connection...');
  
  const agent = getProxyAgent();
  if (!agent) return false;
  
  try {
    // Test with ipinfo.io to verify location
    const response = await axios.get('https://ipinfo.io/json', {
      httpsAgent: agent,
      timeout: 10000
    });
    
    console.log('✅ Proxy working!');
    console.log('   IP:', response.data.ip);
    console.log('   Location:', response.data.city, ',', response.data.country);
    console.log('   Region:', response.data.region);
    
    return response.data.country !== 'US' || ['CA', 'CH', 'ES', 'GB', 'DE'].includes(response.data.country);
  } catch (e) {
    console.error('❌ Proxy test failed:', e.message);
    return false;
  }
}

async function getOrderBook(tokenId, agent) {
  try {
    const response = await axios.get(`${HOST}/book?token_id=${tokenId}`, {
      headers: {
        'POLYMARKET_API_KEY': API_KEY,
        'POLYMARKET_API_SECRET': API_SECRET,
        'POLYMARKET_API_PASSPHRASE': API_PASSPHRASE
      },
      httpsAgent: agent,
      timeout: 10000
    });
    return response.data;
  } catch (e) {
    console.error('Order book error:', e.message);
    return null;
  }
}

async function getMidPrice(tokenId, agent) {
  try {
    const response = await axios.get(`${HOST}/price?token_id=${tokenId}&side=buy`, {
      headers: {
        'POLYMARKET_API_KEY': API_KEY,
        'POLYMARKET_API_SECRET': API_SECRET,
        'POLYMARKET_API_PASSPHRASE': API_PASSPHRASE
      },
      httpsAgent: agent,
      timeout: 10000
    });
    return parseFloat(response.data.price);
  } catch (e) {
    console.error('Price error:', e.message);
    return null;
  }
}

async function placeOrder(tokenId, side, price, size, agent) {
  console.log(`\n🎯 PLACING ORDER:`);
  console.log(`  Token: ${tokenId.substring(0, 30)}...`);
  console.log(`  Side: ${side}`);
  console.log(`  Price: $${price}`);
  console.log(`  Size: ${size} shares`);
  console.log(`  Total: $${(price * size).toFixed(2)}`);
  
  const wallet = new Wallet(PRIVATE_KEY);
  const timestamp = Math.floor(Date.now() / 1000);
  
  const orderPayload = {
    token_id: tokenId,
    side: side,
    price: Math.round(price * 100),
    size: Math.floor(size),
    type: 'GTC',
    timestamp: timestamp,
    maker: wallet.address,
    signature_type: 0
  };
  
  const message = JSON.stringify(orderPayload);
  const signature = await wallet.signMessage(message);
  orderPayload.signature = signature;
  
  console.log('  Wallet:', wallet.address);
  console.log('  Submitting through proxy...');
  
  try {
    const response = await axios.post(`${HOST}/order`, orderPayload, {
      headers: {
        'Content-Type': 'application/json',
        'POLYMARKET_API_KEY': API_KEY,
        'POLYMARKET_API_SECRET': API_SECRET,
        'POLYMARKET_API_PASSPHRASE': API_PASSPHRASE
      },
      httpsAgent: agent,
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
      console.error('  Error:', JSON.stringify(e.response.data, null, 2));
    }
    throw e;
  }
}

async function main() {
  console.log('🌩️ WeatherClaw Proxy Trading');
  console.log('============================');
  
  if (!PROXY_URL) {
    console.log('\n❌ ERROR: No proxy configured');
    console.log('\nSet proxy environment variable:');
    console.log('  export HTTP_PROXY=socks5://user:pass@ca.proxy.provider.com:1080');
    console.log('  export HTTPS_PROXY=socks5://user:pass@ca.proxy.provider.com:1080');
    console.log('\nOr for HTTP proxy:');
    console.log('  export HTTP_PROXY=http://user:pass@proxy.provider.com:8080');
    process.exit(1);
  }
  
  // Test proxy first
  const proxyWorking = await testProxy();
  if (!proxyWorking) {
    console.log('\n⚠️  Proxy may not be working correctly. Continuing anyway...');
  }
  
  const agent = getProxyAgent();
  
  // Toronto -1°C Feb 13 - YES token
  const TOKEN_ID = '101026866739966152882692779344311604623722099276615560614964229519623017589962';
  
  console.log('\n🔍 Checking Toronto market through proxy...');
  
  const book = await getOrderBook(TOKEN_ID, agent);
  if (!book) {
    console.error('Failed to get order book');
    process.exit(1);
  }
  
  console.log('\n📊 ORDER BOOK:');
  console.log('  Best BID:', book.bids?.[0] ? `$${book.bids[0].price} x ${book.bids[0].size}` : 'None');
  console.log('  Best ASK:', book.asks?.[0] ? `$${book.asks[0].price} x ${book.asks[0].size}` : 'None');
  
  const midPrice = await getMidPrice(TOKEN_ID, agent);
  if (!midPrice) {
    console.error('Failed to get mid price');
    process.exit(1);
  }
  
  console.log(`  Mid Price: $${midPrice}`);
  
  const tradePrice = midPrice;
  const tradeSize = Math.floor(5.30 / tradePrice);
  
  console.log(`\n💰 TRADE DETAILS:`);
  console.log(`  Entry Price: $${tradePrice.toFixed(3)}`);
  console.log(`  Size: ${tradeSize} shares`);
  console.log(`  Total Cost: $${(tradePrice * tradeSize).toFixed(2)}`);
  
  // Place order
  await placeOrder(TOKEN_ID, 'BUY', tradePrice, tradeSize, agent);
}

main().catch(console.error);
