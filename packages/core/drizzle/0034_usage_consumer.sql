-- "In game" lists per consumer (ADR 0026). `usage.consumer`: the name from `kiste.json` whose list the row belongs to;
-- never NULL. Existing rows get the default `default`, open ones stay open; there is no further backfill. The unique
-- index of the open paths then applies per `(project_id, consumer, path)`.
DROP INDEX `usage_open_path`;--> statement-breakpoint
ALTER TABLE `usage` ADD `consumer` text DEFAULT 'default' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `usage_open_path` ON `usage` (`project_id`,`consumer`,`path`) WHERE "usage"."until" IS NULL;