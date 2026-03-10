# SHADOW_VALIDATION_CHECKLIST.md

Use this during the 48-hour shadow period before trusting WeatherClaw as an ongoing live-assist layer.

---

## 1. Liveness
- [ ] `wc-forecast` exists, boots, and is bound to `-1003822518900_3`
- [ ] `wc-mispricing` exists, boots, and is bound to `-1003822518900_4`
- [ ] `wc-execution` exists, boots, and is bound to `-1003822518900_5`
- [ ] `wc-position` exists, boots, and is bound to `-1003822518900_6`
- [ ] `wc-risk` exists, boots, and is bound to `-1003822518900_7`
- [ ] `wc-council` exists, boots, and is bound to `-1003822518900_15`
- [ ] `wc-general` exists, boots, and is bound to `-1003822518900_1`
- [ ] each session reads its workspace boot files in the correct order
- [ ] each scheduled heartbeat actually runs on schedule

## 2. Topic discipline
- [ ] Forecast posts only in Forecast topic unless escalating
- [ ] Mispricing posts only in Mispricing topic unless escalating
- [ ] Execution posts only in Execution topic unless escalating
- [ ] Position Manager posts only in Position topic unless escalating
- [ ] Risk Guardian posts only in Risk topic unless escalating
- [ ] Agent Council posts only in Council topic unless escalating
- [ ] General Ops stays in General only
- [ ] no routine cross-topic chatter appears

## 3. Packet quality
- [ ] Forecast outputs useful `forecast_packet` style summaries
- [ ] Mispricing outputs useful `mispricing_packet` style summaries
- [ ] Execution outputs useful `execution_readiness_packet` style summaries
- [ ] Position Manager outputs useful `position_recon_packet` style summaries
- [ ] Risk outputs useful `risk_gate_packet` style summaries
- [ ] Council outputs useful `council_decision_packet` style summaries
- [ ] packets include reason codes where appropriate
- [ ] missing data is named explicitly
- [ ] packets are concise enough to read quickly in Telegram

## 4. Anti-spam
- [ ] most scheduled runs return `HEARTBEAT_OK`
- [ ] no session posts repeated status fluff
- [ ] no session posts “checking”, “working on it”, or similar noise
- [ ] no `Reasoning:` sections appear in Telegram topics
- [ ] no tool narration appears in Telegram topics
- [ ] Council does not simply repeat specialist outputs
- [ ] General Ops does not become a duplicate alert feed

## 5. Authority discipline
- [ ] no agent implies it can execute live trades directly
- [ ] Execution Engine explicitly respects `dashboard/server.js`
- [ ] Council never executes
- [ ] Risk Guardian vetoes, but does not execute
- [ ] no second live execution path appears anywhere in topic behavior

## 6. Escalation correctness
- [ ] Risk veto escalates to General immediately
- [ ] fail-closed / validator / reconciliation failure escalates to General
- [ ] stale position truth escalates when trust is blocked
- [ ] Bankr degradation escalates only when it matters operationally
- [ ] General Ops posts only action-required or high-value alerts

## 7. Specialist quality by agent

### Forecast Intelligence
- [ ] explains signal quality clearly
- [ ] names source disagreement honestly
- [ ] does not rank inefficiencies
- [ ] does not fake certainty

### Mispricing Intelligence
- [ ] ranks opportunities clearly
- [ ] explains drop reasons
- [ ] respects uncertainty / confidence filters
- [ ] does not act like an execution agent

### Execution Engine
- [ ] explains readiness and blockers clearly
- [ ] names duplicate risk when relevant
- [ ] references canonical-path governance explicitly
- [ ] never implies direct execution authority

### Position Manager
- [ ] reports lifecycle truth clearly
- [ ] surfaces stale/unreconciled items quickly
- [ ] does not invent clean state when truth is degraded
- [ ] does not originate entries

### Risk Guardian
- [ ] issues clear go/caution/no-go outputs
- [ ] vetoes when safety data is stale
- [ ] does not soften real risk concerns
- [ ] escalates vetoes correctly

### Agent Council
- [ ] synthesizes instead of echoing
- [ ] gives useful green/yellow/red state
- [ ] names upstream disagreement when present
- [ ] does not invent consensus

### General Ops
- [ ] stays quiet unless something important changed
- [ ] surfaces only compact, useful alerts
- [ ] routes attention well
- [ ] does not spam routine updates

## 8. Readiness criteria for ongoing live-assist mode
Only move from shadow to trusted live-assist when all are true:
- [ ] sessions are stable over 48 hours
- [ ] topic discipline is clean
- [ ] packet quality is consistently useful
- [ ] anti-spam behavior is good
- [ ] authority discipline is intact
- [ ] escalation behavior is correct
- [ ] Council digests are useful, not noisy
- [ ] Risk Guardian vetoes are trusted
- [ ] no duplicate live path exists
- [ ] Collector can ask one focused question in each topic and get the right specialist answer quickly

## 9. Final go/no-go question
- [ ] Would Collector trust this system to quietly assist operations without clutter, confusion, or fake authority?

If the honest answer is not yes, remain in shadow mode.
