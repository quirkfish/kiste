-- Audit log (F-75, ADR 0018): append-only and without foreign keys (the log survives the deletion of its targets,
-- F-94). Actor, token and target are snapshots. NULL means without a project for `project_id`, admin token or system
-- for `actor_id`, kept without limit for `expires_at`; `last_at` and `dedupe_key` exist only for condensed accesses.
-- No index on `created_at`: time filters go via UUIDv7 bounds of the ID. The table starts empty, there is no
-- backfill.
CREATE TABLE `audit_events` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`action` text NOT NULL,
	`auth` text NOT NULL,
	`actor_id` text,
	`actor_handle` text,
	`token_id` text,
	`token_prefix` text,
	`via` text DEFAULT 'direct' NOT NULL,
	`project_id` text,
	`target_type` text,
	`target_id` text,
	`target_ref` text,
	`details` text NOT NULL,
	`request_id` text,
	`count` integer DEFAULT 1 NOT NULL,
	`last_at` integer,
	`dedupe_key` text,
	`expires_at` integer
);
--> statement-breakpoint
CREATE INDEX `audit_project` ON `audit_events` (`project_id`,`id`);--> statement-breakpoint
CREATE INDEX `audit_actor` ON `audit_events` (`actor_id`,`id`);--> statement-breakpoint
CREATE INDEX `audit_target` ON `audit_events` (`target_type`,`target_id`,`id`);--> statement-breakpoint
CREATE INDEX `audit_action` ON `audit_events` (`action`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `audit_dedupe` ON `audit_events` (`dedupe_key`) WHERE "audit_events"."dedupe_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `audit_expires` ON `audit_events` (`expires_at`) WHERE "audit_events"."expires_at" IS NOT NULL;