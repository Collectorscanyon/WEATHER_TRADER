#!/usr/bin/env node
/**
 * place-order.js - Place a RESTful order on Polymarket CLOB
 */

const { ClobClient, Side, OrderType } = require('@polymarket/clob-client');
const { Wallet } = require('ethers');

// Hardcoded credentials (from .env file)
const CLOB_API_KEY = '100428a8-b18e-e700-4238-809a84a466f4';
const CLOB_API_SECRET = 'gY-2XQKDhJS0N-SaOHOsyonHcYIZ9A8CYM4cWL-z50A=';
const CLOB_API_PASSPHRASE = 'f45acd98b70101be2c3d5c6860749dd5e26c1598bf483758a49fa3d662b6044b';
const PRIVATE_KEY = '7895b10ce7ec9938c9dd8e089d0f587fe0d392cccd1ce0d77e2b8c13e12e014c';

const HOST = 'https://clob.polymarket.com';
const CHAIN_ID = 137;

async function main() {
  // Toronto -1°C Feb 13 - YES token
  const TOKEN_ID = '101026866739966152882692779344311604623722099276615560614964229519623017589962';
  const PRICE = 0.16;
  const SIZE = 31;

  console.log('Placing order:');
  console.log('  Market: Toronto -1°C Feb 13');
  console.log('  Token:', TOKEN_ID.substring(0, 30) + '...');
  console.log('  Side: BUY');
  console.log('  Price: $' + PRICE);
  console.log('  Size: ' + SIZE + ' shares');
  console.log('  Total: $' + (PRICE * SIZE).toFixed(2));
  console.log('');

  const signer = new Wallet(PRIVATE_KEY);
  
  // Use correct credential format
  const creds = {
    apiKey: CLOB_API_KEY,
    apiSecret: CLOB_API_SECRET,
    apiPassphrase: CLOB_API_PASSPHRASE
  };

  console.log('Connecting to CLOB...');
  console.log('API Key:', creds.apiKey.substring(0, 10) + '...');
  
  const client = new ClobClient(HOST, CHAIN_ID, signer, creds);

  const orderParams = {
    tokenID: TOKEN_ID,
    price: PRICE,
    size: SIZE,
    side: Side.BUY,
    type: OrderType.GTC
  };

  try {
    console.log('Creating order...');
    const order = await client.createAndPostOrder(orderParams);
    console.log('');
    console.log('✅ ORDER PLACED SUCCESSFULLY!');
    console.log(JSON.stringify(order, null, 2));
  } catch (err) {
    console.error('');
    console.error('❌ ORDER FAILED:', err.message);
    if (err.response) {
      console.error('Status:', err.response.status);
      console.error('Data:', JSON.stringify(err.response.data, null, 2));
    }
    process.exit(1);
  }
}

main();
