CREATE TABLE `status_changes` (
	`id` text PRIMARY KEY NOT NULL,
	`version_id` text NOT NULL,
	`asset_id` text NOT NULL,
	`from_status` text NOT NULL,
	`to_status` text NOT NULL,
	`reason` text,
	`actor_id` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`version_id`) REFERENCES `versions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `status_changes_version` ON `status_changes` (`version_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `status_changes_asset` ON `status_changes` (`asset_id`,`created_at`);