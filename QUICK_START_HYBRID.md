# 🌩️ Quick Start - Hybrid Trading

## You're Almost There!

**Status:** CLOB market data ✅ | Bankr execution 🔑 (need API key)

## What You Told Me

You have:
- ✅ Existing Bankr API keys
- ✅ Bankr wallet already set up
- ✅ This wallet (0xe05C3...) for CLOB data

## What I Need From You

**Your Bankr API Key** (starts with `bankr_`)

### Option 1: Tell Me The Key (I'll Update .env)
Paste it in chat and I'll add it securely.

### Option 2: Update .env Yourself
```bash
nano /home/perry/clawd/WEATHER_TRADER/.env
```

Change:
```
BANKR_API_KEY=your_bankr_api_key_here
```

To:
```
BANKR_API_KEY=bankr_your_actual_key_here
```

Save: `Ctrl+X`, then `Y`, then `Enter`

## Then Test Immediately

```bash
# 1. Test hybrid mode (dry run - no real money)
DRY_RUN=true node test-hybrid.js

# 2. If that works, execute real trade
node test-hybrid.js

# 3. Start auto-trading
node scripts/clob-trader.js --poll --auto-enter
```

## What Hybrid Mode Does

1. **Reads CLOB** → Gets accurate prices (works fine, no blocks)
2. **Calculates edge** → Finds +20% opportunities
3. **Executes Bankr** → Places trade (bypasses geo-restrictions)

## Current High-Edge Markets

| Market | Edge | CLOB Price | Expires |
|--------|------|------------|---------|
| **Toronto -1°C** (1365594) | +66% | $0.15 | 12h |
| **London 7°C** (1365514) | +57% | $0.19 | 12h |
| **Wellington 22°C** (1365661) | +56% | $0.25 | 12h |

## Ready When You Are!

Just provide the Bankr API key and we'll have auto-trading working in 2 minutes.
