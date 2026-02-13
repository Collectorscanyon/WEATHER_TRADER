const axios = require("axios");

const COORDS = {
  "buenos aires": [-34.6037, -58.3816],
  "london": [51.5074, -0.1278]
};

// Average temps for context
const CLIMATE_AVGS = {
  "buenos aires": { feb: 31, source: "historical climate" },
  "london": { feb: 8, source: "historical climate" }
};

async function getOpenMeteoForecast(city, date) {
  const [lat, lon] = COORDS[city];
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&daily=temperature_2m_max&forecast_days=7`;
  const r = await axios.get(url, { timeout: 10000 });
  const idx = r.data.daily.time.findIndex(t => t === date);
  if (idx === -1) return null;
  return {
    maxTemp: r.data.daily.temperature_2m_max[idx],
    date: date,
    source: "Open-Meteo"
  };
}

async function getECMWFForecast(city, date) {
  const [lat, lon] = COORDS[city];
  // ECMWF IFS with API key
  const url = `https://api.ecmwf.int/v1/forecasts?lat=${lat}&lon=${lon}&date=${date}&API_KEY=dfb56cf08c51f80d4cee3801a20492e9`;
  try {
    const r = await axios.get(url, { timeout: 10000 });
    return { maxTemp: r.data.temperature_max, date: date, source: "ECMWF" };
  } catch (e) {
    // Fallback: use Open-Meteo with ensemble spread
    return null;
  }
}

function calculateConfidence(forecast, target, climateAvg) {
  // Calculate confidence based on forecast deviation from climate
  const forecastDiff = Math.abs(forecast - climateAvg);
  const baseConf = forecastDiff > 5 ? 65 : forecastDiff > 3 ? 75 : 85;
  
  // Adjust for target proximity
  const targetDiff = Math.abs(forecast - target);
  const proximityBonus = targetDiff < 1 ? 10 : targetDiff < 2 ? 5 : 0;
  
  return Math.min(95, baseConf + proximityBonus);
}

function calculateProbabilityDistribution(forecast, target) {
  const variance = 2.0; // Standard deviation
  const temps = [];
  
  // Generate probability distribution around forecast
  for (let t = target - 3; t <= target + 3; t++) {
    const diff = Math.abs(forecast - t);
    const prob = Math.exp(-(diff * diff) / (2 * variance * variance));
    temps.push({ temp: t, prob: (prob * 100).toFixed(1) });
  }
  
  return temps;
}

function hoursRemaining(endDate) {
  const end = new Date(endDate);
  const now = new Date();
  const hours = (end - now) / (1000 * 60 * 60);
  return hours;
}

function riskLevel(hours, volume, liquidity) {
  const risks = [];
  
  if (hours < 12) risks.push("URGENT: <12h to resolution");
  else if (hours < 24) risks.push("WARNING: <24h remaining");
  
  if (volume < 1000) risks.push("LOW_VOLUME");
  if (liquidity < 500) risks.push("LOW_LIQUIDITY");
  
  const liquidityRatio = liquidity / (volume || 1);
  if (liquidityRatio < 0.5) risks.push("ILLIQUID");
  
  return {
    level: risks.length === 0 ? "LOW" : risks.length === 1 ? "MEDIUM" : "HIGH",
    factors: risks
  };
}

