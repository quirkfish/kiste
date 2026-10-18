CREATE TABLE `search_docs` (
	`id` integer PRIMARY KEY NOT NULL,
	`asset_id` text NOT NULL,
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `search_docs_asset_id_unique` ON `search_docs` (`asset_id`);--> statement-breakpoint
CREATE INDEX `assets_created` ON `assets` (`created_at`);--> statement-breakpoint
CREATE INDEX `assets_updated` ON `assets` (`updated_at`);--> statement-breakpoint
CREATE INDEX `assets_type` ON `assets` (`type`);