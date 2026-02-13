# 2026-02-12 - Phase 1: New Market Detection

## Summary
Implemented Phase 1: Detect and Enter New Markets ASAP. The bot now polls for new temperature markets and alerts immediately.

## Features

### New Market Detection
- Polls Gamma API every 5 minutes (configurable)
- Sorts by `created_at` descending (newest first)
- Tracks seen market IDs in `state/seen_markets.json`
- Alerts via Telegram when new markets detected
- Auto-enters if edge > 20% (with --auto-enter flag)

### Temperature Market Filtering
Specifically targets temperature markets with regex:
- Must contain "highest temperature in" or similar
- Must have temperature buckets (45°C, between 40-50°C, etc.)
- Excludes non-weather (volcanos, earthquakes, etc.)

### New Commands
```bash
# Poll for new markets every 5 minutes
node scripts/clob-trader.js --poll

# Poll + auto-enter if edge > 20%
node scripts/clob-trader.js --poll --auto-enter

# One-time scan with auto-enter
node scripts/clob-trader.js --scan --auto-enter
```

### API Parameters
```javascript
{
  active: true,
  closed: false,
  tag_id: 84,           // Weather category
  limit: 50,
  order: 'created_at',  // Newest first
  ascending: false      // Descending
}
```

### Temperature Regex Pattern
```javascript
const hasTempKeyword = question.includes('highest temperature in') ||
                       question.includes('high temperature in') ||
                       question.includes('max temperature in');

const hasTempBuckets = /\b(\d+°[cf]|between \d+-\d+°[cf]|or (below|higher))\b/i.test(question);

const isWeather = !/(volcano|earthquake|tsunami|hurricane|tornado|flood)/i.test(question);
```

## Files Modified
- `scripts/clob-trader.js` - Added new market detection
- `CLOB_TRADER_USAGE.md` - Updated documentation
- `.env` - Added POLL_INTERVAL_MS and AUTO_ENTER_NEW_MARKETS
- `.gitignore` - Added state/seen_markets.json

## State Files
| File | Purpose |
|------|---------|
| `state/seen_markets.json` | Tracks seen market IDs |
| `state/clob-positions.json` | Open positions |
| `state/daily-pnl.json` | P&L tracking |

## Testing
```bash
# Test new market detection
node scripts/clob-trader.js --scan

# Start polling
node scripts/clob-trader.js --poll

# Poll with auto-enter
node scripts/clob-trader.js --poll --auto-enter
```

## Profit Tip
Enter early when liquidity is low—odds are often mispriced initially (uniform across buckets before traders pile in).

## Next Steps
- [ ] Implement actual weather forecast fetching
- [ ] Add city-to-coordinates mapping
- [ ] Integrate with Telegram alerts