#!/usr/bin/env node
/**
 * clob-client.js - Polymarket CLOB Client Integration
 * 
 * Features:
 * - Limit orders (GTC, GTD, FOK, IOC)
 * - Real-time order book via WebSocket
 * - Order management (cancel, status)
 * - Dip-buying with resting limits
 * 
 * Usage:
 *   node clob-client.js place-limit <marketId> <outcome> <price> <size>
 *   node clob-client.js cancel <orderId>
 *   node clob-client.js ws-subscribe <tokenId1> <tokenId2> ...
 *   node clob-client.js dip-buy <marketId> <targetPrice> <maxSpend>
 */

const { ClobClient, ApiKeyCreds, OrderType, Side } = require('@polymarket/clob-client');
const { ethers } = require('ethers');
const fs = require('fs');
const path = require('path');
const winston = require('winston');

require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const ROOT = path.join(__dirname, '..');

// Logger
const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.json()
  ),
  transports: [
    new winston.transports.File({ filename: path.join(ROOT, 'logs', 'clob-client.log') }),
    new winston.transports.Console({ format: winston.format.simple() })
  ]
});

// CLOB Configuration
const CLOB_CONFIG = {
  apiUrl: process.env.CLOB_API_URL || 'https://clob.polymarket.com',
  wsUrl: process.env.CLOB_WS_URL || 'wss://ws-subscriptions-clob.polymarket.com/ws',
  chainId: parseInt(process.env.CHAIN_ID) || 137, // Polygon mainnet
};

// Load API credentials from environment
function getApiCredentials() {
  const apiKey = process.env.CLOB_API_KEY;
  const apiSecret = process.env.CLOB_API_SECRET;
  const apiPassphrase = process.env.CLOB_API_PASSPHRASE;
  
  if (!apiKey || !apiSecret || !apiPassphrase) {
    throw new Error('CLOB API credentials not configured. Set CLOB_API_KEY, CLOB_API_SECRET, CLOB_API_PASSPHRASE in .env');
  }
  
  return { apiKey, apiSecret, apiPassphrase };
}

// Initialize CLOB client
function createClient() {
  const creds = getApiCredentials();
  return new ClobClient(
    CLOB_CONFIG.apiUrl,
    CLOB_CONFIG.chainId,
    null, // Wallet signer - for read-only or use with API key
    creds
  );
}

// Get wallet signer for trading (requires private key)
function getWalletSigner() {
  const privateKey = process.env.POLYMARKET_PRIVATE_KEY;
  if (!privateKey) {
    throw new Error('POLYMARKET_PRIVATE_KEY not set in .env');
  }
  
  const provider = new ethers.providers.JsonRpcProvider(
    process.env.RPC_URL || 'https://polygon-rpc.com'
  );
  return new ethers.Wallet(privateKey, provider);
}

// Get signature type from environment
function getSignatureType() {
  return parseInt(process.env.POLYMARKET_SIGNATURE_TYPE) || 0;
}

// Create client with wallet for trading
function createTradingClient() {
  const creds = getApiCredentials();
  const signer = getWalletSigner();
  
  return new ClobClient(
    CLOB_CONFIG.apiUrl,
    CLOB_CONFIG.chainId,
    signer,
    creds
  );
}

// ============ ORDER FUNCTIONS ============

/**
 * Place a limit order
 * @param {string} tokenId - Token ID (outcome token)
 * @param {string} side - 'BUY' or 'SELL'
 * @param {number} price - Price in cents (0-100)
 * @param {number} size - Number of shares
 * @param {string} orderType - OrderType (GTC, GTD, FOK, IOC)
 */
