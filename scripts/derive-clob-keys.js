#!/usr/bin/env node
/**
 * derive-clob-keys.js - Derive CLOB API keys via L1 authentication
 *
 * Usage: node scripts/derive-clob-keys.js
 * Requires POLYMARKET_PRIVATE_KEY in .env
 */
require('dotenv').config();
const { ClobClient } = require('@polymarket/clob-client');
const { Wallet } = require('ethers');
const winston = require('winston');
const path = require('path');
const { ethers } = require('ethers'); // For balance check

// Setup logger
const logger = winston.createLogger({
  level: 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.json()
  ),
  transports: [
    new winston.transports.File({
      filename: path.join(__dirname, '..', 'logs', 'derive-keys.log')
    }),
    new winston.transports.Console()
  ]
});

const HOST = process.env.CLOB_API_URL || 'https://clob.polymarket.com';
const CHAIN_ID = 137; // Polygon mainnet
const RPC_URL = 'https://polygon-rpc.com'; // Public Polygon RPC for balance check

// Validate private key exists
if (!process.env.POLYMARKET_PRIVATE_KEY) {
  logger.error('POLYMARKET_PRIVATE_KEY not set in .env');
  console.error('❌ Error: POLYMARKET_PRIVATE_KEY not set in .env');
  process.exit(1);
}

const signer = new Wallet(process.env.POLYMARKET_PRIVATE_KEY);

// Check wallet balance
async function checkWalletBalance() {
  const provider = new ethers.providers.JsonRpcProvider(RPC_URL);
  const address = signer.address;
  const balance = await provider.getBalance(address);
  const maticBalance = ethers.utils.formatEther(balance);
  logger.info(`Wallet balance: ${maticBalance} MATIC`);
  console.log(`💰 Wallet Balance: ${maticBalance} MATIC (Address: ${address})`);
  if (parseFloat(maticBalance) < 0.01) {
    console.error('\n⚠️ Warning: Wallet has low balance. Add at least 0.1 MATIC for gas.');
  }
  return maticBalance;
}

async function deriveApiKeys() {
  try {
    // Check balance first
    await checkWalletBalance();

    logger.info('Deriving CLOB API keys via L1 authentication...');
    console.log('🔐 Deriving CLOB API keys...\n');

    const tempClient = new ClobClient(HOST, CHAIN_ID, signer);

    // First, try to derive existing key with nonce=0
    logger.info('Attempting to derive existing key...');
    let apiCreds = await tempClient.deriveApiKey(0); // Nonce 0

    if (!apiCreds.key) {
      // If derive fails, create new
      logger.info('Derive failed - creating new key...');
      apiCreds = await tempClient.createApiKey(0); // Nonce 0
    }

    logger.info('API Credentials Derived Successfully');
    logger.info(`API Key: ${apiCreds.key}`);
    logger.info(`Secret: ${apiCreds.secret}`);
    logger.info(`Passphrase: ${apiCreds.passphrase}`);

    // Display for user to copy
    console.log('✅ SUCCESS! API Credentials Derived:\n');
    console.log('========================================');
    console.log('Add these to your .env file:');
    console.log('========================================\n');
    console.log(`CLOB_API_KEY=${apiCreds.key}`);
    console.log(`CLOB_API_SECRET=${apiCreds.secret}`);
    console.log(`CLOB_API_PASSPHRASE=${apiCreds.passphrase}\n`);
    console.log('========================================');
    console.log('⚠️ Keep these secret! Secret shown once only.');
    console.log('========================================\n');

    console.log('Next steps:');
    console.log('1. Copy the values above');
    console.log('2. Paste into your .env file');
    console.log('3. Run: node scripts/clob-trader.js --scan\n');

  } catch (error) {
    logger.error(`Error deriving keys: ${error.message}`);
    console.error(`\n❌ Error: ${error.message}`);
   
    if (error.response) {
      logger.error(`Response data: ${JSON.stringify(error.response.data)}`);
      console.error('Response:', error.response.data);
    }
   
    if (error.message.includes('insufficient funds')) {
      console.error('\n💡 Your wallet needs MATIC for gas.');
      console.error(' Get some from: https://faucet.polygon.technology/');
    }
   
    process.exit(1);
  }
}
deriveApiKeys();
