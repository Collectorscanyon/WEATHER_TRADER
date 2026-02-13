# 2026-02-12 - Phase 3: WebSocket Real-Time Monitoring

## Summary
Added WebSocket real-time order book monitoring to clob-trader.js for instant dip detection and trade execution.

## New Features

### WebSocket Subscription
- Subscribes to CLOB WebSocket for live order book updates
- Automatic reconnection on disconnect (5s delay)
- Handles multiple token subscriptions simultaneously
- Logs order book updates and trades

### Dip Detection
- Real-time edge calculation on every order book update
- Detects when market odds drop below forecast (creating edge)
- Places limit orders instantly when dips are detected
- Checks risk limits before executing

### Market Cache
- Caches market data in state/clob-positions.json
- Stores tokenId → market mapping for WebSocket lookups
- Updated on every scan
- Used by WebSocket watcher to map token IDs to markets

## New Commands

```bash
# Start WebSocket watcher for real-time monitoring
node scripts/clob-trader.js --ws-watch
```

## WebSocket Functions

### subscribeToOrderBook(client, tokenIDs)
Subscribes to live order book updates for given tokens.
- Handles connection open/close/error
- Parses order book updates
- Calls checkForDipAndTrade on each update
- Auto-reconnects on disconnect

### checkForDipAndTrade(client, tokenId, orderBookData)
Called on every order book update.
- Checks if we already have a position
- Calculates edge in real-time
- Places limit order if edge > threshold
- Sends Telegram alerts

### startWebSocketWatcher(client)
Starts the WebSocket watcher.
- Loads active tokens from state
- Subscribes to all token order books
- Returns WebSocket connection

## Usage Flow

1. **Scan markets** to populate cache:
   ```bash
   node scripts/clob-trader.js --scan
   ```

2. **Start WebSocket watcher**:
   ```bash
   node scripts/clob-trader.js --ws-watch
   ```

3. Watcher monitors in real-time:
   - Receives order book updates every second
   - Detects dips instantly
   - Places orders when edge > 20%
   - Auto-reconnects if disconnected

## State File Structure

```json
{
  "positions": [...],
  "marketCache": {
    "token_id_123": {
      "marketId": "...",
      "marketTitle": "...",
      "tokenId": "...",
      "city": "Seattle",
      "volume": 10000
    }
  }
}
```

## Integration

Can be integrated into systemd service for 24/7 monitoring:
```bash
ExecStart=/usr/bin/node /home/perry/clawd/WEATHER_TRADER/scripts/clob-trader.js --ws-watch
```

## Files Modified
- `scripts/clob-trader.js` - Added WebSocket support

## Dependencies
- `ws` - WebSocket client (already installed)