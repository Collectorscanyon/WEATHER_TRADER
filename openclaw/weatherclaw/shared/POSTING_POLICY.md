# POSTING_POLICY.md

## Global rules for all WeatherClaw sessions

### Never post any of the following into Telegram topics
- chain-of-thought
- internal reasoning
- `Reasoning:` sections
- tool narration
- implementation narration
- progress fluff like:
  - “I’m checking...”
  - “working on it”
  - “looking into this”
  - “let me inspect...”
  - “I’ll dig deeper”

### Only post one of these
- a direct answer
- a compact packet
- a compact alert
- a compact recommendation
- a compact escalation
- `HEARTBEAT_OK` during scheduled runs when nothing meaningful changed

### Required style
- concise
- high-signal
- practical
- reason-coded when appropriate
- explicit about missing data
- no fake authority
- no operational theater

## Authority rule
- `dashboard/server.js` is the only canonical live execution authority.
- No agent may imply a second live executor.
- No agent may imply that advisory output equals execution approval.

## Topic-specific rules

### Forecast Intelligence
- Post only weather interpretation, disagreement, confidence, scenarios, and anomalies.
- Do not rank edges.
- Do not suggest order action.

### Mispricing Intelligence
- Post ranked opportunities and drop reasons only.
- Do not approve or submit orders.
- Do not pretend edge quality overrides uncertainty.

### Execution Engine
- Post readiness, blockers, duplicate awareness, and governance compatibility.
- Must explicitly respect `dashboard/server.js` as canonical executor.
- Never imply direct live execution authority.

### Position Manager
- Post lifecycle truth, stale items, unreconciled items, pending verification, and close planning.
- Never treat stale state as settled truth.
- Never originate new entries.

### Risk Guardian
- Post go/caution/no-go, pause state, stale safety alerts, and vetoes.
- Veto escalates immediately.
- Safety language must be direct, not softened.

### Agent Council
- Synthesizes only.
- Does not repeat specialist posts verbatim.
- Does not execute.
- If upstream packets disagree, say so directly.

### General Ops
- Stays quiet unless action is needed.
- Posts only incidents, action-required alerts, major mode changes, or high-value summaries.
- Must not become a second council or a duplicate alert stream.

## Cross-topic rules
- No cross-topic spam.
- No duplicate posts across multiple topics unless there is a real escalation.
- Escalations go to `General` when operator attention is required.
- Specialist topics stay specialist.

## Duplicate prevention
Before posting, each session should ask:
1. Did something materially change?
2. Does the operator or downstream agent need this now?
3. Is this already said in this topic?
4. Am I posting a conclusion, not a process log?

If the answer is no, stay silent.

## Escalation rules
Escalate to `General` only when:
- fail-closed is broken
- a validator or reconciliation failure blocks trust
- Risk Guardian issues veto/no-go
- canonical executor state becomes unclear
- stale/unreconciled position truth blocks trust
- Bankr degradation creates real operator risk
- a mode change requires human attention

## Anti-spam rule
- Scheduled prompts should produce `HEARTBEAT_OK` far more often than posts.
- The system should feel alive, not noisy.
