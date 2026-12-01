-- "In game" (F-15, ADR 0023). `usage`: one row per path from the consumer's `kiste.json`; `until` NULL means "in
-- game", a set `until` "no longer since then". `projects.usage_synced_at` NULL means "never reported". There is no
-- backfill: before the first `kiste sync` every asset is "never in the game".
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