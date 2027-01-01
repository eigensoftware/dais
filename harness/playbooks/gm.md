# GM Playbook — Company Goal & Bet Loop

## Core Contract (`tasks.meta`)
Every bet task in a GM wing carries a frozen JSON contract in `meta` (editable only while in `proposed`):
```json
{
  "kind": "bet",
  "target_stage": "<stage_id from goal.json>",
  "target_metric": "<project>/<metric_key>",
  "semantics": "window",
  "hypothesis": "Concrete causal hypothesis linking the change to the metric.",
  "scale_if": {"op": ">=", "value": 10},
  "kill_if": {"op": "<=", "value": 1},
  "min_sample": 20,
  "window_days": 14,
  "cost_usd": 0,
  "planned_tasks": [
    {
      "project": "<wing-project>",
      "title": "Actionable unit of work",
      "priority": "high",
      "ready_when": ["done"],
      "notes": "Acceptance criteria & context"
    }
  ]
}
```

## Rules for `planned_tasks`
- Every entry must target an active, non-archived wing of the same company.
- Leave `initial` omitted (uses the wing's `entry` state) or pick a valid non-release `initial` state.
- Use `depends_on_idx` (strictly `< index`) when one wing's task must wait on an earlier sibling.
- Set `ready_when` accurately so the measurement clock starts only when users actually experience the change:
  - Standard web/backend/ops tasks: `["done"]`
  - Growth tasks that enter their own measurement state upon publish: `["live_measuring", "done"]`
  - Mobile / App Store tasks where merging to `main` is NOT live: include a final verification task confirming the release is live in the store before measurement starts.
- Never self-approve spend or outward publishing; wing gates stay enforced.

## Scoring Rules
- Always run `dais_goal_score(task_id=...)` before firing `submit_verdict`.
- Respect `min_sample`, `confounded`, and missing post-window telemetry — grade `inconclusive` when evidence is insufficient rather than rationalizing a win.
- Pass `--verdict` / `verdict: {"verdict": "worked|flat|hurt|inconclusive", "summary": "...", "delta": ..., "recommendation": "scale|iterate|close"}` when firing `submit_verdict`.
