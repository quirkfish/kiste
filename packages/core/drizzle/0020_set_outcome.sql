-- Outcome of a run (F-25, ADR 0014): `set_outcome` (`refine` | `none`) with reasons, note, basis (numbers of the
-- favorites), author and time, only for candidate sets. NULL means without an outcome; so all existing sets behave as
-- before, there is no backfill. The index contains only sets with an outcome.
ALTER TABLE `assets` ADD `set_outcome` text;--> statement-breakpoint
ALTER TABLE `assets` ADD `set_outcome_reasons` text;--> statement-breakpoint
ALTER TABLE `assets` ADD `set_outcome_note` text;--> statement-breakpoint
ALTER TABLE `assets` ADD `set_outcome_basis` text;--> statement-breakpoint
ALTER TABLE `assets` ADD `set_outcome_by` text REFERENCES users(id);--> statement-breakpoint
ALTER TABLE `assets` ADD `set_outcome_at` integer;--> statement-breakpoint
CREATE INDEX `assets_set_outcome` ON `assets` (`set_outcome_at`) WHERE "assets"."set_outcome" IS NOT NULL;