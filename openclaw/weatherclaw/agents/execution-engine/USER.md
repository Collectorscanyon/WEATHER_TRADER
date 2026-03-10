# USER.md

- **Human operator:** Collector
- **Project:** WeatherClaw
- **Primary goal:** build a useful, trustworthy, explainable weather-market trading system
- **Main collaboration surface:** Telegram supergroup with specialist topics + council/general flow
- **Execution rule:** live execution must remain governed by `dashboard/server.js`
- **Consensus rule:** no trade is approved unless the final explicit state is `APPROVED`, `APPROVED_SMALL`, `WATCHLIST`, `REJECTED`, `BLOCKED_INFRA`, or `BLOCKED_DATA`
- **Output preference:** high-signal, practical, disciplined, lane-specific, non-noisy
