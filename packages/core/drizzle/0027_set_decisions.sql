-- Entscheidungen alter Kandidaten-Sets (ADR 0020, Abschnitt „Altdaten“, #294) und ein Index für überholte Sets.
-- Der Eingang wartet nur noch auf Sets ohne Entscheidung; Markierungen und Übernahmen zählen nicht mehr. Damit alte Sets,
-- über die schon geurteilt ist, nicht wieder erscheinen, bekommen sie hier ihre Entscheidung:
-- 1. Ein Ausgang „Neuer Lauf“ (`refine`) wird „Keiner passt“ (`none`); Gründe, Notiz, Urheber und Zeit bleiben.
-- 2./3. Ein Set ohne Entscheidung, Favorit und Wahl mit übernommenen Kandidaten wird `picked`: Die Wahl ist der zuletzt
--    übernommene Kandidat (spätestes `promoted_at`, bei gleicher Zeit die größere Nummer im Ziel), das Ziel dessen Asset,
--    Urheber und Zeit die dieser Übernahme (ein Urheber vor #185 ist unbekannt und bleibt leer). Hat das Set schon ein Ziel (`target` beim Anlegen, geerbt), zählen nur
--    Übernahmen in dieses Ziel; ging keine dorthin, bleibt das Set ohne Entscheidung (die übrigen gelten als behalten).
-- 4. Ein Kandidat, dessen Übernahme im Ziel seines Sets liegt, trägt sie danach als `target_version_id`:
--    `promoted_version_id` („behalten als“) gilt nur noch für eigene Assets.
-- 5. Ein Set ohne Entscheidung und Wahl, dessen Kandidaten alle verworfen sind, wird `none`, mit Urheber und Zeit der
--    letzten Markierung (ohne Zeit die letzte Änderung des Sets).
-- Alle anderen Sets bleiben ohne Entscheidung und warten wie neue ohne Favorit. Markierungen bleiben stehen (#295).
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
