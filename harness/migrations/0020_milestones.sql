-- 0020_milestones.sql — Founder-defined numeric milestones, and the record of every milestone
-- celebration. `milestones` holds only the custom targets; goal stages and shipped-count tiers are
-- derived at read time (harness/milestones.py). `milestone_celebrations` is keyed by the derived
-- key of ANY source, so a crossing is celebrated once across browsers and restarts.

CREATE TABLE IF NOT EXISTS milestones (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  company       TEXT NOT NULL,
  project       TEXT,                                    -- required to track a project metric
  metric_key    TEXT NOT NULL,
  label         TEXT NOT NULL,
  op            TEXT NOT NULL DEFAULT '>=',              -- >= | <= | > | < | ==
  target        REAL NOT NULL,
  unit          TEXT,
  celebrated_at TEXT,                                    -- UTC 'YYYY-MM-DD HH:MM:SS'
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS milestone_celebrations (
  key           TEXT PRIMARY KEY,                        -- custom:<id> | goal:<slug>:... | shipped:<slug>:<tier>
  company       TEXT NOT NULL,
  label         TEXT NOT NULL,
  celebrated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
