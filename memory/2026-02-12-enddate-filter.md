# 2026-02-12 - Enhanced Filtering and Debug Commands

## Summary
Added endDate filtering and --debug-tags command for better market discovery.

## New Features

### 1. End Date Filtering
Filters out markets ending within 24 hours to avoid near-resolution volatility:
```javascript
const minEndDate = new Date(now.getTime() + 24 * 60 * 60 * 1000);
tempMarkets = tempMarkets.filter(m => {
  if (!m.endDate) return true;
  const endDate = new Date(m.endDate);
  return endDate > minEndDate;
});
```

### 2. --debug-tags Command
Shows all available tags from Gamma API:
```bash
node scripts/clob-trader.js --debug-tags
```

Output:
```
📋 All Available Tags:

  ID: 84 | Slug: weather | Name: Weather
  ID: 103037 | Slug: climate-science | Name: Climate & Science
  ...

🌤️ Weather/Climate Related Tags:
  ID: 84 | Slug: weather
  ID: 103037 | Slug: climate-science
```

### 3. Enhanced Logging
- Shows hours remaining for filtered markets
- Logs why markets were excluded (ends within 24h)
- Better debug output for temperature filter

## Files Modified
- `scripts/clob-trader.js` - Added endDate filter and --debug-tags command

## New Commands

| Command | Purpose |
|---------|---------|
| `--debug-tags` | Show all available tags from Gamma API |

## Usage Examples

```bash
# Check available tags
node scripts/clob-trader.js --debug-tags

# Scan with 24h endDate filter
node scripts/clob-trader.js --scan

# Scan all markets (no endDate filter)
node scripts/clob-trader.js --scan-all
```

## Testing
```bash
# Test debug tags
node scripts/clob-trader.js --debug-tags

# Test scan with endDate filter
node scripts/clob-trader.js --scan
```