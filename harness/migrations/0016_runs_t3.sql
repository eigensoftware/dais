-- 0016_runs_t3.sql — T3-native run telemetry: link each Dais run to its live T3 thread
-- and stream real-time activity + heartbeats to the 3D HQ without PID lock files.

ALTER TABLE runs ADD COLUMN thread_id TEXT;
ALTER TABLE runs ADD COLUMN thread_link TEXT;
ALTER TABLE runs ADD COLUMN activity TEXT;
ALTER TABLE runs ADD COLUMN heartbeat_at TEXT;
