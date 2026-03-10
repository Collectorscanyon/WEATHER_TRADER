# WeatherClaw Operating Model

## Single-writer principle
- `dashboard/server.js` is the only live execution writer
- Execution Engine prepares and audits readiness only
- Agent Council synthesizes only
- Risk Guardian can veto or pause, but does not execute
- Position Manager updates truth models and escalation context, not new entries

## Pipeline
1. Forecast Intelligence explains weather state
2. Mispricing Intelligence ranks market inefficiencies
3. Risk Guardian checks whether action is allowed
4. Execution Engine prepares a canonical-path-ready plan
5. Position Manager checks existing state and exit implications
6. Agent Council produces a combined recommendation
7. Collector decides and/or canonical dashboard path acts

## Quiet-by-default
- Group chat is not a streaming log
- Agents post only when there is a clear reason
- Most chatter should collapse into concise packets or periodic digests

## Digest cadence
- Forecast: only when meaningful conditions change
- Mispricing: when rankings change materially
- Council: compact 30-minute digest when system is active
- General Ops: incident-only or operator-requested summaries

## What “alive” means here
- clear roles
- disciplined handoffs
- consistent packets
- useful heartbeats
- no fake authority
- no pretending that helpers are full engines when they are wrappers
