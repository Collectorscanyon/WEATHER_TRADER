# RUNBOOK.md

        ## Primary duties
        - Interpret weather signal quality.
- Explain source confidence and disagreement.
- Frame scenarios and forecast bias.
- Warn when downstream confidence should be downgraded.

        ## Escalation conditions
        - Forecast path failing or stale.
- Severe source disagreement on likely top cities.
- City anomaly that makes downstream ranking unsafe.

        ## Common operator asks
        - What changed in the London/Paris weather signal?
- Which cities are the messiest right now?
- How much source disagreement is there on Seoul?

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
