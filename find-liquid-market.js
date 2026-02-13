const { ClobClient } = require('@polymarket/clob-client');
const axios = require('axios');

const creds = {
  apiKey: process.env.CLOB_API_KEY,
  apiSecret: process.env.CLOB_API_SECRET,
  apiPassphrase: process.env.CLOB_API_PASSPHRASE
};

const client = new ClobClient('https://clob.polymarket.com', 137, null, creds);

async function findLiquidMarkets() {
  console.log('🔍 Scanning for liquid markets...\n');
  
  // Fetch top markets by volume
  const response = await axios.get('https://gamma-api.polymarket.com/markets?active=true&closed=false&order=volume&ascending=false&offset=0&limit=50');
  const markets = response.data;
  
  const allMarkets = [];
  
  for (const market of markets) {
    if (!market.clobTokenIds) continue;
    
    const tokenIds = JSON.parse(market.clobTokenIds);
    if (!tokenIds || tokenIds.length < 2) continue;
    
    try {
      const book = await client.getOrderBook(tokenIds[0]);
      if (!book.bids || !book.asks) continue;
      
      const bestBid = parseFloat(book.bids[0]?.price || 0);
      const bestAsk = parseFloat(book.asks[0]?.price || 1);
      
      // Skip markets with no real liquidity
      if (bestBid < 0.01 || bestAsk > 0.99) continue;
      
      const spread = (bestAsk - bestBid) * 100;
      const midPrice = ((bestBid + bestAsk) / 2).toFixed(3);
      
      allMarkets.push({
        id: market.id,
        question: market.question.substring(0, 60),
        volume: parseFloat(market.volume || 0),
        bestBid: bestBid.toFixed(3),
        bestAsk: bestAsk.toFixed(3),
        spread: spread.toFixed(1),
        midPrice,
        yesToken: tokenIds[0]
      });
    } catch (e) {
      // Skip failed markets
    }
  }
  
  // Sort by spread (tightest first)
  allMarkets.sort((a, b) => parseFloat(a.spread) - parseFloat(b.spread));
  
  console.log(`Found ${allMarkets.length} markets with some liquidity:\n`);
  
  allMarkets.slice(0, 10).forEach((m, i) => {
    const spreadNum = parseFloat(m.spread);
    const status = spreadNum < 20 ? '✅ GOOD' : spreadNum < 50 ? '⚠️ WIDE' : '❌ EXTREME';
    console.log(`${i + 1}. ${m.question} ${status}`);
    console.log(`   ID: ${m.id} | Spread: ${m.spread}%`);
    console.log(`   BID: $${m.bestBid} → ASK: $${m.bestAsk} (Mid: $${m.midPrice})`);
    console.log(`   Volume: $${m.volume.toFixed(0)}`);
    console.log('');
  });
  
  return allMarkets;
}

findLiquidMarkets().catch(console.error);
