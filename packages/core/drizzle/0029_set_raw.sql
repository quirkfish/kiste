-- Raw sets (ADR 0021, F-22, F-25). `assets.set_raw`, only for sets: the candidates are raw material from which the
-- agent first builds the asset; Kiste then never copies a candidate into the target, and the agent reports every built
-- version with `set_built`. Existing sets (and all assets) get 0, so they behave as before; the backfill from
-- `provenance.sources` comes with migration 0030. The unique partial index on `candidates.target_version_id` ensures
-- that a version belongs to at most one candidate; NULL means "never in the target" as before and does not count. Until
-- now every copy into a target created a version of its own, so there are no duplicates.
ALTER TABLE `assets` ADD `set_raw` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `candidates_target_version` ON `candidates` (`target_version_id`) WHERE "candidates"."target_version_id" IS NOT NULL;