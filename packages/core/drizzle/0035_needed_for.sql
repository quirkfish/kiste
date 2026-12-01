-- "Needed for" (ADR 0028): a purpose outside the game; `needed_for` NULL means "not marked". No backfill.
ALTER TABLE `assets` ADD `needed_for` text;--> statement-breakpoint
ALTER TABLE `assets` ADD `needed_at` integer;--> statement-breakpoint
ALTER TABLE `assets` ADD `needed_by` text REFERENCES users(id);