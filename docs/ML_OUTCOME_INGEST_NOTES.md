# ML Outcome Ingest Notes

## What was added
Manual Bankr-resolved outcomes are now stored in:
- `dashboard/state/manual-bankr-outcomes.json`

A larger raw historical dump is also preserved in:
- `dashboard/state/manual-bankr-closed-positions-2026-03-10.md`

These records are valid **outcome/training** records for post-trade review and future model feature work.

## Important limitation
They are **not sufficient for honest probability calibration by themselves**.

To update a true calibration layer, each resolved trade also needs the original entry-time snapshot, ideally:
- market slug / market id
- side taken
- entry price / implied probability
- forecast probability or confidence bucket at decision time
- timestamp of decision
- any risk gate / execution-readiness metadata used at the time

Without those fields, we can still learn:
- which contract shapes hurt us
- category-level PnL and hit rate
- repeated market-range mistakes
- whether variance concentration is dominating edge quality

But we cannot truthfully say we recalibrated the model’s probability estimates.

## Current weather takeaway
From the first manual redemption batch:
- wins: 5
- losses: 3
- win rate: 62.5%
- pnl: -13.51 USD
- key lesson: one large Seattle loss outweighed several smaller wins

From the larger historical closed-position dump:
- WeatherClaw has enough raw historical outcome volume now to support serious post-trade review.
- The dump appears to include both profitable two-sided fades and many full-loss range punts.
- The dominant pattern still looks like **loss concentration** rather than simple hit-rate failure.

## Recommended next upgrade
Add a lightweight decision snapshot writer at order time so future redemptions can be joined against:
- forecast packet id
- mispricing packet id
- confidence / edge bucket
- execution readiness state
- stake / price / side

That would turn Bankr redemption history into true calibration data rather than just outcome history.
