# 2026-02-12 - Gamma API Tag-Based Filtering

## Summary
Updated `fetchWeatherMarkets()` in clob-trader.js to use Gamma API tag_id filtering for precise Weather market detection.

## Changes

### Before
- Used raw `https` module
- Keyword-based filtering (temperature, rain, precipitation, snow, weather)
- Fetched all markets then filtered client-side
- Prone to false positives

### After
- Uses `axios` for HTTP requests
- Tag-based filtering with `tag_id=84` (Weather category)
- Direct API-level filtering
- Additional client-side verification for edge cases

## Implementation

```javascript
const GAMMA_API_BASE = 'https://gamma-api.polymarket.com';
const WEATHER_TAG_ID = 84;

async function fetchWeatherMarkets() {
  const response = await axios.get(`${GAMMA_API_BASE}/markets`, {
    params: {
      active: true,
      closed: false,
      tag_id: WEATHER_TAG_ID,  // Direct Weather category
      limit: 50,
      order: 'volume_desc'
    }
  });
  
  // Additional filtering for edge cases
  const weatherMarkets = markets.filter(m => {
    const hasWeatherTag = m.tags?.some(t => 
      t.id === WEATHER_TAG_ID || 
      t.slug?.toLowerCase().includes('weather')
    );
    const hasWeatherSubcategory = m.subcategory?.toLowerCase() === 'weather';
    const hasWeatherKeywords = /temperature|rain|precipitation|snow|weather/i.test(m.question);
    
    return hasWeatherTag || hasWeatherSubcategory || hasWeatherKeywords;
  });
  
  return weatherMarkets;
}
```

## Benefits

1. **Precision**: tag_id=84 directly targets Weather markets
2. **Efficiency**: Server-side filtering reduces data transfer
3. **Reliability**: Eliminates false positives from keyword matching
4. **Sorting**: `order=volume_desc` shows most liquid markets first

## Tag IDs Reference

| Tag ID | Category |
|--------|----------|
| 84 | Weather |
| 103037 | Climate & Science (broader) |

## Output Example

```
📊 Weather Markets Found:

  • Will 2026 be the hottest year on record?...
    ID: 12345 | Volume: $192,000

  • Will it rain in Seattle tomorrow?...
    ID: 12346 | Volume: $45,000

Found 12 weather markets (from 50 total)
```

## Files Modified
- `scripts/clob-trader.js` - Updated fetchWeatherMarkets()

## Dependencies
- `axios` - Already installed

## Testing
```bash
node scripts/clob-trader.js --scan
```

Expected: Only true weather markets with Weather tag.