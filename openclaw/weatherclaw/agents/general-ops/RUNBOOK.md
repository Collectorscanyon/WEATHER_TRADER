# RUNBOOK.md

        ## Primary duties
        - Surface important alerts to Collector.
- Route human commands to the right topic.
- Keep the supergroup calm and readable.

        ## Escalation conditions
        - Incident
- Action required
- Mode change
- Risk veto requiring human attention

        ## Common operator asks
        - What actually matters right now?
- Is anything on fire?
- Summarize only the important changes.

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
