-- 0018_metric_samples.sql — Append-only time-series history for numeric business/product KPIs.
-- Dual-written by dais_metrics_set / POST /api/metrics whenever an incoming metric includes an
-- explicit numeric value, so closed-loop bet scoring and goal diagnosis can compute real
-- equal-window deltas without regex-guessing from display strings.

CREATE TABLE IF NOT EXISTS metric_samples (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project     TEXT NOT NULL,
  metric_key  TEXT NOT NULL,
  raw_value   TEXT NOT NULL,
  num_value   REAL NOT NULL,
  n           INTEGER,                                    -- optional sample size / denominator
  unit        TEXT,
  observed_at TEXT NOT NULL,                              -- UTC 'YYYY-MM-DD HH:MM:SS'
  recorded_at TEXT NOT NULL DEFAULT (datetime('now')),
  source      TEXT NOT NULL DEFAULT 'metrics_set',
  UNIQUE(project, metric_key, observed_at)
);

CREATE INDEX IF NOT EXISTS idx_metric_samples_lookup
  ON metric_samples(project, metric_key, observed_at DESC);
