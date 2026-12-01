-- Favorite, pick and target of a candidate set (ADR 0020), only for sets: `set_favorite_id` (the agent's favorite) and
-- `set_pick_id` (the pick that counts) point to candidates of the set, `set_target_id` to the normal asset in which the
-- pick lies as a version, `set_pick_thread_id` to the most recently created "Picked: … instead of …" thread. Per
-- candidate `target_version_id`: its version in the target since it was favorite or pick for the first time. NULL
-- means not yet in each case (no favorite, no pick, no target, no thread, never in the target); so all existing sets
-- behave as before. There is no backfill here; migration 0027 handles the legacy data.
ALTER TABLE `assets` ADD `set_favorite_id` text REFERENCES versions(id);--> statement-breakpoint
ALTER TABLE `assets` ADD `set_pick_id` text REFERENCES versions(id);--> statement-breakpoint
ALTER TABLE `assets` ADD `set_target_id` text REFERENCES assets(id);--> statement-breakpoint
ALTER TABLE `assets` ADD `set_pick_thread_id` text REFERENCES comments(id);--> statement-breakpoint
ALTER TABLE `candidates` ADD `target_version_id` text REFERENCES versions(id);