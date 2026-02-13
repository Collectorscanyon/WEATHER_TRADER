#!/usr/bin/env node
/**
 * place-order.js - Place a RESTful order on Polymarket CLOB
 *
 * Usage: node place-order.js --tokenId <token_id> --side BUY --price 0.50 --size 10
 * Requires .env with CLOB_API_KEY, CLOB_API_SECRET, CLOB_API_PASSPHRASE, POLYMARKET_PRIVATE_KEY
 */

require('dotenv').config();

const { ClobClient, Side, OrderType } = require('@polymarket/clob-client');
const { Wallet } = require('ethers');

// Config
const HOST = 'https://clob.polymarket.com';
const CHAIN_ID = 137; // Polygon

async function main() {
  // Toronto -1°C Feb 13 - YES token
  const TOKEN_ID = '101026866739966152882692779344311604623722099276615560614964229519623017589962';
  const PRICE = 0.16;  // Mid price from API
  const SIZE = 31;     // ~$5 at $0.16
  const SIDE = Side.BUY;

  console.log('Placing order:');
  console.log('  Market: Toronto -1°C Feb 13');
  console.log('  Token:', TOKEN_ID.substring(0, 30) + '...');
  console.log('  Side: BUY');
  console.log('  Price: $' + PRICE);
  console.log('  Size: ' + SIZE + ' shares');
  console.log('  Total: $' + (PRICE * SIZE).toFixed(2));
  console.log('');

  const signer = new Wallet(process.env.POLYMARKET_PRIVATE_KEY);
  const creds = {
    key: process.env.CLOB_API_KEY,
    secret: process.env.CLOB_API_SECRET,
    passphrase: process.env.CLOB_API_PASSPHRASE
  };

  console.log('Connecting to CLOB...');
  const client = new ClobClient(HOST, CHAIN_ID, signer, creds);

  const orderParams = {
    tokenID: TOKEN_ID,
    price: PRICE,
    size: SIZE,
    side: SIDE,
    type: OrderType.GTC
  };

  try {
    console.log('Creating order...');
    const order = await client.createAndPostOrder(orderParams);
    console.log('');
    console.log('✅ ORDER PLACED SUCCESSFULLY!');
    console.log('  Order ID:', order.orderID);
    console.log('  Hash:', order.hash);
    console.log('  Status:', order.status);
    console.log('  Price: $' + order.price);
    console.log('  Size:', order.size);
  } catch (err) {
    console.error('');
    console.error('❌ ORDER FAILED:', err.message);
    if (err.response) {
      console.error('Response:', err.response.data);
    }
    process.exit(1);
  }
}

main();
