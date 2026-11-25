-- „Im Spiel“ (F-15, ADR 0023, #334). `usage`: je Pfad aus `kiste.json` des Verbrauchers eine Zeile; `until` NULL heißt
-- „im Spiel“, ein gesetztes `until` „seitdem nicht mehr“. `projects.usage_synced_at` NULL heißt „nie gemeldet“. Ein
-- Backfill gibt es nicht: Vor dem ersten `kiste sync` ist jedes Asset „nie im Spiel“.
CREATE TABLE `usage` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`asset_id` text NOT NULL,
	`version_id` text NOT NULL,
	`path` text NOT NULL,
	`modified` integer DEFAULT false NOT NULL,
	`since` integer NOT NULL,
	`until` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`version_id`) REFERENCES `versions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `usage_open_path` ON `usage` (`project_id`,`path`) WHERE "usage"."until" IS NULL;--> statement-breakpoint
CREATE INDEX `usage_asset` ON `usage` (`asset_id`,`until`);--> statement-breakpoint
ALTER TABLE `projects` ADD `usage_synced_at` integer;