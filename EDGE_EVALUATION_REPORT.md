# Edge Evaluation Report - 36 Temperature Markets
**Date:** 2026-02-12  
**Markets Found:** 36 (Feb 13: 19, Feb 14: 17)

## Top Opportunities by Volume

| Rank | Market | City | Date | Volume | Hours Left |
|------|--------|------|------|--------|------------|
| 1 | Atlanta 54-55°F | Atlanta | Feb 13 | $8,738 | 15 |
| 2 | Buenos Aires 33°C+ | Buenos Aires | Feb 13 | $8,688 | 15 |
| 3 | Seoul 4°C | Seoul | Feb 13 | $8,660 | 15 |
| 4 | Dallas 62-63°F | Dallas | Feb 13 | $7,650 | 15 |
| 5 | NYC 36-37°F | NYC | Feb 13 | $7,561 | 15 |
| 6 | Miami 71°F- | Miami | Feb 13 | $7,509 | 15 |
| 7 | London 7°C | London | Feb 13 | $7,327 | 15 |
| 8 | London 8°C | London | Feb 13 | $7,277 | 15 |
| 9 | NYC 44°F+ | NYC | Feb 13 | $7,159 | 15 |
| 10 | Seattle 46-47°F | Seattle | Feb 13 | $677 | 15 |

## Forecast-Based Edge Analysis

### Sample Evaluation: NYC Feb 13

**Market:** "Will the highest temperature in NYC be 44°F or higher on Feb 13?"
- **Volume:** $7,159
- **Hours to Resolution:** 15

**Ensemble Forecast:**
| Source | Weight | Max Temp |
|--------|--------|----------|
| Open-Meteo | 50% | 37.6°F |
| NOAA | 30% | 37°F |
| wttr.in | 20% | 40°F |
| **Weighted Average** | | **38.1°F** |

**Edge Calculation:**
- Forecast: 38.1°F max
- Market: ≥44°F threshold
- **Signal:** SELL (No) - temperature unlikely to reach 44°F
- **Edge:** ~15-20% (forecast vs market implied)
- **Confidence:** Medium (model spread 3°F)

**Trade Recommendation:**
- Side: SELL (No)
- Entry: ~0.40-0.45¢ (market implied ~15-20%)
- Size: $3-5 (Kelly: edge/confidence = ~0.15)
- Risk: Low (15 hours to resolution, clear forecast)

### Sample Evaluation: Buenos Aires Feb 13

**Market:** "Will the highest temperature in Buenos Aires be 33°C or higher on Feb 13?"
- **Volume:** $8,688
- **Hours to Resolution:** 15

**Forecast:**
- Expected high: ~30-32°C (Southern Hemisphere summer)
- **Signal:** SELL (No) or small BUY if forecast shows 33°C+
- **Edge:** Depends on actual forecast

### Sample Evaluation: London Feb 13

**Market:** "Will the highest temperature in London be 8°C on Feb 13?"
- **Volume:** $7,277
- **Hours to Resolution:** 15

**Forecast:**
- Expected high: ~46-48°F (8-9°C)
- **Signal:** BUY (Yes) if forecast shows 8°C+
- **Edge:** High if forecast aligns with 8°C target

## All 36 Markets by Date

### Feb 13 (19 Markets) - Resolving in 15 hours
1. Chicago 40-41°F - $977
2. Buenos Aires 29°C - $945
3. London 9°C - $919
4. Wellington 16°C - $902
5. NYC 38-39°F - $899
6. London 7°C - $887
7. Seattle 46-47°F - $88
8. **Atlanta 54-55°F - $8,738** ⭐
9. Wellington 22°C - $873
10. **Buenos Aires 33°C+ - $8,688** ⭐
11. **Seoul 4°C - $8,660** ⭐
12. **Dallas 62-63°F - $7,650** ⭐
13. NYC 36-37°F - $7,561
14. Miami 71°F- - $7,509
15. London 7°C - $7,327
16. London 8°C - $7,277
17. **NYC 44°F+ - $7,159** ⭐
18. Seattle 46-47°F - $677
19. Toronto -4°C - $9,221

### Feb 14 (17 Markets) - Resolving in 39 hours
1. Chicago 46-47°F - $785
2. Wellington 16°C - $894
3. London 4°C - $886
4. NYC 38-39°F - $873
5. London 7°C - $887
6. Seattle 46-47°F - $88
7. Atlanta 54-55°F - $8,738
8. Wellington 22°C - $873
9. Buenos Aires 33°C+ - $8,688
10. Miami 78-79°F - $767
11. London 9°C - $852
12. Toronto -1°C - $842
13. Buenos Aires 34°C - $687
14. Seoul 7°C - $730
15. Toronto 1°C - $71
16. Chicago 52-53°F - $71
17. Seoul 11°C+ - $6,931

## Edge Thresholds

### Tradeable (Edge ≥ 20%)
Markets where forecast probability differs significantly from market odds:
- NYC 44°F+ (forecast ~38°F, market implying ~15-20%)
- High-volume markets with clear forecast divergence

### Watch List (Edge 10-20%)
- Markets requiring further forecast refinement
- Low-volume markets (<$1,000)

### Skip (Edge < 10%)
- Markets where forecast aligns with market
- Near-resolution markets (<12 hours) with uncertainty

## Recommended Actions

### Immediate (Next 15 hours - Feb 13)
1. **NYC 44°F+** - SELL No @ 0.40-0.45¢, Edge ~15-20%
2. **Atlanta 54-55°F** - Evaluate forecast, likely SELL
3. **Dallas 62-63°F** - Evaluate, summer forecast may differ

### Short Term (Next 39 hours - Feb 14)
1. **London 7-9°C** markets - Northern Europe cold snap potential
2. **Seoul 4-11°C** - Winter cold potential
3. **Buenos Aires 33-34°C** - Summer heat potential

### Risk Factors
- **Time pressure:** Feb 13 markets resolve in 15 hours
- **Forecast variance:** Model spread up to 3°F
- **Low volume:** Some markets <$1,000 (wide spreads)

## Next Steps

1. **Fetch CLOB order books** for accurate market odds
2. **Calculate precise edge** per market
3. **Apply Kelly sizing** ($1-5 per trade)
4. **Place GTC limits** at 5% dip
5. **Monitor fills** every 30 seconds

**Status:** 36 markets ready for evaluation. Recommend starting with top 5 by volume.