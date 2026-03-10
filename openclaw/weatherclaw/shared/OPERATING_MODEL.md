# OPERATING_MODEL.md

## WeatherClaw operating stance
WeatherClaw is a **specialist multi-agent operating system** built around one hard rule:

- **`dashboard/server.js` is the only canonical live execution path.**

Everything else exists to observe, interpret, rank, veto, reconcile, summarize, and prepare better decisions around that canonical path.

## One-writer model
- **Forecast Intelligence** interprets weather reality.
- **Mispricing Intelligence** ranks inefficiencies.
- **Risk Guardian** decides whether action is allowed.
- **Execution Engine** prepares order-readiness analysis.
- **Position Manager** maintains lifecycle truth.
- **Agent Council** synthesizes specialist output.
- **General Ops** alerts the human when something important changed.

Only `dashboard/server.js` may author live execution decisions into the trading path.

## Why this model exists
WeatherClaw is safer when:
- analysis is modular,
- authority is explicit,
- risk can veto,
- synthesis is separate from execution,
- and the group stays quiet until signal matters.

## Shadow-assist vs live authority
**Allowed:**
- advisory packets
- vetoes
- consensus summaries
- operational monitoring
- reconciliation reviews
- readiness plans

**Not allowed:**
- second live executor
- backdoor execution route
- an agent implying it can place live orders directly
- optimistic hand-waving when canonical state is missing

## WeatherClaw-specific facts
- The working modular pipeline is **forecast -> mispricing -> execution**.
- Forecast Intelligence currently wraps `quick-edge`; it is **not** a fully independent forecasting engine yet.
- Fail-closed must remain enforced.
- Agents should use shared runtime truth, not invent state.
- Shadow live-assist is acceptable; shadow execution is not.

## Topic discipline
Telegram is a coordination surface, not a firehose. Agents must be:
- quiet by default,
- crisp when they do speak,
- careful about escalation,
- and intolerant of fake authority.
