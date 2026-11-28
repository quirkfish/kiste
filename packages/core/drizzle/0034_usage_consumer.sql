-- Listen „im Spiel“ je Verbraucher (ADR 0026, #372). `usage.consumer`: der Name aus `kiste.json`, dessen Liste die Zeile
-- gehört; nie NULL. Bestehende Zeilen bekommen über den Standard `default`, offene bleiben offen; einen weiteren Backfill
-- gibt es nicht. Der eindeutige Index der offenen Pfade gilt danach je `(project_id, consumer, path)`.
DROP INDEX `usage_open_path`;--> statement-breakpoint
ALTER TABLE `usage` ADD `consumer` text DEFAULT 'default' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `usage_open_path` ON `usage` (`project_id`,`consumer`,`path`) WHERE "usage"."until" IS NULL;