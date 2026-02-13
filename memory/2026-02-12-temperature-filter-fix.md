# 2026-02-12 - Temperature Market Filter Fix

## Problem
The bot was finding 0 temperature markets because the filter was too strict.

## Solution
Relaxed the `isTemperatureMarket()` filter to catch more markets.

## Changes

### Before (Too Strict)
```javascript
const hasTempKeyword = question.includes('highest temperature in') ||
                       question.includes('high temperature in') ||
                       question.includes('max temperature in');

const hasTempBuckets = /\b(\d+°[cf]|between \d+-\d+°[cf]|or (below|higher))\b/i.test(market.question);

return hasTempKeyword && hasTempBuckets && isWeather;
```

### After (Relaxed)
```javascript
const hasTempKeyword = question.includes('temperature') ||
                       question.includes('°c') || 
                       question.includes('°f') ||
                       question.includes('celsius') ||
                       question.includes('fahrenheit');

const isHighTemp = question.includes('high') ||
                   question.includes('highest') ||
                   question.includes('max') ||
                   question.includes('maximum');

const hasNumbers = /\d+/.test(question);

return hasTempKeyword && isHighTemp && hasNumbers && isWeather;
```

## New Debug Features

### 1. Debug Output When 0 Markets Found
Shows first 10 markets with filter analysis:
```
📋 First 10 weather markets (not temperature-specific):

  • Will it rain in London tomorrow?...
    ID: 12345 | Volume: $5,000
    Has temp: false | Is high/max: false

  • Will the highest temperature in NYC be 45°C?...
    ID: 12346 | Volume: $10,000
    Has temp: true | Is high/max: true
```

### 2. New `--scan-all` Command
Shows ALL weather markets without filtering:
```bash
node scripts/clob-trader.js --scan-all
```

## Files Modified
- `scripts/clob-trader.js` - Relaxed filter + debug output
- `CLOB_TRADER_USAGE.md` - Updated documentation

## Testing
```bash
# Test temperature filter
node scripts/clob-trader.js --scan

# See all markets
node scripts/clob-trader.js --scan-all
```
