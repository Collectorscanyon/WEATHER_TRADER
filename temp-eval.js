const axios = require("axios");

const COORDS = {
  "buenos aires": [-34.6037, -58.3816],
  "london": [51.5074, -0.1278]
};

async function getForecast(city, date) {
  const [lat, lon] = COORDS[city];
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&daily=temperature_2m_max&forecast_days=7`;
  const r = await axios.get(url, { timeout: 10000 });
  const idx = r.data.daily.time.findIndex(t => t === date);
  if (idx === -1) return null;
  return r.data.daily.temperature_2m_max[idx];
}

async function main() {
  const markets = [
    { id: "1365542", city: "buenos aires", target: 29, date: "2026-02-13", yesPrice: 0.30 },
    { id: "1368886", city: "london", target: 7, date: "2026-02-14", yesPrice: 0.285 }
  ];
  
  console.log("🌡️ DAILY TEMPERATURE MARKET EDGE ANALYSIS\n");
  console.log("=".repeat(70));
  
  for (const m of markets) {
    const forecast = await getForecast(m.city, m.date);
    if (!forecast) {
      console.log(`\n❌ ${m.city}: No forecast available`);
      continue;
    }
    
    // For exact match markets, probability is highest when forecast equals target
    const variance = 2.0;
    const diff = Math.abs(forecast - m.target);
    const prob = Math.exp(-(diff * diff) / (2 * variance * variance));
    const probPct = prob * 100;
    
    const marketProb = m.yesPrice * 100;
    const edge = probPct - marketProb;
    
    console.log(`\n📍 ${m.city.toUpperCase()} - Feb ${m.date.slice(-2)}`);
    console.log(`   Market: Will highest temp be ${m.target}°C?`);
    console.log(`   Market ID: ${m.id}`);
    console.log(`   Forecast Max: ${forecast.toFixed(1)}°C`);
    console.log(`   Target: ${m.target}°C`);
    console.log(`   ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
    console.log(`   Market YES:   ${marketProb.toFixed(1)}% ($${m.yesPrice})`);
    console.log(`   Forecast:     ${probPct.toFixed(1)}% (match probability)`);
    console.log(`   EDGE:         ${edge > 0 ? "+" : ""}${edge.toFixed(1)}% ${edge > 20 ? "🔥 HIGH" : edge > 10 ? "📈 GOOD" : edge > 0 ? "✓ POSITIVE" : "❌ NEGATIVE"}`);
  }
  
  console.log("\n" + "=".repeat(70));
}

main().catch(console.error);
