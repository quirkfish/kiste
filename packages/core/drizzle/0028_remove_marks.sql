-- The old selection model goes away (ADR 0020, section "Data model and API"): the candidates' marks (`mark`,
-- `marked_by`, `marked_at`, index `candidates_marked`) and the outcome's basis (`assets.set_outcome_basis`).
-- With the review in open feedback the index `candidates_promoted` goes away too; `promoted_at` and `promoted_by`
-- stay ("kept as"). SQLite does not drop `marked_by` via DROP COLUMN (table-level foreign key), so drizzle-kit
-- rebuilds `candidates`; no table references it. An outcome `refine` that the old route
-- `PUT /candidate-sets/{id}/outcome` could still set after migration 0027 becomes `none` as there (reasons, note,
-- author and time stay); afterwards `set_outcome` is only `picked`, `none` or NULL.
--
-- The two PRAGMAs from drizzle-kit have no effect here: the migrator (`migrate` from drizzle-orm) runs all pending
-- migrations in one transaction, and SQLite does not change `foreign_keys` inside it; `openDb` has switched it on.
-- The copy into `__new_candidates` therefore checks every foreign key, and a dangling reference would make the update,
-- and with it the server start, fail. The app creates none (versions and users are never hard-deleted), but an
-- intervention bypassing the foreign keys (sqlite3 shell) could. So first clean up what points nowhere anyway and is
-- read nowhere: rows without a version go (reading always goes via `versions`), a missing kept asset or target and a
-- missing author become NULL (without a kept version all three columns of keeping).
UPDATE `assets` SET `set_outcome` = 'none' WHERE `kind` = 'candidate_set' AND `set_outcome` = 'refine';--> statement-breakpoint
DELETE FROM `candidates` WHERE `version_id` NOT IN (SELECT `id` FROM `versions`);--> statement-breakpoint
UPDATE `candidates` SET `promoted_version_id` = NULL, `promoted_at` = NULL, `promoted_by` = NULL WHERE `promoted_version_id` IS NOT NULL AND `promoted_version_id` NOT IN (SELECT `id` FROM `versions`);--> statement-breakpoint
UPDATE `candidates` SET `promoted_by` = NULL WHERE `promoted_by` IS NOT NULL AND `promoted_by` NOT IN (SELECT `id` FROM `users`);--> statement-breakpoint
UPDATE `candidates` SET `target_version_id` = NULL WHERE `target_version_id` IS NOT NULL AND `target_version_id` NOT IN (SELECT `id` FROM `versions`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_candidates` (
	`version_id` text PRIMARY KEY NOT NULL,
	`promoted_version_id` text,
	`promoted_at` integer,
	`promoted_by` text,
	`target_version_id` text,
	FOREIGN KEY (`version_id`) REFERENCES `versions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`promoted_version_id`) REFERENCES `versions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`promoted_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`target_version_id`) REFERENCES `versions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_candidates`("version_id", "promoted_version_id", "promoted_at", "promoted_by", "target_version_id") SELECT "version_id", "promoted_version_id", "promoted_at", "promoted_by", "target_version_id" FROM `candidates`;--> statement-breakpoint
DROP TABLE `candidates`;--> statement-breakpoint
ALTER TABLE `__new_candidates` RENAME TO `candidates`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
ALTER TABLE `assets` DROP COLUMN `set_outcome_basis`;