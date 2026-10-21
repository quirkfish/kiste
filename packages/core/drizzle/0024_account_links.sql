-- Einmalige Links für Konten (F-71, ADR 0017): Einladung (`kind = invite`) und Passwort-Reset (`kind = reset`, nur mit
-- `user_id`, die CHECK-Bedingung erzwingt das). Gespeichert ist nur der SHA-256 des Tokens; der Status ist abgeleitet.
-- NULL heißt bei `created_by` Admin-Token, bei `used_at`, `used_by` und `revoked_at` unbenutzt bzw. nicht widerrufen.
-- Daten sind nicht zu übertragen: Die Tabelle beginnt leer.
CREATE TABLE `account_links` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`token_sha256` text NOT NULL,
	`user_id` text,
	`created_by` text,
	`note` text DEFAULT '' NOT NULL,
	`suggested_name` text,
	`memberships` text DEFAULT '[]' NOT NULL,
	`expires_at` integer NOT NULL,
	`used_at` integer,
	`used_by` text,
	`revoked_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`used_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "account_links_kind_user" CHECK((kind = 'reset') = (user_id IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `account_links_token_sha256_unique` ON `account_links` (`token_sha256`);--> statement-breakpoint
CREATE INDEX `account_links_user` ON `account_links` (`user_id`);--> statement-breakpoint
CREATE INDEX `account_links_expires` ON `account_links` (`expires_at`);