const axios = require('axios');
const { ethers } = require('ethers');

const API_KEY = process.env.CLOB_API_KEY;
const API_SECRET = process.env.CLOB_API_SECRET;
const API_PASSPHRASE = process.env.CLOB_API_PASSPHRASE;
const PRIVATE_KEY = process.env.POLYMARKET_PRIVATE_KEY;

const CLOB_URL = 'https://clob.polymarket.com';

// Get nonce from CLOB
async function getNonce() {
  const response = await axios.get(`${CLOB_URL}/nonce`, {
    headers: {
      'POLYMARKET_API_KEY': API_KEY,
      'POLYMARKET_API_SECRET': API_SECRET,
      'POLYMARKET_API_PASSPHRASE': API_PASSPHRASE
    }
  });
  return response.data.nonce;
}

// Create and sign order
async function createOrder() {
  const provider = new ethers.providers.JsonRpcProvider('https://polygon-rpc.com');
  const wallet = new ethers.Wallet(PRIVATE_KEY, provider);
  
  const tokenId = '106950486694572490024227720149165144675055991470689031749832849184539330153763';
  const price = 0.19; // $0.19
  const size = 27; // shares
  
  const orderData = {
    token_id: tokenId,
    side: 'BUY',
    price: price,
    size: size,
    type: 'GTC',
    maker: wallet.address,
    nonce: await getNonce(),
    expiration: Math.floor(Date.now() / 1000) + 86400 // 24 hours
  };
  
  // Sign the order
  const message = JSON.stringify(orderData);
  const signature = await wallet.signMessage(message);
  
  orderData.signature = signature;
  
  console.log('Order payload:', orderData);
  
  // Submit to CLOB
  const response = await axios.post(`${CLOB_URL}/order`, orderData, {
    headers: {
      'Content-Type': 'application/json',
      'POLYMARKET_API_KEY': API_KEY,
      'POLYMARKET_API_SECRET': API_SECRET,
      'POLYMARKET_API_PASSPHRASE': API_PASSPHRASE
    }
  });
  
  return response.data;
}

async function main() {
  try {
    const result = await createOrder();
    console.log('✅ ORDER PLACED:', JSON.stringify(result, null, 2));
  } catch (e) {
    console.error('❌ ERROR:', e.message);
    if (e.response) {
      console.error('Status:', e.response.status);
      console.error('Data:', e.response.data);
    }
  }
}

main();
