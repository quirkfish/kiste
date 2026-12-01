-- Trash and deletion suggestions (F-94, ADR 0024). `deleted_at` NULL means "not in the trash" (then `archived_at`
-- applies as before); `deletion_suggested_at` NULL means "no suggestion". There is no backfill.
ALTER TABLE `assets` ADD `deleted_at` integer;--> statement-breakpoint
ALTER TABLE `assets` ADD `deleted_by` text REFERENCES users(id);--> statement-breakpoint
ALTER TABLE `assets` ADD `deletion_suggested_at` integer;--> statement-breakpoint
ALTER TABLE `assets` ADD `deletion_suggested_by` text REFERENCES users(id);--> statement-breakpoint
ALTER TABLE `assets` ADD `deletion_suggestion_reason` text;--> statement-breakpoint
CREATE INDEX `assets_deleted` ON `assets` (`deleted_at`) WHERE "assets"."deleted_at" IS NOT NULL;