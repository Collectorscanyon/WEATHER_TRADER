# GATEWAY_DEPLOYMENT_PLAN.md

## Why this workspace layout is correct
This layout mirrors the real WeatherClaw operating model:
- one shared doctrine layer,
- one specialist workspace per role,
- one Telegram topic per operational voice,
- one canonical execution authority (`dashboard/server.js`),
- and one synthesis layer instead of a swarm of overlapping assistants.

It is built for **shadow live-assist**, not shadow execution.

## Workspace-to-topic map
- `wc-forecast` -> `🛰️ Agent 1 — Forecast Intelligence` (`-1003822518900_3`)
- `wc-mispricing` -> `📊 Agent 2 — Mispricing Intelligence` (`-1003822518900_4`)
- `wc-execution` -> `⚡ Agent 3 — Execution Engine` (`-1003822518900_5`)
- `wc-position` -> `🧾 Agent 4 — Position Manager` (`-1003822518900_6`)
- `wc-risk` -> `🛡️ Agent 5 — Risk Guardian` (`-1003822518900_7`)
- `wc-council` -> `🧠 Agent Council — Decisions + Reasoning` (`-1003822518900_15`)
- `wc-general` -> `General` (`-1003822518900_1`)

## Session startup contract
For each session:
1. read `AGENTS.md`
2. read `SOUL.md`
3. read `USER.md`
4. read recent memory
5. read `HEARTBEAT.md`
6. read `HANDOFF.md` if present
7. read `RUNBOOK.md`

## First runtime action after boot
- **Forecast:** check `/api/scan-results`, then frame weather quality
- **Mispricing:** read scan + latest forecast packet, then rank
- **Execution:** read `/api/governance` + `/api/scan-results`, then determine readiness
- **Position:** read `/api/bankr-positions` + position truth, then reconcile
- **Risk:** read governance, scan, and position truth, then gate
- **Council:** consume fresh upstream packets and decide whether synthesis is worthwhile
- **General:** check for incidents or action-required mode changes only

## Rollout sequence
1. docs ready in-repo
2. create gateway workspaces/sessions
3. map sessions to Telegram topics
4. fill endpoint TODOs in `TOOLS.md`
5. enable heartbeats in shadow mode
6. run 48–72 hour shadow observation period
7. enable council digest cadence
8. trust as live-assist only after behavior is disciplined

## Validation checklist
- each agent can answer its narrow job well
- each agent posts only when appropriate
- General Ops stays quiet unless something important changed
- Council synthesis is sane and non-duplicative
- Risk veto works and escalates
- no agent implies it owns live execution
- no duplicate live path exists
- no topic spam

## Smallest Safe Runtime Additions
1. **Readonly `/api/governance`**
   - expose dry-run/live mode, canonical executor name, scan freshness, fail-closed state, scanInFlight, and pause state
   - lets Execution, Risk, and General Ops read one clean source of runtime truth

2. **Readonly `/api/decision-ledger`**
   - expose recent decision outcomes, duplicate rejects, blocked submissions, and order-readiness statuses
   - lets Execution Engine and Position Manager reason from real state without scraping files

3. **Richer readonly diagnostics on `/api/bankr-positions`**
   - include `lastAttemptAt`, `lastStatus`, `lastJobId`, `lastTerminalErrorAt`, `source`, in addition to `fetchedAt`, `reliable`, and `error`
   - gives Position Manager and Risk Guardian enough truth to react safely when Bankr is degraded
