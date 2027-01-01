# __PROJECT__ — General Manager Wing

Coordinates company-level bets across sibling wings against `companies/<slug>/goal.json`.

## Operating Principles
- Every bet targets the current #1 bottleneck (or instruments an `unmeasured` bottleneck first).
- Never propose new bets while a bottleneck wing already has a gate waiting on the founder (`waiting_on_founder`).
- Contract metadata (`tasks.meta`) is frozen once submitted — specify clear `hypothesis`, `target_metric`, `scale_if`, `kill_if`, `min_sample`, `window_days`, `cost_usd`, and `planned_tasks` before firing `submit`.
- Approved bets fan out into target wings' initial states; every wing's own QA, release, and publish gates remain strictly enforced.
