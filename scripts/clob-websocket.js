#!/usr/bin/env node
/**
 * clob-websocket.js - CLOB WebSocket listener for real-time market data
 * Connects to Polymarket CLOB for live bid/ask updates
 * 
 * Usage: node clob-websocket.js <token_id1> <token_id2> ...
 * Or pipe market data: cat markets.json | node clob-websocket.js
 */

const WebSocket = require('ws');
const readline = require('readline');

// CLOB WebSocket endpoint
const CLOB_WS_URL = 'wss://ws-subscriptions-clob.polymarket.com/ws';

// Get token IDs from args or stdin
let tokenIds = process.argv.slice(2);

if (tokenIds.length === 0) {
  // Read from stdin
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: false
  });
  
  let input = '';
  rl.on('line', (line) => {
    input += line;
  });
  
  rl.on('close', () => {
    try {
      const data = JSON.parse(input);
      tokenIds = data.markets?.map(m => m.tokenId).filter(Boolean) || 
                 data.opportunities?.map(o => o.tokenId).filter(Boolean) ||
                 [];
      startWebSocket(tokenIds);
    } catch (err) {
      console.error('Failed to parse input:', err.message);
      process.exit(1);
    }
  });
} else {
  startWebSocket(tokenIds);
}

function startWebSocket(tokenIds) {
  if (tokenIds.length === 0) {
    console.log(JSON.stringify({ status: 'no_tokens', message: 'No token IDs to subscribe' }));
    process.exit(0);
  }
  
  console.log(JSON.stringify({ 
    status: 'connecting', 
    url: CLOB_WS_URL, 
    tokenCount: tokenIds.length,
    tokens: tokenIds
  }));
  
  const ws = new WebSocket(CLOB_WS_URL);
  
  const marketData = {};
  
  ws.on('open', () => {
    console.log(JSON.stringify({ status: 'connected', time: new Date().toISOString() }));
    
    // Subscribe to each token
    tokenIds.forEach(tokenId => {
      if (!tokenId) return;
      
      const subscribeMsg = {
        type: 'subscribe',
        channel: 'market_updates',
        token_id: tokenId
      };
      
      ws.send(JSON.stringify(subscribeMsg));
      marketData[tokenId] = { bids: [], asks: [], lastUpdate: null };
    });
  });
  
  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(data);
      
      if (msg.type === 'orderbook_update' && msg.data) {
        const { token_id, bids, asks } = msg.data;
        
        if (token_id) {
          marketData[token_id] = {
            bids: bids || [],
            asks: asks || [],
            lastUpdate: new Date().toISOString()
          };
          
          // Calculate mid price and spread
          const bestBid = bids && bids[0] ? parseFloat(bids[0].price) : 0;
          const bestAsk = asks && asks[0] ? parseFloat(asks[0].price) : 0;
          const midPrice = bestBid > 0 && bestAsk > 0 ? (bestBid + bestAsk) / 2 : 0;
          const spread = bestAsk - bestBid;
          
          // Output real-time update
          console.log(JSON.stringify({
            type: 'price_update',
            tokenId: token_id,
            bestBid: bestBid,
            bestAsk: bestAsk,
            midPrice: midPrice,
            spread: spread,
            spreadPercent: midPrice > 0 ? (spread / midPrice * 100).toFixed(2) + '%' : 'N/A',
            timestamp: new Date().toISOString()
          }));
        }
      } else if (msg.type === 'error') {
        console.error(JSON.stringify({ type: 'ws_error', error: msg }));
      }
    } catch (err) {
      // Ignore non-JSON messages
    }
  });
  
  ws.on('error', (err) => {
    console.error(JSON.stringify({ type: 'connection_error', error: err.message }));
  });
  
  ws.on('close', () => {
    console.log(JSON.stringify({ 
      status: 'disconnected', 
      finalData: marketData,
      time: new Date().toISOString()
    }));
  });
  
  // Keep alive for 60 seconds, then output summary and exit
  setTimeout(() => {
    ws.close();
    
    // Output final summary
    const summary = Object.entries(marketData).map(([tokenId, data]) => {
      const bestBid = data.bids[0] ? parseFloat(data.bids[0].price) : 0;
      const bestAsk = data.asks[0] ? parseFloat(data.asks[0].price) : 0;
      return {
        tokenId,
        bestBid,
        bestAsk,
        midPrice: bestBid > 0 && bestAsk > 0 ? (bestBid + bestAsk) / 2 : 0,
        lastUpdate: data.lastUpdate
      };
    });
    
    console.log(JSON.stringify({
      status: 'complete',
      summary: summary,
      durationSeconds: 60
    }));
    
    process.exit(0);
  }, 60000);
}