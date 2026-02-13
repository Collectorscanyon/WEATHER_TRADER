# WeatherClaw Edge & Confidence Calculation Explained

## Overview

WeatherClaw finds profitable trades by comparing **weather forecast probabilities** against **market odds**. When the forecast says something is more likely than the market thinks, we have an **edge**.

---

## Edge Calculation

### The Formula
```
Edge = |Forecast Probability - Market Probability|
```

### Step-by-Step

1. **Get Weather Forecast**
   - Fetch temperature forecast from Open-Meteo API
   - Example: "Tomorrow's high in Atlanta will be 14.5°C (58°F)"

2. **Calculate Forecast Probability**
   - Compare forecast to market's target temperature
   - Use Gaussian/normal distribution model
   - Formula: `P = exp(-(diff²) / (2 × variance²))`

3. **Get Market Probability**
   - Fetch from Polymarket Gamma API
   - Convert price to probability: `(bestBid + bestAsk) / 2`
   - Example: Market trading at 35¢ = 35% probability

4. **Calculate Edge**
   ```javascript
   forecastProb = 0.65  // 65% chance based on weather
   marketProb = 0.35  // Market thinks 35%
   edge = |0.65 - 0.35| = 0.30 = 30%
   ```

### Example Calculation

**Market**: "Will Atlanta high be 58-59°F?"

**Weather Forecast**: 14.5°C (58°F)

```
Target: 58-59°F = 14.4-15.0°C
Forecast: 14.5°C

Difference: |14.5 - 14.7| = 0.2°C

Using variance = 2.0°C:
forecastProb = exp(-(0.2²) / (2 × 2²)) = exp(-0.04/8) = exp(-0.005) ≈ 0.70 = 70%

Market: YES trading at 35¢
marketProb = 0.35 = 35%

Edge = |70% - 35%| = 35%
```

**Direction**: Since forecast (70%) > market (35%), we **BUY YES**

---

## Confidence Calculation

### What Affects Confidence?

1. **Forecast Proximity** (50% weight)
   - How close is forecast to the target?
   - Closer = Higher confidence

2. **Forecast Model Reliability** (30% weight)
   - Open-Meteo confidence score
   - Time until event (closer = more reliable)

3. **Market Liquidity** (20% weight)
   - Higher volume = more reliable market price
   - Low volume markets can have distorted odds

### Confidence Formula

```javascript
// Base confidence from forecast
baseConfidence = 0.70;  // Open-Meteo provides this

// Adjust for target proximity
targetDiff = Math.abs(forecast - targetCenter);
proximityBonus = targetDiff < 1 ? 0.15 : targetDiff < 2 ? 0.10 : 0.05;

// Adjust for time to event
hoursToEvent = getHoursUntil(eventDate);
timePenalty = hoursToEvent < 12 ? 0.10 : hoursToEvent < 24 ? 0.05 : 0;

// Adjust for market liquidity
volume = marketData.volume;
liquidityBonus = volume > 10000 ? 0.10 : volume > 1000 ? 0.05 : 0;

// Final confidence
confidence = baseConfidence + proximityBonus - timePenalty + liquidityBonus;

// Clamp to 0-1 range
confidence = Math.min(0.95, Math.max(0.50, confidence));
```

### Confidence Levels

| Confidence | Meaning | Trade Action |
|------------|---------|--------------|
| 90%+ | Very High | Aggressive sizing |
| 80-89% | High | Standard sizing |
| 70-79% | Medium | Reduced sizing |
| 60-69% | Low | Minimal/no trade |
| <60% | Very Low | No trade |

---

## Market Types

### Single Temperature
**Example**: "Will London hit exactly 8°C?"
```javascript
// Forecast: 8.2°C
// Target: 8°C
// Diff: 0.2°C

if (diff < 1°C) forecastProb = 0.75;
else if (diff < 2°C) forecastProb = 0.50;
else forecastProb = 0.20;

// Confidence based on diff
confidence = diff < 1 ? 0.90 : diff < 2 ? 0.75 : 0.60;
```