async function placeLimitOrder(tokenId, side, price, size, orderType = OrderType.GTC) {
  const client = createTradingClient();
  
  const orderPayload = {
    token_id: tokenId,
    side: side === 'BUY' ? Side.BUY : Side.SELL,
    price: price, // Price in cents (e.g., 45 = 45 cents = 45%)
    size: size,   // Number of shares
    type: orderType,
    time_in_force: orderType === OrderType.GTD ? {
      expiration: Date.now() + 24 * 60 * 60 * 1000 // 24 hours from now
    } : undefined
  };
  
  logger.info('Placing limit order', orderPayload);
  
  try {
    const order = await client.createOrder(orderPayload);
    const response = await client.postOrder(order);
    
    logger.info('Order placed successfully', { orderId: response.order_id, hash: response.hash });
    return {
      success: true,
      orderId: response.order_id,
      hash: response.hash,
      status: response.status,
      side: side,
      price: price,
      size: size,
      orderType: orderType,
      timestamp: new Date().toISOString()
    };
  } catch (err) {
    logger.error('Failed to place order', { error: err.message, payload: orderPayload });
    throw err;
  }
}

/**
 * Cancel an order
 */
async function cancelOrder(orderId) {
  const client = createClient();
  
  try {
    const result = await client.cancelOrder(orderId);
    logger.info('Order cancelled', { orderId, result });
    return { success: true, orderId, result };
  } catch (err) {
    logger.error('Failed to cancel order', { orderId, error: err.message });
    throw err;
  }
}

/**
 * Get open orders
 */
async function getOpenOrders() {
  const client = createClient();
  
  try {
    const orders = await client.getOpenOrders();
    return orders;
  } catch (err) {
    logger.error('Failed to get open orders', { error: err.message });
    throw err;
  }
}

/**
 * Get order book for a token
 */
async function getOrderBook(tokenId) {
  const client = createClient();
  
  try {
    const book = await client.getOrderBook(tokenId);
    return {
      tokenId,
      bids: book.bids || [],
      asks: book.asks || [],
      timestamp: new Date().toISOString()
    };
  } catch (err) {
    logger.error('Failed to get order book', { tokenId, error: err.message });
    throw err;
  }
}

// ============ DIP BUYING STRATEGY ============

/**
 * Place a resting limit order for dip buying
 * Waits for price to hit target, then executes
 */
async function placeDipBuyOrder(marketId, targetPrice, maxSpend) {
  const client = createClient();
  
  // Get market info to find token IDs
  const market = await client.getMarket(marketId);
  if (!market || !market.tokens || market.tokens.length === 0) {
    throw new Error(`Market ${marketId} not found or has no tokens`);
  }
  
  // Get current order book
  const tokenId = market.tokens[0].token_id;
  const book = await getOrderBook(tokenId);
  
  const currentAsk = book.asks[0]?.price || 100;
  const currentBid = book.bids[0]?.price || 0;
  const currentMid = (currentAsk + currentBid) / 2;
  
  // Calculate size based on max spend
  const shares = Math.floor(maxSpend / (targetPrice / 100));
  
  logger.info('Placing dip-buy order', {
    marketId,
    tokenId,
    currentMid,
    targetPrice,
    maxSpend,
    shares
  });
  
  // Place GTC limit order below current price
  return await placeLimitOrder(tokenId, 'BUY', targetPrice, shares, OrderType.GTC);
}

// ============ WEBSOCKET SUBSCRIPTION ============

/**
 * Subscribe to real-time order book updates via WebSocket
 */
async function subscribeToOrderBook(tokenIds, callback) {
  const WebSocket = require('ws');
  const ws = new WebSocket(CLOB_CONFIG.wsUrl);
  
  const orderData = {};
  
  ws.on('open', () => {
    logger.info('WebSocket connected', { tokens: tokenIds.length });
    
    // Subscribe to each token
    tokenIds.forEach(tokenId => {
      ws.send(JSON.stringify({
        type: 'subscribe',
        channel: 'market_updates',
        token_id: tokenId
      }));
      orderData[tokenId] = { bids: [], asks: [], lastUpdate: null };
    });
  });
  
  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(data);
      
      if (msg.type === 'orderbook_update' && msg.data) {
        const { token_id, bids, asks } = msg.data;
        
        if (token_id && orderData[token_id] !== undefined) {
          orderData[token_id] = {
            bids: bids || [],
            asks: asks || [],
            lastUpdate: new Date().toISOString()
          };
          
          // Calculate metrics
          const bestBid = bids?.[0]?.price || 0;
          const bestAsk = asks?.[0]?.price || 0;
          const midPrice = bestBid > 0 && bestAsk > 0 ? (bestBid + bestAsk) / 2 : 0;
          const spread = bestAsk - bestBid;
          
          const update = {
            tokenId: token_id,
            bestBid,
            bestAsk,
            midPrice,
            spread,
            spreadPercent: midPrice > 0 ? (spread / midPrice * 100).toFixed(2) : 0,
            timestamp: new Date().toISOString()
          };
          
          if (callback) callback(update);
        }
      }
    } catch (err) {
      logger.error('WebSocket message error', { error: err.message });
    }
  });
  
  ws.on('error', (err) => {
    logger.error('WebSocket error', { error: err.message });
  });
  
  ws.on('close', () => {
    logger.info('WebSocket disconnected');
  });
  
  return {
    ws,
    getData: () => orderData,
    disconnect: () => ws.close()
  };
}

