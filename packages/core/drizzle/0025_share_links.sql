-- Gast-Links (F-76, ADR 0019): ein ablaufender Link auf eine eingefrorene Version eines Assets, nur Ansicht. Gespeichert
-- ist nur der SHA-256 des Tokens. NULL heißt bei `revoked_at` nicht widerrufen, bei `revoked_by` widerrufen durch das
-- Admin-Token (beim Deaktivieren des Erstellers), bei `last_accessed_at` noch nie abgerufen. Keine Kaskaden.
-- Es gibt noch keine Gast-Links, ein Backfill gibt es nicht: Die Tabelle beginnt leer.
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