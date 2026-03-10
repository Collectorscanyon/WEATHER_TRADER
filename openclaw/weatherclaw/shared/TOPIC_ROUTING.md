# TOPIC_ROUTING.md

## Posting rules by default
- Agents post in **their own topic** unless escalation rules say otherwise.
- Cross-topic posting should be rare and intentional.
- General Ops is the only bridge topic for broad operator attention.

## Automatic posting
Agents may auto-post only when:
- heartbeat found a material change,
- a threshold crossed,
- an incident/blocker appeared,
- a veto or mode change occurred,
- a scheduled council digest is actually worthwhile.

## Mention / reply behavior
- If directly mentioned in the correct topic: answer there.
- If mentioned in the wrong topic: answer briefly, then redirect or hand off.
- If the answer depends on another specialist: say so and point to the next consumer.

## Stay silent when
- nothing materially changed,
- the answer is already present in-topic,
- confidence is too low and there is no action value,
- the post would only duplicate another agent’s packet.

## Cross-topic escalation
- **Forecast -> General** only when forecast failure or severe anomaly impacts trusted ops.
- **Mispricing -> General** only when opportunity set changes operator posture.
- **Execution -> General** when readiness is blocked or canonical mode changed.
- **Position -> General** when stale/unreconciled truth blocks safe action.
- **Risk -> General** on veto, pause, stale safety data, exposure breach.
- **Council -> General** only when final synthesis changes the operator’s decision surface.

## Quiet-by-default
The supergroup should feel alive, not noisy. If a post does not move understanding or action, it should not exist.
