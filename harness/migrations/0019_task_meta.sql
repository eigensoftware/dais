-- 0019_task_meta.sql — General-purpose structured JSON metadata on tasks (mirrors
-- check_results and verdict). Used by authored machines for conditional attests
-- (`attest:<fact> when task:meta.<flag>`), dynamic cross-project fan-out
-- (`effect: {spawn_from_meta: "<key>"}`), and frozen task contracts.

ALTER TABLE tasks ADD COLUMN meta TEXT;
