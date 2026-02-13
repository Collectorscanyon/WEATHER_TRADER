# 2026-02-12 - Dynamic Tag Lookup Implementation

## Summary
Implemented dynamic tag ID lookup via Gamma API /tags endpoint with fallback to hardcoded values.

## Problem
- Hardcoded tag_id=84 wasn't returning weather markets
- tag_id=103037 was returning all Climate & Science (volcanos, earthquakes)
- Subcategory filtering was too strict

## Solution
1. **Dynamic tag lookup** - Fetch tag IDs from /tags endpoint
2. **Fallback values** - Use hardcoded 84/103037 if fetch fails
3. **Tag caching** - Cache in state/tag_cache.json to avoid repeated API calls
4. **Relaxed filtering** - Don't rely solely on subcategory
5. **Dual tag strategy** - Try 'weather' first, fallback to 'climate-science'

## New Functions

### getTagId(slug)
Dynamically fetches tag ID from Gamma API:
```javascript
// Check cache first
if (tagCache[slug]) return tagCache[slug];

// Fetch from /tags endpoint
const response = await axios.get(`${GAMMA_API_BASE}/tags`);
const tag = tags.find(t => t.slug?.toLowerCase() === slug.toLowerCase());

// Cache and return
if (tag) {
  tagCache[slug] = tag.id;
  saveTagCache();
  return tag.id;
}

// Fallback to hardcoded
return slug === 'weather' ? 84 : 103037;
```

### loadTagCache() / saveTagCache()
Caches tag IDs in state/tag_cache.json to avoid repeated API calls.

## Updated fetchWeatherMarkets()

```javascript
// Get tag IDs dynamically
const weatherTagId = await getTagId('weather');
const climateTagId = await getTagId('climate-science');

// Try Weather tag first
let markets = [];
if (weatherTagId) {
  params.tag_id = weatherTagId;
  const response = await axios.get(...);
  markets = response.data;
}

// Fallback to Climate & Science
if (markets.length === 0 && climateTagId) {
  params.tag_id = climateTagId;
  const response = await axios.get(...);
  markets = response.data;
}
```

## Relaxed Weather Filter

```javascript
const weatherMarkets = markets.filter(m => {
  const subcategory = (m.subcategory || '').toLowerCase();
  const hasWeatherTag = m.tags?.some(t => 
    t.slug?.toLowerCase().includes('weather')
  );
  const questionLower = (m.question || '').toLowerCase();
  const hasWeatherKeywords = 
    questionLower.includes('weather') ||
    questionLower.includes('precipitation') ||
    questionLower.includes('rain') ||
    questionLower.includes('snow') ||
    questionLower.includes('temperature') ||
    questionLower.includes('°c') ||
    questionLower.includes('°f');
  
  return subcategory.includes('weather') || 
         hasWeatherTag || 
         hasWeatherKeywords;
});
```

## Files Modified
- `scripts/clob-trader.js` - Dynamic tag lookup and relaxed filtering
- `.gitignore` - Added state/tag_cache.json

## New State File
- `state/tag_cache.json` - Cached tag IDs

## Testing Commands
```bash
# Test dynamic tag lookup
node scripts/clob-trader.js --scan

# See all markets with subcategory breakdown
node scripts/clob-trader.js --scan-all

# Check cache file
cat state/tag_cache.json
```

## Expected Behavior
1. First run: Fetches tag IDs from API, caches them
2. Subsequent runs: Uses cached tag IDs
3. If API fails: Uses hardcoded fallback values
4. Better weather market detection via relaxed filtering