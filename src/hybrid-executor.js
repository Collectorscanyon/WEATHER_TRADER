/**
 * hybrid-executor.js - Hybrid CLOB + Bankr Trading
 * 
 * Uses CLOB for market data (order books, prices) - READ operations work fine
 * Uses Bankr for trade execution (placing orders) - bypasses geo-restrictions
 * 
 * This gives best of both worlds:
 * - Accurate real-time market data from CLOB
 * - Reliable execution via Bankr (no regional blocks)
 */

const { ClobClient } = require('@polymarket/clob-client');
const { Wallet } = require('ethers');
const axios = require('axios');
const winston = require('winston');

const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.json()
  ),
  transports: [
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        winston.format.simple()
      )
    })
  ]
});

const CLOB_HOST = process.env.CLOB_API_URL || 'https://clob.polymarket.com';
const BANKR_API_URL = 'https://api.bankr.bot/v1';
const CHAIN_ID = 137;

/**
 * Initialize CLOB client for READ-ONLY operations (market data)
 * This works fine even with geo-restrictions - only order placement is blocked
 */
async function initClobReadOnly() {
  const privateKey = process.env.POLYMARKET_PRIVATE_KEY;
  
  if (!privateKey) {
    throw new Error('POLYMARKET_PRIVATE_KEY not set');
  }
  
  const signer = new Wallet(privateKey);
  
  // Create client without API credentials for read-only
  // Order book fetching doesn't require auth
  return new ClobClient(CLOB_HOST, CHAIN_ID, signer);
}

/**
 * Get order book from CLOB (works fine, no geo-restriction on reading)
 */
async function getOrderBook(tokenId) {
  try {
    const client = await initClobReadOnly();
    const book = await client.getOrderBook(tokenId);
    
    return {
      bids: book.bids || [],
      asks: book.asks || [],
      bestBid: parseFloat(book.bids?.[0]?.price || 0),
      bestAsk: parseFloat(book.asks?.[0]?.price || 0),
      midPrice: book.bids?.[0]?.price && book.asks?.[0]?.price
        ? (parseFloat(book.bids[0].price) + parseFloat(book.asks[0].price)) / 2
        : 0
    };
  } catch (err) {
    logger.error('Failed to get order book from CLOB', { tokenId, error: err.message });
    return null;
  }
}

/**
 * Get mid price from CLOB price endpoint
 */
async function getMidPrice(tokenId) {
  try {
    const response = await axios.get(`${CLOB_HOST}/price?token_id=${tokenId}&side=buy`, {
      timeout: 10000
    });
    return parseFloat(response.data.price);
  } catch (err) {
    logger.error('Failed to get mid price', { tokenId, error: err.message });
    return null;
  }
}

/**
 * Place trade via Bankr API (bypasses geo-restrictions)
 */
async function placeTradeViaBankr(params) {
  const { marketId, outcome, amountUSD, marketTitle, edge, price } = params;
  
  const apiKey = process.env.BANKR_API_KEY || process.env.BANKRBOT_API_KEY;
  
  if (!apiKey || apiKey === 'your_bankr_api_key_here') {
    logger.error('Bankr API key not configured');
    return {
      success: false,
      error: 'BANKR_API_KEY not set - Add your key to .env'
    };
  }
  
  const normalizedOutcome = outcome.toLowerCase();
  if (!['yes', 'no'].includes(normalizedOutcome)) {
    return { success: false, error: 'Invalid outcome: ' + outcome };
  }
  
  logger.info('Executing via Bankr', {
    marketId,
    outcome: normalizedOutcome,
    amountUSD,
    price: price ? `$${price.toFixed(3)}` : 'market',
    title: marketTitle?.substring(0, 40)
  });
  
  // Dry run mode
  if (process.env.DRY_RUN === 'true') {
    logger.info('DRY RUN - Trade simulated');
    return {
      success: true,
      dryRun: true,
      orderId: `SIM_${Date.now()}`,
      marketId,
      outcome: normalizedOutcome,
      amountUSD,
      edge
    };
  }
  
  try {
    const response = await axios.post(
      `${BANKR_API_URL}/polymarket/bet`,
      {
        market: marketId,
        outcome: normalizedOutcome,
        amount: amountUSD
      },
      {
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'User-Agent': 'WeatherClaw-Hybrid/1.0'
        },
        timeout: 60000
      }
    );
    
    if (response.data.success || response.data.tx) {
      logger.info('Bankr trade executed', {
        marketId,
        tx: response.data.tx,
        orderId: response.data.orderId
      });
      
      return {
        success: true,
        orderId: response.data.orderId || response.data.tx,
        tx: response.data.tx,
        marketId,
        outcome: normalizedOutcome,
        amountUSD,
        edge,
        raw: response.data
      };
    } else {
      return {
        success: false,
        error: 'Unexpected response from Bankr',
        raw: response.data
      };
    }
  } catch (error) {
    logger.error('Bankr trade failed', {
      error: error.message,
      response: error.response?.data
    });
    
    return {
      success: false,
      error: error.message,
      details: error.response?.data
    };
  }
}

/**
 * Full hybrid trading flow:
 * 1. Get market data from CLOB (accurate prices)
 * 2. Calculate edge using CLOB mid price
 * 3. Execute trade via Bankr (reliable, no geo-blocks)
 */
async function executeHybridTrade(marketData) {
  const { marketId, tokenId, outcome, amountUSD, marketTitle, edge } = marketData;
  
  console.log('\n🔍 STEP 1: Fetching market data from CLOB...');
  
  // Get accurate market data from CLOB
  const [orderBook, midPrice] = await Promise.all([
    getOrderBook(tokenId),
    getMidPrice(tokenId)
  ]);
  
  if (!orderBook || !midPrice) {
    return {
      success: false,
      error: 'Failed to fetch market data from CLOB'
    };
  }
  
  console.log('📊 CLOB Market Data:');
  console.log(`  Best Bid: $${orderBook.bestBid.toFixed(3)}`);
  console.log(`  Best Ask: $${orderBook.bestAsk.toFixed(3)}`);
  console.log(`  Mid Price: $${midPrice.toFixed(3)}`);
  
  // Calculate actual trade size based on mid price
  const actualSize = Math.floor(amountUSD / midPrice);
  const actualCost = midPrice * actualSize;
  
  console.log('\n💰 Trade Details:');
  console.log(`  Size: ${actualSize} shares`);
  console.log(`  Cost: $${actualCost.toFixed(2)}`);
  console.log(`  Edge: ${(edge * 100).toFixed(1)}%`);
  
  console.log('\n🎯 STEP 2: Executing via Bankr...');
  
  // Execute via Bankr
  const result = await placeTradeViaBankr({
    marketId,
    outcome,
    amountUSD: actualCost,
    marketTitle,
    edge,
    price: midPrice
  });
  
  if (result.success) {
    console.log('\n✅ HYBRID TRADE COMPLETE!');
    console.log(`  Data Source: CLOB (accurate prices)`);
    console.log(`  Execution: Bankr (no geo-blocks)`);
    console.log(`  Order ID: ${result.orderId || result.tx}`);
  } else {
    console.log('\n❌ Trade failed:', result.error);
  }
  
  return result;
}

module.exports = {
  getOrderBook,
  getMidPrice,
  placeTradeViaBankr,
  executeHybridTrade,
  initClobReadOnly
};
