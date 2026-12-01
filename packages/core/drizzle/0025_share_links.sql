-- Guest links (F-76, ADR 0019): an expiring link to a frozen version of an asset, view only. Only the SHA-256 of the
-- token is stored. NULL means not revoked for `revoked_at`, revoked by the admin token (when disabling the creator) for
-- `revoked_by`, never accessed for `last_accessed_at`. No cascades.
-- There are no guest links yet, so there is no backfill: the table starts empty.
CREATE TABLE `share_links` (
	`id` text PRIMARY KEY NOT NULL,
	`token_sha256` text NOT NULL,
	`asset_id` text NOT NULL,
	`version_id` text NOT NULL,
	`label` text DEFAULT '' NOT NULL,
	`created_by` text NOT NULL,
	`expires_at` integer NOT NULL,
	`revoked_at` integer,
	`revoked_by` text,
	`last_accessed_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`version_id`) REFERENCES `versions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`revoked_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `share_links_token_sha256_unique` ON `share_links` (`token_sha256`);--> statement-breakpoint
CREATE INDEX `share_links_asset` ON `share_links` (`asset_id`,`created_at`);