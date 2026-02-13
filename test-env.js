#!/usr/bin/env node
// Quick test to check env loading
require('dotenv').config();
console.log('Private key from env:', process.env.POLYMARKET_PRIVATE_KEY);
console.log('First 10 chars:', process.env.POLYMARKET_PRIVATE_KEY?.substring(0, 10));
console.log('Length:', process.env.POLYMARKET_PRIVATE_KEY?.length);
console.log('Starts with 0x:', process.env.POLYMARKET_PRIVATE_KEY?.startsWith('0x'));