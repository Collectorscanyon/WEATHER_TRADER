# 2026-02-12 - CLOB Migration from Bankr

## Summary
Migrated WeatherClaw from Bankr API to Polymarket's official CLOB (Central Limit Order Book) API. This enables limit orders, resting orders for dip-buying, and real-time WebSocket order book updates.

## Dependencies Added
- `@polymarket/clob-client` - Official CLOB SDK
- `ethers` - For wallet signing and Polygon interaction

## New Files Created

### Core CLOB Integration
- `scripts/clob-client.js` - Full CLOB client with:
  - Limit order placement (GTC, GTD, FOK, IOC)
  - Order cancellation
  - Open orders management
  - Order book fetching
  - Dip-buy order placement
  - WebSocket subscription for real-time updates

### Trade Execution
- `scripts/clob-executor.js` - New executor replacing trade-executor.sh:
  - Batch execution (top 3 by edge)
  - Risk limit enforcement ($10/trade, $60 exposure, 3 positions)
  - Dip-buy strategy (15% below current price)
  - Emergency cancel-all
  - State tracking in `state/clob-positions.json`

### Documentation
- `CLOB_MIGRATION.md` - Complete migration guide with:
  - API credential setup instructions
  - Wallet configuration
  - Testing procedures
  - Troubleshooting
  - Rollback plan

### Updated Files
- `.env` - Added CLOB configuration:
  - CLOB_API_KEY, CLOB_API_SECRET, CLOB_API_PASSPHRASE
  - WALLET_PRIVATE_KEY, RPC_URL, CHAIN_ID
  - EXECUTION_PROVIDER=clob
  - Trading limits (MAX_EXPOSURE_USD=60, etc.)

- `scripts/trade-executor.sh` - Now routes to CLOB or Bankr based on EXECUTION_PROVIDER

## Key Capabilities

### Limit Orders
- GTC (Good-Til-Cancelled) - rests until filled or cancelled
- GTD (Good-Til-Date) - expires after set time
- FOK (Fill-Or-Kill) - executes immediately or cancels
- IOC (Immediate-Or-Cancel) - fills immediately, cancels remainder

### Dip-Buying Strategy
Places resting limit orders below current market price:
```bash
node scripts/clob-executor.js --dip-buy --file opportunities.json --live
```

### Real-Time Monitoring
WebSocket subscription to order book updates:
```javascript
const subscription = await subscribeToOrderBook(tokenIds, callback);
```

## Risk Management
All existing limits enforced:
- $10 max per trade
- $60 max total exposure
- 3 max concurrent positions
- 20% min edge threshold

## State Management
Open positions tracked in `state/clob-positions.json`:
```json
{
  "positions": [...],
  "orders": [...],
  "totalExposure": 45.50
}
```

## Next Steps
1. Get CLOB API credentials from Polymarket
2. Add wallet private key to .env
3. Test with `node scripts/clob-client.js open-orders`
4. Run dry-run: `node scripts/clob-executor.js --file trades.json`
5. Execute live: `node scripts/clob-executor.js --file trades.json --live`

## Security Notes
- WALLET_PRIVATE_KEY in .env (600 permissions)
- CLOB credentials in .env
- All secrets in .gitignore
- Dedicated trading wallet recommended