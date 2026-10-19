CREATE TABLE `candidates` (
	`version_id` text PRIMARY KEY NOT NULL,
	`mark` text DEFAULT 'none' NOT NULL,
	`promoted_version_id` text,
	`marked_by` text,
	`marked_at` integer,
	FOREIGN KEY (`version_id`) REFERENCES `versions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`promoted_version_id`) REFERENCES `versions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`marked_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
ALTER TABLE `assets` ADD `kind` text DEFAULT 'asset' NOT NULL;--> statement-breakpoint
ALTER TABLE `assets` ADD `shared_provenance` text;