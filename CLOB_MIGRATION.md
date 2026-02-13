# CLOB Migration Guide - WeatherClaw

## Overview
Migrating from Bankr to Polymarket's CLOB (Central Limit Order Book) enables:
- **Limit orders** (GTC, GTD, FOK, IOC)
- **Resting orders** for dip-buying
- **Real-time WebSocket** order book updates
- **Lower latency** and fewer missed fills
- **Proper order management** (cancel, status, modify)

## Prerequisites

### 1. Get CLOB API Credentials
1. Go to https://polymarket.com/settings/api-keys
2. Generate new API key
3. Note: **API Key**, **Secret**, and **Passphrase**
4. Fund your wallet with USDC on Polygon

### 2. Configure Wallet
- Export private key from MetaMask (or other wallet)
- Ensure wallet has USDC on Polygon
- Recommended: Use a dedicated trading wallet

## Migration Steps

### Step 1: Update .env

Add CLOB credentials to `.env`:
```bash
# CLOB Configuration (NEW)
CLOB_API_KEY=your_api_key_here
CLOB_API_SECRET=your_secret_here
CLOB_API_PASSPHRASE=your_passphrase_here
CLOB_API_URL=https://clob.polymarket.com
CLOB_WS_URL=wss://ws-subscriptions-clob.polymarket.com/ws

# Wallet Configuration (REQUIRED for CLOB)
# Export from MetaMask: Account Details → Export Private Key
POLYMARKET_PRIVATE_KEY=your_polygon_private_key_here
POLYMARKET_FUNDER_ADDRESS=your_funder_address_from_settings
POLYMARKET_SIGNATURE_TYPE=0  # 0 = EOA, 1 = proxy, 2 = Gnosis Safe

RPC_URL=https://polygon-rpc.com
CHAIN_ID=137

# Set execution provider
EXECUTION_PROVIDER=clob
```

Remove or comment out Bankr:
```bash
# Legacy Bankr (comment out)
# BANKRBOT_API_KEY=...
```

### Step 2: Secure .env
```bash
chmod 600 .env
```

### Step 3: Test Connection
```bash
# Get order book
cd /home/perry/clawd/WEATHER_TRADER
node scripts/clob-client.js orderbook <token_id>

# List open orders
node scripts/clob-client.js open-orders
```

### Step 4: Test Trade (Dry Run)
```bash
# Simulate a trade
node scripts/clob-executor.js --file test-trade.json --dry-run
```

### Step 5: Execute Live Trade
```bash
# Execute with real money
node scripts/clob-executor.js --file trade-decisions.json --live
```

## New Capabilities

### 1. Limit Orders (GTC)
Place orders that rest on the book:
```javascript
const { placeLimitOrder, OrderType } = require('./scripts/clob-client');

await placeLimitOrder(
  tokenId,      // Token ID from market
  'BUY',        // Side: BUY or SELL
  45,           // Price in cents (45 = 45%)
  100,          // Size (shares)
  OrderType.GTC // Good-Til-Cancelled
);
```

### 2. Dip-Buying Strategy
Place resting orders below current price:
```bash
node scripts/clob-executor.js --dip-buy --file opportunities.json --live
```

This places GTC limit orders at 15% below current price.

### 3. WebSocket Real-Time Updates
```javascript
const { subscribeToOrderBook } = require('./scripts/clob-client');

const subscription = await subscribeToOrderBook(tokenIds, (update) => {
  console.log('Price update:', update.bestBid, update.bestAsk);
});
```

### 4. Order Management
```bash
# Cancel specific order
node scripts/clob-client.js cancel <orderId>

# Cancel all orders (emergency)
node scripts/clob-executor.js --cancel-all

# List open orders
node scripts/clob-client.js open-orders
```

## Architecture Changes

### Before (Bankr)
```
Edge Detection → Bankr API → Market Order → Wait for Fill
     ↑                ↓
   Polling      No resting orders
```

### After (CLOB)
```
Edge Detection → CLOB API → Limit Order (GTC) → Rests on book
     ↑                ↓                              ↓
   WebSocket      Modify/Cancel               Fill when price hits
```

## File Changes

| Old | New | Purpose |
|-----|-----|---------|
| `trade-executor.sh` | `clob-executor.js` | Main executor with limit orders |
| `clob-websocket.js` | `clob-client.js` | Full CLOB client (REST + WS) |
| Bankr API | `@polymarket/clob-client` | Official SDK |

## Risk Management

CLOB executor respects your existing limits:
- `$10 max per trade`
- `$60 max exposure`
- `3 max positions`
- `20% min edge`

Plus new protections:
- Order size validation before submission
- Exposure tracking in `state/clob-positions.json`
- Automatic order cancellation on stop-loss

## Testing

### Dry Run Mode
All commands support `--dry-run` (default) vs `--live`:
```bash
# Test without real money
node scripts/clob-executor.js --file trades.json --dry-run

# Execute with real money
node scripts/clob-executor.js --file trades.json --live
```

### Emergency Stop
```bash
# Cancel all orders immediately
node scripts/clob-executor.js --cancel-all
```

## Monitoring

### Logs
- `logs/clob-client.log` - API interactions
- `logs/clob-executor.log` - Trade execution
- `logs/security-*.log` - Security events

### State
- `state/clob-positions.json` - Open positions/orders
- `state/rate-limits.json` - Telegram rate limits

## Troubleshooting

### "CLOB API credentials not configured"
- Check `.env` has CLOB_API_KEY, CLOB_API_SECRET, CLOB_API_PASSPHRASE
- Ensure `.env` is loaded (run from project root)

### "WALLET_PRIVATE_KEY not set"
- Required for trading (signing transactions)
- Not needed for read-only operations (order book, open orders)

### Orders not filling
- Limit orders only fill when price is hit
- Check order book: `node scripts/clob-client.js orderbook <tokenId>`
- Consider GTD (Good-Til-Date) with shorter expiry

### WebSocket disconnects
- Normal behavior - reconnects automatically
- Use REST API as fallback for critical operations

## Rollback Plan

If issues arise:
1. Set `EXECUTION_PROVIDER=bankr` in `.env`
2. Restart service: `sudo systemctl restart weatherclaw`

## Next Steps

1. ✅ Install dependencies: `npm install @polymarket/clob-client ethers`
2. ✅ Get CLOB API credentials from Polymarket
3. ✅ Update `.env` with credentials
4. ✅ Test with dry-run
5. ✅ Execute first live trade (small size)
6. ✅ Monitor fills and adjust prices

## Support

- CLOB Docs: https://docs.polymarket.com/
- API Reference: https://clob.polymarket.com/docs/
- Check `logs/clob-client.log` for detailed errors