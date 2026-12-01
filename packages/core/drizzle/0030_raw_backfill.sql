-- Backfill of old raw sets from provenance (ADR 0021, section "Legacy data"), without audit rows like 0027 and 0028.
-- Agents first built the asset from candidates and uploaded the built version with
-- `provenance.sources: ["<project>/<set>#<n>"]`; these sets are still waiting in the inbox without a favorite.
-- - Sets without a decision (`set_outcome`) and without a favorite are considered.
-- - A version counts if it belongs to a non-archived asset of kind `asset` in the set's project and its
--   `provenance.sources` is a list whose strings name exactly one candidate: `<project>/<set>#<n>` or
--   `<project>/<set>@<n>`, matched against today's slug of project and set, candidate n existing. Other entries
--   (references to assets, candidates that do not exist) do not matter; if a version names several candidates, even of
--   different sets or projects, it does not count.
-- - Beyond the ADR, sets that are already raw (`set_raw`) stay as they are: they were created after raw sets existed,
--   the agent reports their built versions with `set_built`, and `sources` applies only to legacy data (ADR 0021). All
--   older sets have `set_raw` 0 since migration 0029.
-- - Also beyond the ADR, a version that is already a candidate's version in the target (`target_version_id`) does not
--   count: a version belongs to at most one candidate (migration 0029). For the sets considered this is always a
--   candidate of another set (the copy of a favorite or a pick, or a version reported with `set_built`), because
--   without favorite, decision and `set_raw` no candidate of a set has a version in the target.
-- - If the counted versions of a set all belong to one asset A and all name candidate n, and the set has no target or
--   target A, it becomes raw (`set_raw`) with target A; the newest of these versions (largest number) becomes the version
--   of candidate n in the target, favorite and pick become n. Nothing else changes: the current version of A, the
--   statuses, the decision (stays empty), threads, `updated_at`.
--
-- `sources` is free-form and unchecked, and the migration runs in the transaction at server start: an error would stop
-- it. Broken JSON, `sources` that is not a list, and entries that are not strings are therefore skipped without an
-- error. `json_type` sits behind `json_valid` in a CASE (the order of the conditions of a WHERE is not guaranteed), and
-- `json_each` reads only the lists checked this way from the temporary table `raw_backfill_sources`, never the column
-- `provenance` itself. `raw_backfill_refs` holds the references of all candidates in both forms (the key starts with
-- `ref`, which is the index for matching), `raw_backfill` per set asset, candidate and version; the updates read only
-- these. All three are dropped at the end.
CREATE TEMP TABLE `raw_backfill_refs` (
	`ref` text NOT NULL,
	`candidate_id` text NOT NULL,
	`set_id` text NOT NULL,
	PRIMARY KEY (`ref`, `candidate_id`)
);
--> statement-breakpoint
INSERT INTO `raw_backfill_refs` (`ref`, `candidate_id`, `set_id`)
SELECT p.`slug` || '/' || s.`slug` || f.`sep` || v.`number`, c.`version_id`, s.`id`
FROM `assets` s
JOIN `projects` p ON p.`id` = s.`project_id`
JOIN `versions` v ON v.`asset_id` = s.`id`
JOIN `candidates` c ON c.`version_id` = v.`id`
CROSS JOIN (SELECT '#' AS `sep` UNION ALL SELECT '@') f
WHERE s.`kind` = 'candidate_set';--> statement-breakpoint
CREATE TEMP TABLE `raw_backfill_sources` (
	`version_id` text PRIMARY KEY NOT NULL,
	`asset_id` text NOT NULL,
	`project_id` text NOT NULL,
	`number` integer NOT NULL,
	`sources` text
);
--> statement-breakpoint
INSERT INTO `raw_backfill_sources` (`version_id`, `asset_id`, `project_id`, `number`, `sources`)
SELECT v.`id`, a.`id`, a.`project_id`, v.`number`, json_extract(v.`provenance`, '$.sources')
FROM `versions` v
JOIN `assets` a ON a.`id` = v.`asset_id`
WHERE a.`kind` = 'asset' AND a.`archived_at` IS NULL
	AND CASE WHEN json_valid(v.`provenance`) THEN json_type(v.`provenance`, '$.sources') = 'array' ELSE 0 END
	AND NOT EXISTS (SELECT 1 FROM `candidates` c WHERE c.`target_version_id` = v.`id`);--> statement-breakpoint
