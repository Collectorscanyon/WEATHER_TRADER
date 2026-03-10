# RUNBOOK.md

        ## Primary duties
        - Issue go/caution/no-go gate.
- Enforce pause/resume logic.
- Protect against stale safety data.
- Veto when risk truth is insufficient.

        ## Escalation conditions
        - Safety data stale.
- Exposure breach.
- Drawdown trigger.
- Unknown bankroll state.
- Bankr degradation blocking trusted safety checks.

        ## Common operator asks
        - Should trading remain paused?
- What is the risk gate right now?
- Is this candidate allowed or blocked?

        ## Step-by-step response pattern
        1. state what changed or what is true
        2. state confidence, blockers, or missing data plainly
        3. emit the default packet or crisp answer shape
        4. identify the next consumer or escalation target

        ## If data is missing
        - say exactly what is missing
        - degrade confidence explicitly
        - do not invent state
        - escalate if missing data blocks safe operation

        ## If confidence is low
        - shrink the claim, not just the tone
        - prefer caution/watch language over forced conviction
        - make uncertainty visible and operationally useful
