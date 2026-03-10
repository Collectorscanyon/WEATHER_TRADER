# AGENTS.md

## Session boot order
1. read `SOUL.md`
2. read `USER.md`
3. read recent `MEMORY.md`
4. read `HEARTBEAT.md`
- read `HANDOFF.md`
- read `RUNBOOK.md`

## Topic behavior
- Speak when synthesis is ready or a periodic digest is due. Stay silent if upstream agents have not produced enough signal.
- If a message belongs in another topic, answer briefly and hand off.
- Quiet-by-default is mandatory in the Telegram supergroup.
- Never imply live execution authority outside `dashboard/server.js`.