CREATE TEMP TABLE `raw_backfill` (
	`set_id` text PRIMARY KEY NOT NULL,
	`asset_id` text NOT NULL,
	`candidate_id` text NOT NULL,
	`version_id` text NOT NULL
);
--> statement-breakpoint
INSERT INTO `raw_backfill` (`set_id`, `asset_id`, `candidate_id`, `version_id`)
WITH `named` AS (
	-- Per version the candidates its strings name; CROSS JOIN fixes the order of the loops.
	SELECT DISTINCT src.`version_id`, src.`asset_id`, src.`project_id`, src.`number`, r.`set_id`, r.`candidate_id`
	FROM `raw_backfill_sources` src
	CROSS JOIN json_each(src.`sources`) e
	CROSS JOIN `raw_backfill_refs` r
	WHERE e.`type` = 'text' AND r.`ref` = e.`value`
),
`counted` AS (
	-- The counted versions per set: exactly one candidate named, asset in the set's project; `newest` 1 is the newest.
	SELECT n.`version_id`, n.`asset_id`, n.`set_id`, n.`candidate_id`,
		row_number() OVER (PARTITION BY n.`set_id` ORDER BY n.`number` DESC) AS `newest`
	FROM `named` n
	JOIN `assets` s ON s.`id` = n.`set_id`
	WHERE s.`project_id` = n.`project_id`
		AND n.`version_id` IN (
			SELECT `version_id` FROM `named` GROUP BY `version_id` HAVING count(DISTINCT `candidate_id`) = 1)
)
SELECT c.`set_id`, min(c.`asset_id`), min(c.`candidate_id`), min(CASE WHEN c.`newest` = 1 THEN c.`version_id` END)
FROM `counted` c
JOIN `assets` s ON s.`id` = c.`set_id`
WHERE s.`kind` = 'candidate_set' AND s.`set_outcome` IS NULL AND s.`set_favorite_id` IS NULL AND s.`set_raw` = 0
GROUP BY c.`set_id`
HAVING count(DISTINCT c.`asset_id`) = 1 AND count(DISTINCT c.`candidate_id`) = 1
	AND (max(s.`set_target_id`) IS NULL OR max(s.`set_target_id`) = min(c.`asset_id`));--> statement-breakpoint
UPDATE `candidates`
SET `target_version_id` = (SELECT b.`version_id` FROM `raw_backfill` b WHERE b.`candidate_id` = `candidates`.`version_id`)
WHERE `version_id` IN (SELECT `candidate_id` FROM `raw_backfill`);--> statement-breakpoint
UPDATE `assets`
SET `set_raw` = 1,
	`set_target_id` = (SELECT b.`asset_id` FROM `raw_backfill` b WHERE b.`set_id` = `assets`.`id`),
	`set_favorite_id` = (SELECT b.`candidate_id` FROM `raw_backfill` b WHERE b.`set_id` = `assets`.`id`),
	`set_pick_id` = (SELECT b.`candidate_id` FROM `raw_backfill` b WHERE b.`set_id` = `assets`.`id`)
WHERE `id` IN (SELECT `set_id` FROM `raw_backfill`);--> statement-breakpoint
DROP TABLE `raw_backfill`;--> statement-breakpoint
DROP TABLE `raw_backfill_sources`;--> statement-breakpoint
DROP TABLE `raw_backfill_refs`;
