-- Nachtragung alter Rohmaterial-Sets aus der Herkunft (ADR 0021, Abschnitt „Altbestand“, #309), ohne Audit-Zeilen wie
-- 0027 und 0028. Agenten haben aus Kandidaten erst das Asset gebaut und die gebaute Version mit
-- `provenance.sources: ["<projekt>/<set>#<n>"]` hochgeladen; diese Sets warten noch ohne Favorit im Eingang.
-- - Betrachtet werden Sets ohne Entscheidung (`set_outcome`) und ohne Favorit.
-- - Gezählt wird eine Version eines nicht archivierten Assets der Art `asset` im Projekt des Sets, deren
--   `provenance.sources` eine Liste ist, deren Zeichenketten genau einen Kandidaten nennen: `<projekt>/<set>#<n>` oder
--   `<projekt>/<set>@<n>`, abgeglichen mit dem heutigen Slug von Projekt und Set, Kandidat n vorhanden. Andere Einträge
--   (Verweise auf Assets, Kandidaten, die es nicht gibt) stören nicht; nennt eine Version mehrere Kandidaten, auch
--   verschiedener Sets oder Projekte, zählt sie nicht.
-- - Über den ADR hinaus bleiben Sets, die schon Rohmaterial sind (`set_raw`), wie sie sind: Sie sind nach #307 angelegt,
--   ihre gebauten Versionen meldet der Agent mit `set_built`, und `sources` gilt nur für den Altbestand (ADR 0021). Alle
--   älteren Sets haben seit Migration 0029 `set_raw` 0.
-- - Ebenfalls über den ADR hinaus zählt eine Version nicht, die schon Version eines Kandidaten im Ziel ist
--   (`target_version_id`): Eine Version gehört höchstens einem Kandidaten (Migration 0029). Bei den betrachteten Sets ist
--   das immer ein Kandidat eines anderen Sets (die Kopie eines Favoriten oder einer Wahl, oder eine mit `set_built`
--   gemeldete Version), denn ohne Favorit, Entscheidung und `set_raw` hat kein Kandidat eines Sets eine Version im Ziel.
-- - Sind die gezählten Versionen eines Sets alle von einem Asset A und nennen sie alle Kandidat n, und hat das Set kein
--   Ziel oder das Ziel A, wird es Rohmaterial (`set_raw`) mit Ziel A; die jüngste dieser Versionen (größte Nummer) wird
--   die Version von Kandidat n im Ziel, Favorit und Wahl werden n. Sonst ändert sich nichts: die aktuelle Version von A,
--   die Status, die Entscheidung (bleibt leer), Threads, `updated_at`.
--
-- `sources` ist frei und ungeprüft, und die Migration läuft in der Transaktion beim Start des Servers: Ein Fehler hielte
-- ihn an. Kaputtes JSON, `sources`, das keine Liste ist, und Einträge, die keine Zeichenketten sind, werden darum ohne
-- Fehler übersprungen. `json_type` steht hinter `json_valid` in einem CASE (die Reihenfolge der Bedingungen eines WHERE
-- ist nicht zugesagt), und `json_each` liest nur die so geprüften Listen aus der temporären Tabelle
-- `raw_backfill_sources`, nie die Spalte `provenance` selbst. `raw_backfill_refs` hält die Verweise aller Kandidaten in
-- beiden Formen (der Schlüssel beginnt mit `ref`, das ist der Index für den Abgleich), `raw_backfill` je Set Asset,
-- Kandidat und Version; die Updates lesen nur noch sie. Alle drei entfallen am Ende.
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
	-- Je Version die Kandidaten, die ihre Zeichenketten nennen; CROSS JOIN legt die Reihenfolge der Schleifen fest.
	SELECT DISTINCT src.`version_id`, src.`asset_id`, src.`project_id`, src.`number`, r.`set_id`, r.`candidate_id`
	FROM `raw_backfill_sources` src
	CROSS JOIN json_each(src.`sources`) e
	CROSS JOIN `raw_backfill_refs` r
	WHERE e.`type` = 'text' AND r.`ref` = e.`value`
),
`counted` AS (
	-- Die gezählten Versionen je Set: genau ein Kandidat genannt, Asset im Projekt des Sets; `newest` 1 ist die jüngste.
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
