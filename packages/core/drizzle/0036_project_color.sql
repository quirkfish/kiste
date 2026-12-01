-- Project colors (ADR 0029, section 3). `projects.color`: a key of the palette `PROJECT_COLORS`
-- (packages/core/src/index.ts), never NULL; it is checked in code like `users.kind`, not by the database. SQLite
-- requires a default for `ADD COLUMN … NOT NULL`: `amber` only serves this migration, `createProject` always assigns
-- the color explicitly. Afterwards the existing projects, archived ones too, get the colors in order of creation date
-- (`created_at`, at the same time by `id`): the first `amber`, the second `teal` and so on, the eleventh `amber`
-- again. The list of keys is a copy here: a migration never changes, the palette in code can.
ALTER TABLE `projects` ADD `color` text DEFAULT 'amber' NOT NULL;--> statement-breakpoint
UPDATE `projects`
SET `color` = CASE `ranked`.`n`
	WHEN 0 THEN 'amber'
	WHEN 1 THEN 'teal'
	WHEN 2 THEN 'violet'
	WHEN 3 THEN 'cobalt'
	WHEN 4 THEN 'rose'
	WHEN 5 THEN 'sky'
	WHEN 6 THEN 'orchid'
	WHEN 7 THEN 'moss'
	WHEN 8 THEN 'olive'
	ELSE 'brick'
END
FROM (
	SELECT `id`, (row_number() OVER (ORDER BY `created_at`, `id`) - 1) % 10 AS `n` FROM `projects`
) AS `ranked`
WHERE `ranked`.`id` = `projects`.`id`;
