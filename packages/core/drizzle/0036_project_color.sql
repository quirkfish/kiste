-- Farbe der Projekte (ADR 0029, Abschnitt 3, #388). `projects.color`: ein Schlüssel der Palette `PROJECT_COLORS`
-- (packages/core/src/index.ts), nie NULL; geprüft wird er im Code wie `users.kind`, nicht von der Datenbank. SQLite
-- verlangt für `ADD COLUMN … NOT NULL` einen Standard: `amber` dient nur dieser Migration, `createProject` vergibt die
-- Farbe immer ausdrücklich. Danach bekommen die vorhandenen Projekte, auch archivierte, die Farben der Reihenfolge nach
-- Anlegedatum (`created_at`, bei gleichem Zeitpunkt nach `id`): das erste `amber`, das zweite `teal` und so weiter, das
-- elfte wieder `amber`. Die Liste der Schlüssel steht hier als Kopie: Eine Migration ändert sich nie, die Palette im Code
-- kann sich ändern.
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
