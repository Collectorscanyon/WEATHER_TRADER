const axios = require('axios');

// Test ensemble forecast for NYC Feb 13
async function testEnsemble() {
  const city = 'nyc';
  const date = '2026-02-13';
  
  console.log('Testing Ensemble Forecast for NYC Feb 13...\n');
  
  // Test wttr.in (should work)
  try {
    const url = `https://wttr.in/New+York+City?format=j1`;
    const response = await axios.get(url, { timeout: 10000 });
    const data = response.data;
    
    console.log('✅ wttr.in Response:');
    const targetDay = data.weather.find(w => w.date === date);
    if (targetDay) {
      console.log(`  Date: ${targetDay.date}`);
      console.log(`  Max Temp: ${targetDay.maxtempC}°C (${targetDay.maxtempF}°F)`);
      console.log(`  Min Temp: ${targetDay.mintempC}°C (${targetDay.mintempF}°F)`);
      console.log(`  Avg: ${(parseInt(targetDay.maxtempC) + parseInt(targetDay.mintempC)) / 2}°C`);
    } else {
      console.log('  No forecast for target date');
      console.log('  Available dates:', data.weather.map(w => w.date).join(', '));
    }
  } catch (err) {
    console.log('❌ wttr.in failed:', err.message);
  }
  
  // Test Open-Meteo
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=40.7128&longitude=-74.0060&daily=temperature_2m_max,temperature_2m_min&forecast_days=7&timezone=auto`;
    const response = await axios.get(url, { timeout: 10000 });
    const data = response.data;
    
    console.log('\n✅ Open-Meteo Response:');
    const daily = data.daily;
    const dateIndex = daily.time.findIndex(t => t === date);
    if (dateIndex >= 0) {
      const maxC = daily.temperature_2m_max[dateIndex];
      const minC = daily.temperature_2m_min[dateIndex];
      const maxF = (maxC * 9/5) + 32;
      const minF = (minC * 9/5) + 32;
      console.log(`  Date: ${daily.time[dateIndex]}`);
      console.log(`  Max Temp: ${maxC}°C (${maxF.toFixed(1)}°F)`);
      console.log(`  Min Temp: ${minC}°C (${minF.toFixed(1)}°F)`);
      console.log(`  Avg: ${((maxC + minC) / 2).toFixed(1)}°C`);
    } else {
      console.log('  No forecast for target date');
    }
  } catch (err) {
    console.log('\n❌ Open-Meteo failed:', err.message);
  }
  
  // Test NOAA (US only)
  try {
    const pointsUrl = `https://api.weather.gov/points/40.7128,-74.0060`;
    const pointsResponse = await axios.get(pointsUrl, { 
      timeout: 10000,
      headers: { 'User-Agent': 'WeatherTrader Bot' }
    });
    
    console.log('\n✅ NOAA Points Response:');
    console.log(`  Grid: ${pointsResponse.data.properties.gridId} ${pointsResponse.data.properties.gridX},${pointsResponse.data.properties.gridY}`);
    
    const forecastUrl = pointsResponse.data.properties.forecast;
    const forecastResponse = await axios.get(forecastUrl, { 
      timeout: 10000,
      headers: { 'User-Agent': 'WeatherTrader Bot' }
    });
    
    console.log('\n✅ NOAA Forecast Response:');
    const periods = forecastResponse.data.properties.periods;
    const targetPeriod = periods.find(p => p.startTime.includes(date));
    if (targetPeriod) {
      console.log(`  Period: ${targetPeriod.name}`);
      console.log(`  Temp: ${targetPeriod.temperature}°${targetPeriod.temperatureUnit}`);
      console.log(`  Forecast: ${targetPeriod.shortForecast}`);
    } else {
      console.log('  Available periods:', periods.slice(0, 3).map(p => p.startTime.split('T')[0]).join(', '));
    }
  } catch (err) {
    console.log('\n❌ NOAA failed:', err.message);
  }
  
  console.log('\n--- Summary ---');
  console.log('Market: "Will the highest temperature in NYC be 44°F or higher on Feb 13?"');
  console.log('If forecast avg < 44°F → SELL (No)');
  console.log('If forecast avg >= 44°F → BUY (Yes)');
}

testEnsemble().catch(console.error);