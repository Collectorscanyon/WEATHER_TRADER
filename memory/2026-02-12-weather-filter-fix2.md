# 2026-02-12 - Fixed Weather Market Filtering

## Problem
The bot was fetching Climate & Science markets (volcanos, earthquakes) instead of Weather markets because tag_id=84 wasn't working correctly.

## Solution
Switched to tag_id=103037 (Climate & Science) and filter for Weather subcategory.

## Changes

### Before
```javascript
// Used tag_id=84 directly
tag_id: WEATHER_TAG_ID  // 84

// Filtered all markets for temperature
const tempMarkets = markets.filter(isTemperatureMarket);
```

### After
```javascript
// Use Climate & Science tag
tag_id: CLIMATE_SCIENCE_TAG_ID  // 103037

// First filter for Weather subcategory
const weatherMarkets = markets.filter(m => {
  const subcategory = (m.subcategory || '').toLowerCase();
  const hasWeatherTag = m.tags?.some(t => 
    t.slug?.toLowerCase().includes('weather') || 
    t.name?.toLowerCase().includes('weather')
  );
  return subcategory === 'weather' || hasWeatherTag;
});

// Then filter for temperature
const tempMarkets = weatherMarkets.filter(isTemperatureMarket);
```

## New Features

### Subcategory Breakdown
```bash
node scripts/clob-trader.js --scan-all
```

Shows breakdown by subcategory:
```
📊 Climate & Science Markets by Subcategory:

  Weather: 15 markets
  Natural Disasters: 25 markets
  Climate: 10 markets
```

### Better Debugging
Shows subcategory and tags for each market:
```
  • Will the highest temperature in NYC be 45°C?...
    ID: 12345 | Volume: $10,000
    Subcategory: Weather | Tags: weather, temperature
    Has temp: true | Is high/max: true
```

## Files Modified
- `scripts/clob-trader.js` - Fixed filtering logic

## Testing
```bash
# See all Climate & Science markets by subcategory
node scripts/clob-trader.js --scan-all

# Test temperature filter
node scripts/clob-trader.js --scan
```

## Expected Behavior
Should now find temperature markets like:
- "Will the highest temperature in NYC be 45°C?"
- "Will the high temperature in Seattle be between 40-50°F?"

Instead of:
- ❌ "Will volcano X erupt?"
- ❌ "Will earthquake hit Japan?"