### Temperature Range
**Example**: "Will Atlanta be 58-59°F?"
```javascript
// Range: 58-59°F = 14.4-15.0°C
// Center: 14.7°C
// Forecast: 14.5°C
// Diff: 0.2°C

if (diff < 1°C) {
  forecastProb = 0.70;  // High chance of hitting range
  confidence = 0.85;
} else if (diff < 2°C) {
  forecastProb = 0.50;
  confidence = 0.75;
} else {
  forecastProb = 0.30;
  confidence = 0.65;
}
```

### Above Threshold
**Example**: "Will Seoul be 11°C+?"
```javascript
// Target: 11°C
// Forecast: 12.5°C
// Diff: +1.5°C

if (forecast >= target) {
  forecastProb = 0.75;  // Likely to be above
  confidence = 0.85;
} else {
  forecastProb = 0.25;
  confidence = 0.75;
}
```

---

## Thresholds Explained

### Standard Trading (20% edge / 70% confidence)
- **Edge ≥ 20%**: Forecast differs from market by 20+ percentage points
- **Confidence ≥ 70%**: Reasonable certainty in forecast
- Good for regular trading opportunities

### High-Confidence Trading (60% edge / 90% confidence)
- **Edge ≥ 60%**: Forecast differs from market by 60+ percentage points
- **Confidence ≥ 90%**: Very high certainty in forecast
- Only executes on exceptional opportunities
- Much lower trade frequency, higher expected value

### Why These Thresholds?

**Edge ≥ 20%**:
- Market inefficiency large enough to overcome fees
- Provides cushion for forecast/model errors
- Historical backtesting shows profitable above this level

**Confidence ≥ 70%**:
- Balances opportunity vs risk
- Filters out noisy/uncertain forecasts
- Prevents trading on ambiguous weather patterns

**Edge ≥ 60% + Confidence ≥ 90%**:
- Extreme edge = market is severely mispriced
- High confidence = forecast is very reliable
- These are "slam dunk" opportunities
- Should only execute 1-2 times per week

---

## Example Scenarios

### Scenario A: Good Trade
```
Market: Atlanta 58-59°F
Forecast: 14.5°C (58.1°F)
Market Odds: 35%

Forecast Prob: 70% (very close to range center)
Edge: |70% - 35%| = 35% ✓ (>20%)
Confidence: 85% ✓ (>70%)

Action: BUY YES for $5-10
```

### Scenario B: High-Confidence Trade
```
Market: Seoul 11°C+
Forecast: 13.2°C (55.8°F)
Market Odds: 15%

Forecast Prob: 80% (well above threshold)
Edge: |80% - 15%| = 65% ✓✓ (>60%)
Confidence: 92% ✓✓ (>90%)

Action: BUY YES for $10 (aggressive sizing)
```

### Scenario C: No Trade
```
Market: London 8°C
Forecast: 7.8°C
Market Odds: 48%

Forecast Prob: 52%
Edge: |52% - 48%| = 4% ✗ (<20%)
Confidence: 75%

Action: NO TRADE - Edge too small
```

---

## Risk Management

### Position Sizing Based on Edge
```javascript
if (edge >= 60%) size = $10;      // Max size for exceptional edges
else if (edge >= 40%) size = $7;
else if (edge >= 30%) size = $5;
else if (edge >= 20%) size = $3;   // Min size for threshold trades
else size = $0;                     // No trade
```

### Position Sizing Based on Confidence
```javascript
if (confidence >= 90%) multiplier = 1.5;  // Increase size
else if (confidence >= 80%) multiplier = 1.0;  // Standard
else if (confidence >= 70%) multiplier = 0.75; // Reduce size
else multiplier = 0;  // No trade

finalSize = baseSize * multiplier;
```

---

## Summary

**Edge** = How much the forecast disagrees with the market (higher = better opportunity)

**Confidence** = How reliable the forecast is (higher = more certain)

**Trade when**: Edge ≥ threshold AND Confidence ≥ threshold

**Size based on**: Edge strength × Confidence level

**Auto-trade 60%/90%**: Only the absolute best opportunities with massive edge and high certainty
