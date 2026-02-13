# Hybrid Trading Setup - CLOB + Bankr

## Overview

**Hybrid Mode** gives you the best of both worlds:
- **CLOB** for market data (order books, prices) - READ operations work fine
- **Bankr** for trade execution - bypasses geo-restrictions

This is the optimal setup for WeatherClaw!

## Prerequisites

You need:
1. ✅ CLOB credentials (already configured)
2. ✅ Wallet with MATIC (already funded: 16.42)
3. 🔑 **Bankr API key** (need to add)

## Step 1: Add Your Bankr API Key

You mentioned you have existing Bankr API keys. Add them to `.env`:

```bash
nano /home/perry/clawd/WEATHER_TRADER/.env
```

Replace:
```env
BANKR_API_KEY=your_bankr_api_key_here
```

With your actual key:
```env
BANKR_API_KEY=bankr_your_actual_key_from_bankr_bot
```

## Step 2: Test Hybrid Mode

```bash
# Dry run (simulated)
DRY_RUN=true node test-hybrid.js

# Live trade (real $5)
node test-hybrid.js
```

## Step 3: Start Auto-Trading

```bash
# Hybrid mode auto-trading
EXECUTION_PROVIDER=hybrid node scripts/clob-trader.js --scan --auto-enter
```

Or update `.env` permanently:
```env
EXECUTION_PROVIDER=hybrid
```

Then run:
```bash
node scripts/clob-trader.js --poll --auto-enter
```

## How It Works

```
┌─────────────────┐     ┌─────────────────┐     ┌─────────────────┐
│  WeatherClaw    │────▶│  CLOB API       │────▶│  Market Data    │
│  Bot            │     │  (Read-only)    │     │  (Prices/Books) │
│                 │     │                 │     │                 │
│  • Discovery    │     │  ✅ Works!      │     │  • Order books  │
│  • Forecasts    │     │  ✅ No geo-block│     │  • Mid prices   │
│  • Edge calc    │     │                 │     │  • Liquidity    │
└─────────────────┘     └─────────────────┘     └─────────────────┘
         │
         │ Calculate edge
         │
         ▼
┌─────────────────┐     ┌─────────────────┐     ┌─────────────────┐
│  Trade Decision │────▶│  Bankr API      │────▶│  Trade Executed │
│  (Edge >20%)    │     │  (Execution)    │     │  ✅ On-chain    │
│                 │     │                 │     │                 │
│  • Market ID    │     │  ✅ No geo-block│     │  • Confirmed    │
│  • Outcome      │     │  ✅ Reliable    │     │  • TX hash      │
│  • Size         │     │                 │     │                 │
└─────────────────┘     └─────────────────┘     └─────────────────┘
```

## Benefits

| Feature | CLOB Only | Bankr Only | Hybrid |
|---------|-----------|------------|--------|
| Accurate prices | ✅ | ⚠️ | ✅ (CLOB) |
| Real-time books | ✅ | ❌ | ✅ (CLOB) |
| No geo-blocks | ❌ | ✅ | ✅ (Bankr) |
| Reliable execution | ⚠️ | ✅ | ✅ (Bankr) |
| Works today | ❌ | ✅ | ✅ |

## Troubleshooting

### "BANKR_API_KEY not set"
- Add your actual key to `.env`
- Make sure it's not the placeholder

### CLOB data fails
- Check CLOB credentials are valid
- Order book reading should work fine

### Bankr execution fails
- Verify Bankr wallet has USDC
- Check API key is active
- Ensure wallet is connected to Bankr

## Files

- `src/hybrid-executor.js` - Hybrid trading module
- `test-hybrid.js` - Test script
- `scripts/clob-trader.js` - Main bot (add hybrid support)

## Next Steps

1. Add your Bankr API key to `.env`
2. Run `DRY_RUN=true node test-hybrid.js`
3. If successful, run live: `node test-hybrid.js`
4. Start auto-trading: `node scripts/clob-trader.js --poll --auto-enter`