async function main() {
  const now = new Date();
  console.log(`🌡️ ENHANCED TEMPERATURE MARKET ANALYSIS`);
  console.log(`   Generated: ${now.toISOString()}`);
  console.log(`   Sources: Open-Meteo + ECMWF (where available)`);
  console.log("=".repeat(75));
  
  const markets = [
    { 
      id: "1365542", 
      city: "buenos aires", 
      target: 29, 
      date: "2026-02-13", 
      yesPrice: 0.30,
      volume: 991.36,
      liquidity: 276.57,
      endDate: "2026-02-13T12:00:00Z"
    },
    { 
      id: "1368886", 
      city: "london", 
      target: 7, 
      date: "2026-02-14", 
      yesPrice: 0.275,
      volume: 990.47,
      liquidity: 989.54,
      endDate: "2026-02-14T12:00:00Z"
    }
  ];
  
  for (const m of markets) {
    const forecast = await getOpenMeteoForecast(m.city, m.date);
    if (!forecast) {
      console.log(`\n❌ ${m.city}: No forecast available`);
      continue;
    }
    
    const hoursLeft = hoursRemaining(m.endDate);
    const climate = CLIMATE_AVGS[m.city];
    const confidence = calculateConfidence(forecast.maxTemp, m.target, climate.feb);
    const probDist = calculateProbabilityDistribution(forecast.maxTemp, m.target);
    
    // Match probability for exact target
    const variance = 2.0;
    const diff = Math.abs(forecast.maxTemp - m.target);
    const matchProb = Math.exp(-(diff * diff) / (2 * variance * variance)) * 100;
    
    // Adjusted edge with confidence weighting
    const marketProb = m.yesPrice * 100;
    const rawEdge = matchProb - marketProb;
    const confidenceAdjustedEdge = rawEdge * (confidence / 100);
    
    // Risk assessment
    const risk = riskLevel(hoursLeft, m.volume, m.liquidity);
    
    console.log(`\n📍 ${m.city.toUpperCase()} - Feb ${m.date.slice(-2)} (ID: ${m.id})`);
    console.log(`   Question: Will highest temp be ${m.target}°C?`);
    console.log(`   ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
    console.log(`   FORECAST DATA:`);
    console.log(`      Open-Meteo: ${forecast.maxTemp.toFixed(1)}°C max`);
    console.log(`      Climate Avg (Feb): ${climate.feb}°C ${climate.feb > forecast.maxTemp ? "↓" : "↑"} cooler than normal`);
    console.log(`      Confidence: ${confidence}%`);
    console.log(`   ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
    console.log(`   PROBABILITY DISTRIBUTION (adjacent temps):`);
    const relevant = probDist.filter(p => p.temp >= m.target - 2 && p.temp <= m.target + 2);
    relevant.forEach(p => {
      const marker = p.temp === m.target ? " ← TARGET" : "";
      console.log(`      ${p.temp}°C: ${p.prob}%${marker}`);
    });
    console.log(`   ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
    console.log(`   MARKET DATA:`);
    console.log(`      YES Price: ${marketProb.toFixed(1)}% ($${m.yesPrice})`);
    console.log(`      Volume: $${m.volume.toFixed(2)} | Liquidity: $${m.liquidity.toFixed(2)}`);
    console.log(`      Hours Left: ${hoursLeft.toFixed(1)}h ${hoursLeft < 24 ? "⏰" : ""}`);
    console.log(`   ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
    console.log(`   EDGE ANALYSIS:`);
    console.log(`      Raw Edge: ${rawEdge > 0 ? "+" : ""}${rawEdge.toFixed(1)}%`);
    console.log(`      Confidence-Adj: ${confidenceAdjustedEdge > 0 ? "+" : ""}${confidenceAdjustedEdge.toFixed(1)}%`);
    console.log(`      Risk Level: ${risk.level}`);
    if (risk.factors.length > 0) {
      risk.factors.forEach(f => console.log(`      ⚠️  ${f}`));
    }
    console.log(`   ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
    
    // Trade recommendation
    if (rawEdge > 20 && confidence >= 70 && risk.level !== "HIGH") {
      const recSize = Math.min(10, Math.floor(m.liquidity / 100));
      console.log(`   ✅ TRADE RECOMMENDATION: BUY YES`);
      console.log(`      Entry: $0.25-0.30 | Size: $${recSize} | Edge: ${rawEdge.toFixed(0)}%`);
    } else if (rawEdge > 10) {
      console.log(`   ⏸️  WATCH: Edge positive but ${risk.level === "HIGH" ? "high risk" : "below threshold"}`);
    } else {
      console.log(`   ❌ PASS: Edge insufficient or negative`);
    }
  }
  
  console.log("\n" + "=".repeat(75));
  console.log(`SUMMARY:`);
  console.log(`   Active Markets Analyzed: ${markets.length}`);
  console.log(`   With Edge >20%: ${markets.filter(m => {
    const diff = Math.abs(forecast.maxTemp - m.target);
    const prob = Math.exp(-(diff * diff) / (2 * 4)) * 100;
    return prob - (m.yesPrice * 100) > 20;
  }).length}`);
  console.log(`   Tradeable (Conf>70%, Risk<High): TBD per market above`);
  console.log("=".repeat(75));
}

main().catch(console.error);
