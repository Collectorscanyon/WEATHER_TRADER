# 2026-02-12 - Fixed Gamma API Sorting Parameters

## Problem
The Gamma API request was returning "order fields are not valid" error because:
- `order: 'volume_desc'` is not a valid parameter
- The API expects `order` to be a field name (e.g., 'volume')
- Sort direction is controlled by separate `ascending` boolean

## Solution
Updated `fetchWeatherMarkets()` to use correct parameters:

### Before
```javascript
params: {
  order: 'volume_desc', // ❌ Invalid
}
```

### After
```javascript
params: {
  order: 'volume',      // ✓ Valid field
  ascending: false      // ✓ false = descending (highest first)
}
```

## Tag IDs Reference

| Tag ID | Category | Use Case |
|--------|----------|----------|
| 84 | Weather | Direct weather markets (precise) |
| 103037 | Climate & Science | Broader category (needs filtering) |

## Code Update

```javascript
const WEATHER_TAG_ID = 84;
const CLIMATE_SCIENCE_TAG_ID = 103037;

async function fetchWeatherMarkets() {
  const response = await axios.get(`${GAMMA_API_BASE}/markets`, {
    params: {
      active: true,
      closed: false,
      tag_id: WEATHER_TAG_ID, // Use 84 for direct Weather
      limit: 50,
      order: 'volume',        // Valid: 'volume', 'id', 'created_at', 'end_date_iso'
      ascending: false        // false = descending (highest volume first)
    }
  });
  
  // Optional: If using CLIMATE_SCIENCE_TAG_ID (103037), filter for Weather:
  // markets = markets.filter(m => 
  //   m.subcategory === 'Weather' || 
  //   m.tags?.some(t => t.slug === 'weather')
  // );
  
  return markets;
}
```

## Valid Order Fields
- `'volume'` - Sort by trading volume
- `'id'` - Sort by market ID
- `'created_at'` - Sort by creation date
- `'end_date_iso'` - Sort by end date

## Valid Tag IDs
- `84` - Weather (direct, most precise)
- `103037` - Climate & Science (broader, needs filtering)

## Files Modified
- `scripts/clob-trader.js` - Fixed sorting parameters

## Testing
```bash
node scripts/clob-trader.js --scan
```

Expected: Returns weather markets sorted by volume descending, no validation errors.

## Notes
- If 0 markets returned, that's normal during quiet periods
- Weather markets spike near events (storms, temperature records)
- The bot's cron will catch opportunities when they appear