// ============ CLI INTERFACE ============

async function main() {
  const args = process.argv.slice(2);
  const command = args[0];
  
  try {
    switch (command) {
      case 'place-limit': {
        const [tokenId, side, price, size] = args.slice(1);
        const result = await placeLimitOrder(
          tokenId,
          side.toUpperCase(),
          parseFloat(price),
          parseFloat(size),
          OrderType.GTC
        );
        console.log(JSON.stringify(result, null, 2));
        break;
      }
      
      case 'cancel': {
        const [orderId] = args.slice(1);
        const result = await cancelOrder(orderId);
        console.log(JSON.stringify(result, null, 2));
        break;
      }
      
      case 'open-orders': {
        const orders = await getOpenOrders();
        console.log(JSON.stringify(orders, null, 2));
        break;
      }
      
      case 'orderbook': {
        const [tokenId] = args.slice(1);
        const book = await getOrderBook(tokenId);
        console.log(JSON.stringify(book, null, 2));
        break;
      }
      
      case 'dip-buy': {
        const [marketId, targetPrice, maxSpend] = args.slice(1);
        const result = await placeDipBuyOrder(
          marketId,
          parseFloat(targetPrice),
          parseFloat(maxSpend)
        );
        console.log(JSON.stringify(result, null, 2));
        break;
      }
      
      case 'ws-subscribe': {
        const tokenIds = args.slice(1);
        console.log('Starting WebSocket subscription for tokens:', tokenIds);
        
        const subscription = await subscribeToOrderBook(tokenIds, (update) => {
          console.log(JSON.stringify(update));
        });
        
        // Keep alive
        process.on('SIGINT', () => {
          console.log('\nDisconnecting...');
          subscription.disconnect();
          process.exit(0);
        });
        
        // Run for 60 seconds then exit
        setTimeout(() => {
          subscription.disconnect();
          process.exit(0);
        }, 60000);
        
        break;
      }
      
      default:
        console.log(`
Polymarket CLOB Client

Commands:
  place-limit <tokenId> <BUY|SELL> <price_cents> <size>
    Place a GTC limit order
    Example: node clob-client.js place-limit 12345 BUY 45 100

  cancel <orderId>
    Cancel an existing order

  open-orders
    List all open orders

  orderbook <tokenId>
    Get current order book

  dip-buy <marketId> <targetPrice> <maxSpend>
    Place a resting limit order for dip buying
    Example: node clob-client.js dip-buy 67890 40 10

  ws-subscribe <tokenId1> [tokenId2] ...
    Subscribe to real-time order book updates

Environment variables required:
  CLOB_API_KEY, CLOB_API_SECRET, CLOB_API_PASSPHRASE
  WALLET_PRIVATE_KEY (for trading)
`);
    }
  } catch (err) {
    logger.error('Command failed', { command, error: err.message });
    console.error(JSON.stringify({ error: err.message, command }, null, 2));
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  placeLimitOrder,
  cancelOrder,
  getOpenOrders,
  getOrderBook,
  placeDipBuyOrder,
  subscribeToOrderBook,
  createClient,
  createTradingClient,
  OrderType,
  Side
};