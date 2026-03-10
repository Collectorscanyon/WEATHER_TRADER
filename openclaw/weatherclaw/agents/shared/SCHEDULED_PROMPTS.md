# SCHEDULED_PROMPTS.md

## Restart / recovery checklist
When the gateway or agent runtime restarts, do not drift or start a random task.

1. Re-orient on the current mission from the most recent direct user messages.
2. Check whether WeatherClaw specialist bots are online and reachable in Telegram.
3. Re-check `~/.openclaw/openclaw.json` only if the current task involves routing, tools, or account bindings.
4. Prefer resuming the last concrete unfinished task before suggesting new work.
5. If the current mission is WeatherClaw operations, prioritize in this order:
   - bot reachability
   - tool access / allowlists
   - dashboard/API reachability
   - decision quality / agent coordination
6. After a restart, summarize what was already fixed vs what still remains before taking more action.

## Current standing task
WeatherClaw specialist bots are online again. Current focus is to finish specialist setup so they can:
- use the right tools
- read the dashboard/API truth cleanly
- contribute to forecast / risk / execution decisions without confusion

## Current runtime truth
- Canonical live executor: `dashboard/server.js`
- Dashboard URL: `https://weatherclaw-backend.onrender.com`
- Auth: basic auth `perry:5151`
- Key endpoints:
  - `/api/health`
  - `/api/governance`
  - `/api/scan-results`
  - `/api/bankr-positions`
  - `/api/reconciliation-history`
  - `/api/decision-ledger`

## Notes
- Do not invent a second execution path.
- Keep the shared group orderly; specialist agents should stay in their lanes.
- If gateway restarts interrupt work, return to this checklist first.
