#!/usr/bin/env node
/**
 * Test Bankr API Connection
 */

require('dotenv').config();

const BANKR_API_KEY = process.env.BANKR_API_KEY || process.env.BANKRBOT_API_KEY;
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;

console.log('╔════════════════════════════════════════════════════════╗');
console.log('║     🌧️  WEATHERCLAW CONNECTION TEST                    ║');
console.log('╚════════════════════════════════════════════════════════╝\n');

console.log('📋 Configuration:');
console.log(`   Bankr API Key: ${BANKR_API_KEY ? BANKR_API_KEY.substring(0, 15) + '...' : '❌ NOT SET'}`);
console.log(`   Telegram Bot: ${TELEGRAM_BOT_TOKEN ? '✅ Set' : '❌ NOT SET'}`);
console.log(`   Chat ID: ${TELEGRAM_CHAT_ID || '❌ NOT SET'}\n`);

// Test Bankr API
async function testBankr() {
  console.log('🔍 Testing Bankr API...');
  
  if (!BANKR_API_KEY) {
    console.log('   ❌ BANKR_API_KEY not set\n');
    return false;
  }
  
  try {
    const response = await fetch('https://api.bankr.bot/agent/prompt', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${BANKR_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ prompt: 'What is my wallet address?' })
    });
    
    const data = await response.json();
    
    if (data.success || data.jobId) {
      console.log('   ✅ Bankr API connection successful');
      console.log(`   Job ID: ${data.jobId}\n`);
      return true;
    } else {
      console.log('   ⚠️  Bankr API returned:', data);
      return false;
    }
  } catch (err) {
    console.log(`   ❌ Bankr API error: ${err.message}\n`);
    return false;
  }
}

// Test Telegram Bot
async function testTelegram() {
  console.log('📱 Testing Telegram Bot...');
  
  if (!TELEGRAM_BOT_TOKEN) {
    console.log('   ❌ TELEGRAM_BOT_TOKEN not set\n');
    return false;
  }
  
  try {
    const response = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getMe`);
    const data = await response.json();
    
    if (data.ok) {
      console.log('   ✅ Telegram bot connected');
      console.log(`   Bot: @${data.result.username}`);
      console.log(`   Name: ${data.result.first_name}\n`);
      return true;
    } else {
      console.log('   ❌ Telegram error:', data);
      return false;
    }
  } catch (err) {
    console.log(`   ❌ Telegram error: ${err.message}\n`);
    return false;
  }
}

// Send test message
async function sendTestAlert() {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) {
    console.log('⚠️  Cannot send test alert - missing config\n');
    return;
  }
  
  console.log('📤 Sending test alert to Telegram...');
  
  const message = `🌧️ **WeatherClaw Test Alert**

✅ Connection successful!

Ready for 24/7 edge detection.
Dashboard: http://localhost:3000

_Next scan in 30 minutes_`;
  
  try {
    const response = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: TELEGRAM_CHAT_ID,
        text: message,
        parse_mode: 'Markdown'
      })
    });
    
    const data = await response.json();
    
    if (data.ok) {
      console.log('   ✅ Test alert sent successfully!\n');
    } else {
      console.log('   ❌ Failed to send alert:', data);
    }
  } catch (err) {
    console.log(`   ❌ Alert error: ${err.message}\n`);
  }
}

// Run tests
async function main() {
  const bankrOk = await testBankr();
  const telegramOk = await testTelegram();
  
  console.log('═════════════════════════════════════════════════════════');
  console.log('SUMMARY:');
  console.log(`   Bankr API: ${bankrOk ? '✅ Connected' : '❌ Failed'}`);
  console.log(`   Telegram:  ${telegramOk ? '✅ Connected' : '❌ Failed'}`);
  console.log('═════════════════════════════════════════════════════════\n');
  
  if (bankrOk && telegramOk) {
    await sendTestAlert();
    console.log('🚀 WeatherClaw is ready for 24/7 operation!');
    console.log('\nNext steps:');
    console.log('   1. Start dashboard: cd dashboard && npm start');
    console.log('   2. Run first scan: node quick-edge.js');
    console.log('   3. Set up cron job for automation');
  } else {
    console.log('⚠️  Please fix the configuration issues above.');
  }
}

main().catch(console.error);
