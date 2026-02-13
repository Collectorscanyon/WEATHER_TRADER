# MEMORY.md - Weather Trading Lessons

## Overview

This file tracks patterns, lessons, and insights from weather trading.

## Market Patterns

*(Add observations as they occur)*

## Successful Strategies

*(Document what works)*

## Failed Approaches

*(Document what doesn't work)*

## API Notes

- wttr.in can be slow during peak hours; have fallback to Open-Meteo
- Polymarket weather markets often spike in volume 24-48h before event
- Bankr execution: verify balance before submitting
- **2026-02-12**: VPN + CLOB API working - direct order placement reactivated (see memory/2026-02-12.md)

## Risk Events

*(Log any stop-losses or near-misses)*

## Active Opportunities

### 2026-02-11 - Seattle Precipitation
- **Edge:** +38% on 3-4 inch bucket
- **Market:** Underpricing 3-4" range at 22% when forecast shows ~60%
- **Status:** EXECUTED - 150.15 shares @ $40
- **Source:** memory/2026-02-11.md

### 2026-02-11 - NYC Precipitation
- **Edge:** +58.5% on <2 inch bucket
- **Market:** Underpricing <2" range at 36.5% when forecast shows ~95%
- **Status:** EXECUTED - 103.33 shares @ $40
- **Source:** memory/2026-02-11.md

### 2026-02-11 - Grok Daily Temperature Strategy
- **Status:** INFRASTRUCTURE READY - awaiting markets
- **Edge Threshold:** 15% (vs 20% monthly)
- **Position Size:** 2-5 USD per trade
- **Cities:** 14 airports (NYC, Seattle, Dallas, Miami, Chicago, Atlanta, London, Seoul, Toronto, Buenos Aires, Ankara, Wellington, Auckland)
- **Scan Frequency:** Every 6 hours
- **Files:** memory/2026-02-11-precise-implementation.md

### 2026-02-12 - CLOB API Reactivation
- **Status:** ✅ ACTIVE - VPN working, CLOB API accessible
- **Execution Provider:** CLOB (reverted from Bankr)
- **Markets Found:** 31 temperature markets across 3,000 active markets
- **Focus Dates:** Feb 13-14, 2026
- **Test Result:** All systems operational, ready for live trading
- **Source:** memory/2026-02-12.md

## Last Updated

Created: 2026-02-10
Updated: 2026-02-12
