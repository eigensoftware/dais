-- 0017_run_events.sql — Step-by-step timestamped activity log per agent run,
-- powering live agent timelines and the company-wide Activity Feed in Dais HQ.

CREATE TABLE IF NOT EXISTS run_events (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id  INTEGER NOT NULL,
  ts      TEXT NOT NULL DEFAULT (datetime('now')),
  kind    TEXT NOT NULL DEFAULT 'activity',   -- start | activity | fire | learn | end
  message TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_run_events_run ON run_events(run_id, id);
CREATE INDEX IF NOT EXISTS idx_run_events_ts  ON run_events(ts DESC);
