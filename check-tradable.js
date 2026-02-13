const axios = require('axios');

const markets = [
  { id: '1365514', name: 'London 7°C Feb 13', target: 7 },
  { id: '1365594', name: 'Toronto -1°C Feb 13', target: -1 },
  { id: '1365630', name: 'Atlanta 54-55°F Feb 13', target: '54-55' },
  { id: '1368913', name: 'Buenos Aires 29°C Feb 14', target: 29 },
  { id: '1365661', name: 'Wellington 22°C Feb 13', target: 22 }
];

async function getForecast(city, date) {
  const coords = {
    'london': [51.5074, -0.1278],
    'toronto': [43.6532, -79.3832],
    'atlanta': [33.7490, -84.3880],
    'buenos aires': [-34.6037, -58.3816],
    'wellington': [-41.2865, 174.7762]
  };
  
  const [lat, lon] = coords[city];
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&daily=temperature_2m_max&forecast_days=7`;
  
  try {
    const r = await axios.get(url, { timeout: 10000 });
    const idx = r.data.daily.time.findIndex(t => t === date);
    if (idx === -1) return null;
    return r.data.daily.temperature_2m_max[idx];
  } catch (e) {
    return null;
  }
}

async function checkMarket(m) {
  try {
    const r = await axios.get(`https://gamma-api.polymarket.com/markets/${m.id}`);
    const market = r.data;
    
    const city = m.name.split(' ')[0].toLowerCase();
    const date = m.id === '1368913' ? '2026-02-14' : '2026-02-13';
    const forecast = await getForecast(city, date);
    
    const prices = JSON.parse(market.outcomePrices || '[0, 0]');
    const yesPrice = parseFloat(prices[0]);
    
    console.log(`\n📍 ${m.name}`);
    console.log(`   Market ID: ${m.id}`);
    console.log(`   Volume: $${parseFloat(market.volume || 0).toFixed(0)}`);
    console.log(`   YES Price: $${yesPrice.toFixed(3)} (${(yesPrice * 100).toFixed(1)}%)`);
    
    if (forecast) {
      console.log(`   Forecast: ${forecast.toFixed(1)}°C`);
      console.log(`   Target: ${m.target}°C`);
      
      // Simple edge calc
      const diff = Math.abs(forecast - (typeof m.target === 'number' ? m.target : 54.5));
      const variance = 2.0;
      const prob = Math.exp(-(diff * diff) / (2 * variance * variance)) * 100;
      const edge = prob - (yesPrice * 100);
      
      console.log(`   Match Prob: ${prob.toFixed(1)}%`);
      console.log(`   EDGE: ${edge > 0 ? '+' : ''}${edge.toFixed(1)}% ${edge > 20 ? '🔥' : edge > 10 ? '📈' : ''}`);
    }
    
    // Check if tradable
    const tokens = JSON.parse(market.clobTokenIds || '[]');
    if (tokens.length >= 2) {
      console.log(`   CLOB: ${tokens[0].substring(0, 20)}...`);
      
      // Quick liquidity check
      try {
        const bookR = await axios.get(`https://clob.polymarket.com/book?token_id=${tokens[0]}`, { timeout: 5000 });
        const bestBid = parseFloat(bookR.data.bids?.[0]?.price || 0);
        const bestAsk = parseFloat(bookR.data.asks?.[0]?.price || 1);
        const spread = (bestAsk - bestBid) * 100;
        
        if (spread > 90) {
          console.log(`   ⚠️  ILLIQUID: ${spread.toFixed(0)}% spread (BID $${bestBid.toFixed(2)} / ASK $${bestAsk.toFixed(2)})`);
          
          // Check mid price
          const midR = await axios.get(`https://clob.polymarket.com/price?token_id=${tokens[0]}&side=buy`, { timeout: 5000 });
          const mid = parseFloat(midR.data.price || 0);
          if (mid > 0.1 && mid < 0.9) {
            console.log(`   💡 MID PRICE: $${mid.toFixed(2)} (tradable via mid-point)`);
          }
        } else {
          console.log(`   ✅ LIQUID: ${spread.toFixed(1)}% spread`);
        }
      } catch (e) {
        console.log(`   ❌ CLOB Error: ${e.message}`);
      }
    }
    
  } catch (e) {
    console.log(`\n❌ ${m.name}: ${e.message}`);
  }
}

async function main() {
  console.log('🌡️ WEATHER MARKET ANALYSIS\n');
  for (const m of markets) {
    await checkMarket(m);
  }
}

main().catch(console.error);
