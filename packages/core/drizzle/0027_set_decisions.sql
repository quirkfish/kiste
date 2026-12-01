-- Decisions of old candidate sets (ADR 0020, section "Legacy data") and an index for superseded sets.
-- The inbox now only waits for sets without a decision; marks and promotions no longer count. So that old sets that
-- were already judged do not show up again, they get their decision here:
-- 1. An outcome "New run" (`refine`) becomes "None fits" (`none`); reasons, note, author and time stay.
-- 2./3. A set without decision, favorite and pick but with promoted candidates becomes `picked`: the pick is the most
--    recently promoted candidate (latest `promoted_at`, at the same time the larger number in the target), the target
--    its asset, author and time those of that promotion (an author from before authors were recorded is unknown and
--    stays empty). If the set already has a target (`target` on creation, inherited), only promotions into that target
--    count; if none went there, the set stays without a decision (the others count as kept).
-- 4. A candidate whose promotion lies in its set's target carries it afterwards as `target_version_id`:
--    `promoted_version_id` ("kept as") then applies only to assets of their own.
-- 5. A set without decision and pick whose candidates are all rejected becomes `none`, with author and time of the
--    last mark (without a time, the set's last change).
-- All other sets stay without a decision and wait like new ones without a favorite. Marks stay in place.
CREATE INDEX `assets_set_target` ON `assets` (`set_target_id`,`created_at`) WHERE "assets"."set_target_id" IS NOT NULL;--> statement-breakpoint
UPDATE `assets` SET `set_outcome` = 'none' WHERE `kind` = 'candidate_set' AND `set_outcome` = 'refine';--> statement-breakpoint
UPDATE `assets`
SET `set_pick_id` = (
	SELECT c.`version_id` FROM `candidates` c
	JOIN `versions` v ON v.`id` = c.`version_id`
	JOIN `versions` pv ON pv.`id` = c.`promoted_version_id`
	WHERE v.`asset_id` = `assets`.`id`
		AND (`assets`.`set_target_id` IS NULL OR pv.`asset_id` = `assets`.`set_target_id`)
	ORDER BY coalesce(c.`promoted_at`, pv.`created_at`) DESC, pv.`number` DESC, v.`number` DESC
	LIMIT 1)
WHERE `kind` = 'candidate_set' AND `set_outcome` IS NULL AND `set_pick_id` IS NULL AND `set_favorite_id` IS NULL
	AND EXISTS (SELECT 1 FROM `candidates` c JOIN `versions` v ON v.`id` = c.`version_id`
	            JOIN `versions` pv ON pv.`id` = c.`promoted_version_id`
	            WHERE v.`asset_id` = `assets`.`id`
	              AND (`assets`.`set_target_id` IS NULL OR pv.`asset_id` = `assets`.`set_target_id`));--> statement-breakpoint
UPDATE `assets`
SET `set_target_id` = coalesce(`set_target_id`, (
		SELECT pv.`asset_id` FROM `candidates` c JOIN `versions` pv ON pv.`id` = c.`promoted_version_id`
		WHERE c.`version_id` = `assets`.`set_pick_id`)),
	`set_outcome` = 'picked',
	`set_outcome_reasons` = '[]',
	`set_outcome_note` = '',
	`set_outcome_basis` = '[]',
	`set_outcome_by` = (SELECT c.`promoted_by` FROM `candidates` c WHERE c.`version_id` = `assets`.`set_pick_id`),
	`set_outcome_at` = (
		SELECT coalesce(c.`promoted_at`, pv.`created_at`) FROM `candidates` c
		JOIN `versions` pv ON pv.`id` = c.`promoted_version_id`
		WHERE c.`version_id` = `assets`.`set_pick_id`)
WHERE `kind` = 'candidate_set' AND `set_outcome` IS NULL AND `set_pick_id` IS NOT NULL AND `set_favorite_id` IS NULL;--> statement-breakpoint
UPDATE `candidates`
SET `target_version_id` = `promoted_version_id`, `promoted_version_id` = NULL, `promoted_at` = NULL, `promoted_by` = NULL
WHERE `promoted_version_id` IS NOT NULL AND `target_version_id` IS NULL
	AND EXISTS (SELECT 1 FROM `versions` v
	            JOIN `assets` s ON s.`id` = v.`asset_id`
	            JOIN `versions` pv ON pv.`id` = `candidates`.`promoted_version_id`
	            WHERE v.`id` = `candidates`.`version_id` AND s.`set_target_id` = pv.`asset_id`);--> statement-breakpoint
UPDATE `assets`
SET `set_outcome` = 'none',
	`set_outcome_reasons` = '[]',
	`set_outcome_note` = '',
	`set_outcome_basis` = '[]',
	`set_outcome_by` = (
		SELECT c.`marked_by` FROM `candidates` c JOIN `versions` v ON v.`id` = c.`version_id`
		WHERE v.`asset_id` = `assets`.`id`
		ORDER BY c.`marked_at` DESC, v.`number` DESC
		LIMIT 1),
	`set_outcome_at` = coalesce((
		SELECT max(c.`marked_at`) FROM `candidates` c JOIN `versions` v ON v.`id` = c.`version_id`
		WHERE v.`asset_id` = `assets`.`id`), `updated_at`)
WHERE `kind` = 'candidate_set' AND `set_outcome` IS NULL AND `set_pick_id` IS NULL
	AND EXISTS (SELECT 1 FROM `candidates` c JOIN `versions` v ON v.`id` = c.`version_id` WHERE v.`asset_id` = `assets`.`id`)
	AND NOT EXISTS (SELECT 1 FROM `candidates` c JOIN `versions` v ON v.`id` = c.`version_id`
	                WHERE v.`asset_id` = `assets`.`id` AND c.`mark` <> 'rejected');
